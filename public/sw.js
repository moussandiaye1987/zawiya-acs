/* =====================================================================
   Service worker — Zawiya Cheikh Ibrahim Niasse
   =====================================================================
   Un service worker se place entre le site et le réseau. Mal réglé, il
   sert de vieux chiffres pour des chiffres actuels, ou garde dans le
   téléphone des informations qui n'ont rien à y faire. Les deux règles
   qui gouvernent ce fichier :

   1. RIEN de ce qui vient du serveur applicatif n'est conservé. Pas de
      compteurs, pas de réponses de formulaire, pas de liens à jeton,
      pas d'export, pas de page d'administration. La liste est courte
      parce qu'elle tient en une phrase : tout /api/ passe au réseau et
      n'est jamais mis en mémoire, dans un sens comme dans l'autre.

   2. Ce qui est conservé ne change jamais : la page, ses polices, ses
      images, le relevé d'identité bancaire. Des fichiers publics, déjà
      consultés, que l'on peut relire hors connexion sans rien afficher
      de faux.

   La mise à jour ne s'impose jamais : le nouveau service worker attend
   que la page le lui demande. Personne ne perd une saisie en cours
   parce qu'une version est sortie.
   ===================================================================== */

// Changer ce numéro suffit à renouveler tout le cache : les anciens
// sont effacés à l'activation.
const VERSION = 'zawiya-v1';
const COQUILLE = `${VERSION}-coquille`;
const RESSOURCES = `${VERSION}-ressources`;

// Le strict nécessaire pour que le site s'ouvre hors connexion, et rien
// de plus. Tout ce qui s'y ajouterait serait téléchargé pendant que le
// visiteur lit la page — pour un service qui ne lui rendra rien avant
// sa prochaine visite. Le reste (photos, logos, page de
// confidentialité) entre au cache à la première consultation, par le
// chemin « ressources » plus bas, quand il est de toute façon chargé.
const A_PRECHARGER = [
  '/',
  '/hors-connexion.html',
  '/fonts/Marcellus-Regular.woff2',
  '/fonts/AlegreyaSans-Regular.woff2',
  '/fonts/AlegreyaSans-Bold.woff2',
];

/**
 * Ce qui ne doit jamais entrer dans un cache.
 *
 * Le test porte sur l'adresse complète, requête comprise : un lien de
 * participant porte son jeton dans la requête, un export son format.
 */
function aNePasConserver(url) {
  if (url.pathname.startsWith('/api/')) return true;      // tout le serveur
  if (url.searchParams.has('t')) return true;             // jeton de participant
  if (url.searchParams.has('cle')) return true;           // clé d'administration
  if (url.searchParams.get('format') === 'csv') return true;
  if (/\.csv$/i.test(url.pathname)) return true;
  return false;
}

/** Les fichiers qui ne changent pas d'une version à l'autre. */
function estUneRessource(url) {
  return /^\/(img|fonts)\//.test(url.pathname)
      || /\.(png|jpg|jpeg|webp|svg|woff2|pdf|mp4)$/i.test(url.pathname);
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(COQUILLE);
    // addAll échoue en bloc si un seul fichier manque ; on préfère
    // installer ce qui existe et continuer plutôt que de ne rien
    // installer du tout.
    //
    // Pas de { cache: 'reload' } : ces fichiers viennent d'être chargés
    // par la page et sont dans le cache du navigateur. Les redemander
    // au serveur ferait retélécharger deux cents kilo-octets pendant
    // que le visiteur lit — mesuré, cela coûtait plusieurs centaines de
    // millisecondes de blocage. La version du cache change de nom à
    // chaque version du fichier, ce qui suffit à le renouveler.
    await Promise.all(A_PRECHARGER.map((u) => c.add(u).catch(() => {})));
    // Pas de skipWaiting ici : le nouveau service worker attend que la
    // page le lui demande, pour ne pas remplacer le site sous les
    // doigts de quelqu'un en train de remplir un formulaire.
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const noms = await caches.keys();
    await Promise.all(noms
      .filter((n) => !n.startsWith(VERSION))
      .map((n) => caches.delete(n)));
    // Pas de clients.claim(). Il ferait prendre la main au service
    // worker sur la page déjà ouverte, au milieu de son chargement :
    // toutes les requêtes restantes — images comprises — passeraient
    // alors par lui. Mesuré sur un téléphone, cela coûtait environ
    // 250 ms de blocage du fil principal à la première visite, pour un
    // bénéfice nul puisque le cache est encore vide. Le service worker
    // prend donc la main à la navigation suivante, comme il est d'usage.
  })());
});

// La page demande le remplacement quand l'utilisateur l'a accepté.
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'appliquer-la-mise-a-jour') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;                 // on ne touche à aucun envoi

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;  // rien d'extérieur
  if (aNePasConserver(url)) return;                 // le réseau, et rien d'autre

  /* --- les pages : le réseau d'abord ------------------------------
     Une page servie depuis le cache afficherait les compteurs de la
     dernière visite. On va donc au réseau, et le cache ne sert que
     lorsqu'il n'y a pas de réseau du tout — auquel cas la page
     affichera elle-même son état « chiffres indisponibles ».
     ---------------------------------------------------------------- */
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const reponse = await fetch(req);
        const c = await caches.open(COQUILLE);
        c.put(req, reponse.clone());
        return reponse;
      } catch {
        return (await caches.match(req))
            || (await caches.match('/'))
            || (await caches.match('/hors-connexion.html'))
            || new Response('Hors connexion.', {
                 status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    })());
    return;
  }

  /* --- images, polices, documents : le cache d'abord --------------- */
  if (estUneRessource(url)) {
    e.respondWith((async () => {
      const connu = await caches.match(req);
      if (connu) return connu;
      try {
        const reponse = await fetch(req);
        if (reponse.ok && reponse.type === 'basic') {
          const c = await caches.open(RESSOURCES);
          c.put(req, reponse.clone());
        }
        return reponse;
      } catch {
        return new Response('', { status: 504 });
      }
    })());
  }
});
