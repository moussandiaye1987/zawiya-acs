import { lire, baseConfiguree } from './lib/db.mjs';
import { envoyer, mailConfigure, echapper } from './lib/mail.mjs';
import { composerRappel } from './lib/rappels.mjs';
import { corpsJSON, nettoyer, destinatairesTest } from './lib/commun.mjs';

/**
 * « M'envoyer un exemple de rappel ».
 *
 *   GET  /api/rappel-exemple?cle=SECRET_ADMIN   → la page
 *   POST /api/rappel-exemple?cle=SECRET_ADMIN   → l'envoi
 *
 * Ce que cet outil vérifie : la présentation du rappel et sa réception.
 * Ce qu'il ne vérifie PAS : la planification mensuelle. Pour celle-ci,
 * `/api/rappels-test?cle=…&simuler=2026-12-31T18:00:00+01:00` répond à
 * une autre question — à cette date, la tâche partirait-elle, et vers
 * qui — sans rien envoyer ni rien écrire. Recevoir cet exemple ne prouve
 * donc rien sur le déclenchement du 31 à 18 h.
 *
 * Trois garanties, dans l'ordre où elles comptent :
 *
 * 1. Le message est composé par `composerRappel()`, la fonction même
 *    qu'emploient les rappels réels, et parti par `envoyer()`, la
 *    fonction même qui les envoie. Si le modèle change, l'exemple change.
 * 2. Les données sont inventées ici. Aucun engagement, aucun adhérent,
 *    aucun montant réel n'est lu. Le jeton des liens est factice : ils
 *    ne mènent à rien, et le message le dit.
 * 3. Rien n'est écrit. Ni `rappels`, ni `versements`, ni `engagements`,
 *    ni `journal_notifications` : cet outil n'ouvre aucune écriture.
 *    Il ne touche pas davantage à `parametres_rappels` — il n'active
 *    aucun rappel collectif.
 *
 * Le destinataire n'est jamais choisi par la requête : il est pris dans
 * DESTINATAIRES_TEST, côté serveur. Liste vide, rien ne part.
 */
export const config = { path: '/api/rappel-exemple' };

/** L'adhérent d'exemple. Inventé, et manifestement inventé. */
const FICTIF = {
  engagement_id: '00000000-0000-0000-0000-000000000000',
  reference: 'ZAWIYA-EXEMPLE-000000',
  prenom: 'ESSAI',
  nom: 'Ne pas traiter',
  montant_mensuel_declare: 25,
  // Jeton factice : les liens du message existent, mais ne mènent nulle
  // part — /api/participant ne connaît pas cette référence.
  jeton_prive: 'jeton-d-exemple-sans-valeur',
};

const MENTION =
  "Ceci est un exemple de rappel mensuel, envoyé depuis l'outil d'administration. "
  + "Les informations qu'il contient sont inventées : aucun adhérent n'est concerné, "
  + "aucun engagement n'a été créé ou modifié, et les liens de ce message ne mènent à rien.";

export default async (req) => {
  const url = new URL(req.url);
  if (!process.env.SECRET_ADMIN || url.searchParams.get('cle') !== process.env.SECRET_ADMIN) {
    return new Response('Clé invalide.', { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }

  const autorisees = destinatairesTest();

  if (req.method !== 'POST') {
    return new Response(page(autorisees), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  /* ----------------------------------------------------------------- */

  if (!autorisees.length) {
    return json({
      ok: false,
      motif: "Aucune adresse de test n'est configurée sur le serveur (DESTINATAIRES_TEST). "
           + "Rien n'a été envoyé.",
    }, 409);
  }
  if (!mailConfigure()) {
    return json({ ok: false, motif: "Le service d'e-mail n'est pas configuré. Rien n'a été envoyé." }, 503);
  }

  const d = await corpsJSON(req);
  const demandee = nettoyer(d && d.destinataire, 160).toLowerCase();

  // Le destinataire est choisi DANS la liste du serveur. Une adresse
  // absente de la liste n'est pas « ajoutée » : elle est refusée.
  const destinataire = demandee
    ? autorisees.find((a) => a.toLowerCase() === demandee)
    : autorisees[0];
  if (!destinataire) {
    return json({
      ok: false,
      motif: "Cette adresse ne figure pas parmi les adresses de test du serveur. Rien n'a été envoyé.",
    }, 400);
  }

  // Les instructions de règlement et le contact viennent des paramètres :
  // ce sont des textes de l'association, non des données personnelles, et
  // sans eux l'exemple ne ressemblerait pas au vrai message.
  let parametres = null;
  if (baseConfiguree()) {
    try {
      parametres = (await lire('parametres_rappels', 'select=instructions_reglement,contact_difficulte&id=eq.1'))[0] || null;
    } catch { /* on continuera avec des textes de remplacement, en le disant */ }
  }
  const textesReels = Boolean(parametres);
  const p = {
    instructions_reglement: parametres ? parametres.instructions_reglement
      : "(Les instructions de règlement n'ont pas pu être lues : ce bloc serait celui de vos paramètres.)",
    contact_difficulte: parametres ? parametres.contact_difficulte : 'contact@exemple.test',
  };

  const maintenant = new Date();
  const local = new Intl.DateTimeFormat('fr-CA', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit',
  }).formatToParts(maintenant).reduce((a, x) => (a[x.type] = x.value, a), {});
  const mois = `${local.year}-${local.month}-01`;
  const nomMois = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${mois}T12:00:00Z`));

  // Le modèle réel, et l'envoi réel. Rien n'est réécrit ici.
  const message = composerRappel(FICTIF, mois, nomMois, p, { estTest: true, mention: MENTION });
  const resultat = await envoyer({ destinataire, ...message });

  return json({
    ok: resultat.envoye,
    destinataire,
    sujet: message.sujet,
    reference_fournisseur: resultat.id || null,
    motif: resultat.envoye ? null : String(resultat.motif).slice(0, 300),
    textes_de_reglement_lus: textesReels,
    rien_ecrit: true,
    avertissement: resultat.envoye
      ? "Accepté par le fournisseur. « Accepté » n'est pas « remis » : la remise se lit dans /api/diagnostic-envois."
      : null,
  }, resultat.envoye ? 200 : 502);
};

function page(autorisees) {
  const options = autorisees.map((a, i) =>
    `<option value="${echapper(a)}"${i === 0 ? ' selected' : ''}>${echapper(a)}</option>`).join('');

  return `<!DOCTYPE html><html lang="fr"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Exemple de rappel — Zawiya ACS</title>
<style>
  body{margin:0;padding:24px;background:#EFE8DC;color:#14301F;
    font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55}
  main{max-width:660px;margin:0 auto;background:#FBF8F2;
    border:1px solid rgba(20,48,31,.16);border-radius:3px;padding:24px 26px}
  h1{font-family:Georgia,serif;font-weight:400;font-size:23px;margin:0 0 6px}
  p.chapeau{color:#6b7d71;margin:0 0 18px}
  ul{padding-left:1.1rem} li{margin:.25rem 0}
  label{display:block;margin:18px 0 .3rem;font-weight:600}
  select{padding:.55rem .6rem;min-height:44px;font:inherit;width:min(100%,380px);
    border:1px solid rgba(20,48,31,.3);border-radius:3px;background:#fff}
  button{margin-top:16px;background:#1E7A43;color:#FBF8F2;border:0;border-radius:3px;
    padding:.7rem 1.2rem;font:inherit;min-height:46px;cursor:pointer}
  button[disabled]{opacity:.5;cursor:default}
  .retour{display:block;margin-top:14px} .retour.ok{color:#1E7A43} .retour.ko{color:#B4342A}
  .encadre{border-left:3px solid #B4641E;background:rgba(180,100,30,.08);
    padding:12px 14px;margin:18px 0}
  .vide{border:2px dashed #B4342A;background:rgba(180,52,42,.06);padding:12px 14px}
  code{background:rgba(20,48,31,.08);padding:.08em .35em;border-radius:2px}
</style></head><body><main>
<h1>M'envoyer un exemple de rappel</h1>
<p class="chapeau">Pour voir à quoi ressemble le rappel mensuel, et vérifier
qu'il arrive — sans toucher à un seul adhérent.</p>

<ul>
  <li>Le message est composé et envoyé par les <strong>mêmes fonctions</strong> que les rappels réels.</li>
  <li>Les informations sont <strong>inventées</strong> : aucun engagement n'est lu.</li>
  <li><strong>Rien n'est écrit</strong> : ni rappel, ni versement, ni historique.</li>
  <li>Les rappels collectifs <strong>ne sont pas activés</strong> par ce bouton.</li>
</ul>

<div class="encadre">
  <strong>Ce que cet outil ne prouve pas.</strong> Il vérifie la présentation
  et la réception. Il ne dit rien du <strong>déclenchement mensuel</strong>.
  Pour celui-ci, utilisez la simulation, qui n'envoie rien :<br>
  <code>/api/rappels-test?cle=…&amp;simuler=2026-12-31T18:00:00+01:00</code>
</div>

${autorisees.length ? `
<form id="formulaire">
  <label for="destinataire">Envoyer à</label>
  <select id="destinataire">${options}</select>
  <br><button type="submit">M'envoyer un exemple de rappel</button>
  <span class="retour" role="status" id="retour"></span>
</form>` : `
<p class="vide"><strong>Aucune adresse de test n'est configurée.</strong>
Renseignez <code>DESTINATAIRES_TEST</code> dans les variables du site.
Tant qu'elle est vide, aucun message ne peut partir — c'est voulu.</p>`}

<p class="chapeau" style="margin-top:24px">« Accepté par le fournisseur » n'est
pas « remis au destinataire ». La remise, adresse par adresse, se lit dans
<code>/api/diagnostic-envois</code>.</p>
</main>
<script>
var f = document.getElementById('formulaire');
if (f) f.addEventListener('submit', async function(e){
  e.preventDefault();
  var bouton = f.querySelector('button'), retour = document.getElementById('retour');
  bouton.disabled = true; retour.className = 'retour'; retour.textContent = 'Envoi…';
  try {
    var r = await fetch(location.pathname + location.search, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ destinataire: document.getElementById('destinataire').value })
    });
    var c = await r.json();
    retour.className = 'retour ' + (c.ok ? 'ok' : 'ko');
    retour.textContent = c.ok
      ? 'Parti vers ' + c.destinataire + ' — objet « ' + c.sujet + ' ». ' + c.avertissement
      : (c.motif || 'Échec.');
  } catch (err) {
    retour.className = 'retour ko';
    retour.textContent = 'Connexion impossible. Rien n’a été envoyé.';
  }
  bouton.disabled = false;
});
</script></body></html>`;
}

function json(corps, statut = 200) {
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
