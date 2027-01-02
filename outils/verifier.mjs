/**
 * Banc d'essai des fonctions serveur.
 *
 * Rien ne sort de la machine : la base et le fournisseur d'e-mails sont
 * simulés. On vérifie le comportement, pas la connectivité.
 *
 *   node outils/verifier.mjs
 */

process.env.SUPABASE_URL = 'https://faux.supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-de-test';
process.env.BREVO_API_KEY = 'cle-brevo-de-test';
process.env.MAIL_EXPEDITEUR = 'test@exemple.test';
process.env.EMAIL_ASSOCIATION = 'bureau@exemple.test, second@exemple.test';
process.env.SEL_EMPREINTE = 'sel-de-test';
process.env.SECRET_LIENS = 'secret-de-test';
process.env.SECRET_ADMIN = 'admin-de-test';
process.env.URL = 'https://site.test';

/* ------------------------------------------------------------------ */
/* Base de données simulée                                             */
/* ------------------------------------------------------------------ */
const BASE = { engagements: [], dahiras: [], journal_notifications: [], versements: [], rappels: [], messages_contact: [],
  demandes_partenariat: [], suivi_association: [],
  adhesions_helloasso: [], synchronisation_helloasso: [], criteres_rup: [] };
const HA = { articles: [], appels: [], jetons: 0, panne: 0, authRefusee: false, jetonCourt: false };
const APPELS = {
  brevoConsultations: [], mails: [], echecMail: false, echecPour: null, soumissionsRecentes: 0, rpc: [], geocodages: [], geocodageEnPanne: false };

const CRITERES_RUP = [
  ['adherents','Nombre d\'adhérents'], ['interet','Intérêt général'],
  ['rayonnement','Rayonnement'], ['vie','Vie associative'],
  ['gouvernance','Gouvernance'], ['anciennete','Ancienneté'], ['finances','Finances'],
].map(([code, libelle], i) => ({ code, libelle, ordre: i + 1, etat: 'À vérifier',
  commentaire: null, maj_le: '2026-10-27T10:00:00Z' }));

function reinitialiser(){
  Object.keys(BASE).forEach(k => { BASE[k].length = 0; });
  BASE.criteres_rup.push(...CRITERES_RUP.map(c => ({ ...c })));
  BASE.synchronisation_helloasso.push({ id: 1, statut: 'jamais' });
  // Campagne ouverte par défaut : la plupart des séries vérifient le
  // fonctionnement normal. La fermeture a sa propre série, plus bas.
  BASE.suivi_association.push({ id: 1, objectif_euros: 2000000, horizon_mois: 24,
    versements_recus_euros: null, collecte_demarree: true });
  APPELS.mails.length = 0; APPELS.rpc.length = 0; APPELS.echecMail = false; APPELS.echecPour = null;
  APPELS.geocodages.length = 0; APPELS.geocodageEnPanne = false; APPELS.soumissionsRecentes = 0;
  APPELS.lectureDahirasEnPanne = false; APPELS.lecturesDahiras = 0;
  APPELS.lecturesDahirasEssais = 0; APPELS.annuaireVide = false;
  APPELS.lectureEnPanne = false;
  APPELS.lecturesExportReel = 0;
  APPELS.brevoConsultations.length = 0; APPELS.bloquees = []; APPELS.evenements = {};
}

function repJSON(corps, status = 200){
  return new Response(JSON.stringify(corps), { status, headers:{ 'Content-Type':'application/json' } });
}

globalThis.fetch = async (url, options = {}) => {
  const u = new URL(String(url));
  const methode = (options.method || 'GET').toUpperCase();

  // --- API Adresse de data.gouv.fr ---
  if(u.hostname === 'api-adresse.data.gouv.fr'){
    APPELS.geocodages.push(u.searchParams.get('q'));
    if(APPELS.geocodageEnPanne) throw new Error('réseau coupé');
    return repJSON({ features: [{ geometry:{ coordinates:[2.441, 48.861] },
                                  properties:{ score: 0.92 } }] });
  }

  // --- API HelloAsso simulée ---
  if(u.hostname === 'api.helloasso.com' || u.hostname === 'api.helloasso-sandbox.com'){
    if(u.pathname === '/oauth2/token'){
      HA.jetons += 1;
      if(HA.authRefusee) return new Response('{"error":"invalid_client"}', { status: 401 });
      return repJSON({ access_token:'faux-jeton-' + HA.jetons, token_type:'bearer',
                       expires_in: HA.jetonCourt ? 1 : 1799, refresh_token:'faux-refresh' });
    }
    if(/\/v5\/organizations\/[^/]+\/items$/.test(u.pathname)){
      HA.appels.push({ ...Object.fromEntries(u.searchParams),
                       itemStates: u.searchParams.getAll('itemStates') });
      if(HA.panne) return new Response('{"message":"oops"}', { status: HA.panne });
      const taille = Number(u.searchParams.get('pageSize')) || 20;
      const depuis = Number(u.searchParams.get('continuationToken') || 0);
      const page = HA.articles.slice(depuis, depuis + taille);
      return repJSON({ data: page,
        pagination:{ pageSize: taille, pageIndex: Math.floor(depuis/taille)+1,
                     totalCount:-1, totalPages:-1,
                     // Le jeton reste fourni même après la dernière page :
                     // c'est la page vide qui doit arrêter la boucle.
                     continuationToken: String(depuis + taille) } });
    }
    return new Response('{"message":"route inconnue"}', { status: 404 });
  }

  // --- fournisseur d'e-mails ---
  if(u.hostname === 'api.brevo.com'){
    // Consultation du sort des messages (diagnostic), avant l'envoi.
    if(u.pathname.startsWith('/v3/smtp/blockedContacts/')){
      const adresse = decodeURIComponent(u.pathname.split('/').pop());
      APPELS.brevoConsultations.push(adresse);
      if((APPELS.bloquees || []).includes(adresse)) {
        return repJSON({ email: adresse, blockedAt: '2026-10-01T10:00:00Z',
                         reason: { message: 'plainte pour courrier indésirable' } }, 200);
      }
      return new Response('{"message":"Contact not found"}', { status: 404 });
    }
    if(u.pathname.startsWith('/v3/smtp/statistics/events')){
      const adresse = u.searchParams.get('email');
      return repJSON({ events: (APPELS.evenements || {})[adresse] || [] }, 200);
    }

    if(APPELS.echecMail) return new Response('service indisponible', { status: 500 });
    const charge = JSON.parse(options.body);
    // Panne visant une adresse précise : sert à vérifier qu'un
    // destinataire en échec n'empêche pas les autres de recevoir.
    if(APPELS.echecPour && charge.to.some(d => d.email === APPELS.echecPour)){
      return new Response('{"message":"unrecognised email address"}', { status: 400 });
    }
    APPELS.mails.push(charge);
    return repJSON({ messageId: `faux-${APPELS.mails.length}` }, 201);
  }

  // --- PostgREST simulé ---
  if(u.hostname === 'faux.supabase.test'){
    const segments = u.pathname.replace('/rest/v1/', '').split('?')[0];

    if(segments.startsWith('rpc/')){
      const nom = segments.slice(4);
      APPELS.rpc.push(nom);
      if(nom === 'compte_soumissions_recentes') return repJSON(APPELS.soumissionsRecentes || 0);
      if(nom === 'engagements_a_rappeler'){
        // on reproduit le filtre de la fonction SQL : un seul rappel par
        // personne et par mois, tous canaux confondus
        const { p_mois, p_canal } = JSON.parse(options.body || '{}');
        const deja = new Set(BASE.rappels
          .filter(r => r.mois === p_mois && ['envoye','ignore'].includes(r.statut))
          .map(r => r.engagement_id));
        return repJSON((BASE.engagements_a_rappeler || [])
          .filter(c => !deja.has(c.engagement_id))
          .filter(c => !c.canal_voulu || c.canal_voulu === p_canal)
          .map(c => ({ ...c, canal: p_canal })));
      }
      return repJSON(null);
    }

    const table = segments;
    // Panne de LECTURE seule : la base refuse les select mais accepte
    // encore les écritures. C'est le cas utile à garantir — une fonction
    // qui n'a pas pu regarder doit pouvoir écrire qu'elle n'a pas pu
    // regarder. Quand la base entière est morte, plus rien n'est
    // écrivable et il n'y a rien à garantir.
    if(APPELS.lectureEnPanne && methode === 'GET'){
      return repJSON({ message:'base injoignable' }, 500);
    }
    if(table === 'v_export_suivi'){
      // Compteur : une saisie d'essai ne doit JAMAIS faire lire cette vue,
      // qui ne contient que des engagements réels.
      APPELS.lecturesExportReel = (APPELS.lecturesExportReel || 0) + 1;
      return repJSON((BASE.engagements || []).filter(e => !e.est_test));
    }
    if(table === 'v_export_dahiras'){
      if(APPELS.lectureDahirasEnPanne) return repJSON({ message:'base injoignable' }, 500);
      if(APPELS.annuaireVide) return repJSON([]);
      // Mode test : la fonction demande les essais, et non leur contraire.
      if(u.searchParams.get('est_test') === 'is.true'){
        APPELS.lecturesDahirasEssais = (APPELS.lecturesDahirasEssais || 0) + 1;
        return repJSON((BASE.dahiras || []).filter(d => d.est_test));
      }
      // La vue, en base, ne filtre PAS les essais : c'est à l'appelant de
      // le demander. Le banc refuse donc une lecture qui ne le demande
      // pas, pour qu'un oubli se voie ici et non dans un fichier joint.
      if(u.searchParams.get('est_test') !== 'is.false'){
        return repJSON({ message:'exclusion des essais non demandée' }, 400);
      }
      APPELS.lecturesDahiras = (APPELS.lecturesDahiras || 0) + 1;
      return repJSON((BASE.dahiras || []).filter(d => !d.est_test));
    }
    const lignes = BASE[table] || (BASE[table] = []);

    if(methode === 'POST'){
      const corps = JSON.parse(options.body);

      // Lot : PostgREST accepte un tableau, avec on_conflict pour
      // fusionner les lignes déjà présentes.
      if(Array.isArray(corps)){
        const conflit = u.searchParams.get('on_conflict');
        for(const c of corps){
          const existante = conflit
            ? lignes.find(l => String(l[conflit]) === String(c[conflit]))
            : null;
          if(existante) Object.assign(existante, c);
          else lignes.push({ id: 'id-' + (lignes.length + 1), ...c });
        }
        return new Response(null, { status: 201 });
      }
      // contraintes d'unicité reproduites
      if(corps.cle_idempotence && lignes.some(l => l.cle_idempotence === corps.cle_idempotence)){
        return repJSON({ code:'23505', message:'duplicate key' }, 409);
      }
      if(table === 'engagements' && corps.email &&
         lignes.some(l => l.email === corps.email && !l.est_test)){
        return repJSON({ code:'23505', message:'duplicate email' }, 409);
      }
      // index métier de la base : une Dahira par nom et par ville
      if(table === 'dahiras' && lignes.some(l =>
          (l.nom || '').toLowerCase() === (corps.nom || '').toLowerCase() &&
          (l.ville || '').toLowerCase() === (corps.ville || '').toLowerCase() && !l.est_test)){
        return repJSON({ code:'23505', message:'duplicate dahira' }, 409);
      }
      const ligne = {
        id: 'id-' + (lignes.length + 1),
        total_previsionnel: corps.montant_mensuel_declare != null
          ? corps.montant_mensuel_declare * corps.duree_mois : null,
        jeton_prive: 'jeton-' + (lignes.length + 1),
        ...corps,
      };
      lignes.push(ligne);
      return repJSON([ligne], 201);
    }

    if(methode === 'DELETE'){
      const q = u.searchParams;
      // Un filtre que le banc ne sait pas lire ne doit JAMAIS être
      // traité comme « aucun filtre » : il effacerait toute la table, et
      // le banc validerait en silence une suppression catastrophique.
      // On refuse, comme le ferait PostgREST devant un opérateur
      // inconnu, de sorte que le défaut se voie ici.
      const criteres = [];
      for(const [k, v] of q){
        if(k === 'select' || k === 'limit' || k === 'order') continue;
        const brut = String(v);
        if(brut.startsWith('eq.')){
          const val = brut.slice(3);
          criteres.push(l => String(l[k]) === val);
        } else if(brut.startsWith('lt.')){
          const val = brut.slice(3);
          criteres.push(l => String(l[k]) < val);
        } else if(brut.startsWith('is.')){
          const val = brut.slice(3);
          const attendu = val === 'true' ? true : val === 'false' ? false : null;
          criteres.push(l => attendu === null
            ? (l[k] ?? null) === null
            : Boolean(l[k]) === attendu);
        } else {
          return repJSON({ message: `opérateur non pris en charge par le banc : ${k}=${brut}` }, 400);
        }
      }
      if(!criteres.length){
        return repJSON({ message: 'suppression sans filtre : refusée par le banc' }, 400);
      }
      const garder = lignes.filter(l => !criteres.every(c => c(l)));
      lignes.length = 0; lignes.push(...garder);
      return new Response(null, { status: 204 });
    }

    if(methode === 'PATCH'){
      const q = u.searchParams;
      const cible = lignes.find(l => {
        for(const [k, v] of q) {
          if(k === 'select') continue;
          if(String(l[k]) !== String(v).replace(/^eq\./, '')) return false;
        }
        return true;
      });
      if(cible) Object.assign(cible, JSON.parse(options.body));
      return repJSON(cible ? [cible] : []);
    }

    // GET — on reproduit les opérateurs PostgREST réellement utilisés
    const q = u.searchParams;
    let resultat = lignes.slice();
    for(const [k, v] of q){
      if(k === 'select' || k === 'limit' || k === 'order') continue;
      const brut = String(v);
      if(brut.startsWith('eq.')){
        const val = brut.slice(3);
        resultat = resultat.filter(l => String(l[k]) === val);
      } else if(brut.startsWith('ilike.')){
        const val = brut.slice(6).toLowerCase();
        resultat = resultat.filter(l => String(l[k] ?? '').toLowerCase() === val);
      } else if(brut.startsWith('is.')){
        const val = brut.slice(3);
        const attendu = val === 'true' ? true : val === 'false' ? false : null;
        resultat = resultat.filter(l => (l[k] ?? null) === attendu
          || (attendu === false && !l[k]) || (attendu === true && Boolean(l[k])));
      } else if(brut.startsWith('not.in.')){
        // not.in.("Annulé","Doublon") — guillemets facultatifs côté PostgREST
        const valeurs = brut.slice(7).replace(/^\(|\)$/g, '').split(',')
          .map(s => s.trim().replace(/^"|"$/g, ''));
        resultat = resultat.filter(l => !valeurs.includes(String(l[k] ?? '')));
      } else if(brut.startsWith('gte.')){
        const val = brut.slice(4);
        resultat = resultat.filter(l => String(l[k] ?? '') >= val);
      } else if(brut.startsWith('lt.')){
        const val = brut.slice(3);
        resultat = resultat.filter(l => Number(l[k]) < Number(val));
      } else {
        resultat = resultat.filter(l => String(l[k]) === brut);
      }
    }
    const limite = Number(q.get('limit'));
    return repJSON(Number.isFinite(limite) && limite > 0 ? resultat.slice(0, limite) : resultat);
  }

  throw new Error('appel réseau inattendu : ' + url);
};

/* ------------------------------------------------------------------ */
/* Outils de test                                                      */
/* ------------------------------------------------------------------ */
let total = 0, reussis = 0;
const serie = (titre) => console.log('\n' + titre);
function verifier(nom, condition, detail = ''){
  total++;
  if(condition){ reussis++; console.log('  ok     ' + nom + (detail ? ' — ' + detail : '')); }
  else { console.log('  ÉCHEC  ' + nom + (detail ? ' — ' + detail : '')); }
}

const requete = (corps, url = 'https://site.test/api/engagement') =>
  new Request(url, {
    method: 'POST',
    headers: { 'Content-Type':'application/json', 'x-nf-client-connection-ip':'203.0.113.7' },
    body: JSON.stringify(corps),
  });

const engagementValide = (extra = {}) => ({
  prenom:'Aminata', nom:'Ndiaye', email:'aminata@exemple.test',
  forfait:'argent', duree_mois:24, consentement:true,
  code_postal:'93100', zone:'Île-de-France',
  cle_idempotence:'cle-' + Math.random().toString(16).slice(2),
  duree_saisie_ms: 9000, ...extra,
});

const { default: engagement } = await import('../netlify/functions/engagement.mjs');
const { default: dahira }     = await import('../netlify/functions/dahira.mjs');
const { default: publiques }  = await import('../netlify/functions/donnees-publiques.mjs');
const { default: participant }= await import('../netlify/functions/participant.mjs');
const { default: contact }    = await import('../netlify/functions/contact.mjs');

/* ------------------------------------------------------------------ */
serie('ENGAGEMENT — validation');
{
  reinitialiser();
  let r = await engagement(requete({ prenom:'', nom:'', consentement:false, duree_saisie_ms:9000 }));
  let c = await r.json();
  verifier('champs manquants refusés', r.status === 422 && c.fautes.prenom && c.fautes.nom);
  verifier('consentement exigé', Boolean(c.fautes.consentement));
  verifier('rien n’est écrit en base', BASE.engagements.length === 0);

  r = await engagement(requete(engagementValide({ email:'', telephone:'' })));
  c = await r.json();
  verifier('e-mail ou téléphone exigé', r.status === 422 && Boolean(c.fautes.email));

  r = await engagement(requete(engagementValide({ email:'pas-un-email' })));
  verifier('e-mail invalide refusé', r.status === 422);

  r = await engagement(requete(engagementValide({ duree_mois: 18 })));
  verifier('durée hors liste refusée', r.status === 422);

  r = await engagement(requete(engagementValide({ forfait:'libre', montant_mensuel_declare: 2 })));
  verifier('montant libre trop faible refusé', r.status === 422);

  r = await engagement(requete(engagementValide({ forfait:'libre', montant_mensuel_declare: 150 })));
  c = await r.json();
  verifier('montant libre valide accepté', r.status === 200 && c.ok, c.reference);

  // « Je cotise déjà » : déclaré par la personne, il doit arriver en base
  // et dans le CSV. Coché mais non transmis, il laisserait croire au
  // bureau qu'un versement en cours a été signalé.
  reinitialiser();
  r = await engagement(requete(engagementValide({ deja_cotisant: true })));
  verifier('cotisant existant enregistré',
    r.status === 200 && BASE.engagements.at(-1)?.deja_cotisant === true);

  reinitialiser();
  r = await engagement(requete(engagementValide()));
  verifier('non coché : enregistré à faux',
    r.status === 200 && BASE.engagements.at(-1)?.deja_cotisant === false);

  // Hors de France : le pays est exigé, et aucun département français
  // ne doit être déduit d'un code postal étranger.
  reinitialiser();
  r = await engagement(requete(engagementValide({ zone:'Hors de France', pays:'' })));
  let f = await r.json();
  verifier('pays exigé hors de France', r.status === 422 && Boolean(f.fautes.pays));

  reinitialiser();
  r = await engagement(requete(engagementValide({
    zone:'Hors de France', pays:'Sénégal', code_postal:'11000' })));
  verifier('pays enregistré', r.status === 200 && BASE.engagements.at(-1)?.pays === 'Sénégal');
  verifier('aucun département déduit hors de France',
    BASE.engagements.at(-1)?.departement === null);

  reinitialiser();
  r = await engagement(requete(engagementValide({
    zone:'Île-de-France', pays:'Sénégal', code_postal:'78300' })));
  verifier('pays ignoré en France', r.status === 200 && BASE.engagements.at(-1)?.pays === '');
  verifier('département déduit en France', BASE.engagements.at(-1)?.departement === '78');

  const { fabriquerCSV } = await import('../netlify/functions/lib/csv.mjs');
  const csv = fabriquerCSV([{ reference:'X', deja_cotisant:true }, { reference:'Y', deja_cotisant:false }]);
  verifier('colonne « Cotise déjà » dans le CSV', csv.includes('Cotise déjà'));
  verifier('colonne « Pays » dans le CSV', csv.includes('Pays'));
  verifier('valeurs Oui / Non dans le CSV',
    csv.split('\r\n')[1].includes('"Oui"') && csv.split('\r\n')[2].includes('"Non"'));
}

serie('ENGAGEMENT — anti-robot');
{
  reinitialiser();
  let r = await engagement(requete(engagementValide({ site_web:'http://spam.test' })));
  let c = await r.json();
  verifier('piège rempli : réponse neutre', r.status === 200 && c.ignore === true);
  verifier('piège rempli : aucune écriture', BASE.engagements.length === 0);

  r = await engagement(requete(engagementValide({ duree_saisie_ms: 400 })));
  c = await r.json();
  verifier('envoi trop rapide ignoré', c.ignore === true && BASE.engagements.length === 0);
}

serie('ENGAGEMENT — enregistrement et notifications');
{
  reinitialiser();
  const r = await engagement(requete(engagementValide()));
  const c = await r.json();
  verifier('engagement enregistré', r.status === 200 && c.ok === true);
  verifier('référence lisible attribuée', /^ZAWIYA-\d{4}-[A-Z0-9]{6}$/.test(c.reference), c.reference);
  verifier('une seule ligne en base', BASE.engagements.length === 1);
  verifier('la mention « aucun paiement » accompagne la réponse',
    /Aucun paiement ni prélèvement/.test(c.mention));
  verifier('total prévisionnel correct', c.total_previsionnel === 1200, String(c.total_previsionnel));
  verifier('version du consentement conservée',
    BASE.engagements[0].consentement_version === '2026-10-25');
  verifier('adresse IP non stockée en clair',
    !JSON.stringify(BASE.engagements[0]).includes('203.0.113.7') && BASE.engagements[0].ip_hash.length === 32);
  // Deux adresses internes configurées, plus l'adhérent : trois envois.
  verifier('un envoi par destinataire interne, plus l’adhérent',
    APPELS.mails.length === 3, APPELS.mails.map(m => m.to[0].email).join(', '));
  verifier('accusé au participant sans mention de paiement effectué',
    APPELS.mails.some(m => m.to[0].email === 'aminata@exemple.test' &&
      /Aucun paiement ni prélèvement/.test(m.textContent)));
  verifier('notification à l’association avec référence et montant',
    APPELS.mails.some(m => m.to[0].email === 'bureau@exemple.test' &&
      m.subject.includes(c.reference) && m.subject.includes('50')));
  verifier('chaque envoi est journalisé', BASE.journal_notifications.length === 3,
    BASE.journal_notifications.length + ' ligne(s)');
  verifier('journal marqué « envoyé »',
    BASE.journal_notifications.every(j => j.statut === 'envoye'));
}

serie('ENGAGEMENT — doublons et renvois');
{
  reinitialiser();
  const charge = engagementValide({ cle_idempotence:'cle-fixe' });
  const r1 = await engagement(requete(charge)); const c1 = await r1.json();
  const r2 = await engagement(requete(charge)); const c2 = await r2.json();
  verifier('le renvoi ne crée pas de doublon', BASE.engagements.length === 1);
  verifier('le renvoi retourne la même référence', c1.reference === c2.reference);
  verifier('le renvoi est signalé', c2.deja === true);
  verifier('aucun e-mail supplémentaire au renvoi', APPELS.mails.length === 3,
    APPELS.mails.length + ' message(s)');

  const r3 = await engagement(requete(engagementValide({ email:'aminata@exemple.test' })));
  const c3 = await r3.json();
  verifier('deuxième engagement avec le même e-mail refusé proprement',
    r3.status === 409 && /déjà enregistré/.test(c3.message));
}

serie('ENGAGEMENT — panne du service d’e-mail');
{
  reinitialiser();
  APPELS.echecMail = true;
  const r = await engagement(requete(engagementValide({ email:'panne@exemple.test' })));
  const c = await r.json();
  verifier('la soumission est conservée malgré la panne', r.status === 200 && BASE.engagements.length === 1);
  verifier('l’échec est journalisé pour rejeu, destinataire par destinataire',
    BASE.journal_notifications.length === 3 &&
    BASE.journal_notifications.every(j => j.statut === 'echec'),
    BASE.journal_notifications.length + ' ligne(s)');
  verifier('le motif technique est conservé',
    BASE.journal_notifications.every(j => (j.derniere_erreur || '').includes('brevo')));
}

serie('DAHIRA');
{
  reinitialiser();
  let r = await dahira(requete({ nom:'X', duree_saisie_ms:9000 }, 'https://site.test/api/dahira'));
  let c = await r.json();
  verifier('champs obligatoires exigés',
    r.status === 422 && c.fautes.ville && c.fautes.code_postal && c.fautes.responsable_email);
  verifier('consentement de publication exigé', Boolean(c.fautes.consentement_publication));

  const fiche = {
    nom:'Dahira Nasrul Ilm', ville:'Montreuil', code_postal:'93100',
    responsable_nom:'Moussa Ndiaye', responsable_email:'moussa@exemple.test',
    responsable_telephone:'0600000000', contact_public_telephone:'0600000000',
    contact_public_autorise:true, khadara_vendredi:true, wazifa_quotidienne:false,
    effectif:40, consentement_publication:true, zone:'Île-de-France',
    cle_idempotence:'d-1', duree_saisie_ms:9000,
  };
  r = await dahira(requete(fiche, 'https://site.test/api/dahira'));
  c = await r.json();
  verifier('fiche enregistrée', r.status === 200 && c.ok);
  verifier('statut « En attente » imposé par le serveur',
    BASE.dahiras[0].statut === 'En attente' && c.statut === 'En attente');
  verifier('le département est déduit du code postal', BASE.dahiras[0].departement === '93');
  verifier('accusé au responsable annonçant la validation',
    APPELS.mails.some(m => m.to[0].email === 'moussa@exemple.test' &&
      /validation de l'association/.test(m.textContent)));
  verifier('le bureau est prévenu',
    APPELS.mails.some(m => m.to[0].email === 'bureau@exemple.test' && /valider/.test(m.subject)));

  // même nom, même ville : refusé par l'index métier
  const avant = BASE.dahiras.length;
  r = await dahira(requete({ ...fiche, cle_idempotence:'d-2' }, 'https://site.test/api/dahira'));
  verifier('une fiche en double n’est pas recréée silencieusement',
    BASE.dahiras.length === avant || r.status === 409);
}

serie('DAHIRA — récapitulatif de l’annuaire et fichier joint');
{
  const nouvelleFiche = (n) => ({
    nom:`Dahira ${n}`, ville:`Ville ${n}`, code_postal:'93100',
    responsable_nom:`Responsable ${n}`, responsable_email:`r${n}@exemple.test`,
    consentement_publication:true, zone:'Île-de-France', duree_saisie_ms:9000,
  });
  const poster = (corps) => requete(corps, 'https://site.test/api/dahira');
  const pourBureau = () => APPELS.mails.filter(m => /valider/.test(m.subject));
  const nomFichier = /^dahiras-zawiya-\d{4}-\d{2}-\d{2}\.csv$/;

  /* --- un envoi par destinataire, et une trace par envoi ----------- */
  reinitialiser();
  await dahira(poster(nouvelleFiche('A')));
  const bureau = pourBureau();
  verifier('le bureau reçoit un message par destinataire', bureau.length === 2);
  verifier('les deux adresses du bureau sont servies',
    bureau.map(m => m.to[0].email).sort().join(',') === 'bureau@exemple.test,second@exemple.test');
  verifier('chaque destinataire laisse sa propre ligne au journal',
    BASE.journal_notifications.filter(j => j.modele === 'dahira_association').length === 2);
  verifier('la référence du fournisseur est conservée',
    BASE.journal_notifications
      .filter(j => j.modele === 'dahira_association')
      .every(j => typeof j.reference_fournisseur === 'string' && j.reference_fournisseur));
  verifier('chaque message ne porte qu’une seule adresse',
    bureau.every(m => m.to.length === 1));

  /* --- le fichier joint -------------------------------------------- */
  verifier('un fichier est joint au message du bureau',
    bureau.every(m => Array.isArray(m.attachment) && m.attachment.length === 1));
  verifier('le fichier est nommé pour les dahiras',
    bureau.every(m => nomFichier.test(m.attachment[0].name)), bureau[0].attachment[0].name);
  verifier('les deux destinataires reçoivent le même fichier',
    bureau[0].attachment[0].content === bureau[1].attachment[0].content);

  const csv = Buffer.from(bureau[0].attachment[0].content, 'base64').toString('utf8');
  verifier('le fichier commence par le BOM attendu d’Excel', csv.charCodeAt(0) === 0xFEFF);
  verifier('les lignes se terminent en CRLF', csv.includes('\r\n'));
  verifier('les colonnes sont séparées par des points-virgules',
    csv.split('\r\n')[0].split(';').length === 22);
  verifier('aucune colonne de montant dans l’export des dahiras',
    !/montant|devise|forfait|prévisionnel/i.test(csv.split('\r\n')[0]));
  verifier('l’intitulé dit que l’effectif est déclaré',
    csv.includes('"Disciples déclarés"'));
  verifier('la fiche nouvelle figure dans le fichier', csv.includes('Dahira A'));

  /* --- l'accusé au responsable ne porte aucun fichier -------------- */
  const sien = APPELS.mails.filter(m => m.to[0].email === 'rA@exemple.test');
  verifier('le responsable reçoit un accusé',
    sien.length === 1 && /validation de l'association/.test(sien[0].textContent));
  verifier('l’accusé au responsable ne contient aucun fichier',
    sien.every(m => !m.attachment || m.attachment.length === 0));
  verifier('l’accusé au responsable ne contient aucune autre fiche',
    !sien[0].textContent.includes('annuaire des Dahiras'));

  /* --- les essais sont exclus du récapitulatif et du fichier ------- */
  reinitialiser();
  BASE.dahiras.push({
    id:'d-essai', reference:'TESTD-2026-AAAAAA', nom:'Dahira d’essai',
    ville:'Montreuil', code_postal:'93100', zone:'Île-de-France',
    statut:'Publiée', responsable_nom:'X', responsable_email:'x@exemple.test',
    effectif:999, est_test:true,
  });
  await dahira(poster(nouvelleFiche('B')));
  const csvB = Buffer.from(pourBureau()[0].attachment[0].content, 'base64').toString('utf8');
  verifier('une fiche de test ne figure pas dans le fichier', !csvB.includes('essai'));
  verifier('un effectif de test n’entre pas dans le récapitulatif',
    !pourBureau()[0].textContent.includes('999'));
  verifier('la lecture demande explicitement l’exclusion des essais',
    APPELS.lecturesDahiras === 1);

  /* --- annuaire vide : rien de joint, et pas de « 0 fiche » -------- */
  // Cas défensif : la lecture aboutit mais ne rend aucune ligne.
  reinitialiser();
  APPELS.annuaireVide = true;
  await dahira(poster(nouvelleFiche('C')));
  const vide = pourBureau()[0];
  verifier('aucun fichier n’est joint quand l’annuaire retenu est vide',
    !vide.attachment || vide.attachment.length === 0);
  verifier('le message dit « aucune fiche » plutôt que « 0 fiche »',
    /Aucune fiche enregistrée/.test(vide.textContent) && !/0 fiche/.test(vide.textContent));
  APPELS.annuaireVide = false;

  /* --- lecture en panne : jamais un faux zéro ---------------------- */
  reinitialiser();
  APPELS.lectureDahirasEnPanne = true;
  const r2 = await dahira(poster(nouvelleFiche('D')));
  verifier('la fiche reste enregistrée malgré la panne de lecture',
    r2.status === 200 && BASE.dahiras.length === 1);
  const panne = pourBureau()[0];
  verifier('le bureau est prévenu malgré la panne', Boolean(panne));
  verifier('aucun fichier n’est joint quand la base ne répond pas',
    !panne.attachment || panne.attachment.length === 0);
  verifier('la panne est dite, et non remplacée par un zéro',
    /Récapitulatif indisponible/.test(panne.textContent)
    && /n’est pas un annuaire vide|n'est pas un annuaire vide/.test(panne.textContent));
  verifier('la fiche reçue reste lisible dans le message malgré la panne',
    panne.textContent.includes('Dahira D'));
  APPELS.lectureDahirasEnPanne = false;

  /* --- le récapitulatif compte par statut et par zone -------------- */
  reinitialiser();
  BASE.dahiras.push(
    { id:'d1', reference:'D-1', nom:'Un',   ville:'A', statut:'Publiée',    zone:'Île-de-France', effectif:48, est_test:false },
    { id:'d2', reference:'D-2', nom:'Deux', ville:'B', statut:'En attente', zone:'Autre région',  effectif:null, est_test:false },
    { id:'d3', reference:'D-3', nom:'Trois',ville:'C', statut:'En attente', zone:'Hors de France',effectif:120, est_test:false },
  );
  const { totauxDahiras } = await import('../netlify/functions/lib/csv.mjs');
  const t = totauxDahiras(BASE.dahiras);
  verifier('le total compte toutes les fiches retenues', t.nombre === 3);
  verifier('les statuts sont comptés séparément',
    t.parStatut.find(x => x.libelle === 'En attente').nombre === 2
    && t.parStatut.find(x => x.libelle === 'Publiée').nombre === 1);
  verifier('les zones sont comptées séparément', t.parZone.length === 3);
  verifier('une zone absente est nommée, non laissée vide',
    totauxDahiras([{ statut:'Publiée' }]).parZone[0].libelle === 'zone non précisée');
  verifier('l’effectif déclaré ne somme que les fiches renseignées',
    t.effectifDeclare.somme === 168 && t.effectifDeclare.renseignees === 2);
  verifier('un effectif nul ou absent ne compte pas comme renseigné',
    totauxDahiras([{ effectif:0 }, { effectif:null }]).effectifDeclare.renseignees === 0);
  verifier('le nombre de fiches renseignées est dit à côté de la somme',
    (await (async () => {
      reinitialiser();
      BASE.dahiras.push(
        { id:'d1', reference:'D-1', nom:'Un', ville:'A', statut:'Publiée', zone:'Île-de-France', effectif:48, est_test:false },
        { id:'d2', reference:'D-2', nom:'Deux', ville:'B', statut:'Publiée', zone:'Île-de-France', effectif:null, est_test:false },
      );
      await dahira(poster(nouvelleFiche('E')));
      return /sur \d+ fiche/.test(pourBureau()[0].textContent);
    })()));

  /* --- l'effectif n'est jamais présenté comme une adhésion -------- */
  reinitialiser();
  BASE.dahiras.push({ id:'d1', reference:'D-1', nom:'Un', ville:'A',
    statut:'Publiée', zone:'Île-de-France', effectif:48, est_test:false });
  await dahira(poster(nouvelleFiche('F')));
  const m = pourBureau()[0];
  verifier('le caractère déclaratif de l’effectif est écrit',
    /déclarat|déclaré par les Dahiras/i.test(m.textContent));
  verifier('aucun lien n’est suggéré avec les engagements',
    /sans lien avec les engagements|ne correspond ni à des adhésions/.test(m.textContent));
  verifier('aucun montant ne figure dans le message au bureau',
    !/€|FCFA|prévisionnel/.test(m.textContent));
  verifier('le référencement n’engage aucune contribution, et le dit au responsable',
    APPELS.mails.some(m2 => m2.to[0].email === 'rF@exemple.test'
      && /Aucun paiement/.test(m2.textContent)));
}

serie('DONNÉES PUBLIQUES — confidentialité');
{
  reinitialiser();
  await engagement(requete(engagementValide({ email:'prive@exemple.test', nom:'Secret' })));
  BASE.v_stats_globales = [{ engagements_enregistres:0, mensuel_declare_total:0,
    previsionnel_horizon_24:0, previsionnel_toutes_durees:0, dernier_enregistrement:null }];
  BASE.v_stats_forfaits = []; BASE.v_stats_zones = []; BASE.v_stats_departements = [];
  BASE.v_stats_durees = []; BASE.v_dahiras_publiques = [];
  BASE.suivi_association = [{ id:1, objectif_euros:2000000, horizon_mois:24,
    versements_recus_euros:null, collecte_demarree:false }];

  const r = await publiques();
  const c = await r.json();
  const brut = JSON.stringify(c);
  verifier('aucun nom de participant transmis', !brut.includes('Secret') && !brut.includes('prive@exemple.test'));
  verifier('aucune référence individuelle transmise', !/ZAWIYA-\d{4}/.test(brut));
  verifier('« données en cours de consolidation » quand rien n’est connu',
    c.statut_donnees === 'en_consolidation');
  verifier('aucun montant encaissé inventé', c.versements_recus_euros === null);
  verifier('réponse mise en cache côté réseau seulement',
    /s-maxage/.test(r.headers.get('Cache-Control')));
}

serie('LIEN PARTICIPANT');
{
  reinitialiser();
  await engagement(requete(engagementValide({ email:'lien@exemple.test' })));
  const e = BASE.engagements[0];
  const { createHash } = await import('node:crypto');
  const jeton = createHash('sha256').update('secret-de-test:' + e.jeton_prive).digest('hex').slice(0, 24);
  const lien = (a, t = jeton) =>
    new Request(`https://site.test/api/participant?r=${e.reference}&t=${t}&a=${a}&m=2026-11-01`);

  let r = await participant(lien('suspendre-rappels', 'faux-jeton'));
  verifier('jeton falsifié rejeté', r.status === 400);

  r = await participant(lien('suspendre-rappels'));
  verifier('suspension des rappels acceptée', r.status === 200);
  verifier('les rappels sont bien coupés', BASE.engagements[0].rappels_actifs === false);
  verifier('l’engagement n’est pas annulé', BASE.engagements[0].statut !== 'Annulé');
  const corps = await r.text();
  verifier('la page le dit explicitement', /reste en place/.test(corps));

  r = await participant(lien('j-ai-verse'));
  const corps2 = await r.text();
  verifier('déclaration de versement enregistrée',
    BASE.versements.length === 1 && BASE.versements[0].source === 'declaration_participant');
  verifier('déclaration non confirmée par défaut',
    BASE.versements[0].confirme_par_association === false);
  verifier('la page ne prétend pas que le paiement est constaté',
    /ne vaut pas\s+confirmation d'encaissement/.test(corps2.replace(/\s+/g, ' ')));
}

/* ------------------------------------------------------------------ */
serie('RAPPELS MENSUELS');
{
  reinitialiser();
  const { executerRappels } = await import('../netlify/functions/lib/rappels.mjs');
  const req = (q = '') => new Request('https://site.test/api/rappels-test' + q);

  BASE.parametres_rappels = [{ id:1, actifs:false, jour_du_mois:'dernier', heure_locale:18,
    fuseau:'Europe/Paris', canal_email:true, canal_sms:false, mode_test:true,
    destinataires_test:['essai@exemple.test'],
    instructions_reglement:'Virement sur le compte de l\'association.',
    contact_difficulte:'contact@exemple.test' }];

  let r = await executerRappels(req()); let c = await r.json();
  verifier('désactivés par défaut : aucun envoi', c.action === 'aucune' && APPELS.mails.length === 0);

  BASE.parametres_rappels[0].actifs = true;
  BASE.engagements_a_rappeler = [];
  r = await executerRappels(req('?forcer=1&cle=' + process.env.SECRET_ADMIN)); c = await r.json();
  verifier('forçage sans candidat : rien ne part', c.ok === true && c.envoyes === 0);

  // un candidat dont l'adresse n'est pas dans la liste de test
  BASE.engagements_a_rappeler = [{ engagement_id:'id-1', reference:'ZAWIYA-2026-ABCDEF',
    prenom:'Aminata', nom:'Ndiaye', email:'vraie@exemple.test', telephone:null,
    canal:'email', montant_mensuel_declare:50, jeton_prive:'jeton-1' }];
  r = await executerRappels(req('?forcer=1&cle=' + process.env.SECRET_ADMIN)); c = await r.json();
  verifier('mode test : un vrai destinataire est épargné',
    c.ignores === 1 && APPELS.mails.length === 0);
  verifier('la mise à l\'écart est tracée',
    BASE.rappels.length === 1 && BASE.rappels[0].motif_ignore === 'mode test : destinataire non listé');
  // Le statut ne doit pas être « ignore » : engagements_a_rappeler() écarte
  // « envoye » et « ignore », donc une trace « ignore » ferait perdre
  // définitivement le rappel du mois à un adhérent épargné par le mode test.
  verifier('la mise à l\'écart ne consomme pas le rappel du mois',
    BASE.rappels[0].statut === 'en_attente'
    && !['envoye', 'ignore'].includes(BASE.rappels[0].statut));

  // destinataire autorisé
  reinitialiser();
  BASE.parametres_rappels = [{ id:1, actifs:true, jour_du_mois:'dernier', heure_locale:18,
    fuseau:'Europe/Paris', canal_email:true, canal_sms:false, mode_test:true,
    destinataires_test:['essai@exemple.test'],
    instructions_reglement:'Virement sur le compte de l\'association, référence à rappeler.',
    contact_difficulte:'contact@exemple.test' }];
  BASE.engagements_a_rappeler = [{ engagement_id:'id-9', reference:'ZAWIYA-2026-ZZZZZZ',
    prenom:'Essai', nom:'TEST', email:'essai@exemple.test', telephone:null,
    canal:'email', montant_mensuel_declare:50, jeton_prive:'jeton-9' }];
  r = await executerRappels(req('?forcer=1&cle=' + process.env.SECRET_ADMIN)); c = await r.json();
  verifier('destinataire de test : le rappel part', c.envoyes === 1 && APPELS.mails.length === 1);

  const mail = APPELS.mails[0];
  verifier('le message est personnalisé', /Bonjour Essai/.test(mail.textContent));
  verifier('le mois concerné est nommé', /contribution de \p{L}+ \d{4}/u.test(mail.textContent));
  verifier('le montant prévu figure', /50 €/.test(mail.textContent));
  verifier('la référence individuelle figure', mail.textContent.includes('ZAWIYA-2026-ZZZZZZ'));
  verifier('les instructions de règlement figurent', /Virement sur le compte/.test(mail.textContent));
  verifier('le contact en cas de difficulté figure', /contact@exemple\.test/.test(mail.textContent));
  verifier('la formule « si vous avez déjà versé » figure',
    /Si vous avez déjà effectué votre contribution, merci de ne pas tenir compte/.test(mail.textContent));
  verifier('aucun vocabulaire de retard ou d\'impayé',
    !/retard|impay|relance|défaut de paiement/i.test(mail.textContent + mail.htmlContent));
  verifier('lien de désinscription présent', /suspendre-rappels/.test(mail.htmlContent));
  verifier('la déclaration « j\'ai versé » est présentée comme à vérifier',
    /ne vaut pas confirmation d'encaissement/.test(mail.htmlContent));
  verifier('l\'envoi est journalisé une seule fois',
    BASE.rappels.length === 1 && BASE.rappels[0].statut === 'envoye');

  // second passage le même mois
  r = await executerRappels(req('?forcer=1&cle=' + process.env.SECRET_ADMIN));
  verifier('aucun second envoi le même mois', APPELS.mails.length === 1);

  // une personne qui n'a choisi que WhatsApp ne doit rien recevoir par e-mail
  reinitialiser();
  BASE.parametres_rappels = [{ id:1, actifs:true, jour_du_mois:'dernier', heure_locale:18,
    fuseau:'Europe/Paris', canal_email:true, canal_whatsapp:true, canal_sms:false, mode_test:false,
    destinataires_test:[], instructions_reglement:'x', contact_difficulte:'y' }];
  BASE.engagements_a_rappeler = [{ engagement_id:'id-w', reference:'R', prenom:'P', nom:'N',
    email:null, telephone:'0600000000', canal_voulu:'whatsapp',
    montant_mensuel_declare:25, jeton_prive:'j' }];
  r = await executerRappels(req('?forcer=1&cle=' + process.env.SECRET_ADMIN)); c = await r.json();
  verifier('un abonné WhatsApp ne reçoit aucun e-mail', c.envoyes === 0 && APPELS.mails.length === 0);
}

/* ------------------------------------------------------------------ */
serie('RELANCE WHATSAPP');
{
  const { versInternational, lienWhatsApp } = await import('../netlify/functions/lib/telephone.mjs');
  verifier('numéro français converti', versInternational('06 76 55 10 98').e164 === '33676551098');
  verifier('numéro sénégalais converti', versInternational('+221 71 012 49 30').e164 === '221710124930');
  verifier('numéro fixe signalé comme douteux', versInternational('01 42 00 00 00').certain === false);
  verifier('format inconnu signalé', versInternational('12345').certain === false);
  verifier('numéro vide refusé', versInternational('').e164 === null);
  const l = lienWhatsApp('0676551098', 'Bonjour Aminata, référence ZAWIYA-2026-ABCDEF');
  verifier('lien wa.me bien formé', l.url.startsWith('https://wa.me/33676551098?text='));
  verifier('message encodé dans le lien', decodeURIComponent(l.url.split('text=')[1]).includes('ZAWIYA-2026-ABCDEF'));

  process.env.SECRET_ADMIN = 'admin-de-test';
  const { default: relance } = await import('../netlify/functions/relance-whatsapp.mjs');
  reinitialiser();
  BASE.parametres_rappels = [{ id:1, actifs:true, canal_whatsapp:true,
    instructions_reglement:'Virement IBAN FR76...', contact_difficulte:'contact@exemple.test' }];
  BASE.engagements_a_rappeler = [];
  BASE.rappels = [];

  let r = await relance(new Request('https://site.test/api/relance-whatsapp'));
  verifier('page refusée sans la clé', r.status === 403);

  BASE.engagements_a_rappeler = [{ engagement_id:'id-1', reference:'ZAWIYA-2026-QQQQQQ',
    prenom:'Fatou', nom:'DIOP', email:null, telephone:'06 11 22 33 44',
    montant_mensuel_declare:50, jeton_prive:'jeton-x' }];
  r = await relance(new Request('https://site.test/api/relance-whatsapp?cle=admin-de-test'));
  const html = await r.text();
  verifier('page servie avec la clé', r.status === 200);
  verifier('la personne est listée', html.includes('Fatou') && html.includes('ZAWIYA-2026-QQQQQQ'));
  verifier('un lien WhatsApp est proposé', html.includes('https://wa.me/33611223344'));
  verifier('aucun message n\'a été envoyé automatiquement', APPELS.mails.length === 0);
  verifier('la page ne parle ni de retard ni d\'impayé', !/retard|impay/i.test(html));
  verifier('la page est exclue des moteurs de recherche', /noindex/.test(html));

  // marquage : la personne doit sortir de la liste
  r = await relance(new Request('https://site.test/api/relance-whatsapp?cle=admin-de-test&marquer=id-1'));
  verifier('le marquage redirige', r.status === 303);
  verifier('le rappel est journalisé',
    BASE.rappels.length === 1 && BASE.rappels[0].canal === 'whatsapp' && BASE.rappels[0].statut === 'envoye');

  r = await relance(new Request('https://site.test/api/relance-whatsapp?cle=admin-de-test'));
  const html2 = await r.text();
  verifier('la personne a disparu de la liste', !html2.includes('ZAWIYA-2026-QQQQQQ'));
}

/* ------------------------------------------------------------------ */
serie('CSV — format et sécurité');
{
  const { fabriquerCSV, nomFichierCSV, neutraliser, totauxParDevise, montant } =
    await import('../netlify/functions/lib/csv.mjs');

  const lignes = [
    { reference:'ZAWIYA-2026-AAA111', recu_le:'2026-10-25T14:30:00Z', prenom:'Aminata',
      nom:'NDIAYE', email:'a@exemple.test', telephone:'+33 6 11 22 33 44',
      code_postal:'93100', ville:'Montreuil', departement:'93', zone:'Île-de-France',
      dahira:'Nasrul Ilm', forfait:'argent', montant_mensuel_declare:50, devise:'EUR',
      periodicite:'mensuelle', duree_mois:24, total_previsionnel:1200,
      preference_reglement:'Virement mensuel', statut:'Nouveau',
      debut_engagement:'2026-10-01', fin_engagement:'2028-10-01',
      rappel_email:true, rappel_whatsapp:false, consentement_le:'2026-10-25T14:30:00Z',
      message:'Qu\'Allah facilite' },
    { reference:'ZAWIYA-2026-BBB222', recu_le:'2026-10-25T15:00:00Z', prenom:'Ibrahima',
      nom:'DIOP', email:'b@exemple.test', telephone:'+221 77 123 45 67',
      code_postal:null, ville:'Dakar', departement:null, zone:'Hors de France',
      dahira:null, forfait:'libre', montant_mensuel_declare:25000, devise:'XOF',
      periodicite:'mensuelle', duree_mois:24, total_previsionnel:600000,
      preference_reglement:null, statut:'Nouveau',
      debut_engagement:'2026-10-01', fin_engagement:'2028-10-01',
      rappel_email:false, rappel_whatsapp:true, consentement_le:'2026-10-25T15:00:00Z',
      message:null },
  ];

  const csv = fabriquerCSV(lignes);
  const rangs = csv.split('\r\n');

  verifier('le fichier commence par le BOM', csv.charCodeAt(0) === 0xFEFF);
  verifier('le séparateur est le point-virgule', rangs[0].includes('";"') || rangs[0].split(';').length > 20);
  verifier('les en-têtes sont en français',
    rangs[0].includes('"Référence"') && rangs[0].includes('"Montant déclaré"') && rangs[0].includes('"Devise"'));
  verifier('la périodicité est une colonne', rangs[0].includes('"Périodicité"'));
  verifier('une ligne par engagement', rangs.filter(r => r.trim()).length === 3, `${rangs.filter(r=>r.trim()).length} lignes`);
  verifier('les accents sont intacts', csv.includes('Île-de-France') && csv.includes('Référence'));
  verifier('les montants ont la virgule décimale', rangs[1].includes(';50,00;'));
  verifier('les dates sont au format français', /;25\/10\/2026 \d{2}:\d{2};/.test(rangs[1]));
  verifier('les devises sont lisibles', rangs[1].includes('"EUR"') && rangs[2].includes('"FCFA"'));
  verifier('les booléens sont en français', rangs[1].includes('"Oui"') && rangs[1].includes('"Non"'));

  // injection de formule
  const piege = [{ ...lignes[0],
    prenom:'=HYPERLINK("http://mechant.test","cliquez")',
    nom:'+1+1', ville:'-2+3', message:'@SUM(A1:A9)', dahira:'\tonglet' }];
  const csvPiege = fabriquerCSV(piege);
  verifier('formule « = » neutralisée', csvPiege.includes('"\'=HYPERLINK'));
  verifier('formule « + » neutralisée', csvPiege.includes('"\'+1+1"'));
  verifier('formule « - » neutralisée', csvPiege.includes('"\'-2+3"'));
  verifier('formule « @ » neutralisée', csvPiege.includes('"\'@SUM'));
  verifier('tabulation neutralisée', csvPiege.includes('"\'') && neutraliser('\tx').startsWith("'"));
  verifier('aucune cellule ne commence par un caractère de formule',
    csvPiege.split('\r\n').slice(1).every(r =>
      r.split(';').every(c => !/^["']?[=+\-@]/.test(c.replace(/^"/, '')) || c.startsWith('"\''))));
  verifier('les guillemets internes sont doublés',
    fabriquerCSV([{ ...lignes[0], ville:'Saint-"Denis"' }]).includes('Saint-""Denis""'));
  verifier('les retours à la ligne ne cassent pas le fichier',
    fabriquerCSV([{ ...lignes[0], message:'ligne 1\nligne 2' }]).split('\r\n').filter(r => r.trim()).length === 2);

  verifier('le nom du fichier est daté',
    /^engagements-zawiya-\d{4}-\d{2}-\d{2}\.csv$/.test(nomFichierCSV(new Date('2026-10-25T12:00:00Z'))),
    nomFichierCSV(new Date('2026-10-25T12:00:00Z')));

  // totaux par devise
  const t = totauxParDevise(lignes);
  verifier('les devises sont séparées', t.length === 2);
  verifier('les euros ne sont pas mélangés aux FCFA',
    t.find(x => x.devise === 'EUR').mensuel === 50 && t.find(x => x.devise === 'XOF').mensuel === 25000);
  verifier('le prévisionnel sur 24 mois est juste',
    t.find(x => x.devise === 'EUR').horizon24 === 1200);
  verifier('la périodicité est remontée',
    t.every(x => x.periodicites.includes('mensuelle')));
  verifier('le formatage respecte la devise',
    montant(50, 'EUR').includes('€') && montant(25000, 'XOF').includes('FCFA'));
}

/* ------------------------------------------------------------------ */
serie('ADHÉSIONS HELLOASSO — règle de comptage');
{
  process.env.SEL_EMPREINTE = 'sel-de-test';
  process.env.HELLOASSO_DUREE_MOIS = '12';
  const { compterAdherents, identifierPersonne, dureeAdhesionMois } =
    await import('../netlify/functions/lib/helloasso.mjs');

  const MAINTENANT = new Date('2026-10-27T12:00:00Z');
  const ilYA = (mois) => {
    const d = new Date(MAINTENANT); d.setMonth(d.getMonth() - mois); return d.toISOString();
  };
  const art = (sur = {}) => ({
    id: Math.floor(Math.random() * 1e9),
    type: 'Membership', state: 'Processed',
    order: { date: ilYA(1) },
    user: { firstName: 'Awa', lastName: 'Diallo' },
    payer: { email: 'payeur@exemple.test' },
    ...sur,
  });

  verifier('la durée par défaut est de 12 mois', dureeAdhesionMois() === 12);

  // --- une commande, plusieurs adhérents ---
  const famille = [
    art({ user:{ firstName:'Awa',    lastName:'Diallo' }, order:{ date: ilYA(2) } }),
    art({ user:{ firstName:'Moussa', lastName:'Diallo' }, order:{ date: ilYA(2) } }),
    art({ user:{ firstName:'Fatou',  lastName:'Diallo' }, order:{ date: ilYA(2) } }),
  ];
  const b1 = compterAdherents(famille, MAINTENANT);
  verifier('une commande portant trois adhérents compte pour trois personnes',
    b1.personnes === 3 && b1.actifs === 3, `${b1.personnes} personne(s)`);

  // --- renouvellement : la même personne ne compte qu'une fois ---
  const renouvelle = [
    art({ user:{ firstName:'Awa', lastName:'Sow' }, order:{ date: ilYA(20) } }),
    art({ user:{ firstName:'Awa', lastName:'Sow' }, order:{ date: ilYA(8)  } }),
    art({ user:{ firstName:'Awa', lastName:'Sow' }, order:{ date: ilYA(2)  } }),
  ];
  const b2 = compterAdherents(renouvelle, MAINTENANT);
  verifier('trois renouvellements d’une même personne comptent pour une',
    b2.personnes === 1 && b2.actifs === 1, `${b2.personnes} personne(s)`);
  verifier('le nombre d’adhésions est tout de même conservé',
    b2.lignes[0].nombre_adhesions === 3 && b2.adhesions === 3);
  verifier('la première et la dernière adhésion sont retenues',
    b2.lignes[0].premiere_adhesion.toISOString() === ilYA(20)
    && b2.lignes[0].derniere_adhesion.toISOString() === ilYA(2));

  // --- accents, casse et espaces ne créent pas de doublon ---
  const graphies = [
    art({ user:{ firstName:'Aïssatou', lastName:'NDIAYE' }, order:{ date: ilYA(3) } }),
    art({ user:{ firstName:'aissatou', lastName:'ndiaye' }, order:{ date: ilYA(1) } }),
    art({ user:{ firstName:' Aissatou ', lastName:'  Ndiaye ' }, order:{ date: ilYA(1) } }),
  ];
  verifier('accents, casse et espaces ne créent pas de doublon',
    compterAdherents(graphies, MAINTENANT).personnes === 1);

  // --- adhésion échue ---
  const b3 = compterAdherents([
    art({ user:{ firstName:'Vieux', lastName:'Membre' }, order:{ date: ilYA(18) } }),
    art({ user:{ firstName:'Jeune', lastName:'Membre' }, order:{ date: ilYA(3)  } }),
  ], MAINTENANT);
  verifier('une adhésion de plus de 12 mois n’est plus comptée comme à jour',
    b3.personnes === 2 && b3.actifs === 1, `${b3.actifs} actif(s) sur ${b3.personnes}`);

  // --- la limite se calcule bien à 12 mois ---
  const b4 = compterAdherents([art({ user:{ firstName:'Pile', lastName:'Douze' }, order:{ date: ilYA(11) } })], MAINTENANT);
  verifier('onze mois : encore à jour', b4.actifs === 1);
  const b5 = compterAdherents([art({ user:{ firstName:'Pile', lastName:'Treize' }, order:{ date: ilYA(13) } })], MAINTENANT);
  verifier('treize mois : échue', b5.actifs === 0);

  // --- identification : nom, puis e-mail, puis article ---
  verifier('l’adhérent est identifié par son nom en priorité',
    identifierPersonne(art()).voie === 'nom');
  verifier('sans nom, on retombe sur l’e-mail du payeur',
    identifierPersonne(art({ user:{} })).voie === 'email');
  verifier('sans nom ni e-mail, sur l’identifiant de l’article',
    identifierPersonne(art({ user:{}, payer:{} })).voie === 'article');
  verifier('deux adhérents d’un même payeur anonyme ne sont pas fondus en un', (() => {
    const b = compterAdherents([
      art({ id: 1, user:{}, payer:{} }),
      art({ id: 2, user:{}, payer:{} }),
    ], MAINTENANT);
    return b.personnes === 2;
  })());
  verifier('le payeur seul regroupe bien ses articles sans nom', (() => {
    const b = compterAdherents([
      art({ user:{}, payer:{ email:'seul@exemple.test' } }),
      art({ user:{}, payer:{ email:'SEUL@Exemple.TEST' } }),
    ], MAINTENANT);
    return b.personnes === 1;
  })());

  // --- l'empreinte ne laisse filtrer aucune identité ---
  verifier('l’empreinte ne contient ni nom ni e-mail', (() => {
    const c = identifierPersonne(art()).cle;
    return /^[0-9a-f]{40}$/.test(c) && !/diallo|awa|exemple/i.test(c);
  })());

  // --- date absente ---
  const b6 = compterAdherents([art({ user:{ firstName:'Sans', lastName:'Date' }, order:{} })], MAINTENANT);
  verifier('une adhésion sans date n’est pas comptée comme à jour',
    b6.personnes === 1 && b6.actifs === 0 && b6.sansDate === 1);

  // --- aucun article ---
  const b7 = compterAdherents([], MAINTENANT);
  verifier('sans article, le compte est de zéro sans erreur',
    b7.personnes === 0 && b7.actifs === 0);

  // --- la durée est configurable ---
  process.env.HELLOASSO_DUREE_MOIS = '24';
  verifier('une durée de 24 mois est prise en compte',
    compterAdherents([art({ user:{ firstName:'Deux', lastName:'Ans' }, order:{ date: ilYA(18) } })], MAINTENANT).actifs === 1);
  process.env.HELLOASSO_DUREE_MOIS = '12';
}

/* ------------------------------------------------------------------ */
serie('ADHÉSIONS HELLOASSO — API, pagination et pannes');
{
  process.env.HELLOASSO_CLIENT_ID = 'faux-id';
  process.env.HELLOASSO_CLIENT_SECRET = 'faux-secret';
  process.env.HELLOASSO_ORGANISATION = 'association-de-test';
  const ha = await import('../netlify/functions/lib/helloasso.mjs');
  const { synchroniser, etatAdhesions } =
    await import('../netlify/functions/lib/sync-adhesions.mjs');

  const reinitHA = () => {
    HA.articles.length = 0; HA.appels.length = 0;
    HA.jetons = 0; HA.panne = 0; HA.authRefusee = false; HA.jetonCourt = false;
    ha.oublierJeton();
  };
  const faux = (n, prefixe = 'P') => Array.from({ length: n }, (_, i) => ({
    id: i + 1, type: 'Membership', state: 'Processed',
    order: { date: new Date(Date.now() - 86400000 * 30).toISOString() },
    user: { firstName: prefixe + i, lastName: 'Test' },
    payer: { email: `p${i}@exemple.test` },
  }));

  // --- pagination complète ---
  reinitHA();
  HA.articles.push(...faux(250));
  const lu = await ha.lireArticlesAdhesion();
  verifier('toutes les pages sont lues', lu.articles.length === 250, `${lu.articles.length} articles`);
  verifier('il a fallu plusieurs pages', lu.pages >= 3, `${lu.pages} pages`);
  verifier('la page vide arrête la boucle, pas le jeton de continuation',
    lu.pages === 4, `${lu.pages} pages pour 250 articles par 100`);

  // --- les bons filtres sont demandés ---
  const q = HA.appels[0];
  verifier('seules les adhésions sont demandées', q.tierTypes === 'Membership', q.tierTypes);
  verifier('seuls les articles validés sont demandés',
    /Processed/.test(String(HA.appels[0].itemStates)), String(q.itemStates));
  verifier('les pages sont demandées par cent', q.pageSize === '100', q.pageSize);

  // --- le jeton est réutilisé ---
  verifier('un seul jeton pour toutes les pages', HA.jetons === 1, `${HA.jetons} jeton(s)`);
  await ha.lireArticlesAdhesion();
  verifier('le jeton est réutilisé d’un appel à l’autre', HA.jetons === 1, `${HA.jetons} jeton(s)`);

  // --- synchronisation complète ---
  reinitHA(); BASE.adhesions_helloasso.length = 0;
  BASE.synchronisation_helloasso.length = 0;
  BASE.synchronisation_helloasso.push({ id: 1, statut: 'jamais' });
  HA.articles.push(...faux(120));
  const b = await synchroniser();
  verifier('la synchronisation réussit', b.ok === true, b.motif || '');
  verifier('les personnes sont enregistrées', BASE.adhesions_helloasso.length === 120,
    `${BASE.adhesions_helloasso.length} ligne(s)`);
  verifier('aucun nom ni e-mail n’est stocké',
    !/Test|exemple\.test/.test(JSON.stringify(BASE.adhesions_helloasso)));
  verifier('l’état retient le chiffre',
    BASE.synchronisation_helloasso[0].adherents_actifs === 120);
  verifier('l’état est marqué réussi', BASE.synchronisation_helloasso[0].statut === 'ok');

  // --- panne de l'API : le dernier chiffre est conservé ---
  reinitHA();
  HA.panne = 500;
  const bp = await synchroniser();
  verifier('une panne de l’API est signalée', bp.ok === false && bp.statut === 'echec');
  verifier('le dernier chiffre connu est conservé',
    BASE.synchronisation_helloasso[0].adherents_actifs === 120,
    String(BASE.synchronisation_helloasso[0].adherents_actifs));
  verifier('le compteur ne retombe pas à zéro',
    BASE.synchronisation_helloasso[0].adherents_actifs !== 0);
  verifier('les personnes déjà connues ne sont pas effacées',
    BASE.adhesions_helloasso.length === 120);
  verifier('l’erreur est journalisée sans secret', (() => {
    const e = BASE.synchronisation_helloasso[0].derniere_erreur || '';
    return e.length > 0 && !/faux-secret|faux-id|client_secret/i.test(e);
  })(), BASE.synchronisation_helloasso[0].derniere_erreur);

  // --- l'état public ne laisse filtrer aucune identité ---
  const pub = await etatAdhesions();
  verifier('l’état public donne l’objectif et le reste à faire',
    pub.objectif === 200 && pub.adherents_actifs === 120 && pub.restants === 80);
  verifier('il ne contient aucune donnée nominative',
    !/cle_personne|email|nom|prenom/i.test(JSON.stringify(pub)), JSON.stringify(pub).slice(0, 120));
  verifier('il précise que la source est HelloAsso', pub.source === 'HelloAsso');
  verifier('il porte la période et la date de synchronisation',
    Boolean(pub.periode_debut) && Boolean(pub.derniere_synchronisation));

  // --- le dépassement de l'objectif ne donne pas un reste négatif ---
  BASE.synchronisation_helloasso[0].adherents_actifs = 240;
  const pub2 = await etatAdhesions();
  verifier('au-delà de 200, le reste à faire est zéro, jamais négatif', pub2.restants === 0);
  BASE.synchronisation_helloasso[0].adherents_actifs = 120;

  // --- authentification refusée ---
  reinitHA(); HA.authRefusee = true;
  const ba = await synchroniser();
  verifier('une authentification refusée est signalée proprement',
    ba.ok === false && /authentification/i.test(ba.motif), ba.motif);
  verifier('le secret ne figure pas dans le motif',
    !/faux-secret/.test(JSON.stringify(ba)));

  // --- adhésions supprimées chez HelloAsso ---
  reinitHA();
  HA.articles.push(...faux(60));
  await synchroniser();
  verifier('une adhésion disparue chez HelloAsso disparaît aussi chez nous',
    BASE.adhesions_helloasso.length === 60, `${BASE.adhesions_helloasso.length} ligne(s)`);

  // --- sans configuration, rien n'est tenté ---
  reinitHA();
  const gardes = [process.env.HELLOASSO_CLIENT_ID, process.env.HELLOASSO_CLIENT_SECRET];
  delete process.env.HELLOASSO_CLIENT_ID; delete process.env.HELLOASSO_CLIENT_SECRET;
  verifier('sans identifiants, HelloAsso est déclaré non configuré', !ha.helloassoConfigure());
  const bnc = await synchroniser();
  verifier('et la synchronisation s’arrête sans appeler l’API',
    bnc.ok === false && HA.appels.length === 0);
  [process.env.HELLOASSO_CLIENT_ID, process.env.HELLOASSO_CLIENT_SECRET] = gardes;

  // --- espace d'administration ---
  const { default: admin } = await import('../netlify/functions/admin-adhesions.mjs');
  process.env.SECRET_ADMIN = process.env.SECRET_ADMIN || 'cle-admin-de-test';
  const sansCle = await admin(new Request('https://site.test/api/admin-adhesions'));
  verifier('l’espace d’administration refuse sans clé', sansCle.status === 403);
  const avecCle = await admin(new Request(
    `https://site.test/api/admin-adhesions?cle=${process.env.SECRET_ADMIN}`));
  verifier('il répond avec la clé', avecCle.status === 200);
  const htmlAdmin = await avecCle.text();
  verifier('la page n’est pas indexable', /noindex/.test(htmlAdmin));
  verifier('elle montre l’état de synchronisation', /Synchronisation/.test(htmlAdmin));
  verifier('elle propose d’actualiser', /Actualiser maintenant/.test(htmlAdmin));
  verifier('elle énonce la règle de comptage', /Règle de comptage/.test(htmlAdmin));
  verifier('elle liste les critères d’utilité publique', (() => {
    return ['Intérêt général','Rayonnement','Vie associative','Gouvernance','Ancienneté','Finances']
      .every((c) => htmlAdmin.includes(c));
  })());
  verifier('les critères sont « À vérifier » par défaut',
    (htmlAdmin.match(/À vérifier/g) || []).length >= 7);
  verifier('la clé d’administration ne fuite pas dans la page',
    !htmlAdmin.includes('faux-secret'));
  verifier('aucune donnée nominative sur la page d’administration',
    !/@exemple\.test/.test(htmlAdmin));
}

/* ------------------------------------------------------------------ */
serie('NOUS CONTACTER — validation, envoi et garde-fous');
{
  const messageValide = (sur = {}) => ({
    prenom: 'Awa',
    nom: 'Diallo',
    email: 'awa@exemple.test',
    telephone: '06 11 22 33 44',
    objet: 'Question sur le projet',
    message: 'Bonjour, je voudrais savoir quand les visites sont prévues.',
    cle_idempotence: 'contact-' + Math.random().toString(16).slice(2),
    ...sur,
  });
  const envoyerContact = (d) => contact(requete(d));

  reinitialiser();
  const r = await envoyerContact(messageValide());
  const c = await r.json();
  verifier('un message valide est accepté', r.status === 200 && c.ok === true);
  verifier('une référence lisible est rendue', /^CONTACT-\d{4}-[A-Z0-9]{6}$/.test(c.reference), c.reference);
  verifier('le message est enregistré avant tout envoi', BASE.messages_contact.length === 1);
  verifier('l’adresse IP n’est pas stockée en clair',
    !JSON.stringify(BASE.messages_contact[0]).includes('203.0.113.7')
    && BASE.messages_contact[0].ip_hash.length === 32);

  const recus = APPELS.mails.filter(m => /^Contact —/.test(m.subject));
  verifier('un envoi par adresse interne', recus.length === 2,
    recus.map(m => m.to[0].email).join(', '));
  verifier('les deux adresses internes sont servies',
    recus.map(m => m.to[0].email).sort().join('|')
      === 'bureau@exemple.test|second@exemple.test');
  verifier('chaque message ne part qu’à son destinataire',
    recus.every(m => m.to.length === 1));
  verifier('le prénom et le nom y figurent', recus.every(m => /Awa Diallo/.test(m.htmlContent)));
  verifier('son adresse e-mail y figure', recus.every(m => /awa@exemple\.test/.test(m.htmlContent)));
  verifier('son téléphone y figure', recus.every(m => /06 11 22 33 44/.test(m.htmlContent)));
  verifier('l’objet et le message y figurent',
    recus.every(m => /Question sur le projet/.test(m.htmlContent)
                  && /quand les visites sont prévues/.test(m.htmlContent)));
  verifier('l’objet figure dans le sujet du message',
    recus.every(m => m.subject.includes('Question sur le projet')));
  verifier('« Répondre à » porte l’adresse du visiteur',
    recus.every(m => m.replyTo && m.replyTo.email === 'awa@exemple.test'),
    JSON.stringify(recus[0].replyTo));
  verifier('l’expéditeur reste l’adresse autorisée',
    recus.every(m => m.sender.email === process.env.MAIL_EXPEDITEUR));
  verifier('le visiteur n’est jamais l’expéditeur',
    recus.every(m => m.sender.email !== 'awa@exemple.test'));
  verifier('aucune pièce jointe n’est envoyée',
    recus.every(m => !m.attachment || m.attachment.length === 0));
  verifier('aucune liste d’adhérents ne fuite',
    recus.every(m => !/Tous les engagements/.test(m.htmlContent)));

  // --- validation côté serveur ---
  const fautesDe = async (sur) => {
    reinitialiser();
    const rep = await (await envoyerContact(messageValide(sur))).json();
    return rep.fautes || {};
  };
  verifier('un nom vide est refusé', Boolean((await fautesDe({ nom:'' })).nom));
  verifier('un prénom vide est refusé', Boolean((await fautesDe({ prenom:'' })).prenom));
  verifier('un e-mail invalide est refusé', Boolean((await fautesDe({ email:'pas-un-email' })).email));
  verifier('un objet vide est refusé', Boolean((await fautesDe({ objet:'' })).objet));
  verifier('un objet hors de la liste est refusé',
    Boolean((await fautesDe({ objet:'Objet inventé' })).objet));
  verifier('tous les objets de la liste sont acceptés', await (async () => {
    const { OBJETS_CONTACT } = await import('../netlify/functions/lib/commun.mjs');
    for(const o of OBJETS_CONTACT){
      if(Object.keys(await fautesDe({ objet:o })).length) return false;
    }
    return OBJETS_CONTACT.length >= 4;
  })());
  verifier("« être prévenu de l'ouverture » figure dans la liste fermée", await (async () => {
    const { OBJETS_CONTACT } = await import('../netlify/functions/lib/commun.mjs');
    return OBJETS_CONTACT.some(o => /prévenu.+ouverture/i.test(o));
  })());
  verifier('un téléphone fantaisiste est refusé',
    Boolean((await fautesDe({ telephone:'pas un numéro du tout' })).telephone));
  verifier('le téléphone reste facultatif',
    !Object.keys(await fautesDe({ telephone:'' })).length);
  verifier('un message trop court est refusé', Boolean((await fautesDe({ message:'court' })).message));
  verifier('un nom trop long est refusé', Boolean((await fautesDe({ nom:'A'.repeat(200) })).nom));
  verifier('un prénom trop long est refusé', Boolean((await fautesDe({ prenom:'P'.repeat(200) })).prenom));
  verifier('un message trop long est refusé', Boolean((await fautesDe({ message:'M'.repeat(6000) })).message));
  verifier('un refus de validation n’enregistre rien', BASE.messages_contact.length === 0);
  verifier('un refus de validation n’envoie rien', APPELS.mails.length === 0);

  // --- caractères de contrôle et injection ---
  reinitialiser();
  await envoyerContact(messageValide({ nom:'Dia\u0000\u001fllo', message:'<script>alert(1)</script> et un texte assez long.' }));
  verifier('les caractères de contrôle sont retirés',
    !/[\u0000-\u001f]/.test(BASE.messages_contact[0].nom));
  verifier('le HTML du visiteur est échappé dans l’e-mail',
    APPELS.mails.every(m => !/<script>/.test(m.htmlContent) && /&lt;script&gt;/.test(m.htmlContent)));

  // --- doublons ---
  reinitialiser();
  const cle = 'contact-cle-fixe';
  const r1 = await envoyerContact(messageValide({ cle_idempotence: cle }));
  const avant = APPELS.mails.length;
  const r2 = await envoyerContact(messageValide({ cle_idempotence: cle }));
  const c1 = await r1.json(), c2 = await r2.json();
  verifier('un second envoi avec la même clé ne crée rien', BASE.messages_contact.length === 1);
  verifier('il rend la même référence', c1.reference === c2.reference);
  verifier('il est signalé comme déjà reçu', c2.deja === true);
  verifier('il ne provoque aucun e-mail supplémentaire', APPELS.mails.length === avant);

  // --- piège à robots ---
  reinitialiser();
  const rr = await envoyerContact(messageValide({ site_web:'https://spam.test' }));
  const cr = await rr.json();
  verifier('le piège rempli n’enregistre rien', BASE.messages_contact.length === 0);
  verifier('le piège rempli n’envoie rien', APPELS.mails.length === 0);
  verifier('la réponse au robot imite un succès', rr.status === 200 && cr.ok === true);

  reinitialiser();
  await envoyerContact(messageValide({ duree_saisie_ms: 300 }));
  verifier('un envoi trop rapide est écarté', BASE.messages_contact.length === 0);

  // --- limitation de débit ---
  reinitialiser();
  APPELS.soumissionsRecentes = 5;
  const rl = await envoyerContact(messageValide());
  APPELS.soumissionsRecentes = 0;
  verifier('au-delà du quota horaire, l’envoi est refusé', rl.status === 429);

  // --- panne d’envoi : jamais de fausse confirmation ---
  reinitialiser();
  APPELS.echecMail = true;
  const rp = await envoyerContact(messageValide());
  const cp = await rp.json();
  APPELS.echecMail = false;
  verifier('une panne d’envoi ne confirme pas au visiteur', rp.status === 502 && cp.ok === false);
  verifier('le message est tout de même conservé', BASE.messages_contact.length === 1);
  verifier('la référence est rendue malgré la panne',
    /^CONTACT-\d{4}-[A-Z0-9]{6}$/.test(cp.reference || ''));
  verifier('le motif reste technique, sans secret',
    !/BREVO_API_KEY|api-key/i.test(JSON.stringify(cp)));

  // --- une seule adresse en panne ---
  reinitialiser();
  APPELS.echecPour = 'bureau@exemple.test';
  const rs = await envoyerContact(messageValide());
  APPELS.echecPour = null;
  verifier('si une seule adresse échoue, le visiteur est confirmé', rs.status === 200);
  verifier('et l’autre adresse reçoit bien le message',
    APPELS.mails.some(m => m.to[0].email === 'second@exemple.test'));

  // --- méthode ---
  verifier('la lecture par GET est refusée',
    (await contact(new Request('https://site.test/api/contact'))).status === 405);

  // --- données de test ---
  reinitialiser();
  await envoyerContact(messageValide({ est_test:true }));
  verifier('un message de test est marqué comme tel', BASE.messages_contact[0].est_test === true);
}

/* ------------------------------------------------------------------ */
serie('DESTINATAIRES INTERNES — un envoi par adresse, sans doublon');
{
  const { destinatairesAssociation } = await import('../netlify/functions/lib/commun.mjs');
  const lire = (v) => { process.env.EMAIL_ASSOCIATION = v; return destinatairesAssociation(); };
  const garde = process.env.EMAIL_ASSOCIATION;

  verifier('une seule adresse reste acceptée',
    lire('bureau@exemple.test').join('|') === 'bureau@exemple.test');
  verifier('la virgule sépare les adresses',
    lire('a@x.test,b@x.test').join('|') === 'a@x.test|b@x.test');
  verifier('le point-virgule, l\'espace et le retour à la ligne aussi',
    lire('a@x.test; b@x.test\nc@x.test d@x.test').join('|') === 'a@x.test|b@x.test|c@x.test|d@x.test');
  verifier('l\'ordre de la variable est conservé',
    lire('second@x.test,premier@x.test')[0] === 'second@x.test');
  verifier('un doublon exact est retiré',
    lire('a@x.test, a@x.test').length === 1);
  verifier('un doublon de casse est retiré',
    lire('Bureau@X.test, bureau@x.TEST').length === 1);
  verifier('une adresse mal formée est ignorée',
    lire('a@x.test, pas-une-adresse, b@x.test').join('|') === 'a@x.test|b@x.test');
  verifier('une variable vide ne donne aucun destinataire', lire('').length === 0);
  verifier('les espaces superflus sont retirés',
    lire('  a@x.test ,  b@x.test  ').join('|') === 'a@x.test|b@x.test');

  process.env.EMAIL_ASSOCIATION = garde;
  reinitialiser();
  const r = await engagement(requete(engagementValide({ email:'duo@exemple.test' })));
  verifier('engagement enregistré', r.status === 200);

  const pour = (a) => APPELS.mails.filter((m) => m.to.some((d) => d.email === a));
  const premier = pour('bureau@exemple.test');
  const second  = pour('second@exemple.test');

  verifier('la première adresse reçoit exactement un message', premier.length === 1,
    `${premier.length} message(s)`);
  verifier('la seconde adresse reçoit exactement un message', second.length === 1,
    `${second.length} message(s)`);
  verifier('chaque message ne part qu\'à son destinataire',
    premier[0].to.length === 1 && second[0].to.length === 1);

  for (const [nom, m] of [['la première', premier[0]], ['la seconde', second[0]]]) {
    verifier(`${nom} reçoit le détail du nouvel engagement`, /Ndiaye|Aminata/.test(m.htmlContent));
    verifier(`${nom} reçoit le récapitulatif à date`,
      /Tous les engagements enregistrés/.test(m.htmlContent) && /Arrêté au /.test(m.htmlContent));
    verifier(`${nom} reçoit le CSV, joint une seule fois`,
      Array.isArray(m.attachment) && m.attachment.length === 1
      && /^engagements-zawiya-\d{4}-\d{2}-\d{2}\.csv$/.test(m.attachment[0].name));
  }
  verifier('les deux reçoivent exactement le même contenu',
    premier[0].htmlContent === second[0].htmlContent
    && premier[0].subject === second[0].subject
    && premier[0].attachment[0].content === second[0].attachment[0].content);

  verifier('au total, trois messages : les deux du bureau et celui de l\'adhérent',
    APPELS.mails.length === 3, APPELS.mails.length + ' message(s)');
  verifier('l\'adhérent reçoit toujours son accusé, à lui seul', (() => {
    const sien = pour('duo@exemple.test');
    return sien.length === 1 && sien[0].to.length === 1
      && (!sien[0].attachment || sien[0].attachment.length === 0)
      && !/Tous les engagements/.test(sien[0].htmlContent);
  })());

  const jAssoc = BASE.journal_notifications.filter((j) => j.modele === 'engagement_association');
  verifier('le journal porte une ligne par destinataire', jAssoc.length === 2,
    jAssoc.map((j) => j.destinataire).join(', '));
  verifier('chaque ligne nomme une seule adresse',
    jAssoc.every((j) => !j.destinataire.includes(',')));
  verifier('les deux adresses sont journalisées',
    jAssoc.map((j) => j.destinataire).sort().join('|')
      === 'bureau@exemple.test|second@exemple.test');
  verifier('chaque ligne garde la référence du fournisseur',
    jAssoc.every((j) => Boolean(j.reference_fournisseur)),
    jAssoc.map((j) => j.reference_fournisseur).join(', '));
  verifier('les références diffèrent d\'un destinataire à l\'autre',
    jAssoc[0].reference_fournisseur !== jAssoc[1].reference_fournisseur);
  verifier('l\'expéditeur est inchangé',
    premier[0].sender.email === process.env.MAIL_EXPEDITEUR
    && second[0].sender.email === process.env.MAIL_EXPEDITEUR);

  // Une adresse refusée par le fournisseur ne doit pas priver l'autre.
  reinitialiser();
  APPELS.echecPour = 'bureau@exemple.test';
  await engagement(requete(engagementValide({ email:'solo@exemple.test' })));
  APPELS.echecPour = null;

  verifier('une adresse refusée n\'empêche pas l\'autre de recevoir',
    APPELS.mails.some((m) => m.to[0].email === 'second@exemple.test'));
  verifier('l\'adhérent reçoit son accusé malgré ce refus',
    APPELS.mails.some((m) => m.to[0].email === 'solo@exemple.test'));
  verifier('le journal distingue l\'adresse en échec de celle qui a abouti', (() => {
    const j = BASE.journal_notifications.filter((x) => x.modele === 'engagement_association');
    const ko = j.find((x) => x.destinataire === 'bureau@exemple.test');
    const ok = j.find((x) => x.destinataire === 'second@exemple.test');
    return j.length === 2 && ko?.statut === 'echec' && ok?.statut === 'envoye';
  })());
  verifier('le motif du refus est conservé, sans secret',
    BASE.journal_notifications.some(
      (x) => x.statut === 'echec' && /brevo 400/.test(x.derniere_erreur || '')
             && !/api-key|BREVO_API_KEY/i.test(x.derniere_erreur || '')));
}

/* ------------------------------------------------------------------ */
serie('E-MAIL À L\'ASSOCIATION — pièce jointe et cloisonnement');
{
  reinitialiser();
  const r = await engagement(requete(engagementValide({ email:'nouvelle@exemple.test' })));
  verifier('engagement enregistré', r.status === 200);

  const pourAssoc = APPELS.mails.find(m => m.to[0].email === 'bureau@exemple.test');
  const pourParticipant = APPELS.mails.find(m => m.to[0].email === 'nouvelle@exemple.test');

  verifier('le bureau reçoit une pièce jointe',
    Array.isArray(pourAssoc.attachment) && pourAssoc.attachment.length === 1);
  verifier('la pièce jointe est un CSV daté',
    /^engagements-zawiya-\d{4}-\d{2}-\d{2}\.csv$/.test(pourAssoc.attachment[0].name),
    pourAssoc.attachment[0].name);

  const contenu = Buffer.from(pourAssoc.attachment[0].content, 'base64').toString('utf8');
  verifier('la pièce jointe contient le BOM', contenu.charCodeAt(0) === 0xFEFF);
  verifier('la pièce jointe contient le nouvel engagement', contenu.includes('Ndiaye') || contenu.includes('Aminata'));
  verifier('le récapitulatif figure dans le message',
    /Tous les engagements enregistrés/.test(pourAssoc.htmlContent));
  verifier('le récapitulatif est horodaté', /Arrêté au /.test(pourAssoc.htmlContent));
  verifier('le récapitulatif précise la périodicité', /périodicité mensuelle/.test(pourAssoc.htmlContent));
  verifier('plus aucun lien « tableau de suivi »',
    !/tableau de suivi/i.test(pourAssoc.htmlContent) && !/github/i.test(pourAssoc.htmlContent));

  verifier('le participant ne reçoit AUCUNE pièce jointe',
    !pourParticipant.attachment || pourParticipant.attachment.length === 0);
  verifier('le participant ne voit que ses informations',
    !/Tous les engagements/.test(pourParticipant.htmlContent));
  verifier('le participant ne voit aucune autre référence',
    (pourParticipant.htmlContent.match(/ZAWIYA-\d{4}-[A-Z0-9]{6}/g) || [])
      .every((v, _, t) => v === t[0]));

  // les lignes de test ne doivent jamais entrer dans l'export réel
  reinitialiser();
  BASE.engagements.push({ id:'t1', reference:'TEST-X', prenom:'Faux', nom:'TEST',
    email:'faux@exemple.test', est_test:true, montant_mensuel_declare:999,
    devise:'EUR', duree_mois:24, total_previsionnel:23976, forfait:'gold' });
  await engagement(requete(engagementValide({ email:'reel@exemple.test' })));
  const assoc2 = APPELS.mails.find(m => m.to[0].email === 'bureau@exemple.test');
  const csv2 = Buffer.from(assoc2.attachment[0].content, 'base64').toString('utf8');
  verifier('les engagements de test sont exclus du CSV', !csv2.includes('TEST-X'));
  verifier('les engagements de test sont exclus du récapitulatif',
    !assoc2.htmlContent.includes('23 976') && !assoc2.htmlContent.includes('999'));
}

/* ------------------------------------------------------------------ */
serie('GÉOCODAGE');
{
  reinitialiser();
  const { geocoder } = await import('../netlify/functions/lib/geocodage.mjs');
  const p1 = await geocoder({ adresse:'12 rue de Paris', code_postal:'93100', ville:'Montreuil' });
  verifier('adresse géocodée', p1 && p1.latitude === 48.861 && p1.longitude === 2.441);
  verifier('la requête contient rue et ville', APPELS.geocodages[0].includes('Montreuil'));

  APPELS.geocodageEnPanne = true;
  const p2 = await geocoder({ adresse:'x', code_postal:'75001', ville:'Paris' });
  verifier('une panne du service ne lève pas d\'erreur', p2 === null);
  APPELS.geocodageEnPanne = false;

  const p3 = await geocoder({});
  verifier('une adresse vide ne déclenche aucun appel', p3 === null);

  // à la création d'une fiche
  reinitialiser();
  await dahira(requete({
    nom:'Dahira Geo', ville:'Montreuil', code_postal:'93100', lieu_activites:'12 rue de Paris',
    responsable_nom:'R', responsable_email:'r@exemple.test',
    consentement_publication:true, cle_idempotence:'g1', duree_saisie_ms:9000,
  }, 'https://site.test/api/dahira'));
  verifier('une nouvelle fiche est positionnée sur la carte',
    BASE.dahiras[0].latitude === 48.861 && BASE.dahiras[0].longitude === 2.441);
}

/* ------------------------------------------------------------------ */
serie('MODIFICATION D\'UNE FICHE DAHIRA');
{
  const { createHash } = await import('node:crypto');
  const { default: modif } = await import('../netlify/functions/dahira-modification.mjs');
  const condenser = (j) => createHash('sha256').update(String(j)).digest('hex');
  const poster = (corps) => new Request('https://site.test/api/dahira-modification', {
    method:'POST', headers:{ 'Content-Type':'application/json', 'x-nf-client-connection-ip':'203.0.113.9' },
    body: JSON.stringify(corps),
  });

  function ficheDeBase(){
    reinitialiser();
    BASE.dahiras.push({
      id:'d-1', reference:'DAHIRA-2026-AAA111', nom:'Dahira Nasrul Ilm', ville:'Montreuil',
      code_postal:'93100', lieu_activites:'12 rue de Paris', responsable_nom:'Moussa',
      responsable_email:'resp@exemple.test', responsable_telephone:'0600000000',
      contact_public_telephone:'0611111111', contact_public_autorise:true,
      statut:'Publiée', est_test:false, latitude:48.86, longitude:2.44,
    });
  }

  // --- une adresse qui ne correspond pas ne déclenche aucun envoi ---
  ficheDeBase();
  let r = await modif(poster({ action:'demander', voie:'par_email',
    nom:'Dahira Nasrul Ilm', ville:'Montreuil', email:'pirate@exemple.test', duree_saisie_ms:9000 }));
  let c = await r.json();
  verifier('mauvaise adresse : aucun lien envoyé', APPELS.mails.length === 0);
  verifier('mauvaise adresse : aucune demande créée', (BASE.dahiras_modifications || []).length === 0);
  verifier('la réponse ne révèle rien', c.ok === true && /Si cette Dahira est référencée/.test(c.message));

  // --- la bonne adresse reçoit le lien ---
  ficheDeBase();
  r = await modif(poster({ action:'demander', voie:'par_email',
    nom:'Dahira Nasrul Ilm', ville:'Montreuil', email:'resp@exemple.test', duree_saisie_ms:9000 }));
  c = await r.json();
  verifier('bonne adresse : un lien part', APPELS.mails.length === 1);
  verifier('le lien va à l\'adresse enregistrée', APPELS.mails[0].to[0].email === 'resp@exemple.test');
  verifier('la réponse reste identique', /Si cette Dahira est référencée/.test(c.message));

  const lien = APPELS.mails[0].textContent.match(/\?t=([a-f0-9]+)/);
  verifier('le message contient un jeton', Boolean(lien), lien ? lien[1].slice(0,12) + '…' : '');
  const jeton = lien[1];
  const demande = BASE.dahiras_modifications[0];
  verifier('le jeton n\'est pas stocké en clair',
    !JSON.stringify(demande).includes(jeton) && demande.jeton_hash === condenser(jeton));
  verifier('le jeton a une date d\'expiration', Boolean(demande.jeton_expire_le));
  verifier('la fiche publiée n\'a pas bougé',
    BASE.dahiras[0].ville === 'Montreuil' && BASE.dahiras[0].responsable_email === 'resp@exemple.test');

  // --- le formulaire s'ouvre avec le bon jeton, pas avec un faux ---
  r = await modif(new Request('https://site.test/api/dahira-modification?t=' + jeton));
  const page = await r.text();
  verifier('le formulaire s\'ouvre avec le jeton', r.status === 200 && page.includes('Dahira Nasrul Ilm'));
  verifier('le formulaire est pré-rempli', page.includes('value="12 rue de Paris"'));
  verifier('la page est exclue des moteurs', /noindex/.test(page));
  r = await modif(new Request('https://site.test/api/dahira-modification?t=' + 'f'.repeat(48)));
  verifier('un faux jeton est rejeté', r.status === 400);

  // --- soumission sans changement d'adresse e-mail ---
  r = await modif(poster({ action:'soumettre', jeton,
    lieu_activites:'45 avenue de la République', code_postal:'93170', ville:'Bagnolet',
    responsable_telephone:'0600000000', contact_public_telephone:'0622222222',
    contact_public_autorise:true, nouvel_email:'' }));
  c = await r.json();
  verifier('la demande est acceptée', r.status === 200 && c.ok);
  const d2 = BASE.dahiras_modifications[0];
  verifier('seuls les champs modifiés sont enregistrés',
    d2.n_ville === 'Bagnolet' && d2.n_code_postal === '93170' && d2.n_responsable_telephone === null);
  verifier('la nouvelle position est calculée', d2.n_latitude === 48.861);
  verifier('le statut passe à « à valider »', d2.statut === 'a_valider');
  verifier('le jeton est neutralisé', d2.jeton_hash === null && d2.jeton_utilise === true);
  verifier('la fiche publiée reste inchangée',
    BASE.dahiras[0].ville === 'Montreuil' && BASE.dahiras[0].code_postal === '93100');
  verifier('le bureau est prévenu',
    APPELS.mails.some(m => m.to[0].email === 'bureau@exemple.test' && /valider/i.test(m.subject)));

  // --- le lien ne resert pas ---
  r = await modif(poster({ action:'soumettre', jeton, ville:'Pantin' }));
  verifier('le lien ne peut pas resservir', r.status === 410);

  // --- changement d'adresse e-mail ---
  ficheDeBase();
  await modif(poster({ action:'demander', voie:'par_email',
    nom:'Dahira Nasrul Ilm', ville:'Montreuil', email:'resp@exemple.test', duree_saisie_ms:9000 }));
  const jeton2 = APPELS.mails[0].textContent.match(/\?t=([a-f0-9]+)/)[1];
  APPELS.mails.length = 0;
  r = await modif(poster({ action:'soumettre', jeton: jeton2,
    ville:'Montreuil', nouvel_email:'nouveau@exemple.test' }));
  c = await r.json();
  verifier('un changement d\'adresse est accepté', r.status === 200 && c.ok);
  const d3 = BASE.dahiras_modifications[0];
  verifier('le statut attend la confirmation', d3.statut === 'email_a_verifier');
  verifier('l\'adresse n\'est pas encore confirmée', d3.email_verifie === false);
  verifier('un message part vers la NOUVELLE adresse',
    APPELS.mails.some(m => m.to[0].email === 'nouveau@exemple.test'));
  verifier('le jeton de confirmation n\'est pas stocké en clair', (() => {
    const m = APPELS.mails.find(x => x.to[0].email === 'nouveau@exemple.test');
    const j = m.textContent.match(/\?v=([a-f0-9]+)/)[1];
    return d3.jeton_email_hash === condenser(j) && !JSON.stringify(d3).includes(j);
  })());

  const jetonMail = APPELS.mails.find(m => m.to[0].email === 'nouveau@exemple.test')
    .textContent.match(/\?v=([a-f0-9]+)/)[1];
  r = await modif(new Request('https://site.test/api/dahira-modification?v=' + jetonMail));
  const pageConf = await r.text();
  verifier('la confirmation aboutit', r.status === 200 && /confirmée/i.test(pageConf));
  verifier('l\'adresse est marquée confirmée', BASE.dahiras_modifications[0].email_verifie === true);
  verifier('le statut passe à « à valider »', BASE.dahiras_modifications[0].statut === 'a_valider');
  verifier('la fiche publiée garde encore l\'ancienne adresse',
    BASE.dahiras[0].responsable_email === 'resp@exemple.test');
  r = await modif(new Request('https://site.test/api/dahira-modification?v=' + jetonMail));
  verifier('le lien de confirmation ne resert pas', r.status === 400);

  // --- voie « sans accès à l'e-mail » ---
  ficheDeBase();
  r = await modif(poster({ action:'demander', voie:'sans_acces_email',
    nom:'Dahira Nasrul Ilm', ville:'Montreuil',
    email_contact:'autre@exemple.test', telephone_contact:'0700000000',
    explication:'Je suis le nouveau responsable', duree_saisie_ms:9000 }));
  c = await r.json();
  verifier('la demande manuelle est acceptée', r.status === 200 && c.ok);
  verifier('aucun lien automatique n\'est envoyé',
    !APPELS.mails.some(m => /\?t=[a-f0-9]+/.test(m.textContent || '')));
  verifier('le bureau est alerté de vérifier l\'identité',
    APPELS.mails.some(m => m.to[0].email === 'bureau@exemple.test'
      && /Vérifiez son identité/i.test(m.htmlContent)));
  verifier('la demande est tracée pour l\'historique',
    BASE.dahiras_modifications[0].origine === 'validation_manuelle');

  // --- robots et champs manquants ---
  ficheDeBase();
  r = await modif(poster({ action:'demander', voie:'par_email', nom:'x', ville:'y',
    email:'resp@exemple.test', site_web:'http://spam.test', duree_saisie_ms:9000 }));
  verifier('le piège anti-robot répond sans rien faire',
    (await r.json()).ignore === true && APPELS.mails.length === 0);
  r = await modif(poster({ action:'demander', voie:'par_email', duree_saisie_ms:9000 }));
  c = await r.json();
  verifier('les champs obligatoires sont exigés', r.status === 422 && c.fautes.nom && c.fautes.ville);
}

/* ------------------------------------------------------------------ */
console.log('\n' + '─'.repeat(60));
// =====================================================================
//  DIAGNOSTIC DES ENVOIS
//  Le journal du site ne sait que si Brevo a accepté la demande. Cette
//  page doit dire ce qu'il est advenu ensuite — sans quoi « envoyé »
//  continuera de passer pour « reçu ».
// =====================================================================
{
  const { default: diagnostic } = await import('../netlify/functions/diagnostic-envois.mjs');
  const appel = (cle) => new Request(`https://site.test/api/diagnostic-envois?cle=${cle}`);

  reinitialiser();
  process.env.SECRET_ADMIN = 'cle-admin-de-test';
  process.env.EMAIL_ASSOCIATION = 'bureau@assoc.test, second@assoc.test';

  let r = await diagnostic(appel('mauvaise'));
  verifier('diagnostic : clé refusée', r.status === 403);

  APPELS.bloquees = ['second@assoc.test'];
  APPELS.evenements = {
    'bureau@assoc.test': [{ date: '2026-11-04T21:54:00Z', event: 'delivered', subject: 'Nouvel engagement' }],
  };
  BASE.journal_notifications.push(
    { cree_le: '2026-11-04T21:54:33Z', destinataire: 'bureau@assoc.test',
      modele: 'engagement_association', statut: 'envoye', tentatives: 1,
      reference_fournisseur: '<abc@smtp-relay.mailin.fr>', derniere_erreur: null },
    { cree_le: '2026-11-04T21:54:33Z', destinataire: 'second@assoc.test',
      modele: 'engagement_association', statut: 'envoye', tentatives: 1,
      reference_fournisseur: '<def@smtp-relay.mailin.fr>', derniere_erreur: null });

  r = await diagnostic(appel('cle-admin-de-test'));
  const html = await r.text();
  verifier('diagnostic : page servie', r.status === 200);
  verifier('les deux adresses configurées sont interrogées',
    APPELS.brevoConsultations.includes('bureau@assoc.test')
    && APPELS.brevoConsultations.includes('second@assoc.test'));
  verifier('une remise confirmée est annoncée comme telle', /remise confirmée/.test(html));
  verifier('une adresse bloquée est signalée', /bloquée/.test(html)
    && /courrier indésirable/.test(html));
  verifier('la page distingue accepté et reçu',
    /Accepté n.est pas reçu/.test(html));
  verifier('la clé Brevo n\'apparaît jamais dans la page',
    !html.includes(process.env.BREVO_API_KEY));
  verifier('la clé d\'administration n\'apparaît jamais dans la page',
    !html.includes(process.env.SECRET_ADMIN));
  verifier('la page refuse d\'être indexée', /noindex/.test(html));

  // Sans adresse configurée, le silence serait pire que l'alerte.
  reinitialiser();
  process.env.EMAIL_ASSOCIATION = '';
  r = await diagnostic(appel('cle-admin-de-test'));
  verifier('absence de destinataire signalée en clair',
    /EMAIL_ASSOCIATION est vide/.test(await r.text()));
  process.env.EMAIL_ASSOCIATION = 'bureau@assoc.test, second@assoc.test';
}


/* =====================================================================
   DEMANDES DE PARTENARIAT
   ---------------------------------------------------------------------
   Le parcours doit rester étanche à celui des engagements : aucune
   écriture dans `engagements`, aucun rappel déclenché, aucun compteur
   touché. Et il ne doit jamais promettre ce que l'association n'a pas.
   ===================================================================== */
{
  console.log('\nDEMANDES DE PARTENARIAT');
  const { default: partenariat } = await import('../netlify/functions/partenariat.mjs');
  const envoi = (corps) => new Request('https://site.test/api/partenariat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corps),
  });
  const socle = {
    profil: 'fondation', organisme: 'Fondation Essai',
    contact_prenom: 'Awa', contact_nom: 'DIALLO', email: 'awa@exemple.test',
    consentement_donnees: true,
  };

  // --- une demande de documents, sans le moindre montant
  reinitialiser();
  let r = await partenariat(envoi({ ...socle, objets: ['documents'],
    documents: ['dossier_projet', 'statuts'], cle_idempotence: 'c1' }));
  let c = await r.json();
  verifier('demande de documents sans montant : acceptée', r.status === 200 && c.ok === true);
  verifier('une référence unique est attribuée', /^PARTENAIRE-\d{4}-[A-Z2-9]{6}$/.test(c.reference || ''), c.reference);
  verifier('la demande est écrite dans sa propre table', BASE.demandes_partenariat.length === 1);
  verifier('aucun engagement mensuel n\'est créé', BASE.engagements.length === 0);
  verifier('aucun rappel n\'est déclenché', BASE.rappels.length === 0);
  let enr = BASE.demandes_partenariat[0];
  verifier('le montant reste vide', enr.montant_propose === null && enr.montant_a_discuter === false);
  verifier('le statut de départ est « Nouvelle demande »', enr.statut === 'Nouvelle demande');
  verifier('les montants du bureau ne sont pas préremplis',
    enr.montant_confirme === undefined && enr.montant_recu === undefined);

  // --- les deux messages partent, et disent la vérité
  const auBureau = APPELS.mails.find(m => m.to.some(d => /assoc\.test/.test(d.email)));
  const auDemandeur = APPELS.mails.find(m => m.to.some(d => d.email === 'awa@exemple.test'));
  verifier('le bureau est notifié', Boolean(auBureau));
  verifier('les destinataires internes sont ceux déjà configurés, sans ajout',
    auBureau && auBureau.to.map(d => d.email).sort().join(',')
      === 'bureau@assoc.test,second@assoc.test');
  verifier('le demandeur reçoit un accusé', Boolean(auDemandeur));
  verifier('l\'accusé porte la référence',
    auDemandeur && auDemandeur.htmlContent.includes(c.reference));
  verifier('l\'accusé ne promet aucun document inexistant',
    auDemandeur && /après examen de votre demande/.test(auDemandeur.htmlContent));
  verifier('l\'accusé exclut tout rendement ou avantage fiscal',
    auDemandeur && /aucun rendement/.test(auDemandeur.htmlContent)
      && /avantage fiscal/.test(auDemandeur.htmlContent));
  verifier('l\'accusé dit qu\'aucun paiement n\'a lieu',
    auDemandeur && /[Aa]ucun paiement n.est effectué/.test(auDemandeur.htmlContent));
  verifier('l\'accusé dit que personne n\'est inscrit aux rappels',
    auDemandeur && /aucun rappel mensuel/.test(auDemandeur.htmlContent));
  verifier('le demandeur ne voit aucune autre demande',
    auDemandeur && !/PARTENAIRE-(?!.*' + '')/.test(
      auDemandeur.htmlContent.replace(new RegExp(c.reference, 'g'), '')));

  // --- proposition en euros
  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['soutien_financier'],
    montant_propose: '50000', devise: 'EUR', rythme: 'ponctuel',
    periode: 'premier trimestre 2027', cle_idempotence: 'c2' }));
  c = await r.json();
  enr = BASE.demandes_partenariat[0];
  verifier('proposition en euros enregistrée',
    r.status === 200 && Number(enr.montant_propose) === 50000 && enr.devise === 'EUR');
  let m = APPELS.mails.find(x => x.to.some(d => /assoc\.test/.test(d.email)));
  verifier('le montant et la devise figurent dans la notification',
    m && /50\s?000\s?€/.test(m.htmlContent.replace(/&nbsp;| | /g, ' ')), 'EUR');
  verifier('la notification rappelle qu\'aucun encaissement n\'a eu lieu',
    m && /n.a été encaissé/.test(m.htmlContent));

  // --- proposition en francs CFA
  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['soutien_financier'],
    montant_propose: '2500000', devise: 'XOF', cle_idempotence: 'c3' }));
  enr = BASE.demandes_partenariat[0];
  m = APPELS.mails.find(x => x.to.some(d => /assoc\.test/.test(d.email)));
  verifier('proposition en FCFA enregistrée', Number(enr.montant_propose) === 2500000 && enr.devise === 'XOF');
  verifier('la notification affiche FCFA et non l\'euro',
    m && /FCFA/.test(m.htmlContent) && !/2\s?500\s?000\s?€/.test(m.htmlContent));

  // --- aucun montant minimum pour prendre contact
  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['soutien_financier'],
    montant_propose: '1', devise: 'EUR', cle_idempotence: 'c4' }));
  verifier('aucun montant minimum : 1 € est accepté', r.status === 200);

  // --- « montant à discuter »
  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['soutien_financier'],
    montant_a_discuter: true, montant_propose: '999', devise: 'EUR', cle_idempotence: 'c5' }));
  enr = BASE.demandes_partenariat[0];
  verifier('« montant à discuter » efface le chiffre saisi',
    enr.montant_a_discuter === true && enr.montant_propose === null);

  // --- soutien en nature : la description est indispensable
  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['soutien_nature'], cle_idempotence: 'c6' }));
  c = await r.json();
  verifier('soutien en nature sans description : refusé',
    r.status === 422 && Boolean(c.fautes && c.fautes.nature_description));
  verifier('rien n\'est enregistré en cas de refus', BASE.demandes_partenariat.length === 0);

  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['soutien_nature'],
    nature_description: 'Un local de 200 m² à Poissy', cle_idempotence: 'c7' }));
  verifier('soutien en nature décrit : accepté', r.status === 200);
  verifier('la description parvient au bureau',
    APPELS.mails.some(x => /200 m²/.test(x.htmlContent)));

  // --- validations
  reinitialiser();
  r = await partenariat(envoi({ ...socle, email: 'pas-une-adresse', objets: ['documents'] }));
  c = await r.json();
  verifier('e-mail invalide : refusé', r.status === 422 && Boolean(c.fautes.email));

  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: [] }));
  c = await r.json();
  verifier('aucun objet choisi : refusé', r.status === 422 && Boolean(c.fautes.objets));

  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['documents'], consentement_donnees: false }));
  c = await r.json();
  verifier('sans consentement : refusé', r.status === 422 && Boolean(c.fautes.consentement_donnees));

  reinitialiser();
  r = await partenariat(envoi({ ...socle, profil: 'inventé', objets: ['documents'] }));
  c = await r.json();
  verifier('profil inconnu : refusé', r.status === 422 && Boolean(c.fautes.profil));

  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['documents'],
    documents: ['autre'], cle_idempotence: 'c8' }));
  c = await r.json();
  verifier('« autre document » sans précision : refusé',
    r.status === 422 && Boolean(c.fautes.autre_document));

  // --- une valeur inventée côté navigateur est écartée en silence
  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['documents', 'rachat_du_batiment'],
    documents: ['statuts', 'plan_secret'], cle_idempotence: 'c9' }));
  enr = BASE.demandes_partenariat[0];
  verifier('un objet inventé est écarté sans faire échouer l\'envoi',
    r.status === 200 && JSON.stringify(enr.objets) === JSON.stringify(['documents']));
  verifier('un document inventé est écarté',
    JSON.stringify(enr.documents) === JSON.stringify(['statuts']));

  // --- double envoi
  reinitialiser();
  await partenariat(envoi({ ...socle, objets: ['documents'], cle_idempotence: 'meme-cle' }));
  r = await partenariat(envoi({ ...socle, objets: ['documents'], cle_idempotence: 'meme-cle' }));
  c = await r.json();
  verifier('même clé d\'idempotence : aucun doublon',
    BASE.demandes_partenariat.length === 1 && c.deja === true);

  // --- piège à robots
  reinitialiser();
  r = await partenariat(envoi({ ...socle, objets: ['documents'], site_web: 'http://spam.test' }));
  c = await r.json();
  verifier('piège rempli : réponse neutre, rien enregistré',
    r.status === 200 && c.ignore === true && BASE.demandes_partenariat.length === 0);
  verifier('piège rempli : aucun message envoyé', APPELS.mails.length === 0);

  // --- panne du fournisseur d'e-mails : la demande survit
  reinitialiser();
  APPELS.echecMail = true;
  r = await partenariat(envoi({ ...socle, objets: ['documents'], cle_idempotence: 'c10' }));
  verifier('panne d\'e-mail : la demande est quand même enregistrée',
    r.status === 200 && BASE.demandes_partenariat.length === 1);
  verifier('panne d\'e-mail : l\'échec est journalisé',
    BASE.journal_notifications.some(j => j.type_objet === 'partenariat' && j.statut === 'echec'));
  APPELS.echecMail = false;

  // --- export CSV
  const { fabriquerCSVPartenariats, nomFichierCSVPartenariats } =
    await import('../netlify/functions/lib/csv.mjs');
  reinitialiser();
  await partenariat(envoi({ ...socle, objets: ['soutien_financier'],
    montant_propose: '12000', devise: 'EUR', cle_idempotence: 'c11' }));
  await partenariat(envoi({ ...socle, email: 'essai@exemple.test',
    objets: ['documents'], est_test: true, cle_idempotence: 'c12' }));
  const reelles = BASE.demandes_partenariat.filter(l => !l.est_test);
  const csv = fabriquerCSVPartenariats(reelles);
  const lignesCSV = csv.split('\r\n');
  verifier('le CSV porte le BOM attendu par Excel', csv.charCodeAt(0) === 0xFEFF);
  verifier('le CSV sépare les champs par un point-virgule', lignesCSV[0].split(';').length > 20);
  verifier('les trois montants sont trois colonnes distinctes',
    ['"Montant proposé"', '"Montant confirmé"', '"Montant réellement reçu"']
      .every(col => lignesCSV[0].includes(col)));
  verifier('les demandes d\'essai sont exclues du CSV',
    !csv.includes('essai@exemple.test') && lignesCSV.length === 3);
  verifier('le fichier CSV est daté et nommé à part',
    /^partenariats-zawiya-\d{4}-\d{2}-\d{2}\.csv$/.test(nomFichierCSVPartenariats()));
  verifier('une formule n\'est jamais exécutable dans le tableur', (() => {
    const piege = fabriquerCSVPartenariats([{ reference: 'X', contact_nom: '=1+1', objets: [], documents: [] }]);
    return piege.includes("'=1+1") || !piege.includes(';=1+1');
  })());

  // --- la page de suivi
  const { default: suivi } = await import('../netlify/functions/admin-partenariats.mjs');
  const appelSuivi = (cle, extra = '') => new Request(
    `https://site.test/api/partenariats-suivi?cle=${encodeURIComponent(cle)}${extra}`);
  r = await suivi(appelSuivi('mauvaise-cle'));
  verifier('page de suivi : sans la bonne clé, 403', r.status === 403);
  r = await suivi(appelSuivi('cle-admin-de-test'));
  const htmlSuivi = await r.text();
  verifier('page de suivi : accessible avec la clé', r.status === 200);
  verifier('page de suivi : refuse d\'être indexée', /noindex/.test(htmlSuivi));
  verifier('page de suivi : interdit la mise en cache',
    /no-store/.test(r.headers.get('Cache-Control') || ''));
  verifier('page de suivi : distingue proposé, confirmé et reçu',
    /Total proposé/.test(htmlSuivi) && /Total confirmé/.test(htmlSuivi)
      && /Total réellement reçu/.test(htmlSuivi));
  verifier('page de suivi : rappelle qu\'un soutien confirmé n\'est pas un encaissement',
    /ne constitue pas\s*\n?\s*un encaissement/.test(htmlSuivi));
  verifier('page de suivi : la clé n\'apparaît pas en clair dans le texte',
    !htmlSuivi.includes(process.env.BREVO_API_KEY));
  verifier('page de suivi : les six statuts sont proposés',
    ['Nouvelle demande', 'À contacter', 'Échange en cours',
     'Documents transmis', 'Soutien confirmé', 'Clôturée']
      .every(st => htmlSuivi.includes(st)));

  // changement de statut, et refus d'un statut inventé
  const idDemande = BASE.demandes_partenariat[0].id;
  const poster = (corps) => new Request(
    'https://site.test/api/partenariats-suivi?cle=cle-admin-de-test',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
  r = await suivi(poster({ id: idDemande, statut: 'À contacter' }));
  verifier('suivi : le statut se met à jour',
    r.status === 200 && BASE.demandes_partenariat[0].statut === 'À contacter');
  r = await suivi(poster({ id: idDemande, statut: 'Statut imaginaire' }));
  verifier('suivi : un statut inconnu est refusé', r.status === 422);
  r = await suivi(poster({ id: idDemande, montant_recu: '7500', devise_confirmee: 'EUR' }));
  verifier('suivi : le montant réellement reçu se saisit à part',
    r.status === 200 && Number(BASE.demandes_partenariat[0].montant_recu) === 7500
      && BASE.demandes_partenariat[0].montant_propose !== BASE.demandes_partenariat[0].montant_recu);
  r = await suivi(poster({ id: idDemande, montant_recu: '' }));
  verifier('suivi : vider un montant ne le remplace pas par zéro',
    r.status === 200 && BASE.demandes_partenariat[0].montant_recu === null);
  r = await suivi(poster({ id: idDemande, montant_recu: 'beaucoup' }));
  verifier('suivi : un montant illisible est refusé', r.status === 422);

  // --- les données publiques restent muettes sur les partenaires
  const { default: publiques } = await import('../netlify/functions/donnees-publiques.mjs');
  reinitialiser();
  await partenariat(envoi({ ...socle, objets: ['soutien_financier'],
    montant_propose: '900000', devise: 'EUR', cle_idempotence: 'c13' }));
  const pub = await (await publiques(new Request('https://site.test/api/donnees-publiques'))).json();
  const texte = JSON.stringify(pub);
  verifier('API publique : aucun nom ni e-mail de partenaire',
    !texte.includes('awa@exemple.test') && !texte.includes('DIALLO')
      && !texte.includes('Fondation Essai'));
  verifier('API publique : aucun montant de partenariat',
    !texte.includes('900000') && !texte.includes('900 000'));
  verifier('API publique : aucune référence de partenariat',
    !/PARTENAIRE-/.test(texte));
  verifier('les propositions n\'entrent pas dans le compteur des engagements',
    pub.engagements_enregistres === 0 && (pub.mensuel_declare_total || 0) === 0);
}


/* =====================================================================
   MODE TEST — garde-fou des envois
   =====================================================================
   Le danger principal n'est pas qu'un essai soit comptabilisé : les vues
   l'excluent déjà. C'est qu'un essai fasse PARTIR quelque chose — un
   message vers le bureau, ou pire, le fichier des vrais participants
   vers une boîte d'essai. Cette série porte là-dessus.
   ===================================================================== */
serie('MODE TEST — aucune adresse configurée');
{
  reinitialiser();
  delete process.env.DESTINATAIRES_TEST;

  const r = await engagement(requete(engagementValide({
    email:'quelquun@exemple.test', est_test:true,
  })));
  verifier('la saisie d’essai est acceptée', r.status === 200);
  verifier('elle est enregistrée comme essai',
    BASE.engagements.length === 1 && BASE.engagements[0].est_test === true);
  verifier('AUCUN e-mail ne part', APPELS.mails.length === 0);
  verifier('le bureau ne reçoit rien',
    !APPELS.mails.some(m => m.to.some(t => /bureau|second/.test(t.email))));
  verifier('le silence est journalisé, avec son motif',
    BASE.journal_notifications.length === 2
    && BASE.journal_notifications.every(j => j.statut === 'echec'
      && /aucune adresse de test configurée/.test(j.derniere_erreur || '')));
}

serie('MODE TEST — liste configurée');
{
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test, essai2@exemple.test';

  // Un engagement réel déjà en base : c'est lui qui ne doit jamais sortir.
  BASE.engagements.push({
    id:'e-reel', reference:'ZAWIYA-2026-REEL11', prenom:'Fatou', nom:'Sarr',
    email:'fatou.sarr@vraie-adresse.test', telephone:'0600000000',
    montant_mensuel_declare:25, devise:'EUR', periodicite:'mensuelle',
    duree_mois:24, total_previsionnel:600, forfait:'bronze', statut:'Nouveau',
    zone:'Île-de-France', est_test:false, recu_le:'2026-11-04T21:54:32Z',
  });

  const r = await engagement(requete(engagementValide({
    prenom:'ESSAI', nom:'Machine', email:'essai@exemple.test', est_test:true,
  })));
  verifier('la saisie d’essai est acceptée', r.status === 200);

  const versBureau = APPELS.mails.filter(m => /Engagement ZAWIYA/.test(m.subject));
  const versPersonne = APPELS.mails.filter(m => /Votre engagement/.test(m.subject));

  verifier('le bureau réel ne reçoit rien',
    !APPELS.mails.some(m => m.to.some(t => /^(bureau|second)@/.test(t.email))));
  verifier('le message du bureau est détourné vers les adresses de test',
    versBureau.length === 2
    && versBureau.map(m => m.to[0].email).sort().join(',') === 'essai2@exemple.test,essai@exemple.test');
  verifier('l’accusé part à l’adresse saisie, qui est une adresse de test',
    versPersonne.length === 1 && versPersonne[0].to[0].email === 'essai@exemple.test');

  verifier('l’objet est préfixé [TEST ZAWIYA]',
    APPELS.mails.every(m => m.subject.startsWith('[TEST ZAWIYA]')));
  verifier('le rôle du message est nommé dans l’objet',
    versBureau.every(m => m.subject.includes('(bureau)'))
    && versPersonne.every(m => m.subject.includes('(participant)')));
  verifier('le corps rappelle qu’il s’agit d’un test',
    APPELS.mails.every(m => /MESSAGE DE TEST/.test(m.textContent)));

  /* --- la fuite à empêcher --------------------------------------- */
  const csv = Buffer.from(versBureau[0].attachment[0].content, 'base64').toString('utf8');
  verifier('le fichier joint est nommé TEST-',
    /^TEST-engagements-zawiya-\d{4}-\d{2}-\d{2}\.csv$/.test(versBureau[0].attachment[0].name),
    versBureau[0].attachment[0].name);
  verifier('AUCUN participant réel dans le fichier d’essai',
    !csv.includes('fatou.sarr@vraie-adresse.test') && !csv.includes('ZAWIYA-2026-REEL11'));
  verifier('l’essai, lui, y figure', csv.includes('ESSAI'));
  verifier('le récapitulatif annonce qu’il ne porte que sur les essais',
    /ne porte que sur les essais/.test(versBureau[0].htmlContent));
  verifier('aucun montant réel dans le récapitulatif d’essai',
    !versBureau[0].textContent.includes('ZAWIYA-2026-REEL11'));
}

serie('MODE TEST — adresse hors liste');
{
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';

  const r = await engagement(requete(engagementValide({
    email:'quelquun.dautre@exemple.test', est_test:true,
  })));
  const c = await r.json();
  verifier('la saisie est refusée', r.status === 422);
  verifier('la faute porte sur le champ e-mail', Boolean(c.fautes && c.fautes.email));
  verifier('le message est clair sans citer les adresses autorisées',
    /adresse de test autorisée/.test(c.fautes.email)
    && !c.fautes.email.includes('essai@exemple.test'));
  verifier('rien n’est enregistré', BASE.engagements.length === 0);
  verifier('aucun e-mail ne part', APPELS.mails.length === 0);

  // La même adresse hors mode test reste parfaitement valable.
  const r2 = await engagement(requete(engagementValide({
    email:'quelquun.dautre@exemple.test',
  })));
  verifier('hors mode test, la même adresse est acceptée', r2.status === 200);
  // L'adresse exacte du bureau varie selon les séries : on vérifie que
  // ce sont bien les destinataires configurés qui reçoivent.
  const bureauConfigure = String(process.env.EMAIL_ASSOCIATION).split(/[,;\s]+/)[0];
  verifier('hors mode test, le bureau reçoit normalement',
    APPELS.mails.some(m => m.to[0].email === bureauConfigure), bureauConfigure);
  verifier('hors mode test, l’objet n’est pas préfixé',
    APPELS.mails.every(m => !m.subject.startsWith('[TEST ZAWIYA]')));
  verifier('hors mode test, le fichier n’est pas nommé TEST-',
    APPELS.mails.filter(m => m.attachment)
      .every(m => !m.attachment[0].name.startsWith('TEST-')));
}

serie('MODE TEST — référencement d’une Dahira');
{
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';

  // Une fiche réelle déjà référencée : elle ne doit pas sortir non plus.
  BASE.dahiras.push({
    id:'d-reel', reference:'DAHIRA-2026-REEL11', nom:'Dahira Nasrul Ilm',
    ville:'Montreuil', code_postal:'93100', zone:'Île-de-France',
    statut:'Publiée', responsable_nom:'Moussa Ndiaye',
    responsable_email:'moussa@vraie-adresse.test', effectif:40, est_test:false,
  });

  const r = await dahira(requete({
    nom:'DAHIRA D’ESSAI', ville:'Ville d’essai', code_postal:'93100',
    responsable_nom:'Essai Machine', responsable_email:'essai@exemple.test',
    zone:'Île-de-France', consentement_publication:true, est_test:true,
    duree_saisie_ms:9000,
  }, 'https://site.test/api/dahira'));
  verifier('la fiche d’essai est acceptée', r.status === 200);
  verifier('elle est marquée comme essai',
    BASE.dahiras.filter(d => d.est_test).length === 1);
  verifier('son statut reste « En attente » : rien n’est publié',
    BASE.dahiras.find(d => d.est_test).statut === 'En attente');

  const versBureau = APPELS.mails.filter(m => /Dahira à valider/.test(m.subject));
  verifier('le bureau réel ne reçoit rien',
    !APPELS.mails.some(m => m.to.some(t => /^(bureau|second)@/.test(t.email))));
  verifier('le message est détourné vers l’adresse de test',
    versBureau.length === 1 && versBureau[0].to[0].email === 'essai@exemple.test');
  verifier('l’objet est préfixé et le rôle nommé',
    versBureau[0].subject.startsWith('[TEST ZAWIYA] (bureau)'));
  verifier('le fichier joint est nommé TEST-',
    /^TEST-dahiras-zawiya-\d{4}-\d{2}-\d{2}\.csv$/.test(versBureau[0].attachment[0].name),
    versBureau[0].attachment[0].name);

  const csv = Buffer.from(versBureau[0].attachment[0].content, 'base64').toString('utf8');
  verifier('AUCUNE fiche réelle dans le fichier d’essai',
    !csv.includes('moussa@vraie-adresse.test') && !csv.includes('DAHIRA-2026-REEL11'));
  verifier('l’essai, lui, y figure', csv.includes('ESSAI'));
  verifier('la lecture a bien demandé les essais, et non leur contraire',
    APPELS.lecturesDahirasEssais === 1 && APPELS.lecturesDahiras === 0);
  verifier('l’accusé au responsable part à l’adresse de test',
    APPELS.mails.some(m => /référencement est reçue/.test(m.subject)
      && m.to[0].email === 'essai@exemple.test'));
}

serie('MODE TEST — un essai ne bloque pas une vraie saisie');
{
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';

  await engagement(requete(engagementValide({ email:'essai@exemple.test', est_test:true })));
  const r = await engagement(requete(engagementValide({ email:'essai@exemple.test' })));
  verifier('la même adresse reste utilisable pour un vrai engagement',
    r.status === 200, 'statut ' + r.status);

  await dahira(requete({
    nom:'Dahira Nasrul Ilm', ville:'Montreuil', code_postal:'93100',
    responsable_nom:'X', responsable_email:'essai@exemple.test',
    consentement_publication:true, est_test:true, duree_saisie_ms:9000,
  }, 'https://site.test/api/dahira'));
  const r2 = await dahira(requete({
    nom:'Dahira Nasrul Ilm', ville:'Montreuil', code_postal:'93100',
    responsable_nom:'Moussa Ndiaye', responsable_email:'moussa@exemple.test',
    consentement_publication:true, duree_saisie_ms:9000,
  }, 'https://site.test/api/dahira'));
  verifier('la même Dahira, dans la même ville, reste référençable pour de vrai',
    r2.status === 200, 'statut ' + r2.status);

  delete process.env.DESTINATAIRES_TEST;
}


serie('NETTOYAGE DES ESSAIS');
{
  const { default: essais } = await import('../netlify/functions/essais.mjs');
  // La clé d'administration change selon les séries : on lit celle qui
  // est en vigueur plutôt que d'en recopier une.
  const CLE = () => process.env.SECRET_ADMIN;
  const ouvrir = (cle) => new Request('https://site.test/api/essais?cle=' + cle);
  const poster = (corps, cle = CLE()) => new Request(
    'https://site.test/api/essais?cle=' + cle,
    { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(corps) });

  reinitialiser();
  BASE.engagements.push(
    { id:'e1', reference:'ZAWIYA-REEL-1', prenom:'Fatou', nom:'Sarr',
      email:'fatou@vraie.test', montant_mensuel_declare:25, devise:'EUR',
      statut:'Nouveau', est_test:false, recu_le:'2026-11-04T21:54:32Z' },
    { id:'e2', reference:'ZAWIYA-ESSAI-1', prenom:'ESSAI', nom:'Machine',
      email:'essai@exemple.test', montant_mensuel_declare:5, devise:'EUR',
      statut:'Nouveau', est_test:true, recu_le:'2026-12-12T10:00:00Z' },
    { id:'e3', reference:'ZAWIYA-ESSAI-2', prenom:'ESSAI', nom:'Machine',
      email:'essai@exemple.test', montant_mensuel_declare:5, devise:'EUR',
      statut:'Nouveau', est_test:true, recu_le:'2026-12-12T10:05:00Z' },
  );

  let r = await essais(ouvrir('mauvaise-cle'));
  verifier('sans la bonne clé, 403', r.status === 403);

  r = await essais(ouvrir(CLE()));
  const vue = await r.text();
  verifier('la page s’ouvre avec la clé', r.status === 200);
  verifier('elle refuse d’être indexée',
    r.headers.get('X-Robots-Tag').includes('noindex') && /noindex/.test(vue));
  verifier('elle interdit la mise en cache', r.headers.get('Cache-Control') === 'no-store');
  verifier('elle annonce le nombre d’essais avant toute suppression',
    /<strong>2<\/strong>\s*saisies d'essai/.test(vue));
  verifier('elle liste les références d’essai',
    vue.includes('ZAWIYA-ESSAI-1') && vue.includes('ZAWIYA-ESSAI-2'));
  verifier('elle ne cite aucune saisie réelle', !vue.includes('ZAWIYA-REEL-1'));
  verifier('elle prévient de la cascade sur les rappels et versements',
    /cascade/.test(vue));
  verifier('la clé n’apparaît pas en clair dans la page', !vue.includes(CLE()));

  /* --- les refus ---------------------------------------------------- */
  r = await essais(poster({ table:'engagements', nombre_attendu:2, confirmation:'oui' }));
  let c = await r.json();
  verifier('sans le mot exact, refus', r.status === 400 && !c.ok);
  verifier('rien n’est supprimé', BASE.engagements.length === 3);

  r = await essais(poster({ table:'versements', nombre_attendu:2,
    confirmation:'SUPPRIMER LES ESSAIS' }));
  verifier('une table hors de la liste fermée est refusée', r.status === 400);

  r = await essais(poster({ table:'engagements', nombre_attendu:5,
    confirmation:'SUPPRIMER LES ESSAIS' }));
  c = await r.json();
  verifier('un nombre qui ne correspond plus arrête tout', r.status === 409);
  verifier('le refus dit que rien n’a été supprimé', /rien n'a été supprimé/i.test(c.motif));
  verifier('et en effet rien ne l’a été', BASE.engagements.length === 3);

  /* --- la suppression ----------------------------------------------- */
  r = await essais(poster({ table:'engagements', nombre_attendu:2,
    confirmation:'SUPPRIMER LES ESSAIS' }));
  c = await r.json();
  verifier('la suppression aboutit', r.status === 200 && c.ok);
  verifier('elle annonce deux lignes supprimées', c.supprimees === 2);
  verifier('elle vérifie le résultat plutôt que de l’affirmer',
    c.verifie === true && c.restantes === 0);
  verifier('les deux essais ont disparu',
    !BASE.engagements.some(e => e.est_test));
  verifier('L’ENGAGEMENT RÉEL EST INTACT',
    BASE.engagements.length === 1 && BASE.engagements[0].reference === 'ZAWIYA-REEL-1');

  r = await essais(poster({ table:'engagements', nombre_attendu:0,
    confirmation:'SUPPRIMER LES ESSAIS' }));
  c = await r.json();
  verifier('relancer sur une table déjà propre ne casse rien',
    r.status === 200 && c.supprimees === 0);
  verifier('l’engagement réel est toujours là', BASE.engagements.length === 1);
}


serie('MODE TEST — ce qui reste à l’écart');
{
  // La question du brief : après un engagement de test et une dahira de
  // test, les compteurs réels bougent-ils ? Rien ne le dira mieux qu'un
  // relevé avant, une saisie d'essai, et le même relevé après.
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';

  BASE.engagements.push({
    id:'e-reel', reference:'ZAWIYA-REEL-1', prenom:'Fatou', nom:'Sarr',
    email:'fatou@vraie.test', montant_mensuel_declare:25, devise:'EUR',
    periodicite:'mensuelle', duree_mois:24, total_previsionnel:600,
    forfait:'bronze', statut:'Nouveau', zone:'Île-de-France',
    est_test:false, recu_le:'2026-11-04T21:54:32Z',
  });
  BASE.dahiras.push({
    id:'d-reel', reference:'DAHIRA-REEL-1', nom:'Dahira Nasrul Ilm',
    ville:'Montreuil', zone:'Île-de-France', statut:'Publiée',
    responsable_email:'resp@vraie.test', est_test:false,
  });

  // Les vues de la base excluent les essais : on reproduit ici ce qu'elles
  // rendraient, pour mesurer l'effet d'une saisie d'essai sur le public.
  const recalculerVues = () => {
    const retenus = BASE.engagements.filter(e => !e.est_test
      && !['Annulé','Doublon'].includes(e.statut));
    BASE.v_stats_globales = [{
      engagements_enregistres: retenus.length,
      mensuel_declare_total: retenus.reduce((s,e) => s + Number(e.montant_mensuel_declare||0), 0),
      previsionnel_horizon_24: retenus.reduce((s,e) => s + Number(e.total_previsionnel||0), 0),
      previsionnel_toutes_durees: retenus.reduce((s,e) => s + Number(e.total_previsionnel||0), 0),
      dernier_enregistrement: retenus[0] ? retenus[0].recu_le : null,
    }];
    BASE.v_stats_forfaits = []; BASE.v_stats_zones = [];
    BASE.v_stats_departements = []; BASE.v_stats_durees = [];
    BASE.v_dahiras_publiques = BASE.dahiras.filter(d => !d.est_test && d.statut === 'Publiée');
    BASE.suivi_association = [{ id:1, objectif_euros:2000000, horizon_mois:24,
      versements_recus_euros:null, collecte_demarree:false }];
  };

  recalculerVues();
  const avant = await (await publiques()).json();

  // Un engagement d'essai, et une dahira d'essai.
  await engagement(requete(engagementValide({
    prenom:'ESSAI', nom:'Machine', email:'essai@exemple.test',
    forfait:'gold', est_test:true,
  })));
  await dahira(requete({
    nom:'DAHIRA D’ESSAI', ville:'Ville d’essai', code_postal:'93100',
    responsable_nom:'ESSAI', responsable_email:'essai@exemple.test',
    zone:'Île-de-France', consentement_publication:true, est_test:true,
    duree_saisie_ms:9000,
  }, 'https://site.test/api/dahira'));

  verifier('les deux essais sont bien en base',
    BASE.engagements.filter(e => e.est_test).length === 1
    && BASE.dahiras.filter(d => d.est_test).length === 1);

  recalculerVues();
  const apres = await (await publiques()).json();

  verifier('le nombre d’engagements n’a pas bougé',
    apres.engagements_enregistres === avant.engagements_enregistres,
    `${avant.engagements_enregistres} puis ${apres.engagements_enregistres}`);
  verifier('le montant mensuel déclaré n’a pas bougé',
    apres.mensuel_declare_total === avant.mensuel_declare_total,
    `${avant.mensuel_declare_total} puis ${apres.mensuel_declare_total}`);
  verifier('le prévisionnel — donc la jauge et le puzzle — n’a pas bougé',
    apres.previsionnel_horizon_24 === avant.previsionnel_horizon_24);
  verifier('l’annuaire public ne contient pas la dahira d’essai',
    !JSON.stringify(apres.dahiras || []).includes('ESSAI'));
  verifier('l’API publique ne laisse filtrer aucune donnée d’essai',
    !JSON.stringify(apres).includes('essai@exemple.test'));

  /* --- aucun rappel ne peut partir vers un essai -------------------- */
  const { executerRappels } = await import('../netlify/functions/lib/rappels.mjs');
  BASE.parametres_rappels = [{ id:1, actifs:true, jour_du_mois:'dernier', heure_locale:18,
    fuseau:'Europe/Paris', canal_email:true, mode_test:false, destinataires_test:[],
    instructions_reglement:'—', contact_difficulte:'contact@exemple.test' }];
  // engagements_a_rappeler() écarte les essais en base : la fonction SQL
  // ne les rend jamais. On le reproduit en ne listant que les réels.
  BASE.engagements_a_rappeler = BASE.engagements
    .filter(e => !e.est_test)
    .map(e => ({ engagement_id:e.id, reference:e.reference, prenom:e.prenom,
      email:e.email, montant_mensuel_declare:e.montant_mensuel_declare,
      jeton_prive:'jeton-' + e.id }));
  APPELS.mails.length = 0;
  const rr = await executerRappels(new Request('https://site.test/api/rappels-test?forcer=1&cle=' + process.env.SECRET_ADMIN));
  const rc = await rr.json();
  verifier('le rappel n’examine que les engagements réels', rc.examines === 1);
  verifier('aucun rappel n’est adressé à un essai',
    !APPELS.mails.some(m => m.to[0].email === 'essai@exemple.test'));

  delete process.env.DESTINATAIRES_TEST;
}


serie('EXEMPLE DE RAPPEL — présentation et réception');
{
  const { default: exemple } = await import('../netlify/functions/rappel-exemple.mjs');
  const CLE = () => process.env.SECRET_ADMIN;
  const ouvrir = (cle) => new Request('https://site.test/api/rappel-exemple?cle=' + cle);
  const poster = (corps = {}) => new Request(
    'https://site.test/api/rappel-exemple?cle=' + CLE(),
    { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(corps) });

  /* --- sans adresse de test : rien ne part ------------------------- */
  reinitialiser();
  delete process.env.DESTINATAIRES_TEST;
  let r = await exemple(ouvrir('mauvaise'));
  verifier('sans la bonne clé, 403', r.status === 403);

  r = await exemple(ouvrir(CLE()));
  let vue = await r.text();
  verifier('la page s’ouvre avec la clé', r.status === 200);
  verifier('elle refuse d’être indexée', /noindex/.test(r.headers.get('X-Robots-Tag') || ''));
  verifier('sans adresse configurée, elle le dit et n’offre aucun bouton',
    /Aucune adresse de test n’est configurée|Aucune adresse de test n'est configurée/.test(vue)
    && !/<button/.test(vue));
  verifier('elle distingue la présentation de la planification',
    /ne prouve pas/.test(vue) && /simuler=/.test(vue));

  r = await exemple(poster());
  let c = await r.json();
  verifier('l’envoi est refusé faute d’adresse', r.status === 409 && !c.ok);
  verifier('et le refus dit que rien n’est parti', /Rien n'a été envoyé/.test(c.motif));
  verifier('aucun message n’a été émis', APPELS.mails.length === 0);

  /* --- avec adresse de test ---------------------------------------- */
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test, essai2@exemple.test';
  BASE.parametres_rappels = [{ id:1, actifs:false, mode_test:true, destinataires_test:[],
    instructions_reglement:'Virement mensuel sur le compte de l’association.',
    contact_difficulte:'contact@exemple.test', jour_du_mois:'dernier', heure_locale:18,
    fuseau:'Europe/Paris', canal_email:true }];

  // Un engagement réel, qui ne doit à aucun moment être touché ni lu.
  BASE.engagements.push({ id:'e-reel', reference:'ZAWIYA-REEL-1', prenom:'Fatou',
    nom:'Sarr', email:'fatou@vraie.test', montant_mensuel_declare:25, devise:'EUR',
    statut:'Nouveau', est_test:false, rappels_actifs:true });

  r = await exemple(poster({ destinataire:'essai2@exemple.test' }));
  c = await r.json();
  verifier('l’envoi aboutit', r.status === 200 && c.ok);
  verifier('il part à l’adresse choisie dans la liste du serveur',
    c.destinataire === 'essai2@exemple.test');
  verifier('l’objet est préfixé [TEST ZAWIYA]', c.sujet.startsWith('[TEST ZAWIYA]'));

  const m = APPELS.mails[0];
  verifier('un seul message est parti', APPELS.mails.length === 1);
  verifier('et à une seule adresse', m.to.length === 1 && m.to[0].email === 'essai2@exemple.test');
  verifier('le corps annonce qu’il s’agit d’un exemple',
    /exemple de rappel mensuel/.test(m.textContent));
  verifier('il prévient que les liens ne mènent à rien',
    /ne mènent à rien/.test(m.textContent));
  verifier('les données sont fictives et le disent',
    /ESSAI/.test(m.textContent) && /ZAWIYA-EXEMPLE-000000/.test(m.textContent));
  verifier('aucune donnée d’adhérent réel n’y figure',
    !m.textContent.includes('Fatou') && !m.textContent.includes('ZAWIYA-REEL-1')
    && !m.textContent.includes('fatou@vraie.test'));
  verifier('les instructions de règlement réelles sont reprises',
    /Virement mensuel sur le compte/.test(m.textContent) && c.textes_de_reglement_lus === true);

  /* --- ce qu'il n'écrit pas ---------------------------------------- */
  verifier('AUCUNE ligne de rappel n’est écrite', (BASE.rappels || []).length === 0);
  verifier('aucun versement n’est écrit', (BASE.versements || []).length === 0);
  verifier('aucune notification n’est journalisée',
    BASE.journal_notifications.length === 0);
  verifier('l’engagement réel est inchangé',
    BASE.engagements.length === 1 && BASE.engagements[0].rappels_actifs === true
    && BASE.engagements[0].est_test === false);
  verifier('les rappels collectifs restent désactivés',
    BASE.parametres_rappels[0].actifs === false);
  verifier('le mode test des rappels est inchangé',
    BASE.parametres_rappels[0].mode_test === true);

  /* --- une adresse qui n'est pas dans la liste est refusée --------- */
  APPELS.mails.length = 0;
  r = await exemple(poster({ destinataire:'quelquun@ailleurs.test' }));
  c = await r.json();
  verifier('une adresse hors liste est refusée', r.status === 400 && !c.ok);
  verifier('rien n’est parti vers elle', APPELS.mails.length === 0);

  /* --- le modèle est bien celui des rappels réels ------------------- */
  const { composerRappel } = await import('../netlify/functions/lib/rappels.mjs');
  const reel = composerRappel(
    { reference:'ZAWIYA-2026-ABCDEF', prenom:'Fatou', montant_mensuel_declare:25,
      jeton_prive:'jeton' },
    '2026-12-01', 'décembre 2026',
    BASE.parametres_rappels[0]);
  verifier('le rappel réel n’est pas préfixé', !reel.sujet.startsWith('[TEST ZAWIYA]'));
  verifier('le rappel réel ne porte aucune mention de test',
    !/exemple de rappel/.test(reel.texte));
  verifier('les deux messages partagent la même structure',
    /Merci pour votre soutien au projet de Zawiya/.test(reel.texte)
    && /Merci pour votre soutien au projet de Zawiya/.test(m.textContent));

  delete process.env.DESTINATAIRES_TEST;
}

serie('SIMULATION DE PLANIFICATION — aucune action');
{
  const { executerRappels } = await import('../netlify/functions/lib/rappels.mjs');
  const simuler = (date) => new Request(
    'https://site.test/api/rappels-test?simuler=' + encodeURIComponent(date));

  reinitialiser();
  BASE.parametres_rappels = [{ id:1, actifs:true, jour_du_mois:'dernier', heure_locale:18,
    fuseau:'Europe/Paris', canal_email:true, mode_test:true,
    destinataires_test:['essai@exemple.test'],
    instructions_reglement:'—', contact_difficulte:'c@exemple.test' }];
  BASE.engagements_a_rappeler = [
    { engagement_id:'e1', reference:'ZAWIYA-REEL-1', prenom:'Fatou',
      email:'fatou@vraie.test', montant_mensuel_declare:25, jeton_prive:'j1' },
    { engagement_id:'e2', reference:'ZAWIYA-REEL-2', prenom:'Ousmane',
      email:'essai@exemple.test', montant_mensuel_declare:10, jeton_prive:'j2' },
  ];

  /* --- un jour qui ne correspond pas -------------------------------- */
  let r = await executerRappels(simuler('2026-12-15T18:00:00+01:00'));
  let c = await r.json();
  verifier('un jour qui ne correspond pas : rien ne partirait',
    c.action === 'aucune' && /jour 15/.test(c.motif));
  verifier('la simulation est annoncée comme telle', c.simulation === true);
  verifier('elle dit quel jour était attendu', c.jour_attendu === 31);

  /* --- une heure qui ne correspond pas ------------------------------ */
  r = await executerRappels(simuler('2026-12-31T09:00:00+01:00'));
  c = await r.json();
  verifier('une heure qui ne correspond pas : rien ne partirait',
    c.action === 'aucune' && /heure 9/.test(c.motif));

  /* --- le jour et l'heure attendus ---------------------------------- */
  r = await executerRappels(simuler('2026-12-31T18:30:00+01:00'));
  c = await r.json();
  verifier('au jour et à l’heure prévus, la tâche partirait',
    c.simulation === true && c.declenchement === 'la tâche partirait');
  verifier('elle porte sur le bon mois', c.mois === '2026-12-01');
  verifier('elle examine les deux candidats', c.examines === 2);
  verifier('elle dit qui recevrait et qui serait écarté',
    c.recevraient === 1 && c.ecartes === 1);
  verifier('l’écarté l’est pour le motif du mode test',
    c.detail.find(x => x.reference === 'ZAWIYA-REEL-1').motif
      === 'mode test : destinataire non listé');
  verifier('elle annonce qu’elle n’a rien fait',
    /aucun e-mail envoyé, aucune ligne écrite/.test(c.avertissement));

  /* --- et en effet, elle n'a rien fait ------------------------------ */
  verifier('AUCUN e-mail n’est parti', APPELS.mails.length === 0);
  verifier('aucune ligne de rappel n’a été écrite', (BASE.rappels || []).length === 0);
  verifier('les paramètres sont inchangés',
    BASE.parametres_rappels[0].actifs === true
    && BASE.parametres_rappels[0].mode_test === true);

  /* --- une date illisible --------------------------------------- */
  r = await executerRappels(simuler('pas-une-date'));
  c = await r.json();
  verifier('une date illisible est refusée', r.status === 400 && !c.ok);

  /* --- rappels désactivés : la simulation le dit ------------------- */
  BASE.parametres_rappels[0].actifs = false;
  r = await executerRappels(simuler('2026-12-31T18:30:00+01:00'));
  c = await r.json();
  verifier('rappels désactivés : la simulation le signale',
    c.motif === 'rappels désactivés' && c.simulation === true);
  verifier('toujours aucun envoi', APPELS.mails.length === 0);
}


serie('MODE TEST — partenariat et contact');
{
  const { default: partenariat } = await import('../netlify/functions/partenariat.mjs');
  const envoi = (corps, chemin = 'partenariat') => new Request(
    'https://site.test/api/' + chemin,
    { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(corps) });
  const socle = {
    profil:'fondation', organisme:'ORGANISME D’ESSAI',
    contact_prenom:'ESSAI', contact_nom:'Ne pas traiter',
    objets:['documents'], consentement_donnees:true,
  };
  const bureauConfigure = () => String(process.env.EMAIL_ASSOCIATION).split(/[,;\s]+/)[0];

  /* --- partenariat, liste vide : rien ne part ---------------------- */
  reinitialiser();
  delete process.env.DESTINATAIRES_TEST;
  let r = await partenariat(envoi({ ...socle, email:'quelquun@ailleurs.test', est_test:true }));
  verifier('partenariat d’essai : la demande est enregistrée', r.status === 200);
  verifier('partenariat d’essai : AUCUN e-mail ne part', APPELS.mails.length === 0);
  verifier('partenariat d’essai : le bureau réel ne reçoit rien',
    !APPELS.mails.some(m => m.to[0].email === bureauConfigure()));
  verifier('partenariat d’essai : les deux silences sont journalisés',
    BASE.journal_notifications.filter(j => j.statut === 'echec'
      && /aucune adresse de test/.test(j.derniere_erreur || '')).length === 2);

  /* --- partenariat, liste configurée ------------------------------- */
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';
  r = await partenariat(envoi({ ...socle, email:'essai@exemple.test', est_test:true }));
  verifier('partenariat d’essai : la demande est acceptée', r.status === 200);
  verifier('partenariat d’essai : le bureau réel ne reçoit toujours rien',
    !APPELS.mails.some(m => m.to[0].email === bureauConfigure()));
  verifier('partenariat d’essai : tout part vers l’adresse de test',
    APPELS.mails.length > 0
    && APPELS.mails.every(m => m.to[0].email === 'essai@exemple.test'));
  verifier('partenariat d’essai : les objets sont préfixés',
    APPELS.mails.every(m => m.subject.startsWith('[TEST ZAWIYA]')));
  verifier('partenariat d’essai : les corps portent la mention de test',
    APPELS.mails.every(m => /MESSAGE DE TEST/.test(m.textContent)));
  verifier('partenariat d’essai : aucune autre demande n’est jointe',
    APPELS.mails.every(m => !m.attachment || m.attachment.length === 0));

  /* --- partenariat, adresse hors liste ----------------------------- */
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';
  r = await partenariat(envoi({ ...socle, email:'quelquun@ailleurs.test', est_test:true }));
  let c = await r.json();
  verifier('partenariat d’essai : une adresse hors liste est refusée',
    r.status === 422 && Boolean(c.fautes && c.fautes.email));
  verifier('partenariat d’essai : rien n’est enregistré',
    (BASE.demandes_partenariat || []).length === 0);
  verifier('partenariat d’essai : aucun e-mail ne part', APPELS.mails.length === 0);

  /* --- hors mode test, rien ne change ------------------------------ */
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';
  r = await partenariat(envoi({ ...socle, email:'awa@exemple.test' }));
  verifier('hors mode test : le bureau reçoit normalement',
    r.status === 200 && APPELS.mails.some(m => m.to[0].email === bureauConfigure()));
  verifier('hors mode test : l’accusé part au demandeur',
    APPELS.mails.some(m => m.to[0].email === 'awa@exemple.test'));
  verifier('hors mode test : aucun objet n’est préfixé',
    APPELS.mails.every(m => !m.subject.startsWith('[TEST ZAWIYA]')));

  /* --- contact ------------------------------------------------------ */
  const socleContact = {
    prenom:'ESSAI', nom:'Ne pas traiter', objet:'Autre question',
    message:'Message de test — à ignorer. Ceci est un essai du formulaire de contact.',
    consentement:true, duree_saisie_ms:9000,
  };

  reinitialiser();
  delete process.env.DESTINATAIRES_TEST;
  r = await contact(envoi({ ...socleContact, email:'quelquun@ailleurs.test', est_test:true }, 'contact'));
  verifier('contact d’essai : le message est enregistré', r.status === 200);
  verifier('contact d’essai : AUCUN e-mail ne part', APPELS.mails.length === 0);

  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';
  r = await contact(envoi({ ...socleContact, email:'essai@exemple.test', est_test:true }, 'contact'));
  verifier('contact d’essai : le message part vers l’adresse de test',
    APPELS.mails.length === 1 && APPELS.mails[0].to[0].email === 'essai@exemple.test');
  verifier('contact d’essai : le bureau réel ne reçoit rien',
    !APPELS.mails.some(m => m.to[0].email === bureauConfigure()));
  verifier('contact d’essai : l’objet est préfixé',
    APPELS.mails[0].subject.startsWith('[TEST ZAWIYA]'));

  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';
  r = await contact(envoi({ ...socleContact, email:'quelquun@ailleurs.test', est_test:true }, 'contact'));
  c = await r.json();
  verifier('contact d’essai : une adresse hors liste est refusée',
    r.status === 422 && Boolean(c.fautes && c.fautes.email));
  verifier('contact d’essai : aucune adresse de réponse étrangère ne circule',
    APPELS.mails.length === 0);

  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';
  r = await contact(envoi({ ...socleContact, email:'visiteur@ailleurs.test' }, 'contact'));
  verifier('hors mode test : le contact fonctionne comme avant',
    r.status === 200 && APPELS.mails.some(m => m.to[0].email === bureauConfigure()));

  delete process.env.DESTINATAIRES_TEST;
}


serie('MODE TEST — aucune lecture des données réelles');
{
  // La question posée : ?test=1 peut-il, d'une façon ou d'une autre,
  // faire lire une vue qui ne contient que des données réelles ?
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';

  BASE.engagements.push({ id:'e-reel', reference:'ZAWIYA-REEL-1', prenom:'Fatou',
    nom:'Sarr', email:'fatou@vraie.test', montant_mensuel_declare:25, devise:'EUR',
    periodicite:'mensuelle', duree_mois:24, total_previsionnel:600, forfait:'bronze',
    statut:'Nouveau', est_test:false, recu_le:'2026-11-04T21:54:32Z' });
  BASE.dahiras.push({ id:'d-reel', reference:'DAHIRA-REEL-1', nom:'Dahira réelle',
    ville:'Montreuil', zone:'Île-de-France', statut:'Publiée',
    responsable_email:'resp@vraie.test', est_test:false });

  await engagement(requete(engagementValide({
    prenom:'ESSAI', nom:'Machine', email:'essai@exemple.test', est_test:true })));
  verifier('engagement d’essai : la vue des engagements réels n’est jamais lue',
    (APPELS.lecturesExportReel || 0) === 0);

  await dahira(requete({
    nom:'DAHIRA D’ESSAI', ville:'Ville d’essai', code_postal:'93100',
    responsable_nom:'ESSAI', responsable_email:'essai@exemple.test',
    zone:'Île-de-France', consentement_publication:true, est_test:true,
    duree_saisie_ms:9000 }, 'https://site.test/api/dahira'));
  verifier('dahira d’essai : l’annuaire réel n’est jamais lu',
    (APPELS.lecturesDahiras || 0) === 0 && (APPELS.lecturesDahirasEssais || 0) === 1);

  verifier('aucun message d’essai ne contient de donnée réelle',
    APPELS.mails.every(m => !m.textContent.includes('fatou@vraie.test')
      && !m.textContent.includes('ZAWIYA-REEL-1')
      && !m.textContent.includes('DAHIRA-REEL-1')
      && !m.textContent.includes('resp@vraie.test')));
  verifier('aucune pièce jointe d’essai ne contient de donnée réelle',
    APPELS.mails.filter(m => m.attachment && m.attachment.length).every(m => {
      const t = Buffer.from(m.attachment[0].content, 'base64').toString('utf8');
      return !t.includes('fatou@vraie.test') && !t.includes('resp@vraie.test')
          && !t.includes('ZAWIYA-REEL-1') && !t.includes('DAHIRA-REEL-1');
    }));

  /* --- hors mode test, la vue réelle est bien lue ------------------ */
  reinitialiser();
  await engagement(requete(engagementValide({ email:'nouvelle@exemple.test' })));
  verifier('hors mode test : la vue des engagements réels est lue',
    (APPELS.lecturesExportReel || 0) === 1);

  /* --- le destinataire n'est jamais choisi par la requête ---------- */
  reinitialiser();
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';
  const bureauConfigure = String(process.env.EMAIL_ASSOCIATION).split(/[,;\s]+/)[0];
  await engagement(requete(engagementValide({
    email:'essai@exemple.test', est_test:true,
    // Champs hostiles : la requête tente de désigner ses destinataires.
    destinataire:'pirate@ailleurs.test',
    destinataires:['pirate@ailleurs.test'],
    email_association:'pirate@ailleurs.test',
    EMAIL_ASSOCIATION:'pirate@ailleurs.test',
  })));
  verifier('une requête ne peut pas désigner ses destinataires',
    APPELS.mails.length > 0
    && APPELS.mails.every(m => m.to.every(t => t.email === 'essai@exemple.test')));
  verifier('et surtout pas une adresse étrangère',
    !APPELS.mails.some(m => m.to.some(t => /pirate/.test(t.email))));
  verifier('ni les adresses réelles du bureau',
    !APPELS.mails.some(m => m.to.some(t => t.email === bureauConfigure)));

  delete process.env.DESTINATAIRES_TEST;
}


serie('RAPPELS — « forcer » exige la clé d’administration');
{
  const { executerRappels } = await import('../netlify/functions/lib/rappels.mjs');
  const appel = (q) => new Request('https://site.test/api/rappels-mensuels' + q);

  // Le scénario redouté : quelqu'un atteint la tâche planifiée et tente
  // de déclencher un envoi de masse hors de son créneau.
  reinitialiser();
  BASE.parametres_rappels = [{ id:1, actifs:true, jour_du_mois:'1', heure_locale:3,
    fuseau:'Europe/Paris', canal_email:true, mode_test:false, destinataires_test:[],
    instructions_reglement:'—', contact_difficulte:'c@exemple.test' }];
  BASE.engagements_a_rappeler = [
    { engagement_id:'e1', reference:'ZAWIYA-REEL-1', prenom:'Fatou',
      email:'fatou@vraie.test', montant_mensuel_declare:25, jeton_prive:'j1' },
  ];

  let r = await executerRappels(appel('?forcer=1'));
  let c = await r.json();
  verifier('sans la clé, le forçage est ignoré', c.action === 'aucune');
  verifier('le motif reste celui du créneau, non du refus',
    /jour|heure/.test(c.motif || ''), c.motif);
  verifier('AUCUN envoi de masse ne part', APPELS.mails.length === 0);

  r = await executerRappels(appel('?forcer=1&cle=mauvaise-cle'));
  c = await r.json();
  verifier('une clé erronée ne force pas davantage', c.action === 'aucune');
  verifier('toujours aucun envoi', APPELS.mails.length === 0);

  r = await executerRappels(appel('?forcer=1&cle=' + process.env.SECRET_ADMIN));
  c = await r.json();
  verifier('avec la bonne clé, le forçage fonctionne',
    c.action !== 'aucune' && c.examines === 1, JSON.stringify(c).slice(0, 80));
  verifier('et l’envoi part bien', APPELS.mails.length === 1);
}

serie('VEILLE DES ENVOIS — elle pose la question tous les matins');
{
  const { default: veille } = await import('../netlify/functions/veille-envois.mjs');

  /* --- rien à signaler : silence, mais passage consigné ------------ */
  reinitialiser();
  BASE.v_envois_en_souffrance = [];
  let r = await veille(); let c = await r.json();
  verifier('sans anomalie, la veille n’écrit à personne', APPELS.mails.length === 0);
  verifier('elle consigne tout de même son passage',
    (BASE.veille_envois || []).length === 1);
  verifier('et la ligne dit qu’elle a regardé',
    BASE.veille_envois[0].detail === 'aucune anomalie'
    && BASE.veille_envois[0].echecs_24h === 0);

  /* --- une personne laissée sans accusé ---------------------------- */
  reinitialiser();
  BASE.v_envois_en_souffrance = [{
    id:'e-reel', reference:'ZAWIYA-2026-REEPZN', prenom:'Dahirou', nom:'Ndiath',
    email:'d@exemple.test', envois_reussis:0, envois_en_echec:3,
    dernier_motif:'brevo 401 unrecognised IP address',
  }];
  r = await veille(); c = await r.json();

  verifier('le bureau est alerté', APPELS.mails.length >= 1);
  verifier('chaque adresse du bureau reçoit la sienne',
    APPELS.mails.every(m => m.to.length === 1));
  const m = APPELS.mails[0];
  verifier('l’objet nomme le problème, pas un code',
    /sans accusé de réception/.test(m.subject), m.subject);
  verifier('la personne concernée est nommée',
    /Dahirou/.test(m.textContent) && /ZAWIYA-2026-REEPZN/.test(m.textContent));
  verifier('le motif du fournisseur est repris',
    /unrecognised IP/.test(m.htmlContent));
  verifier('le passage est consigné avec le compte',
    BASE.veille_envois[0].en_souffrance === 1
    && BASE.veille_envois[0].alerte_envoyee === true);

  /* --- la veille ne peut pas lire : elle ne dit pas « tout va bien » */
  reinitialiser();
  APPELS.lectureEnPanne = true;
  r = await veille(); c = await r.json();
  verifier('lecture impossible : la veille le dit', r.status === 502 && !c.ok);
  verifier('elle ne prétend pas que tout va bien',
    (BASE.veille_envois || []).length === 1
    && /lecture impossible/.test(BASE.veille_envois[0].detail || ''));
  verifier('et n’envoie aucune fausse assurance', APPELS.mails.length === 0);
  APPELS.lectureEnPanne = false;

  /* --- l'alerte elle-même échoue : le cas embarrassant -------------- */
  reinitialiser();
  BASE.v_envois_en_souffrance = [{ id:'x', reference:'ZAWIYA-X', prenom:'A', nom:'B',
    envois_reussis:0, envois_en_echec:1, dernier_motif:'brevo 401' }];
  APPELS.echecMail = true;
  r = await veille(); c = await r.json();
  verifier('quand l’alerte ne part pas, la veille l’écrit',
    c.alerte_en_echec === true && BASE.veille_envois[0].alerte_en_echec === true);
  verifier('et le motif est conservé',
    Boolean(BASE.veille_envois[0].detail));
  APPELS.echecMail = false;
}

serie('COLLECTE FERMÉE — avant le lancement officiel');
{
  /* --- campagne fermée : un engagement sincère est refusé ----------- */
  reinitialiser();
  BASE.suivi_association[0].collecte_demarree = false;
  let r = await engagement(requete(engagementValide()));
  let c = await r.json();
  verifier('un engagement est refusé quand la collecte est fermée', r.status === 409);
  verifier('le refus est nommé, pas un code obscur', c.collecte_fermee === true);
  verifier('le message dit quand ça ouvre', /février/i.test(c.message || ''));
  verifier('le message oriente vers « Nous contacter »', /contacter/i.test(c.message || ''));
  verifier('rien n’est écrit en base', BASE.engagements.length === 0);
  verifier('et aucun e-mail ne part', APPELS.mails.length === 0);

  /* --- la serrure ne dépend pas du navigateur ------------------------
     Une requête directe, sans page, sans script : même refus.        */
  reinitialiser();
  BASE.suivi_association[0].collecte_demarree = false;
  r = await engagement(requete(engagementValide({ prenom:'Contournement', nom:'Direct' })));
  verifier('une requête directe est refusée comme les autres', r.status === 409);
  verifier('aucun engagement créé par la voie directe', BASE.engagements.length === 0);

  /* --- base muette : on refuse, on ne devine pas -------------------- */
  reinitialiser();
  BASE.suivi_association.length = 0;          // aucune ligne de suivi
  r = await engagement(requete(engagementValide()));
  verifier('statut inconnu : l’engagement est refusé, pas accepté', r.status === 409);
  verifier('et rien n’est enregistré', BASE.engagements.length === 0);

  reinitialiser();
  APPELS.lectureEnPanne = true;               // la base ne répond pas
  r = await engagement(requete(engagementValide()));
  verifier('base injoignable : refus, jamais une ouverture par défaut', r.status === 409);
  APPELS.lectureEnPanne = false;

  /* --- les essais passent : c’est le seul moyen de vérifier --------- */
  reinitialiser();
  BASE.suivi_association[0].collecte_demarree = false;
  process.env.DESTINATAIRES_TEST = 'essai@exemple.test';
  r = await engagement(requete(engagementValide({ est_test:true, email:'essai@exemple.test' })));
  verifier('un essai reste accepté malgré la fermeture', r.status === 200);
  verifier('et il est bien marqué comme essai',
    BASE.engagements.length === 1 && BASE.engagements[0].est_test === true);
  delete process.env.DESTINATAIRES_TEST;

  /* --- campagne ouverte : rien n’a changé pour le parcours normal --- */
  reinitialiser();
  BASE.suivi_association[0].collecte_demarree = true;
  r = await engagement(requete(engagementValide()));
  verifier('une fois la collecte ouverte, l’engagement passe', r.status === 200);
  verifier('et il est enregistré comme un engagement réel',
    BASE.engagements.length === 1 && BASE.engagements[0].est_test !== true);

  /* --- la fermeture ne ferme QUE les engagements -------------------- */
  reinitialiser();
  BASE.suivi_association[0].collecte_demarree = false;
  const { default: contact } = await import('../netlify/functions/contact.mjs');
  r = await contact(requete({
    prenom:'Awa', nom:'Diop', email:'awa@exemple.test',
    objet:"Être prévenu de l'ouverture des adhésions",
    message:'Prévenez-moi de l’ouverture, merci.', duree_saisie_ms:9000,
  }));
  verifier('le formulaire de contact reste ouvert', r.status === 200);
  verifier('et le message est enregistré', BASE.messages_contact.length === 1);
}

console.log(`${reussis} / ${total} contrôles réussis`);
process.exit(reussis === total ? 0 : 1);
