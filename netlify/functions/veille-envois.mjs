import { lire, inserer, baseConfiguree, ErreurBase } from './lib/db.mjs';
import { envoyer, gabarit, echapper, mailConfigure } from './lib/mail.mjs';
import { destinatairesAssociation } from './lib/commun.mjs';

/**
 * Veille quotidienne des envois.
 *
 * Le 12 décembre, un adhérent réel s'est engagé, Brevo a refusé les trois
 * messages, et personne ne l'a su pendant dix-neuf jours. Le défaut
 * n'était pas dans le code d'envoi : il était dans l'absence de question.
 * Cette fonction pose la question tous les matins.
 *
 * Deux questions, exactement :
 *
 *   1. Des envois ont-ils échoué depuis hier ?
 *   2. Y a-t-il des personnes engagées qui n'ont jamais reçu d'accusé ?
 *
 * La seconde est la plus importante. Un échec isolé se rattrape ; une
 * personne qui s'est engagée dans le silence, non — elle attend, et
 * l'association ne sait même pas qu'elle attend.
 *
 * Ce que cette veille NE fait pas, et qu'il faut savoir : elle alerte par
 * e-mail, c'est-à-dire par le canal même qui peut être en panne. Quand
 * l'alerte ne part pas, elle l'écrit dans `veille_envois` — lisible dans
 * /api/diagnostic-envois — mais personne n'est prévenu. Une alerte
 * vraiment indépendante demanderait un second canal, donc une décision.
 */
export const config = { schedule: '41 7 * * *' };   // 08 h 41 à Paris l'hiver

export default async () => {
  if (!baseConfiguree()) {
    console.error('veille-envois: base non configurée');
    return reponse({ ok: false, motif: 'base non configurée' }, 503);
  }

  const depuis = new Date(Date.now() - 26 * 3600 * 1000).toISOString();

  let echecs = [];
  let souffrance = [];
  try {
    // 26 heures, et non 24 : la veille passe une fois par jour, et un
    // décalage d'exécution ne doit pas créer d'angle mort.
    echecs = await lire('journal_notifications',
      `select=cree_le,type_objet,modele,destinataire,derniere_erreur`
      + `&statut=eq.echec&cree_le=gte.${encodeURIComponent(depuis)}&order=cree_le.desc`);
    souffrance = await lire('v_envois_en_souffrance', 'select=*');
  } catch (err) {
    // Une veille qui n'a pas pu regarder ne dit PAS que tout va bien.
    console.error('veille-envois:lecture', err.message);
    await tracer({ echecs_24h: 0, en_souffrance: 0, alerte_envoyee: false,
      alerte_en_echec: false,
      detail: `lecture impossible : ${String(err.message).slice(0, 200)}` });
    return reponse({ ok: false, motif: 'lecture impossible' }, 502);
  }

  const rien = echecs.length === 0 && souffrance.length === 0;
  if (rien) {
    // On écrit quand même : c'est ce qui distingue « j'ai regardé, tout
    // va bien » de « la veille est morte ».
    await tracer({ echecs_24h: 0, en_souffrance: 0, alerte_envoyee: false,
      alerte_en_echec: false, detail: 'aucune anomalie' });
    return reponse({ ok: true, anomalies: 0, alerte: 'aucune, rien à signaler' });
  }

  /* --- il y a quelque chose à dire ---------------------------------- */
  const destinataires = destinatairesAssociation();
  let envoyee = false;
  let enEchec = false;
  const motifs = [];

  if (!destinataires.length) {
    motifs.push('aucun destinataire configuré');
  } else if (!mailConfigure()) {
    motifs.push("service d'e-mail non configuré");
  } else {
    const message = composer(echecs, souffrance);
    for (const adresse of destinataires) {
      try {
        const r = await envoyer({ ...message, destinataire: adresse });
        if (r.envoye) envoyee = true;
        else { enEchec = true; motifs.push(`${adresse} : ${String(r.motif).slice(0, 120)}`); }
      } catch (e) {
        enEchec = true;
        motifs.push(`${adresse} : ${String(e.message).slice(0, 120)}`);
      }
    }
  }

  await tracer({
    echecs_24h: echecs.length,
    en_souffrance: souffrance.length,
    alerte_envoyee: envoyee,
    alerte_en_echec: enEchec || !envoyee,
    detail: motifs.join(' | ').slice(0, 900) || null,
  });

  return reponse({
    ok: true,
    echecs_24h: echecs.length,
    en_souffrance: souffrance.length,
    alerte_envoyee: envoyee,
    // Dit sans détour : la panne est connue, et l'alerte n'est pas partie.
    alerte_en_echec: enEchec || !envoyee,
    motifs: motifs.length ? motifs : undefined,
  });
};

/* ------------------------------------------------------------------ */

async function tracer(ligne) {
  try {
    await inserer('veille_envois', ligne);
  } catch (e) {
    // Dernier recours : les journaux de la fonction.
    console.error('veille-envois:trace', e instanceof ErreurBase ? e.message : e);
  }
}

function composer(echecs, souffrance) {
  const n = souffrance.length;

  const bloc = (titre, corps) =>
    `<h2 style="font-family:Georgia,serif;font-weight:400;font-size:17px;margin:22px 0 8px">${titre}</h2>${corps}`;

  const tableauSouffrance = n === 0 ? '' : bloc(
    `${n} personne${n > 1 ? 's' : ''} engagée${n > 1 ? 's' : ''} sans accusé de réception`,
    `<p style="font-size:14px;margin:0 0 8px">Elles se sont engagées et n'ont
      reçu <strong>aucune confirmation</strong>. Elles attendent, sans le savoir.</p>
     <table cellpadding="5" style="font-size:14px;border-collapse:collapse;border:1px solid #d9d2c4">
      <tr style="background:#EFE8DC"><td><strong>Référence</strong></td><td><strong>Personne</strong></td><td><strong>Échecs</strong></td></tr>
      ${souffrance.map((s) => `<tr>
        <td><code>${echapper(s.reference)}</code></td>
        <td>${echapper(`${s.prenom || ''} ${s.nom || ''}`.trim())}</td>
        <td>${s.envois_en_echec}</td></tr>`).join('')}
     </table>
     ${souffrance[0] && souffrance[0].dernier_motif
        ? `<p style="font-size:13px;color:#6b7d71;margin-top:8px">Dernier motif rendu par le fournisseur&#8239;:
           <br><code>${echapper(String(souffrance[0].dernier_motif).slice(0, 220))}</code></p>`
        : ''}`);

  const tableauEchecs = echecs.length === 0 ? '' : bloc(
    `${echecs.length} envoi${echecs.length > 1 ? 's' : ''} en échec depuis hier`,
    `<table cellpadding="5" style="font-size:14px;border-collapse:collapse;border:1px solid #d9d2c4">
      <tr style="background:#EFE8DC"><td><strong>Quand</strong></td><td><strong>Modèle</strong></td><td><strong>Destinataire</strong></td></tr>
      ${echecs.slice(0, 20).map((e) => `<tr>
        <td>${echapper(heure(e.cree_le))}</td>
        <td>${echapper(e.modele || '—')}</td>
        <td>${echapper(e.destinataire || '—')}</td></tr>`).join('')}
     </table>
     ${echecs.length > 20 ? `<p style="font-size:13px;color:#6b7d71">…et ${echecs.length - 20} autre(s).</p>` : ''}`);

  const corps = `
    <p><strong>La veille des envois a trouvé quelque chose.</strong></p>
    ${tableauSouffrance}
    ${tableauEchecs}
    <p style="font-size:13px;color:#6b7d71;margin-top:20px">Ce message est
    envoyé uniquement lorsqu'il y a quelque chose à signaler. Les jours sans
    anomalie, la veille passe en silence — son passage reste consigné.</p>`;

  const texte = [
    'La veille des envois a trouvé quelque chose.',
    '',
    ...(n ? [
      `${n} personne(s) engagée(s) sans accusé de réception :`,
      ...souffrance.map((s) => `- ${s.reference} — ${(s.prenom || '') + ' ' + (s.nom || '')} — ${s.envois_en_echec} échec(s)`),
      '',
    ] : []),
    ...(echecs.length ? [
      `${echecs.length} envoi(s) en échec depuis hier :`,
      ...echecs.slice(0, 20).map((e) => `- ${heure(e.cree_le)} — ${e.modele} — ${e.destinataire}`),
      '',
    ] : []),
    "Ce message n'est envoyé que lorsqu'il y a quelque chose à signaler.",
  ].join('\n');

  return {
    sujet: n
      ? `Veille des envois — ${n} personne${n > 1 ? 's' : ''} sans accusé de réception`
      : `Veille des envois — ${echecs.length} envoi${echecs.length > 1 ? 's' : ''} en échec`,
    texte,
    html: gabarit('Veille des envois', corps),
  };
}

function heure(iso) {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit',
      hour: '2-digit', minute: '2-digit',
    }).format(new Date(iso));
  } catch { return String(iso || '—'); }
}

function reponse(corps, statut = 200) {
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
