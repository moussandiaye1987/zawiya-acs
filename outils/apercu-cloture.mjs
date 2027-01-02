/**
 * Capture de la page avec la collecte fermée, pour la regarder.
 * Sert le site avec une réponse /api/donnees-publiques figée.
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const chemin = process.env.PLAYWRIGHT || 'playwright';
const { chromium } = await import(chemin).then((m) => m.default || m);

const RACINE = new URL('../public/', import.meta.url).pathname;
const DONNEES = {
  statut_donnees: 'disponible', objectif_euros: 2000000, horizon_mois: 24,
  collecte_demarree: false, engagements_enregistres: 3, mensuel_declare_total: 55,
  previsionnel_horizon_24: 1320, previsionnel_toutes_durees: 1320,
  par_forfait: {}, par_zone: {}, par_departement: {}, par_duree: {}, dahiras: [],
};

const TYPES = { '.html':'text/html; charset=utf-8', '.css':'text/css', '.js':'text/javascript',
  '.json':'application/json', '.webmanifest':'application/manifest+json',
  '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml', '.woff2':'font/woff2' };

const serveur = http.createServer(async (req, rep) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/api/donnees-publiques')) {
    rep.writeHead(200, { 'Content-Type': 'application/json' });
    return rep.end(JSON.stringify(DONNEES));
  }
  if (u.pathname.startsWith('/api/')) { rep.writeHead(204); return rep.end(); }
  const f = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  try {
    const buf = await readFile(path.join(RACINE, f));
    rep.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
    rep.end(buf);
  } catch { rep.writeHead(404); rep.end('non trouvé'); }
});
await new Promise((r) => serveur.listen(0, r));
const ADRESSE = `http://127.0.0.1:${serveur.address().port}`;

const nav = await chromium.launch();
for (const [nom, largeur, hauteur] of [['mobile', 390, 844], ['bureau', 1280, 900]]) {
  const p = await nav.newPage({ viewport: { width: largeur, height: hauteur } });
  await p.goto(`${ADRESSE}/`, { waitUntil: 'networkidle' });
  await p.screenshot({ path: `/tmp/cloture-${nom}-haut.png` });
  await p.locator('#adherer').scrollIntoViewIfNeeded();
  await p.waitForTimeout(300);
  await p.screenshot({ path: `/tmp/cloture-${nom}-adherer.png` });
  // Contraste réel du bandeau : on lit ce que le navigateur calcule.
  const style = await p.locator('#bandeauDemo').evaluate((el) => {
    const s = getComputedStyle(el);
    return { couleur: s.color, fond: s.backgroundColor, visible: s.display };
  });
  console.log(nom, JSON.stringify(style));
  await p.close();
}
await nav.close();
await new Promise((r) => serveur.close(r));
console.log('captures écrites dans /tmp');
