/* =====================================================================
   SUIVI DES DEMANDES DE PARTENARIAT
   ---------------------------------------------------------------------
     GET  /api/partenariats-suivi?cle=SECRET_ADMIN              la page
     GET  /api/partenariats-suivi?cle=SECRET_ADMIN&format=csv   l'export
     POST /api/partenariats-suivi?cle=SECRET_ADMIN              une mise à jour

   Volontairement minimal : une table, six statuts, et trois colonnes de
   montants qui ne se confondent jamais. Une demande envoyée, et même un
   soutien confirmé, ne constitue pas un encaissement — c'est pourquoi
   « montant proposé », « montant confirmé » et « montant reçu » restent
   trois champs distincts, le dernier saisi à la main après vérification.

   Rien de tout cela n'est accessible publiquement : sans la clé
   d'administration, la réponse est 403, et la page porte noindex ainsi
   qu'un Cache-Control interdisant toute mise en cache.
   ===================================================================== */
import { lire, majParId } from './lib/db.mjs';
import { echapper } from './lib/mail.mjs';
import { nettoyer } from './lib/commun.mjs';
import { fabriquerCSVPartenariats, nomFichierCSVPartenariats } from './lib/csv.mjs';

export const config = { path: '/api/partenariats-suivi' };

const STATUTS = [
  'Nouvelle demande', 'À contacter', 'Échange en cours',
  'Documents transmis', 'Soutien confirmé', 'Clôturée',
];

const SANS_CACHE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'X-Robots-Tag': 'noindex, nofollow',
};

const refus = () => new Response('Clé invalide.', { status: 403, headers: SANS_CACHE });

export default async (req) => {
  const url = new URL(req.url);
  if (!process.env.SECRET_ADMIN || url.searchParams.get('cle') !== process.env.SECRET_ADMIN) {
    return refus();
  }

  /* ---- mise à jour d'une demande ---- */
  if (req.method === 'POST') {
    let d;
    try { d = await req.json(); } catch { return json({ ok: false, message: 'Requête illisible.' }, 400); }

    const id = nettoyer(d.id, 64);
    if (!id) return json({ ok: false, message: 'Identifiant manquant.' }, 400);

    const champs = { maj_le: new Date().toISOString() };

    if (d.statut !== undefined) {
      const statut = nettoyer(d.statut, 40);
      if (!STATUTS.includes(statut)) return json({ ok: false, message: 'Statut inconnu.' }, 422);
      champs.statut = statut;
    }
    // Les deux montants que seul le bureau renseigne. Une chaîne vide
    // remet la case à vide plutôt que d'y écrire un zéro trompeur.
    for (const cle of ['montant_confirme', 'montant_recu']) {
      if (d[cle] === undefined) continue;
      if (d[cle] === '' || d[cle] === null) { champs[cle] = null; continue; }
      const n = Number(String(d[cle]).replace(',', '.'));
      if (!Number.isFinite(n) || n < 0) {
        return json({ ok: false, message: `Montant invalide pour ${cle}.` }, 422);
      }
      champs[cle] = n;
    }
    if (d.devise_confirmee !== undefined) {
      champs.devise_confirmee = nettoyer(d.devise_confirmee, 10) || null;
    }
    if (d.note_interne !== undefined) champs.note_interne = nettoyer(d.note_interne, 2000);

    try {
      await majParId('demandes_partenariat', id, champs);
    } catch (e) {
      console.error('admin-partenariats:maj', e.message);
      return json({ ok: false, message: 'La mise à jour a échoué.' }, 502);
    }
    return json({ ok: true, modifie: Object.keys(champs).filter((k) => k !== 'maj_le') });
  }

  if (req.method !== 'GET') {
    return new Response('Méthode non autorisée.', { status: 405, headers: SANS_CACHE });
  }

  /* ---- lecture ---- */
  let lignes = [];
  let panne = null;
  try {
    lignes = await lire('demandes_partenariat', 'select=*&order=recu_le.desc&limit=500');
  } catch (e) {
    panne = e.message;
  }

  const avecTests = url.searchParams.get('tests') === '1';
  const retenues = avecTests ? lignes : lignes.filter((l) => !l.est_test);

  if (url.searchParams.get('format') === 'csv') {
    if (panne) return new Response(`Lecture impossible : ${panne}`, { status: 502, headers: SANS_CACHE });
    return new Response(fabriquerCSVPartenariats(retenues), {
      status: 200,
      headers: {
        ...SANS_CACHE,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${nomFichierCSVPartenariats()}"`,
      },
    });
  }

  return new Response(page(retenues, panne, url, avecTests), {
    status: 200,
    headers: { ...SANS_CACHE, 'Content-Type': 'text/html; charset=utf-8' },
  });
};

function json(donnees, statut = 200) {
  return new Response(JSON.stringify(donnees), {
    status: statut,
    headers: { ...SANS_CACHE, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/** Les montants ne sont jamais additionnés entre devises. */
function parDevise(lignes, colonne, deviseColonne) {
  const totaux = new Map();
  for (const l of lignes) {
    const v = Number(l[colonne]);
    if (!Number.isFinite(v) || v === 0) continue;
    const dev = l[deviseColonne] || '—';
    totaux.set(dev, (totaux.get(dev) || 0) + v);
  }
  if (!totaux.size) return '—';
  return [...totaux.entries()]
    .map(([dev, v]) => `${v.toLocaleString('fr-FR')} ${dev === 'XOF' ? 'FCFA' : dev}`)
    .join(' · ');
}

function page(lignes, panne, url, avecTests) {
  const cle = url.searchParams.get('cle');
  const q = (extra) => `?cle=${encodeURIComponent(cle)}${extra}`;

  const parStatut = STATUTS.map((s) => {
    const n = lignes.filter((l) => l.statut === s).length;
    return `<span class="puce"><b>${n}</b> ${echapper(s)}</span>`;
  }).join('');

  const corps = lignes.length
    ? lignes.map((l) => {
        const nom = `${l.contact_prenom || ''} ${l.contact_nom || ''}`.trim();
        const propose = l.montant_a_discuter
          ? 'à discuter'
          : (l.montant_propose === null || l.montant_propose === undefined
              ? '—'
              : `${Number(l.montant_propose).toLocaleString('fr-FR')} ${l.devise === 'XOF' ? 'FCFA' : (l.devise || '')}`);
        return `<tr${l.est_test ? ' class="essai"' : ''}>
          <td><code>${echapper(l.reference)}</code>${l.est_test ? ' <span class="etiq">essai</span>' : ''}</td>
          <td>${echapper(new Date(l.recu_le).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }))}</td>
          <td>${echapper(l.statut)}</td>
          <td>${echapper(l.organisme || nom)}<br><small>${echapper(l.email)}</small></td>
          <td class="num">${echapper(propose)}</td>
          <td class="num">${l.montant_confirme === null || l.montant_confirme === undefined ? '—' : echapper(Number(l.montant_confirme).toLocaleString('fr-FR'))}</td>
          <td class="num">${l.montant_recu === null || l.montant_recu === undefined ? '—' : echapper(Number(l.montant_recu).toLocaleString('fr-FR'))}</td>
          <td><small>${echapper((l.objets || []).join(', ') || '—')}</small></td>
          <td><small>${echapper((l.documents || []).join(', ') || '—')}</small></td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="9">Aucune demande enregistrée.</td></tr>';

  return `<!doctype html><html lang="fr"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Suivi des partenariats</title>
<style>
  body{font-family:system-ui,sans-serif;margin:0;padding:1.4rem;background:#FBF8F2;color:#14301F;
    font-size:15px;line-height:1.5}
  h1{font-size:1.4rem;margin:0 0 .3rem}
  .rappel{background:#EFE8DC;border-left:3px solid #1A6B3B;padding:.7rem 1rem;margin:1rem 0;
    max-width:62ch}
  .puces{display:flex;flex-wrap:wrap;gap:.4rem;margin:1rem 0}
  .puce{background:#fff;border:1px solid rgba(20,48,31,.18);border-radius:999px;padding:.25rem .7rem;
    font-size:.86rem}
  .puce b{color:#1A6B3B}
  .totaux{display:flex;flex-wrap:wrap;gap:1.4rem;margin:1rem 0;font-size:.92rem}
  .totaux div{background:#fff;border:1px solid rgba(20,48,31,.18);border-radius:6px;padding:.6rem .9rem}
  .totaux b{display:block;color:#4A6152;font-weight:400;font-size:.8rem}
  table{border-collapse:collapse;width:100%;background:#fff;font-size:.88rem}
  th,td{border:1px solid rgba(20,48,31,.16);padding:.45rem .6rem;text-align:left;vertical-align:top}
  th{background:#8BA393;color:#fff;font-weight:600;position:sticky;top:0}
  .num{text-align:right;font-variant-numeric:tabular-nums}
  tr.essai{opacity:.6}
  .etiq{background:#B4641E;color:#fff;border-radius:3px;padding:0 .3rem;font-size:.72rem}
  .liens{margin:1.2rem 0;display:flex;gap:.6rem;flex-wrap:wrap}
  .liens a{background:#1A6B3B;color:#fff;text-decoration:none;border-radius:6px;padding:.5rem .9rem}
  .panne{background:#F6E2E0;border-left:3px solid #B4342A;padding:.7rem 1rem}
  code{font-size:.84rem}
  .enveloppe{overflow-x:auto}
</style></head><body>
<h1>Suivi des demandes de partenariat</h1>
<p style="color:#4A6152;margin:.2rem 0 0">${lignes.length} demande${lignes.length > 1 ? 's' : ''}${avecTests ? ', essais compris' : ', hors essais'}.</p>

<div class="rappel"><strong>Une demande envoyée, et même un soutien confirmé, ne constitue pas
un encaissement.</strong> Les trois colonnes de montants restent distinctes : ce que le demandeur
propose, ce qui a été arrêté avec lui, et ce qui est réellement arrivé sur le compte. Seul le
montant reçu est saisi à la main, après vérification.</div>

${panne ? `<p class="panne">Lecture de la base impossible : ${echapper(panne)}. Les chiffres
ci-dessous ne sont pas à jour — ils ne sont pas remplacés par des zéros pour autant.</p>` : ''}

<div class="puces">${parStatut}</div>

<div class="totaux">
  <div><b>Total proposé</b>${echapper(parDevise(lignes, 'montant_propose', 'devise'))}</div>
  <div><b>Total confirmé</b>${echapper(parDevise(lignes, 'montant_confirme', 'devise_confirmee'))}</div>
  <div><b>Total réellement reçu</b>${echapper(parDevise(lignes, 'montant_recu', 'devise_confirmee'))}</div>
</div>

<div class="liens">
  <a href="${q('&format=csv')}">Télécharger l'export CSV</a>
  <a href="${q(avecTests ? '' : '&tests=1')}">${avecTests ? 'Masquer les essais' : 'Afficher les essais'}</a>
</div>

<div class="enveloppe"><table>
<thead><tr>
  <th>Référence</th><th>Reçue le</th><th>Statut</th><th>Demandeur</th>
  <th class="num">Proposé</th><th class="num">Confirmé</th><th class="num">Reçu</th>
  <th>Objet</th><th>Documents</th>
</tr></thead>
<tbody>${corps}</tbody>
</table></div>

<p style="color:#4A6152;font-size:.86rem;margin-top:1.2rem">
Pour changer un statut ou renseigner un montant : <code>POST ${echapper(url.pathname)}?cle=…</code>
avec <code>{"id":"…","statut":"À contacter"}</code>. Statuts acceptés :
${STATUTS.map((s) => `<code>${echapper(s)}</code>`).join(', ')}.
Le tableau de bord Supabase permet aussi de le faire à la main.</p>
</body></html>`;
}
