/**
 * Banc d'essai du mode test, dans un vrai navigateur.
 *
 * Les deux autres suites vérifient le serveur (verifier.mjs) et la
 * structure de la page (verifier-page.mjs, sous jsdom). Celle-ci
 * vérifie ce qu'on voit et ce qu'on peut faire : la barre est-elle
 * visible, le pied de page passe-t-il dessous, le mode survit-il à une
 * actualisation, le bouton « Quitter » éteint-il vraiment.
 *
 * Elle démarre son propre serveur statique et simule les API : rien ne
 * sort de la machine, aucune saisie n'est envoyée nulle part.
 *
 *   node outils/verifier-mode-test.mjs
 *
 * Elle a besoin de Playwright. S'il est absent, elle le dit et s'arrête
 * sans faire échouer le reste — mieux vaut un contrôle manquant et
 * annoncé qu'un contrôle qu'on croit avoir passé.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = 8799;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
};

// Données publiques minimales : la page doit pouvoir s'afficher.
const PUBLIQUES = {
  statut_donnees: 'disponible', objectif_euros: 2000000, horizon_mois: 24,
  collecte_demarree: false, engagements_enregistres: 0, mensuel_declare_total: 0,
  previsionnel_horizon_24: 0, previsionnel_toutes_durees: 0,
  dernier_enregistrement: null, genere_le: new Date().toISOString(),
  par_forfait: {}, par_zone: {}, par_departement: {}, par_duree: {},
  versements_recus_euros: null, dahiras: [], adhesions_association: null,
};

const envoisRecus = [];

const serveur = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname.startsWith('/api/')) {
    let corps = '';
    req.on('data', (d) => { corps += d; });
    return req.on('end', () => {
      if (req.method === 'POST') envoisRecus.push({ chemin: u.pathname, corps });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (u.pathname === '/api/donnees-publiques') return res.end(JSON.stringify(PUBLIQUES));
      res.end(JSON.stringify({ ok: true, reference: 'ESSAI-0000-000000' }));
    });
  }
  const p = path.join(RACINE, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
  if (!p.startsWith(RACINE)) { res.writeHead(403).end(); return; }
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404).end('404'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' }).end(d);
  });
});

// Playwright, s'il est installé. NODE_PATH ne sert à rien pour les
// modules ES : on essaie le nom simple, puis un chemin explicite donné
// par la variable PLAYWRIGHT, pour les machines où il vit ailleurs.
let chromium;
for (const source of ['playwright', process.env.PLAYWRIGHT].filter(Boolean)) {
  try {
    const pw = await import(source);
    chromium = pw.default ? pw.default.chromium : pw.chromium;
    if (chromium) break;
  } catch { /* on essaie la source suivante */ }
}
if (!chromium) {
  console.log('Playwright est absent : ce banc ne peut pas être exécuté ici.');
  console.log('Indiquez son chemin par la variable PLAYWRIGHT, ou installez-le.');
  console.log('Aucun contrôle n’a été effectué — ne le comptez pas comme réussi.');
  process.exit(0);
}

await new Promise((r) => serveur.listen(PORT, r));
const ADRESSE = `http://127.0.0.1:${PORT}`;

let total = 0, reussis = 0;
function verifier(nom, condition, detail = '') {
  total++;
  if (condition) { reussis++; console.log('  ok     ' + nom + (detail ? ' — ' + detail : '')); }
  else { console.log('  ÉCHEC  ' + nom + (detail ? ' — ' + detail : '')); }
}

const navigateur = await chromium.launch();

for (const largeur of [390, 1280]) {
  console.log(`\nMODE TEST — ${largeur} px`);
  const p = await navigateur.newPage({ viewport: { width: largeur, height: 844 } });
  await p.goto(`${ADRESSE}/?test=1`, { waitUntil: 'networkidle' });

  const barre = p.locator('#barreTest');
  verifier('la barre du mode test est visible', await barre.isVisible());
  const b = await barre.boundingBox();
  verifier('elle occupe toute la largeur', Math.abs(b.width - largeur) < 2);
  verifier('elle est collée au bas de la fenêtre', Math.abs((b.y + b.height) - 844) < 2);
  verifier('elle dit que les saisies ne comptent pas',
    /ne comptent pas dans le projet/.test(await barre.innerText()));

  const marge = await p.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom));
  verifier('le bas de page est dégagé sous la barre', marge >= b.height,
    Math.round(marge) + ' px pour une barre de ' + Math.round(b.height) + ' px');

  const aide = p.locator('.aide-flottant');
  if (await aide.count()) {
    const a = await aide.boundingBox();
    verifier('le bouton d’aide ne passe pas derrière la barre', a.y + a.height <= b.y + 1);
  }

  verifier('le bouton d’engagement annonce un test',
    (await p.locator('#btnEngagement').textContent()).includes('de test'));
  verifier('le bouton de dahira annonce un test',
    (await p.locator('#btnDahira').textContent()).includes('de test'));
  verifier('un bouton de préremplissage par formulaire',
    (await p.locator('.btn-exemple').count()) === 4);

  /* --- préremplissage : tout sauf l'adresse ------------------------- */
  await p.locator('#formEngagement .btn-exemple').click();
  verifier('le préremplissage insère des valeurs manifestement fictives',
    (await p.locator('#prenom').inputValue()) === 'ESSAI'
    && (await p.locator('#codePostal').inputValue()) === '78300');
  verifier('l’adresse e-mail reste à saisir',
    (await p.locator('#email').inputValue()) === '');

  await p.evaluate(() => {
    const f = document.getElementById('formDahira');
    for (let n = f; n && n !== document.body; n = n.parentElement) {
      if (n.tagName === 'DETAILS') n.open = true;
    }
  });
  await p.locator('#formDahira .btn-exemple').click();
  verifier('la dahira d’essai est nommée sans ambiguïté',
    (await p.locator('#dNom').inputValue()).startsWith('DAHIRA D’ESSAI'));
  verifier('l’adresse du responsable reste à saisir',
    (await p.locator('#dRespMail').inputValue()) === '');

  /* --- la saisie part bien marquée comme un essai -------------------- */
  envoisRecus.length = 0;
  // Le consentement de publication n'est jamais prérempli : c'est un
  // acte volontaire. On le coche ici comme le ferait la personne.
  await p.evaluate(() => {
    document.getElementById('dRespMail').value = 'essai@exemple.test';
    const accord = document.getElementById('dConsentement');
    if (accord && !accord.checked) accord.click();
    document.getElementById('formDahira').requestSubmit();
  });
  await p.waitForTimeout(400);
  const envoi = envoisRecus.find((e) => e.chemin === '/api/dahira');
  verifier('le référencement envoie bien quelque chose', Boolean(envoi));
  if (envoi) {
    verifier('et il est marqué comme un essai', JSON.parse(envoi.corps).est_test === true);
  }

  /* --- persistance et sortie ---------------------------------------- */
  await p.goto(`${ADRESSE}/#adherer`, { waitUntil: 'networkidle' });
  verifier('le mode survit à la perte du paramètre dans l’adresse',
    await p.locator('#barreTest').isVisible());
  verifier('l’adresse est réécrite avec ?test=1',
    (await p.evaluate(() => location.search)) === '?test=1');

  await p.locator('#quitterTest').click();
  await p.waitForLoadState('networkidle');
  verifier('« Quitter » éteint le mode', !(await p.locator('#barreTest').isVisible()));
  verifier('et retire le paramètre de l’adresse',
    !(await p.evaluate(() => location.search)).includes('test=1'));
  verifier('les intitulés redeviennent normaux',
    !(await p.locator('#btnEngagement').textContent()).includes('de test'));
  verifier('aucun bouton de préremplissage ne subsiste',
    (await p.locator('.btn-exemple').count()) === 0);

  /* --- la page normale n'a jamais rien vu de tout cela --------------- */
  envoisRecus.length = 0;
  await p.goto(`${ADRESSE}/`, { waitUntil: 'networkidle' });
  verifier('page normale : aucune barre', !(await p.locator('#barreTest').isVisible()));
  verifier('page normale : aucun bandeau d’essai',
    !(await p.locator('#bandeauTest').isVisible()));
  verifier('page normale : aucun bouton de préremplissage',
    (await p.locator('.btn-exemple').count()) === 0);

  /* --- COLLECTE FERMÉE : le formulaire est inerte, pas seulement pâle
     Le banc répond collecte_demarree: false. On ne se contente pas de
     lire un attribut : on clique, et on vérifie qu'il ne se passe
     rien — ni envoi, ni validation, ni message. --------------------- */
  verifier('le bandeau de préparation est visible',
    await p.locator('#bandeauDemo').isVisible());
  verifier('le rappel est visible au-dessus du formulaire',
    await p.locator('#avisDemo').isVisible());
  verifier('le formulaire reste lisible : il n’est pas masqué',
    await p.locator('#formEngagement').isVisible());
  verifier('le bouton « Enregistrer mon engagement » est inerte',
    await p.locator('#btnEngagement').isDisabled());
  verifier('les champs aussi sont inertes',
    (await p.locator('#prenom').isDisabled()) && (await p.locator('#nom').isDisabled()));

  envoisRecus.length = 0;
  await p.locator('#btnEngagement').click({ force: true, timeout: 2000 }).catch(() => {});
  await p.waitForTimeout(400);
  verifier('un clic forcé n’envoie rien au serveur', envoisRecus.length === 0);
  verifier('et n’affiche aucune confirmation',
    !(await p.locator('#confirmationEngagement').isVisible()));

  /* --- « Être prévenu » mène au contact, objet déjà choisi ---------- */
  await p.locator('#avisDemo [data-prevenir]').click();
  await p.waitForTimeout(300);
  verifier('« Être prévenu » choisit l’objet dans le formulaire de contact',
    /prévenu/i.test(await p.locator('#cObjet').inputValue()));
  verifier('et le formulaire de contact, lui, reste utilisable',
    !(await p.locator('#btnContact').isDisabled()));

  await p.close();
}

await navigateur.close();
await new Promise((r) => serveur.close(r));

console.log('\n' + '─'.repeat(60));
console.log(`${reussis} / ${total} contrôles réussis`);
process.exit(reussis === total ? 0 : 1);
