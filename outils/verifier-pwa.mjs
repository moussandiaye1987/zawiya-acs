/**
 * Banc d'essai de l'application installable.
 *
 * Ce qu'il vérifie, et qu'aucune lecture de code ne prouverait : que le
 * service worker prend bien la main, que le site s'ouvre sans réseau,
 * et surtout que son cache ne contient RIEN du serveur applicatif —
 * ni compteur, ni lien à jeton, ni export, ni page d'administration.
 *
 *   node outils/verifier-pwa.mjs
 *
 * Il démarre son propre serveur et simule les API : rien ne sort de la
 * machine. Playwright est nécessaire ; à défaut, il le dit et s'arrête
 * sans faire croire que le contrôle a eu lieu.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = 8801;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.mp4': 'video/mp4', '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
};

const PUBLIQUES = {
  statut_donnees: 'disponible', objectif_euros: 2000000, horizon_mois: 24,
  collecte_demarree: false, engagements_enregistres: 3, mensuel_declare_total: 55,
  previsionnel_horizon_24: 1320, previsionnel_toutes_durees: 1320,
  dernier_enregistrement: null, genere_le: new Date().toISOString(),
  par_forfait: {}, par_zone: {}, par_departement: {}, par_duree: {},
  versements_recus_euros: null, dahiras: [], adhesions_association: null,
};

let coupeReseau = false;
const serveur = http.createServer((req, res) => {
  if (coupeReseau) { req.socket.destroy(); return; }
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname.startsWith('/api/')) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(
      u.pathname === '/api/donnees-publiques' ? PUBLIQUES : { ok: true, secret: 'NE-DOIT-PAS-ETRE-EN-CACHE' }));
  }
  const p = path.join(RACINE, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
  if (!p.startsWith(RACINE)) { res.writeHead(403).end(); return; }
  fs.readFile(p, (e, d) => {
    if (e) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' }).end(d);
  });
});

let chromium;
for (const source of ['playwright', process.env.PLAYWRIGHT].filter(Boolean)) {
  try {
    const pw = await import(source);
    chromium = pw.default ? pw.default.chromium : pw.chromium;
    if (chromium) break;
  } catch { /* source suivante */ }
}
if (!chromium) {
  console.log('Playwright est absent : ce banc ne peut pas être exécuté ici.');
  console.log('Aucun contrôle n’a été effectué — ne le comptez pas comme réussi.');
  process.exit(0);
}

await new Promise((r) => serveur.listen(PORT, r));
const ADRESSE = `http://127.0.0.1:${PORT}`;

let total = 0, reussis = 0;
const v = (nom, cond, detail = '') => {
  total++;
  if (cond) { reussis++; console.log('  ok     ' + nom + (detail ? ' — ' + detail : '')); }
  else console.log('  ÉCHEC  ' + nom + (detail ? ' — ' + detail : ''));
};

const navigateur = await chromium.launch();
const contexte = await navigateur.newContext({ viewport: { width: 390, height: 844 } });
const p = await contexte.newPage();

console.log('\nLE MANIFESTE');
await p.goto(`${ADRESSE}/`, { waitUntil: 'networkidle' });
const lienManifeste = await p.locator('link[rel="manifest"]').getAttribute('href');
v('la page déclare un manifeste', lienManifeste === '/manifest.webmanifest', lienManifeste);

const man = await (await contexte.request.get(`${ADRESSE}/manifest.webmanifest`)).json();
v('il porte un nom et un nom court', Boolean(man.name && man.short_name), man.short_name);
v('il déclare la langue', man.lang === 'fr-FR');
v('il s’affiche de façon autonome', man.display === 'standalone');
v('il a une adresse de démarrage et une portée', man.start_url === '/' && man.scope === '/');
v('il déclare ses couleurs', Boolean(man.background_color && man.theme_color));
v('il fournit une icône de 192 px', man.icons.some((i) => i.sizes === '192x192'));
v('il fournit une icône de 512 px', man.icons.some((i) => i.sizes === '512x512'));
v('il fournit une icône maskable',
  man.icons.some((i) => (i.purpose || '').includes('maskable')));
for (const i of man.icons) {
  const r = await contexte.request.get(`${ADRESSE}/${i.src}`);
  v(`l’icône ${i.src.split('/').pop()} existe`, r.ok());
}

console.log('\nLE SERVICE WORKER');
// Il ne prend volontairement pas la main sur la page qui l'installe :
// cela coûterait du temps de chargement pour un cache encore vide. On
// vérifie donc d'abord qu'il s'enregistre, puis qu'il contrôle bien la
// navigation suivante.
await p.waitForFunction(
  async () => (await navigator.serviceWorker.getRegistrations()).length > 0,
  null, { timeout: 20000 }).catch(() => {});
v('le service worker s’enregistre',
  await p.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length > 0));
v('il ne prend pas la main sur la page qui l’installe',
  await p.evaluate(() => navigator.serviceWorker.controller === null));

await p.goto(`${ADRESSE}/`, { waitUntil: 'networkidle' });
await p.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 })
  .catch(() => {});
v('il contrôle la navigation suivante',
  await p.evaluate(() => Boolean(navigator.serviceWorker.controller)));

// On laisse la page charger ses images et appeler ses API.
await p.waitForTimeout(1500);

console.log('\nCE QUE LE CACHE CONTIENT');
const entrees = await p.evaluate(async () => {
  const noms = await caches.keys();
  const out = [];
  for (const n of noms) {
    const c = await caches.open(n);
    for (const r of await c.keys()) out.push(r.url);
  }
  return out;
});
v('le cache n’est pas vide', entrees.length > 0, entrees.length + ' entrées');
v('AUCUNE réponse du serveur applicatif n’est en cache',
  !entrees.some((u) => new URL(u).pathname.startsWith('/api/')),
  entrees.filter((u) => new URL(u).pathname.startsWith('/api/')).join(', ') || 'aucune');
v('aucun lien à jeton', !entrees.some((u) => /[?&]t=/.test(u)));
v('aucune clé d’administration', !entrees.some((u) => /[?&]cle=/.test(u)));
v('aucun export CSV', !entrees.some((u) => /csv/i.test(u)));
v('la page d’accueil est gardée', entrees.some((u) => new URL(u).pathname === '/'));
v('la page hors connexion est gardée',
  entrees.some((u) => new URL(u).pathname === '/hors-connexion.html'));
v('les polices sont gardées', entrees.some((u) => /\.woff2$/.test(u)));

// Le corps mis en cache ne doit contenir aucune donnée du serveur.
const fuite = await p.evaluate(async () => {
  const noms = await caches.keys();
  for (const n of noms) {
    const c = await caches.open(n);
    for (const r of await c.keys()) {
      const rep = await c.match(r);
      const t = rep.headers.get('content-type') || '';
      if (!/text|json|html/.test(t)) continue;
      if ((await rep.text()).includes('NE-DOIT-PAS-ETRE-EN-CACHE')) return r.url;
    }
  }
  return null;
});
v('aucune réponse privée ne s’est glissée dans un corps mis en cache', fuite === null, fuite || '');

console.log('\nHORS CONNEXION');
coupeReseau = true;
await contexte.setOffline(true);
const r = await p.goto(`${ADRESSE}/`, { waitUntil: 'domcontentloaded' }).catch(() => null);
v('le site s’ouvre encore sans réseau', Boolean(r));
v('le titre du projet est là',
  (await p.title()).includes('Zawiya'), await p.title());
const texte = await p.locator('body').innerText();
v('le contenu public reste lisible', texte.includes('2 000 000'));
v('les formulaires annoncent qu’une connexion est nécessaire',
  (await p.locator('.avis-reseau').count()) > 0,
  (await p.locator('.avis-reseau').count()) + ' avis');
v('l’avis dit que rien ne partira sans réseau',
  /besoin du réseau/.test(await p.locator('.avis-reseau').first().innerText()));

const horsCo = await contexte.request.get(`${ADRESSE}/hors-connexion.html`).catch(() => null);
coupeReseau = false;
await contexte.setOffline(false);

console.log('\nLA MISE À JOUR NE S’IMPOSE PAS');
await p.goto(`${ADRESSE}/`, { waitUntil: 'networkidle' });
v('la barre de mise à jour reste cachée tant qu’il n’y a rien de neuf',
  await p.locator('#barreMaj').isHidden());
v('elle propose un bouton, et non un rechargement automatique',
  (await p.locator('#appliquerMaj').count()) === 1
  && (await p.locator('#plusTardMaj').count()) === 1);
// skipWaiting ne doit apparaître QUE dans le gestionnaire de messages :
// appelé à l'installation, il remplacerait le site sans rien demander.
const sw = fs.readFileSync(path.join(RACINE, 'sw.js'), 'utf8');
const bloc = (nom) => {
  const i = sw.indexOf(`addEventListener('${nom}'`);
  if (i < 0) return '';
  const j = sw.indexOf("self.addEventListener(", i + 10);
  return sw.slice(i, j < 0 ? undefined : j);
};
// On cherche l'APPEL, et non le mot : le fichier explique en
// commentaire pourquoi il ne l'appelle pas à cet endroit.
const appelle = (nom) => /skipWaiting\s*\(/.test(bloc(nom));
v('le service worker ne se substitue pas de lui-même à l’installation', !appelle('install'));
v('il ne le fait pas davantage à l’activation', !appelle('activate'));
v('il attend que la page le lui demande',
  /skipWaiting\s*\(/.test(bloc('message'))
  && bloc('message').includes('appliquer-la-mise-a-jour'));

console.log('\nRÉFÉRENCEMENT');
const robots = await (await contexte.request.get(`${ADRESSE}/robots.txt`)).text();
v('robots.txt existe', robots.includes('User-agent'));
v('il autorise le parcours du site', /Allow:\s*\//.test(robots));
v('il écarte les fonctions du serveur', /Disallow:\s*\/api\//.test(robots));
v('il annonce le sitemap', /Sitemap:\s*https:/.test(robots));

const sitemap = await (await contexte.request.get(`${ADRESSE}/sitemap.xml`)).text();
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
v('le sitemap existe et ne recense que des pages réelles',
  urls.length === 2 && urls.some((u) => u.endsWith('/'))
  && urls.some((u) => u.endsWith('confidentialite.html')), urls.length + ' adresses');
// Le contrôle porte sur les adresses recensées, pas sur les
// commentaires du fichier, qui peuvent citer une ancre pour l'écarter.
v('aucune ancre n’y est présentée comme une page', !urls.some((u) => u.includes('#')));

const ld = JSON.parse(await p.locator('script[type="application/ld+json"]').innerText());
const types = ld['@graph'].map((x) => x['@type']);
v('les données structurées sont valides et typées', types.length === 4, types.join(', '));
v('les questions fréquentes y figurent',
  ld['@graph'].find((x) => x['@type'] === 'FAQPage').mainEntity.length === 7);
const asso = ld['@graph'].find((x) => x['@type'] === 'NGO');
v('l’adresse de contact est celle du site', asso.email === 'acs.kbf@gmail.com');
v('aucune reconnaissance ni distinction n’est revendiquée',
  !JSON.stringify(ld).match(/utilité publique|award|reconnaissance/i));

await navigateur.close();
await new Promise((r2) => serveur.close(r2));

console.log('\n' + '─'.repeat(60));
console.log(`${reussis} / ${total} contrôles réussis`);
process.exit(reussis === total ? 0 : 1);
