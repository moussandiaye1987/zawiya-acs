import { lire, inserer, majParId, rpc, baseConfiguree } from './db.mjs';
import { envoyer, gabarit, echapper } from './mail.mjs';
import { euros, signer, PREFIXE_TEST } from './commun.mjs';

/**
 * Rappel mensuel de contribution, par e-mail.
 *
 * WhatsApp n'est pas traité ici : il passe par la page de relance
 * assistée (relance-whatsapp.mjs), où un responsable clique lui-même.
 * Le SMS a été abandonné, son coût étant prohibitif.
 *
 * La fonction tourne toutes les heures, indépendamment de toute visite du
 * site. À chaque passage elle regarde l'heure locale à Paris et n'agit que
 * le jour et à l'heure configurés dans `parametres_rappels`.
 *
 * Pourquoi toutes les heures plutôt qu'une seule fois par mois : la syntaxe
 * cron ne sait pas exprimer « le dernier jour du mois », et elle ignore
 * l'heure d'été. On planifie donc large et on décide ici, ce qui rend aussi
 * le jour et l'heure modifiables sans redéployer.
 */
const MAX_TENTATIVES = 3;

export async function executerRappels(req) {
  if (!baseConfiguree()) return rep({ ok: false, motif: 'base non configurée' });

  // Le contrôle du secret appartient au point d'entrée HTTP (rappels-test.mjs) :
  // la tâche planifiée, elle, n'est pas exposée sur le réseau.
  const parametresURL = req ? new URL(req.url).searchParams : null;

  // « forcer » contourne le jour, l'heure et l'interrupteur général : il
  // ne doit jamais être accessible sans la clé d'administration.
  //
  // rappels-test.mjs vérifie déjà cette clé avant d'appeler ici. La
  // tâche planifiée rappels-mensuels, elle, n'en vérifie aucune : sa
  // protection tient à ce que Netlify n'expose pas les fonctions
  // planifiées en HTTP. C'est vrai aujourd'hui, et c'est un seul point
  // d'appui. Le second verrou est ici : sans la clé, « forcer » est
  // ignoré, quel que soit le point d'entrée par lequel on arrive.
  const cleFournie = parametresURL ? parametresURL.get('cle') : null;
  const cleValide = Boolean(process.env.SECRET_ADMIN)
    && cleFournie === process.env.SECRET_ADMIN;
  const forcer = Boolean(parametresURL && parametresURL.get('forcer') === '1' && cleValide);

  /* --- simulation de planification ---------------------------------
     `?simuler=2026-12-31T18:00:00+01:00` répond à une seule question :
     à cette date et à cette heure, la tâche partirait-elle, et vers qui ?

     Elle n'envoie RIEN et n'écrit RIEN. C'est ce qui la distingue de
     l'outil « M'envoyer un exemple de rappel », qui envoie pour de bon
     mais sur des données fictives. Deux questions différentes, deux
     outils : confondre les deux, c'est croire qu'on a vérifié la
     planification parce qu'on a reçu un message.
     ----------------------------------------------------------------- */
  const simuler = parametresURL ? parametresURL.get('simuler') : null;
  let instant = new Date();
  if (simuler) {
    instant = new Date(simuler);
    if (Number.isNaN(instant.getTime())) {
      return rep({ ok: false, motif: `date de simulation illisible : ${simuler}` }, 400);
    }
  }
  const simulation = Boolean(simuler);

  const parametres = (await lire('parametres_rappels', 'select=*&id=eq.1'))[0];
  if (!parametres) return rep({ ok: false, motif: 'paramètres absents' });
  if (!parametres.actifs && !forcer) {
    return rep({
      ok: true, action: 'aucune', motif: 'rappels désactivés',
      ...(simulation ? { simulation: true, instant: instant.toISOString() } : {}),
    });
  }

  const maintenant = instant;
  const local = partiesLocales(maintenant, parametres.fuseau || 'Europe/Paris');

  const jourAttendu =
    parametres.jour_du_mois === 'dernier'
      ? dernierJourDuMois(local.annee, local.mois)
      : Number(parametres.jour_du_mois);

  if (!forcer) {
    if (local.heure !== Number(parametres.heure_locale)) {
      return rep({
        ok: true, action: 'aucune', motif: `heure ${local.heure} ≠ ${parametres.heure_locale}`,
        ...(simulation ? { simulation: true, instant: instant.toISOString(),
          jour_local: local.jour, heure_locale: local.heure, jour_attendu: jourAttendu } : {}),
      });
    }
    if (local.jour !== jourAttendu) {
      return rep({
        ok: true, action: 'aucune', motif: `jour ${local.jour} ≠ ${jourAttendu}`,
        ...(simulation ? { simulation: true, instant: instant.toISOString(),
          jour_local: local.jour, heure_locale: local.heure, jour_attendu: jourAttendu } : {}),
      });
    }
  }

  const mois = `${local.annee}-${String(local.mois).padStart(2, '0')}-01`;
  const nomMois = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${mois}T12:00:00Z`));

  const candidats = await rpc('engagements_a_rappeler', { p_mois: mois, p_canal: 'email' });
  const resultats = { mois, examines: candidats.length, envoyes: 0, echecs: 0, ignores: 0 };

  /* --- la simulation s'arrête ici : elle rend compte, elle n'agit pas. */
  if (simulation) {
    const autorises = (parametres.destinataires_test || []).map((a) => a.toLowerCase());
    const sort = candidats.map((c) => {
      if (parametres.mode_test && (!c.email || !autorises.includes(c.email.toLowerCase()))) {
        return { reference: c.reference, sort: 'écarté', motif: 'mode test : destinataire non listé' };
      }
      if (!parametres.canal_email || !c.email) {
        return { reference: c.reference, sort: 'écarté', motif: 'pas de canal e-mail utilisable' };
      }
      return { reference: c.reference, sort: 'recevrait' };
    });
    return rep({
      ok: true,
      simulation: true,
      instant: instant.toISOString(),
      jour_local: local.jour,
      heure_locale: local.heure,
      jour_attendu: jourAttendu,
      heure_attendue: Number(parametres.heure_locale),
      declenchement: forcer ? 'forcé' : 'la tâche partirait',
      mois,
      mode_test: parametres.mode_test === true,
      adresses_de_test: autorises.length,
      examines: candidats.length,
      recevraient: sort.filter((s) => s.sort === 'recevrait').length,
      ecartes: sort.filter((s) => s.sort === 'écarté').length,
      detail: sort,
      avertissement: 'Simulation : aucun e-mail envoyé, aucune ligne écrite.',
    });
  }

  for (const c of candidats) {
    // Filtre du mode test : tant qu'il est actif, seuls les destinataires
    // listés reçoivent quoi que ce soit.
    if (parametres.mode_test) {
      const autorises = (parametres.destinataires_test || []).map((a) => a.toLowerCase());
      if (!c.email || !autorises.includes(c.email.toLowerCase())) {
        // La mise à l'écart reste tracée, mais sous « en_attente » et non
        // « ignore » : engagements_a_rappeler() écarte les statuts « envoye »
        // et « ignore », si bien qu'une trace « ignore » faisait perdre
        // définitivement le rappel du mois à cet adhérent, y compris après la
        // levée du mode test. « en_attente » dit la vérité — l'envoi reste dû
        // — et laisse l'adhérent éligible au passage suivant.
        await marquer(c, mois, 'email', 'en_attente', 'mode test : destinataire non listé');
        resultats.ignores++;
        continue;
      }
    }

    if (!parametres.canal_email || !c.email) {
      await marquer(c, mois, 'email', 'ignore', 'pas de canal e-mail utilisable');
      resultats.ignores++;
      continue;
    }

    const envoi = await envoyerRappel(c, mois, nomMois, parametres);
    if (envoi.envoye) { resultats.envoyes++; } else { resultats.echecs++; }
  }

  // Rejoue les échecs des mois précédents, dans la limite des tentatives.
  const aRejouer = await lire(
    'rappels',
    `select=*&statut=eq.echec&tentatives=lt.${MAX_TENTATIVES}&order=cree_le.asc&limit=20`
  );
  resultats.rejoues = aRejouer.length;

  return rep({ ok: true, ...resultats });
}

/**
 * Le message de rappel, et rien d'autre : ni envoi, ni écriture.
 *
 * Il est séparé de l'envoi pour une raison précise : l'outil
 * « M'envoyer un exemple de rappel » doit montrer le message RÉEL, et
 * non une imitation qui dériverait avec le temps. Les deux chemins
 * passent par cette fonction ; si le modèle change, l'exemple change.
 *
 * @param {object} c   le destinataire : prénom, référence, montant, jeton
 * @param {string} mois  '2026-12-01'
 * @param {string} nomMois  'décembre 2026'
 * @param {object} p   les paramètres de rappel (instructions, contact)
 * @param {{estTest?: boolean, mention?: string}} [options]
 *   `mention` est un avertissement inséré en tête, pour un exemple.
 * @returns {{sujet: string, texte: string, html: string}}
 */
export function composerRappel(c, mois, nomMois, p, options = {}) {
  const estTest = options.estTest === true;
  const base = process.env.URL || '';
  const jeton = signer(c.jeton_prive);
  const lien = (action) =>
    base ? `${base}/api/participant?r=${encodeURIComponent(c.reference)}&t=${jeton}&a=${action}&m=${mois}` : null;

  const lienVerse = lien('j-ai-verse');
  const lienStop = lien('suspendre-rappels');

  const texte = `${options.mention ? options.mention + '\n\n' : ''}Bonjour ${c.prenom},

Merci pour votre soutien au projet de Zawiya Cheikh Ibrahim Niasse.
Voici votre rappel pour la contribution de ${nomMois}, d'un montant de ${euros(c.montant_mensuel_declare)}.
Référence à indiquer : ${c.reference}.

${p.instructions_reglement}

Si vous avez déjà effectué votre contribution, merci de ne pas tenir compte de ce message.
Pour modifier ou suspendre votre engagement, contactez-nous à ${p.contact_difficulte}.

Merci pour votre participation.`;

  const html = gabarit(`Votre contribution de ${escapeMois(nomMois)}`, `
    ${options.mention ? `<p style="background:#fdf1e3;border:2px dashed #b4641e;padding:10px 14px">
      <strong style="color:#b4641e;text-transform:uppercase;letter-spacing:.06em">Message de test</strong><br>
      ${echapper(options.mention)}</p>` : ''}
    <p>Bonjour ${echapper(c.prenom)},</p>
    <p>Merci pour votre soutien au projet de Zawiya Cheikh Ibrahim Niasse.</p>
    <p>Voici votre rappel pour la contribution de <strong>${escapeMois(nomMois)}</strong>,
       d'un montant de <strong>${euros(c.montant_mensuel_declare)}</strong>.<br>
       Référence à indiquer : <strong>${echapper(c.reference)}</strong>.</p>
    <p style="background:#EFE8DC;border-left:3px solid #1E7A43;padding:10px 14px">${echapper(p.instructions_reglement)}</p>
    <p><em>Si vous avez déjà effectué votre contribution, merci de ne pas tenir compte de ce message.</em></p>
    ${lienVerse ? `<p><a href="${lienVerse}" style="display:inline-block;background:#1E7A43;color:#FBF8F2;text-decoration:none;padding:10px 18px;border-radius:3px">J'ai effectué mon versement</a>
      <br><span style="font-size:12px;color:#6b7d71">Cette déclaration sera vérifiée par l'association ; elle ne vaut pas confirmation d'encaissement.</span></p>` : ''}
    <p style="font-size:13px;color:#6b7d71">
      Pour modifier ou suspendre votre engagement, écrivez à ${echapper(p.contact_difficulte)}.
      ${lienStop ? `<br><a href="${lienStop}" style="color:#1E7A43">Ne plus recevoir ces rappels</a> — cela n'annule pas votre engagement.` : ''}
    </p>`);

  return {
    sujet: `${estTest ? PREFIXE_TEST + ' ' : ''}Votre contribution de ${nomMois} — ${c.reference}`,
    texte,
    html,
  };
}

async function envoyerRappel(c, mois, nomMois, p) {
  const message = composerRappel(c, mois, nomMois, p);

  const resultat = await envoyer({
    destinataire: c.email,
    ...message,
  });

  await marquer(
    c, mois, 'email',
    resultat.envoye ? 'envoye' : 'echec',
    resultat.envoye ? null : String(resultat.motif).slice(0, 300)
  );
  return resultat;
}

/** Une seule ligne par personne et par mois : l'index unique empêche le double envoi. */
async function marquer(c, mois, canal, statut, detail) {
  const champs = {
    engagement_id: c.engagement_id,
    mois,
    canal,
    statut,
    tentatives: 1,
    envoye_le: statut === 'envoye' ? new Date().toISOString() : null,
  };
  if (statut === 'echec') champs.derniere_erreur = detail;
  if (statut === 'ignore' || statut === 'en_attente') champs.motif_ignore = detail;

  try {
    await inserer('rappels', champs);
  } catch (e) {
    if (e.code === '23505') {
      const [existant] = await lire(
        'rappels',
        `select=*&engagement_id=eq.${c.engagement_id}&mois=eq.${mois}&canal=eq.${canal}&limit=1`
      );
      if (existant) {
        await majParId('rappels', existant.id, {
          statut,
          tentatives: existant.tentatives + 1,
          derniere_erreur: statut === 'echec' ? detail : null,
          envoye_le: statut === 'envoye' ? new Date().toISOString() : existant.envoye_le,
        });
      }
    } else {
      console.error('rappels:marquer', e.message);
    }
  }
}

/** Découpe une date dans un fuseau donné, sans dépendance externe. */
function partiesLocales(date, fuseau) {
  const f = new Intl.DateTimeFormat('fr-FR', {
    timeZone: fuseau, year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    annee: Number(p.year),
    mois: Number(p.month),
    jour: Number(p.day),
    heure: Number(p.hour) % 24,
  };
}

function dernierJourDuMois(annee, mois) {
  return new Date(Date.UTC(annee, mois, 0)).getUTCDate();
}

function escapeMois(m) {
  return echapper(m.charAt(0).toUpperCase() + m.slice(1));
}

function rep(corps, statut = 200) {
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
