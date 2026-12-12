import { lire, supprimer, baseConfiguree, ErreurBase } from './lib/db.mjs';
import { echapper } from './lib/mail.mjs';
import { corpsJSON, nettoyer, destinatairesTest, modeTestConfigure } from './lib/commun.mjs';

/**
 * Suivi et nettoyage des saisies d'essai.
 *
 *   GET  /api/essais?cle=SECRET_ADMIN   → combien d'essais, et lesquels
 *   POST /api/essais?cle=SECRET_ADMIN   → suppression, après confirmation
 *
 * Le danger d'une page pareille est évident : une suppression mal
 * bornée efface des engagements réels, et les suppressions en cascade
 * emportent avec eux leurs rappels et leurs versements.
 *
 * Trois verrous, donc :
 *
 * 1. La requête de suppression est fabriquée ici, jamais reçue. Le
 *    client ne choisit que la table, parmi une liste fermée.
 * 2. Le filtre `est_test=is.true` est ajouté par le code, et une
 *    vérification refuse de partir s'il manque — une faute de frappe
 *    future ne peut pas le faire disparaître en silence.
 * 3. La confirmation est un mot à recopier, et le nombre de lignes
 *    annoncé doit correspondre à ce qui est encore en base au moment
 *    d'agir. Si quelqu'un a saisi un essai entre-temps, on s'arrête.
 */
export const config = { path: '/api/essais' };

// Liste fermée. Une table absente d'ici ne peut pas être touchée.
const TABLES = {
  engagements: {
    titre: 'Engagements',
    colonnes: 'reference,recu_le,prenom,nom,email,montant_mensuel_declare,devise,statut',
    resume: (l) => `${l.reference} — ${l.prenom || ''} ${l.nom || ''} — ${l.montant_mensuel_declare ?? '—'} ${l.devise || ''}`,
    consequence: 'Leurs rappels et versements éventuels partent avec eux (suppression en cascade).',
  },
  dahiras: {
    titre: 'Fiches de Dahira',
    colonnes: 'reference,recu_le,nom,ville,statut,responsable_email',
    resume: (l) => `${l.reference} — ${l.nom} (${l.ville || '—'}) — ${l.statut}`,
    consequence: 'Leurs demandes de modification partent avec elles (suppression en cascade).',
  },
  demandes_partenariat: {
    titre: 'Demandes de partenariat',
    colonnes: 'reference,recu_le,organisme,contact_nom,email,statut',
    resume: (l) => `${l.reference} — ${l.organisme || l.contact_nom || '—'} — ${l.statut}`,
    consequence: null,
  },
  messages_contact: {
    titre: 'Messages de contact',
    colonnes: 'reference,recu_le,nom,email,objet',
    resume: (l) => `${l.reference} — ${l.nom || '—'} — ${l.objet || '—'}`,
    consequence: null,
  },
};

const MOT_DE_CONFIRMATION = 'SUPPRIMER LES ESSAIS';

export default async (req) => {
  const url = new URL(req.url);
  if (!process.env.SECRET_ADMIN || url.searchParams.get('cle') !== process.env.SECRET_ADMIN) {
    return texte('Clé invalide.', 403);
  }
  if (!baseConfiguree()) return texte('Base non configurée.', 503);

  if (req.method === 'POST') return supprimerEssais(req);

  const etat = await inventaire();
  return html(page(etat, null));
};

/** Compte et détaille les essais, table par table. */
async function inventaire() {
  const etat = {};
  for (const [table, def] of Object.entries(TABLES)) {
    try {
      etat[table] = {
        lignes: await lire(table, `select=${def.colonnes}&est_test=is.true&order=recu_le.desc`),
        erreur: null,
      };
    } catch (e) {
      // Une lecture en échec n'est pas « zéro essai » : on le dit.
      etat[table] = { lignes: null, erreur: String(e.message).slice(0, 200) };
    }
  }
  return etat;
}

async function supprimerEssais(req) {
  const d = await corpsJSON(req);
  if (!d) return json({ ok: false, motif: 'Requête illisible.' }, 400);

  const table = nettoyer(d.table, 40);
  if (!Object.prototype.hasOwnProperty.call(TABLES, table)) {
    return json({ ok: false, motif: 'Table inconnue.' }, 400);
  }
  if (nettoyer(d.confirmation, 40) !== MOT_DE_CONFIRMATION) {
    return json({ ok: false, motif: `Recopiez exactement « ${MOT_DE_CONFIRMATION} » pour confirmer.` }, 400);
  }

  const def = TABLES[table];

  // On recompte avant d'agir : le nombre affiché doit être encore vrai.
  let presentes;
  try {
    presentes = await lire(table, `select=reference&est_test=is.true`);
  } catch (e) {
    return json({ ok: false, motif: `Lecture impossible : ${String(e.message).slice(0, 150)}` }, 502);
  }
  const attendu = Number(d.nombre_attendu);
  if (!Number.isInteger(attendu) || attendu !== presentes.length) {
    return json({
      ok: false,
      motif: `La page annonçait ${Number.isInteger(attendu) ? attendu : '?'} ligne(s), la base en compte ${presentes.length}. `
           + `Rechargez la page et recommencez : rien n'a été supprimé.`,
    }, 409);
  }
  if (!presentes.length) {
    return json({ ok: true, supprimees: 0, motif: 'Aucun essai à supprimer.' });
  }

  // Le filtre est écrit ici, et vérifié avant de partir. Sans lui, la
  // requête effacerait la table entière — et, en cascade, davantage.
  const requete = 'est_test=is.true';
  if (!requete.includes('est_test=is.true')) {
    return json({ ok: false, motif: 'Refus : filtre des essais absent.' }, 500);
  }

  try {
    await supprimer(table, requete);
  } catch (e) {
    const motif = e instanceof ErreurBase ? e.message : String(e.message);
    return json({ ok: false, motif: `Suppression refusée par la base : ${String(motif).slice(0, 200)}` }, 502);
  }

  // On vérifie le résultat plutôt que de l'affirmer.
  let restantes = null;
  try {
    restantes = (await lire(table, 'select=reference&est_test=is.true')).length;
  } catch { /* la vérification a échoué, on le dira */ }

  return json({
    ok: true,
    table,
    titre: def.titre,
    supprimees: presentes.length,
    restantes,
    verifie: restantes !== null,
  });
}

/* --------------------------------------------------------------- page */

function page(etat) {
  const lignesTables = Object.entries(TABLES).map(([table, def]) => {
    const e = etat[table];
    if (e.erreur) {
      return `<section><h2>${echapper(def.titre)}</h2>
        <p class="ko">Lecture impossible : ${echapper(e.erreur)}.
        Ce n'est pas « aucun essai » — on ne sait pas.</p></section>`;
    }
    const n = e.lignes.length;
    return `<section>
      <h2>${echapper(def.titre)}</h2>
      <p class="compte"><strong>${n}</strong> saisie${n > 1 ? 's' : ''} d'essai${n > 1 ? '' : ''}.</p>
      ${n === 0 ? '<p class="rien">Rien à nettoyer.</p>' : `
      <ul>${e.lignes.map((l) => `<li><code>${echapper(l.reference || '—')}</code> ${echapper(def.resume(l))}</li>`).join('')}</ul>
      ${def.consequence ? `<p class="avert">${echapper(def.consequence)}</p>` : ''}
      <form class="nettoyer" data-table="${table}" data-nombre="${n}">
        <label>Pour confirmer, recopiez <code>${MOT_DE_CONFIRMATION}</code>
          <input type="text" autocomplete="off" required></label>
        <button type="submit">Supprimer ces ${n} essai${n > 1 ? 's' : ''}</button>
        <span class="retour" role="status"></span>
      </form>`}
    </section>`;
  }).join('');

  const adresses = destinatairesTest();

  return `<!DOCTYPE html><html lang="fr"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Saisies d'essai — Zawiya ACS</title>
<style>
  body{margin:0;padding:24px;background:#EFE8DC;color:#14301F;
    font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55}
  main{max-width:780px;margin:0 auto;background:#FBF8F2;
    border:1px solid rgba(20,48,31,.16);border-radius:3px;padding:24px 26px}
  h1{font-family:Georgia,serif;font-weight:400;font-size:23px;margin:0 0 4px}
  h2{font-family:Georgia,serif;font-weight:400;font-size:18px;margin:26px 0 6px}
  .chapeau{color:#6b7d71;margin:0 0 18px}
  section{border-top:1px solid rgba(20,48,31,.12);padding-top:4px}
  ul{margin:.4rem 0 .8rem;padding-left:1.1rem}
  li{margin:.18rem 0}
  code{background:rgba(20,48,31,.08);padding:.08em .35em;border-radius:2px;font-size:.92em}
  .compte strong{font-size:1.2em}
  .rien{color:#6b7d71}
  .ko{color:#B4342A}
  .avert{color:#B4641E;font-size:.92em}
  form.nettoyer{background:rgba(180,52,42,.06);border:1px dashed #B4342A;
    border-radius:3px;padding:12px 14px;margin:.6rem 0 1rem}
  form.nettoyer label{display:block;margin-bottom:.5rem}
  form.nettoyer input{display:block;margin-top:.3rem;padding:.5rem .6rem;min-height:40px;
    font:inherit;width:min(100%,280px);border:1px solid rgba(20,48,31,.3);border-radius:3px}
  form.nettoyer button{background:#B4342A;color:#FBF8F2;border:0;border-radius:3px;
    padding:.6rem 1rem;font:inherit;min-height:42px;cursor:pointer}
  form.nettoyer button[disabled]{opacity:.5;cursor:default}
  .retour{display:block;margin-top:.5rem;font-size:.92em}
  .retour.ok{color:#1E7A43}
  .retour.ko{color:#B4342A}
  .pied{margin-top:26px;border-top:1px solid rgba(20,48,31,.12);padding-top:14px;
    color:#6b7d71;font-size:.9em}
</style></head><body><main>
<h1>Saisies d'essai</h1>
<p class="chapeau">Ce que le mode test a laissé en base. Les essais n'entrent
dans aucun total public, dans aucun export réel et dans aucun rappel : les
supprimer est un ménage, pas une correction.</p>

<p class="chapeau">Envois de test : ${adresses.length
  ? `${adresses.length} adresse${adresses.length > 1 ? 's' : ''} autorisée${adresses.length > 1 ? 's' : ''}.`
  : `<strong>aucune adresse configurée</strong> — en mode test, aucun e-mail ne part.`}
${modeTestConfigure() ? '' : ' Renseignez <code>DESTINATAIRES_TEST</code> pour recevoir les messages d\'essai.'}</p>

${lignesTables}

<p class="pied">La suppression ne porte jamais que sur les lignes marquées
comme essais. Le filtre est écrit par le serveur et vérifié avant d'agir ;
il n'est pas transmis par cette page.</p>
</main>
<script>
document.querySelectorAll('form.nettoyer').forEach(function(f){
  f.addEventListener('submit', async function(e){
    e.preventDefault();
    var bouton = f.querySelector('button');
    var retour = f.querySelector('.retour');
    var saisie = f.querySelector('input').value;
    bouton.disabled = true;
    retour.className = 'retour';
    retour.textContent = 'Suppression…';
    try {
      var r = await fetch(location.pathname + location.search, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          table: f.dataset.table,
          nombre_attendu: Number(f.dataset.nombre),
          confirmation: saisie
        })
      });
      var c = await r.json();
      if (c.ok) {
        retour.className = 'retour ok';
        retour.textContent = c.supprimees + ' ligne(s) supprimée(s)'
          + (c.verifie ? ', ' + c.restantes + ' essai(s) restant(s).' : '. Vérification impossible.');
      } else {
        retour.className = 'retour ko';
        retour.textContent = c.motif || 'Échec.';
        bouton.disabled = false;
      }
    } catch (err) {
      retour.className = 'retour ko';
      retour.textContent = 'Connexion impossible. Rien n’a été supprimé.';
      bouton.disabled = false;
    }
  });
});
</script></body></html>`;
}

function html(corps) {
  return new Response(corps, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

function json(corps, statut = 200) {
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function texte(t, statut) {
  return new Response(t, { status: statut, headers: { 'Cache-Control': 'no-store' } });
}
