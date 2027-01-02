/**
 * Banc d'essai de la page publique.
 *
 * Charge index.html dans un navigateur simulé (jsdom), avec une réponse
 * d'API factice, et vérifie la structure, le vocabulaire, les calculs,
 * les formulaires et l'accessibilité.
 *
 *   npm run verifier:page
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import fs from 'node:fs';
import { OBJETS_CONTACT as OBJETS_SERVEUR } from '../netlify/functions/lib/commun.mjs';

const erreurs = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => erreurs.push('jsdomError: ' + e.message));
vc.on('error', (...a) => erreurs.push('console.error: ' + a.join(' ')));

const racine = new URL('..', import.meta.url).pathname;
const html = fs.readFileSync(racine + 'public/index.html', 'utf8');
let appelsAPI = [];
let DONNEES;
const dom = new JSDOM(html, { runScripts:'dangerously', pretendToBeVisual:true,
  url:'https://site.test/', virtualConsole: vc,
  beforeParse(win){
    win.fetch = async (url) => {
      appelsAPI.push(String(url));
      return { ok:true, status:200, json: async () => DONNEES,
               headers:{ get: () => 'application/json' } };
    };
  } });
const w = dom.window;

// La même page chargée avec ?test=1 : le mode test doit s'y déclarer.
const domTest = new JSDOM(html, { runScripts:'dangerously', pretendToBeVisual:true,
  url:'https://site.test/?test=1', virtualConsole: new VirtualConsole(),
  beforeParse(win){
    win.fetch = async () => ({ ok:true, status:200, json: async () => DONNEES,
      headers:{ get: () => 'application/json' } });
  } });

// réponse simulée de /api/donnees-publiques
DONNEES = {
  statut_donnees:'disponible', objectif_euros:2000000, horizon_mois:24,
  collecte_demarree:true, engagements_enregistres:212,
  mensuel_declare_total:14250, previsionnel_horizon_24:342000,
  previsionnel_toutes_durees:361000, dernier_enregistrement:'2026-10-20T10:00:00Z',
  par_forfait:{ gold:62, argent:96, bronze:41, libre:13 },
  par_zone:{ 'Île-de-France':70, 'Sud':38, 'Auvergne-Rhône-Alpes':27,
             'Grand-Est':30, 'Loire':21, 'Nord':26 },
  par_departement:{ '93':22, '95':18 }, par_duree:{ '24':180, '12':20, '36':12 },
  versements_recus_euros:null, versements_arretes_au:null,
  dahiras:[{ reference:'D-1', nom:'Dahira Nasrul Ilm', guide:'Moukhadam Diop',
    zone:'Île-de-France', ville:'Montreuil', code_postal:'93100',
    khadara_vendredi:true, wazifa_quotidienne:false, effectif:40,
    latitude:48.861, longitude:2.441, telephone_public:'06 00 00 00 00', contact_public_autorise:true }],
  genere_le:'2026-10-25T08:00:00Z',
  adhesions:{ objectif:200, adherents_actifs:137, restants:63,
    periode_debut:'2025-10-27T00:00:00Z', periode_fin:'2026-10-27T00:00:00Z',
    duree_adhesion_mois:12, derniere_synchronisation:'2026-10-27T06:17:00Z',
    statut:'ok', source:'HelloAsso' },
  helloasso_adhesion:null,
  fiscal_actif:false,
};

setTimeout(() => {
  const d = w.document;
  let total = 0, ok = 0;
  const v = (nom, cond, info='') => { total++; if(cond){ ok++; console.log('  ok     ' + nom + (info?' — '+info:'')); }
    else console.log('  ÉCHEC  ' + nom + (info?' — '+info:'')); };

  console.log('Erreurs JavaScript : ' + erreurs.length);
  erreurs.slice(0,5).forEach(e => console.log('    ' + e.slice(0,200)));

  console.log('\nSTRUCTURE ET NAVIGATION');
  const ordre = [...d.querySelectorAll('main section[id]')].map(s => s.id);
  v('ordre des sections conforme',
    JSON.stringify(ordre) === JSON.stringify(['projet','adherer','adhesion-association','partenaire','dahiras','transparence','historique','contact']),
    ordre.join(' → '));
  const acces = [...d.querySelectorAll('.acces a')].map(a => a.textContent.trim());
  // Trois accès à l'origine ; « Nous contacter » est le quatrième,
  // demandé explicitement dans la navigation ; « Devenir partenaire »
  // le sixième, avec l'ouverture aux soutiens d'organismes.
  v('six accès en haut', acces.length === 6, acces.join(' · '));
  v('les accès sont ceux attendus',
    acces.map((t) => t.replace(/Référencer ma dahiraMa dahira/, 'Ma dahira')).join('|')
      === "Le projet|Adhérer à l'association|Devenir partenaire|Nous contacter|Adhérer|Ma dahira",
    acces.join(' · '));
  v('« Adhérer » est le bouton principal',
    d.querySelector('.acces a.primaire').getAttribute('href') === '#adherer');
  const ancres = [...d.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href').slice(1)).filter(Boolean);
  const cassees = [...new Set(ancres)].filter(a => a !== 'haut' && !d.getElementById(a));
  v('aucune ancre cassée', cassees.length === 0, cassees.join(', '));
  v('menu mobile complet', d.querySelectorAll('#menuMobile a').length === 10,
    [...d.querySelectorAll('#menuMobile a')].map(a => a.textContent).join(' · '));

  console.log('\nVOCABULAIRE SANS ENCAISSEMENT');
  const texte = d.body.textContent;
  v('la mention obligatoire est présente',
    /Ce formulaire enregistre votre engagement de contribution\. Aucun paiement ni prélèvement n'est effectué sur ce site\. L'association vous communiquera les modalités de règlement\./.test(texte.replace(/\s+/g,' ')));
  v('mention affichée près du formulaire ET dans la confirmation',
    d.querySelectorAll('#adherer .mention-paiement').length >= 2);
  ['collecté','Collecté','sécurisé','sécurisée','encaissé par le site','somme collectée'].forEach(mot => {
    v('vocabulaire interdit absent : « ' + mot + ' »', !texte.includes(mot));
  });
  v('« engagements enregistrés » employé', /engagements? enregistré/i.test(texte));
  v('« montant mensuel déclaré » employé', /montant mensuel déclaré/i.test(texte));
  v('le moyen de règlement est présenté comme une préférence',
    /Simple préférence\. Rien n'est mis en place/.test(texte));
  v('aucun champ bancaire dans les formulaires',
    [...d.querySelectorAll('form input')].every(i => !/iban|bic|carte|rib/i.test(i.id + i.name)));

  console.log('\nCOHÉRENCE DU FINANCEMENT');
  const piedEq = d.getElementById('piedEquation').textContent.replace(/ | /g,' ');
  v('le tableau totalise 1 000 pièces', piedEq.includes('1 000'), piedEq.trim().replace(/\s+/g,' '));
  const parMois = Number((piedEq.match(/([\d ]+) €/) || [,'0'])[1].replace(/\s/g,''));
  v('le total mensuel couvre la cible de 83 333 €', parMois >= 83333, parMois.toLocaleString('fr-FR') + ' €');
  const sur24 = Number((piedEq.match(/([\d ]+) €\s*$/) || [,'0'])[1].replace(/\s/g,''));
  v('le total sur 24 mois couvre les 2 000 000 €', sur24 >= 2000000, sur24.toLocaleString('fr-FR') + ' €');
  v('simulateur pré-rempli depuis la même configuration',
    d.getElementById('simGold').value === '300' && d.getElementById('simArgent').value === '300'
    && d.getElementById('simBronze').value === '156' && d.getElementById('simLibreN').value === '244');
  v('le simulateur conclut que l’objectif est tenu',
    /objectif est tenu/.test(d.getElementById('simVerdict').textContent));
  v('explication « 1 000 engagements ne suffisent pas »',
    /ne font pas automatiquement deux millions/.test(texte));
  v('durées 12 / 24 / 36 proposées', d.querySelectorAll('#duree option').length === 3);

  console.log('\nTABLEAU DE BORD');
  v('engagements enregistrés affichés',
    d.querySelector('#kpiEngagements b').textContent === '212',
    d.querySelector('#kpiEngagements b').textContent);
  const normal = t => t.replace(/[\u202f\u00a0]/g, ' ');
  v('montant mensuel déclaré affiché',
    normal(d.querySelector('#kpiMensuel b').textContent).includes('14 250'),
    d.querySelector('#kpiMensuel b').textContent);
  v('versements non consolidés : pas de zéro trompeur',
    d.querySelector('#kpiVersements b').textContent === 'Données en cours de consolidation');
  v('date de dernière actualisation affichée', /actualisée le/.test(d.getElementById('majDonnees').textContent));
  v('la jauge précise qu’elle mesure du déclaré',
    /pas des sommes encaissées/.test(texte));

  console.log('\nPUZZLE ET CARTES');
  v('puzzle alimenté par les données', d.getElementById('puzzleCompte').textContent === '212');
  v('pièces posées tracées', d.getElementById('pose-gold').getAttribute('d').length > 500);
  v('pièces restantes tracées', d.getElementById('voile-argent').getAttribute('d').length > 500);
  v('légende du puzzle complète', d.getElementById('puzzleLegende').children.length === 4);
  v('carte des zones colorée', d.querySelector('#regionsZones .region').style.fill.length > 0);
  v('13 régions tracées', d.querySelectorAll('#regionsZones .region').length === 13);
  v('légende des zones complète', d.getElementById('legendeZones').children.length === 6);
  v('carte des Dahiras clonée', d.getElementById('regionsDahiras').children.length === 13);
  v('marqueur de Dahira placé', d.querySelectorAll('#marqueurs .marqueur').length === 1);

  console.log('\nANNUAIRE');
  v('fiche affichée', d.querySelectorAll('.dahira-carte').length === 1);
  v('téléphone public affiché car autorisé', /06 00 00 00 00/.test(d.getElementById('listeDahiras').textContent));
  v('filtre par zone fonctionne', (() => {
    const s = d.getElementById('fZone'); s.value = 'Nord';
    s.dispatchEvent(new w.Event('input', { bubbles:true }));
    const n = d.querySelectorAll('.dahira-carte').length;
    s.value = ''; s.dispatchEvent(new w.Event('input', { bubbles:true }));
    return n === 0;
  })());

  console.log('\nFORMULAIRES');
  const fe = d.getElementById('formEngagement');
  fe.dispatchEvent(new w.Event('submit', { bubbles:true, cancelable:true }));
  const errPrenom = fe.querySelector('.erreur[data-pour="prenom"]');
  v('validation navigateur : prénom signalé', errPrenom && !errPrenom.hidden, errPrenom?.textContent);
  v('champ marqué invalide pour les lecteurs d’écran',
    d.getElementById('prenom').getAttribute('aria-invalid') === 'true');
  v('total prévisionnel calculé par défaut',
    d.getElementById('totalAffiche').textContent.replace(/ | /g,' ') === '1 200 €',
    d.getElementById('totalAffiche').textContent);
  v('piège anti-robot présent et masqué',
    d.getElementById('site_web') && d.querySelector('.piege'));
  v('consentement non coché par défaut', d.getElementById('consentement').checked === false);
  v('rappel e-mail proposé et coché par défaut',
    d.getElementById('rappelEmail') && d.getElementById('rappelEmail').checked === true);
  v('rappel WhatsApp proposé, décoché par défaut',
    d.getElementById('rappelWhatsapp') && d.getElementById('rappelWhatsapp').checked === false);
  v('WhatsApp sans numéro : l\'utilisateur est averti', (() => {
    const wa = d.getElementById('rappelWhatsapp');
    wa.checked = true;
    wa.dispatchEvent(new w.Event('change', { bubbles:true }));
    const txt = d.getElementById('aideRappel').textContent;
    wa.checked = false; wa.dispatchEvent(new w.Event('change', { bubbles:true }));
    return /numéro de téléphone/.test(txt);
  })());
  v('aucune mention de SMS sur le site', !/\bSMS\b/.test(texte));
  v('formulaire Dahira présent', Boolean(d.getElementById('formDahira')));
  v('consentement de publication non coché par défaut',
    d.getElementById('dConsentement').checked === false);
  v('aucune adresse postale complète demandée',
    !d.querySelector('#formEngagement input[autocomplete="street-address"]'));

  console.log('\nACCORDÉONS');
  const accordeons = [...d.querySelectorAll('details.replier')];
  v('accordéons présents', accordeons.length >= 10, accordeons.length + ' sections repliables');
  v('tous ont un titre explicite',
    accordeons.every(a => (a.querySelector('summary')?.textContent || '').trim().length > 12),
    accordeons.map(a => a.querySelector('summary').textContent.trim().split('—')[0].trim()).join(' · '));
  v('aucun accordéon imbriqué',
    accordeons.every(a => !a.querySelector('details.replier')));
  v('tous fermés au chargement', accordeons.every(a => !a.open));
  v('ouverture et fermeture fonctionnent', (() => {
    const a = accordeons[0];
    a.open = true;
    const ouvert = a.open === true;
    a.open = false;
    return ouvert && a.open === false;
  })());
  v('navigation au clavier native (details/summary)',
    accordeons.every(a => a.querySelector('summary') && a.tagName === 'DETAILS'));
  v('le film et la galerie sont conservés',
    Boolean(d.querySelector('video')) && d.querySelectorAll('.galerie figure').length === 4);
  v('aucune image ni vidéo perdue',
    d.querySelectorAll('img').length >= 10 && d.querySelectorAll('video source').length === 1,
    d.querySelectorAll('img').length + ' images');
  v('l\'historique est conservé en entier', d.querySelectorAll('.frise li').length === 10);
  v('la FAQ est regroupée sous un seul bouton',
    accordeons.some(a => /Questions fréquentes/.test(a.querySelector('summary').textContent)));
  v('la FAQ garde ses 7 questions', d.querySelectorAll('.faq-q').length === 7);
  v('les questions sont des boutons, pas des accordéons imbriqués',
    d.querySelectorAll('.faq details').length === 0
    && [...d.querySelectorAll('.faq-q')].every(b => b.tagName === 'BUTTON'));
  v('réponses masquées au départ',
    [...d.querySelectorAll('.faq-r')].every(r => r.hidden === true));
  v('chaque question annonce son état',
    [...d.querySelectorAll('.faq-q')].every(b => b.getAttribute('aria-expanded') === 'false'
      && d.getElementById(b.getAttribute('aria-controls'))));
  v('un clic ouvre puis referme la réponse', (() => {
    const b = d.querySelector('.faq-q');
    const r = d.getElementById(b.getAttribute('aria-controls'));
    b.dispatchEvent(new w.MouseEvent('click', { bubbles:true }));
    const ouvert = r.hidden === false && b.getAttribute('aria-expanded') === 'true';
    b.dispatchEvent(new w.MouseEvent('click', { bubbles:true }));
    return ouvert && r.hidden === true && b.getAttribute('aria-expanded') === 'false';
  })());
  v('aucun texte de réponse perdu',
    [...d.querySelectorAll('.faq-r')].every(r => r.textContent.trim().length > 40));
  v('les boutons de participation restent visibles',
    [...d.querySelectorAll('a[href="#adherer"]')].some(a => !a.closest('details')));
  v('le formulaire d\'engagement n\'est pas replié',
    !d.getElementById('formEngagement').closest('details'));
  v('les compteurs de suivi restent visibles',
    !d.getElementById('kpiEngagements').closest('details'));
  v('le puzzle reste visible', !d.getElementById('puzzleSVG').closest('details'));

  console.log('\nDEVISE');
  v('sélecteur de devise présent', Boolean(d.getElementById('devise')));
  v('euro et franc CFA proposés',
    [...d.querySelectorAll('#devise option')].map(o => o.value).join(',') === 'EUR,XOF');
  v('euro par défaut', d.getElementById('devise').value === 'EUR');
  v('le sélecteur est masqué hors montant libre', d.getElementById('blocLibre').hidden === true);
  v('le total passe en FCFA avec le forfait libre', (() => {
    const libre = d.querySelector('input[name="forfait"][value="libre"]');
    libre.checked = true;
    libre.dispatchEvent(new w.Event('change', { bubbles:true }));
    d.getElementById('montantLibre').value = '25000';
    d.getElementById('devise').value = 'XOF';
    d.getElementById('devise').dispatchEvent(new w.Event('change', { bubbles:true }));
    const t = d.getElementById('totalAffiche').textContent;
    const argent = d.querySelector('input[name="forfait"][value="argent"]');
    argent.checked = true;
    argent.dispatchEvent(new w.Event('change', { bubbles:true }));
    return t.includes('FCFA');
  })());
  v('le total revient en euros avec un forfait fixe',
    d.getElementById('totalAffiche').textContent.includes('€'));

  console.log('\nNOUVEAUTÉS');
  const maquette = accordeons.find(a => /Maquette/.test(a.querySelector('summary').textContent));
  v('avertissement sur les visuels présent',
    /représentation souhaitée du projet/.test(maquette.textContent));
  v('il est le premier élément de la rubrique',
    maquette.querySelector('.contenu > *').classList.contains('avis'));
  v('le détail du bâtiment est dans la même rubrique',
    /Ce que nous recherchons dans le bâtiment/.test(maquette.textContent)
    && maquette.querySelectorAll('.niveau').length === 2);
  v('le programme est présenté comme un besoin',
    /besoins à satisfaire, non un bâtiment acquis/.test(maquette.textContent));
  v('plus de rubrique « Le bâtiment en détail » séparée',
    !accordeons.some(a => a.querySelector('summary').textContent.trim() === 'Le bâtiment en détail'));

  const liens = [...d.querySelectorAll('.acces a')];
  v('deux boutons d\'action en haut', liens.filter(a => a.classList.contains('primaire')
    || a.classList.contains('action')).length === 2);
  v('« Adhérer » et « Référencer ma dahira » côte à côte',
    liens.some(a => a.classList.contains('primaire') && a.getAttribute('href') === '#adherer')
    && liens.some(a => a.classList.contains('action') && a.getAttribute('href') === '#referencer'));
  v('le second bouton ouvre bien le formulaire existant',
    Boolean(d.getElementById('referencer')) && d.getElementById('referencer').querySelector('#formDahira'));
  v('libellé court prévu pour le téléphone',
    Boolean(d.querySelector('.acces .court')) && Boolean(d.querySelector('.acces .long')));

  v('bloc RIB sous le formulaire d\'adhésion', (() => {
    const rib = d.getElementById('rib');
    const form = d.getElementById('formEngagement');
    return rib && form && form.compareDocumentPosition(rib) & 4;   // rib après le formulaire
  })());
  v('le RIB est dans la section Adhérer',
    d.getElementById('rib').parentElement.closest('section').id === 'adherer');
  v('bénéficiaire indiqué',
    /ASS CONNAISSANCE ET SAVOIR/.test(d.getElementById('rib').textContent));
  v('IBAN et BIC officiels', (() => {
    const t = d.getElementById('rib').textContent;
    return t.includes('FR76 1010 7003 1900 9210 2803 703') && t.includes('BREDFRPPXXX');
  })());
  v('bouton de téléchargement du RIB', (() => {
    const a = d.querySelector('#rib a[download]');
    return a && a.getAttribute('href') === 'rib-acs.pdf';
  })());
  v('bouton de copie de l\'IBAN', Boolean(d.querySelector('#rib #copierIban')));
  v('le RIB n\'est pas replié', !d.getElementById('rib').closest('details'));
  v('mention du virement permanent dans le bloc RIB',
    /vous devez mettre en place vous-même un virement permanent/.test(d.getElementById('rib').textContent));
  v('mention du virement permanent près du choix mensuel',
    /vous devez mettre en place vous-même un virement permanent/
      .test(d.getElementById('formEngagement').textContent));
  v('l\'IBAN n\'apparaît qu\'à un seul endroit',
    (d.body.textContent.match(/FR76 1010 7003 1900 9210 2803 703/g) || []).length === 1);

  v('recherche de dahiras repliée',
    d.getElementById('annuaire').tagName === 'DETAILS');
  v('son titre reste visible fermée',
    /Trouver une dahira près de chez soi/.test(d.getElementById('annuaire').querySelector('summary').textContent));
  v('filtres et résultats conservés',
    Boolean(d.getElementById('fRecherche')) && Boolean(d.getElementById('listeDahiras'))
    && Boolean(d.getElementById('carteDahiras')));

  v('parcours de modification présent', Boolean(d.getElementById('modifier-dahira')));
  v('action clairement identifiable',
    /Modifier les informations de ma dahira/
      .test(d.getElementById('modifier-dahira').querySelector('summary').textContent));
  v('les trois coordonnées modifiables sont annoncées', (() => {
    const t = d.getElementById('modifier-dahira').textContent;
    return /adresse/i.test(t) && /e-mail/i.test(t) && /téléphone/i.test(t);
  })());
  v('le choix « plus accès à l\'e-mail » existe',
    Boolean(d.querySelector('input[name="mVoie"][value="sans_acces_email"]')));
  v('le bloc « sans accès » est masqué par défaut',
    d.getElementById('mBlocSansAcces').hidden === true);
  v('il apparaît quand on le choisit', (() => {
    const r = d.querySelector('input[name="mVoie"][value="sans_acces_email"]');
    r.checked = true;
    r.dispatchEvent(new w.Event('change', { bubbles:true }));
    const visible = d.getElementById('mBlocSansAcces').hidden === false
                 && d.getElementById('mBlocEmail').hidden === true;
    const r2 = d.querySelector('input[name="mVoie"][value="par_email"]');
    r2.checked = true; r2.dispatchEvent(new w.Event('change', { bubbles:true }));
    return visible;
  })());
  v('aucune modification directe depuis la page',
    !d.querySelector('#modifier-dahira input[id^="dNom"]'));

  console.log('\nADHÉSION À L\'ASSOCIATION');
  const sect = d.getElementById('adhesion-association');
  v('la rubrique existe', Boolean(sect));
  v('le texte demandé figure mot pour mot', (() => {
    const t = sect.textContent.replace(/\s+/g, ' ');
    return t.includes("En adhérant à l'Association Connaissance et Savoir, vous soutenez nos "
      + "projets et nos actions et contribuez à faire vivre notre association. Rejoignez une "
      + "communauté engagée et participez à son développement.");
  })());
  // --- Contrôles issus de l'audit de novembre ---

  // Le bouton du pied de page était vert sur vert : « .pied a » (0,1,1)
  // l'emportait sur « .btn » (0,1,0). Invisible, donc inutilisable.
  v('le pied de page ne repeint pas les boutons',
    /\.pied a:not\(\.btn\)\{color:var\(--vert\)\}/.test(html));

  // Les dimensions évitent que la page saute au chargement des photos ;
  // height:auto empêche ces mêmes dimensions de les déformer.
  const photos = [...d.querySelectorAll('img')];
  v('toutes les images portent leurs dimensions',
    photos.every((i) => i.getAttribute('width') && i.getAttribute('height')),
    `${photos.filter((i) => !i.getAttribute('width')).length} sans dimensions`);
  v('les images gardent leurs proportions', /img\{max-width:100%; height:auto/.test(html));

  // Aucune police, aucun script, aucune image d'origine tierce : les
  // visiteurs ne sont annoncés à personne.
  v('aucun appel à Google Fonts', !/fonts\.(googleapis|gstatic)\.com/.test(html));
  v('les polices sont servies par le site',
    (html.match(/@font-face/g) || []).length >= 5 && /fonts\/Marcellus-Regular\.woff2/.test(html));

  // Un partage sans adresse absolue ne montre aucune vignette.
  const og = d.querySelector('meta[property="og:image"]');
  v('image de partage en adresse absolue',
    Boolean(og) && /^https:\/\//.test(og.getAttribute('content')));
  v('adresse canonique déclarée', Boolean(d.querySelector('link[rel="canonical"]')));

  // Une zone qui défile doit être atteignable au clavier.
  const defilants = [...d.querySelectorAll('.scroll-x')];
  v('les tableaux défilants sont accessibles au clavier',
    defilants.length > 0 && defilants.every((e) => e.getAttribute('tabindex') === '0'
      && e.getAttribute('aria-label')));

  // Le bureau ne veut plus être appelé : l'association se joint par
  // écrit. Un numéro réintroduit par mégarde exposerait de nouveau des
  // personnes à des appels directs.
  const texteSite = d.documentElement.textContent;
  v('aucun numéro de contact de l\'association',
    !/06\s*76\s*55\s*10\s*98|06\s*45\s*53\s*61\s*62/.test(texteSite));
  v('aucun lien d\'appel vers l\'association',
    [...d.querySelectorAll('a[href^="tel:"]')].every((a) => a.closest('#listeDahiras, template')));
  v('l\'adresse de l\'association est publiée',
    Boolean(d.querySelector('a[href="mailto:acs.kbf@gmail.com"]')));

  // La rubrique est repliée pour alléger la page, mais deux liens du
  // menu la visent : repliée et non rouverte, elle paraîtrait vide.
  const replier = d.getElementById('replierAdhesion');
  v('la rubrique est repliée par défaut', Boolean(replier) && !replier.open);
  v('tout le détail est dans le volet',
    Boolean(replier) && Boolean(replier.querySelector('#lienAdhesion'))
      && Boolean(replier.querySelector('#blocAdhesions'))
      && Boolean(replier.querySelector('#blocFiscal')));
  v('le texte mandaté reste visible hors du volet',
    Boolean(sect.querySelector('.sect-lead'))
      && !sect.querySelector('.sect-lead').closest('details'));
  // Ce contrôle vérifiait la présence d'une chaîne du code source. Il teste
  // désormais le comportement : on pose l'ancre, on émet hashchange, et on
  // regarde si le bloc visé est réellement ouvert. Deux sens à couvrir —
  // une cible qui EST un bloc replié (#referencer), et une section qui en
  // CONTIENT un (#adhesion-association).
  v('un lien vers un bloc replié l\'ouvre, dans les deux sens', (() => {
    const w = d.defaultView;
    const essai = (id) => {
      const cible = d.getElementById(id);
      if (!cible) return false;
      d.querySelectorAll('details').forEach((x) => { x.open = false; });
      w.location.hash = '#' + id;
      w.dispatchEvent(new w.Event('hashchange'));
      const bloc = cible.tagName === 'DETAILS'
        ? cible
        : (cible.querySelectorAll('details').length === 1
            ? cible.querySelector('details') : null);
      return Boolean(bloc && bloc.open === true);
    };
    return essai('adhesion-association') && essai('referencer');
  })());
  v('une section à plusieurs volets ne se déploie pas entièrement', (() => {
    const w = d.defaultView;
    d.querySelectorAll('details').forEach((x) => { x.open = false; });
    w.location.hash = '#dahiras';
    w.dispatchEvent(new w.Event('hashchange'));
    return [...d.getElementById('dahiras').querySelectorAll('details')]
      .every((x) => x.open === false);
  })());
  v('les liens du menu visent bien la rubrique',
    [...d.querySelectorAll('a[href="#adhesion-association"]')].length >= 1);

  v('un bouton mène à HelloAsso', (() => {
    const a = d.getElementById('lienAdhesion');
    return Boolean(a) && /^https:\/\/www\.helloasso\.com\//.test(a.getAttribute('href'));
  })(), d.getElementById('lienAdhesion')?.getAttribute('href'));
  v('le lien est la page publique vérifiée de l\'association',
    d.getElementById('lienAdhesion').getAttribute('href')
      === 'https://www.helloasso.com/associations/association-connaissance-et-savoir');
  v('il s\'ouvre dans un nouvel onglet, sans fuite de référent', (() => {
    const a = d.getElementById('lienAdhesion');
    return a.getAttribute('target') === '_blank' && /noopener/.test(a.getAttribute('rel') || '');
  })());
  v('aucune adresse d\'administration HelloAsso n\'est utilisée',
    !/admin\.helloasso|helloasso\.com\/admin|\/associations\/[^"']+\/administration/.test(html));
  v('les trois démarches sont distinguées', (() => {
    const t = sect.textContent.replace(/\s+/g, ' ');
    return /Adhésion à l'association/.test(t) && /Engagement de contribution/.test(t)
      && /Don ponctuel/.test(t);
  })());
  v('la distinction renvoie au formulaire d\'engagement',
    Boolean(sect.querySelector('a[href="#adherer"]')));
  v('les formulaires existants sont conservés',
    Boolean(d.getElementById('formEngagement')) && Boolean(d.getElementById('formDahira')));
  v('un accès « Adhérer à l\'association » est dans la barre du haut',
    Boolean([...d.querySelectorAll('.acces a')].find((a) => /Adhérer à l'association/.test(a.textContent))));
  v('et dans le menu déroulant',
    Boolean([...d.querySelectorAll('#menuMobile a')].find((a) => /Adhérer à l'association/.test(a.textContent))));

  v('l\'objectif de 200 adhérents est annoncé',
    /Notre objectif : 200 adhérents actifs/.test(sect.textContent));
  v('le compteur affiche le nombre venu du serveur',
    d.getElementById('adhActifs').textContent === '137',
    d.getElementById('adhActifs').textContent);
  v('le reste à faire est calculé', d.getElementById('adhRestants').textContent === '63');
  v('la barre de progression suit le chiffre',
    d.getElementById('jaugeBarre').style.width === '69%',
    d.getElementById('jaugeBarre').style.width);
  v('la période d\'adhésion est indiquée',
    /12 mois/.test(d.getElementById('adhPeriode').textContent));
  v('la date de dernière synchronisation est affichée',
    /synchronisation/i.test(d.getElementById('adhMaj').textContent)
    && /2026/.test(d.getElementById('adhMaj').textContent),
    d.getElementById('adhMaj').textContent);
  v('il est dit que le chiffre ne couvre que HelloAsso',
    /ne portent que sur les adhésions enregistrées sur HelloAsso/
      .test(d.getElementById('adhSource').textContent.replace(/\s+/g, ' ')));
  v('la mise en garde sur l\'utilité publique est présente mot pour mot', (() => {
    const t = sect.textContent.replace(/\s+/g, ' ');
    return t.includes("Le seuil de 200 adhérents est l'un des critères examinés pour une "
      + "éventuelle reconnaissance d'utilité publique. L'atteindre ne garantit pas cette "
      + "reconnaissance, qui dépend d'autres conditions et d'une décision administrative.");
  })());

  v('aucune promesse fiscale n\'est faite par défaut',
    d.getElementById('blocFiscal').hidden === true);
  // Contrôle indépendant de la profondeur : la mention fiscale ne doit
  // exister nulle part ailleurs que dans le bloc prévu, lequel est
  // masqué. L'ancienne version visait un niveau d'imbrication précis et
  // devenait fausse dès qu'on repliait la rubrique.
  v('aucun texte fiscal n\'est visible tant que l\'interrupteur est éteint', (() => {
    const copie = sect.cloneNode(true);
    copie.querySelector('#blocFiscal')?.remove();
    return !/réduction d'impôt de 66/.test(copie.textContent)
        && d.getElementById('blocFiscal').hidden === true;
  })());
  v('l\'affichage fiscal dépend d\'un réglage serveur',
    /fiscal_actif/.test(html) && /AFFICHER_INFO_FISCALE/.test(
      fs.readFileSync(racine + 'netlify/functions/donnees-publiques.mjs', 'utf8')));
  v('aucun droit statutaire n\'est promis', (() => {
    const t = sect.textContent.replace(/\s+/g, ' ');
    return !/assemblée générale|droit de vote|voter/i.test(t);
  })());
  v('aucune confusion entre intérêt général et utilité publique',
    !/reconnue d'utilité publique/i.test(sect.textContent));

  console.log('\nBESOIN D\'AIDE — boîte de dialogue');
  const boite = d.getElementById('boiteAide');
  v('la boîte de dialogue existe', Boolean(boite) && boite.tagName === 'DIALOG');
  v('elle est fermée au chargement', Boolean(boite) && !boite.hasAttribute('open'));
  v('elle porte un nom accessible',
    Boolean(boite) && Boolean(d.getElementById(boite.getAttribute('aria-labelledby'))));
  v('son titre est celui demandé',
    d.getElementById('titreAide').textContent.trim() === "Besoin d'aide ? Écrivez-nous ici",
    d.getElementById('titreAide').textContent.trim());
  // La classe « aide » sert déjà aux textes d'aide, avec un alignement à
  // droite et une marge : la lui donner décentrerait la boîte.
  v('aucune classe de la boîte n’en recopie une autre',
    Boolean(boite) && !boite.classList.contains('aide')
    && boite.classList.contains('boite-aide'));
  v('un bouton flottant ouvre la boîte depuis n’importe où', (() => {
    const f = d.querySelector('.aide-flottant');
    return Boolean(f) && f.classList.contains('ouvrir-aide')
      && /Besoin d'aide/.test(f.textContent);
  })());
  v('un bouton de fermeture est prévu', Boolean(d.getElementById('fermerAide')));
  v('le formulaire est dans la boîte, et nulle part ailleurs',
    d.querySelectorAll('#formContact').length === 1
    && boite.contains(d.getElementById('formContact')));
  v('la rubrique du bas ouvre la même boîte', (() => {
    const b = d.querySelector('#contact .ouvrir-aide');
    return Boolean(b) && /Écrivez-nous ici/.test(b.textContent);
  })());
  v('la rubrique existe', Boolean(d.getElementById('formContact')));
  v('les champs demandés sont tous là', (() => {
    const f = d.getElementById('formContact');
    return ['cPrenom','cNom','cEmail','cTel','cObjet','cMessage','btnContact']
      .every((id) => f.querySelector('#' + id));
  })());
  v('l’objet est une liste déroulante', d.getElementById('cObjet').tagName === 'SELECT');
  v('elle propose les objets demandés', (() => {
    const choix = [...d.querySelectorAll('#cObjet option')]
      .map((o) => o.textContent.trim()).filter((t) => !/Choisissez/.test(t));
    return choix.join('|') === "Être prévenu de l'ouverture des adhésions|"
      + "Question sur le projet|Question sur l'adhésion|"
      + 'Référencement de ma dahira|Autre question';
  })(), [...d.querySelectorAll('#cObjet option')].map((o) => o.textContent.trim()).join(' · '));
  v('la liste de la page et celle du serveur concordent', (() => {
    const page = [...d.querySelectorAll('#cObjet option')]
      .map((o) => o.textContent.trim()).filter((t) => !/Choisissez/.test(t));
    return page.every((t) => OBJETS_SERVEUR.includes(t)) && page.length === OBJETS_SERVEUR.length;
  })());
  v('le téléphone reste facultatif',
    !d.getElementById('cTel').hasAttribute('required'));
  v('le bouton porte le libellé demandé',
    d.getElementById('btnContact').textContent.trim() === 'Envoyer mon message',
    d.getElementById('btnContact').textContent.trim());
  v('le message est une zone de texte multiligne',
    d.getElementById('cMessage').tagName === 'TEXTAREA');
  v('chaque champ a son étiquette', ['cPrenom','cNom','cEmail','cTel','cObjet','cMessage']
    .every((id) => d.querySelector(`label[for="${id}"]`)));
  v('les cinq champs requis sont obligatoires', ['cPrenom','cNom','cEmail','cObjet','cMessage']
    .every((id) => d.getElementById(id).hasAttribute('required')));
  v('les longueurs sont bornées dès la page', (() => {
    const max = { cPrenom:'120', cNom:'120', cEmail:'160', cTel:'40', cMessage:'5000' };
    return Object.entries(max).every(([id, n]) => d.getElementById(id).getAttribute('maxlength') === n);
  })());
  v('le champ e-mail est de type e-mail',
    d.getElementById('cEmail').getAttribute('type') === 'email');
  v('un piège à robots est présent et hors du clavier', (() => {
    const p = d.querySelector('#formContact .piege input');
    return Boolean(p) && p.getAttribute('tabindex') === '-1';
  })());
  v('la mention sur l’usage des informations est visible', (() => {
    const t = d.querySelector('#formContact .mention-donnees');
    if (!t) return false;
    const texte = t.textContent.replace(/\s+/g, ' ').trim();
    return /uniquement à traiter votre demande/.test(texte) && /ni transmises à des tiers/.test(texte);
  })());
  v('elle renvoie à la page de confidentialité',
    Boolean(d.querySelector('#formContact .mention-donnees a[href="confidentialite.html"]')));
  v('une zone de statut annoncée aux lecteurs d’écran', (() => {
    const z = d.getElementById('statutContact');
    return Boolean(z) && z.getAttribute('role') === 'status' && z.getAttribute('aria-live') === 'polite';
  })());
  v('le formulaire envoie au serveur, sans ouvrir la messagerie',
    /fetch\('\/api\/contact'/.test(html) && !/#formContact[\s\S]{0,400}mailto:/.test(html));
  v('le message exact de succès est celui demandé',
    html.includes('Merci ! Votre message a bien été envoyé. Nous vous répondrons dès que possible.'));
  v('la confirmation n’est affichée qu’après accord du serveur',
    /if\(r\.ok && rep\.ok\)\{[\s\S]{0,400}bien été envoyé/.test(html));
  v('le double clic est bloqué par un drapeau',
    /if\(envoiEnCours\) return;[\s\S]{0,4000}\/api\/contact/.test(html));
  // Un lien présent dans le code ne suffit pas : le menu déroulant est
  // masqué au-dessus de 1000 px, la barre du haut en dessous. Il faut
  // donc le lien AUX DEUX endroits pour qu'il soit atteignable partout.
  v('un lien « Nous contacter » dans la barre du haut (grand écran)',
    Boolean([...d.querySelectorAll('.acces a')].find((a) => /Nous contacter/.test(a.textContent))));
  v('un lien « Nous contacter » dans le menu déroulant (petit écran)',
    Boolean([...d.querySelectorAll('#menuMobile a')].find((a) => /Nous contacter/.test(a.textContent))));
  v('chaque entrée du menu déroulant mène à une section existante',
    [...d.querySelectorAll('#menuMobile a')].every((a) => {
      const h = a.getAttribute('href') || '';
      return !h.startsWith('#') || Boolean(d.getElementById(h.slice(1)));
    }));
  v('un lien « Nous contacter » figure dans le pied de page',
    Boolean([...d.querySelectorAll('footer a')].find((a) => /Nous contacter/.test(a.textContent))));
  v('tous les liens « Nous contacter » mènent à la rubrique', (() => {
    const cibles = [...d.querySelectorAll('header a, footer a')]
      .filter((a) => /Nous contacter/.test(a.textContent))
      .map((a) => a.getAttribute('href'));
    return cibles.length === 3 && cibles.every((h) => h === '#nous-ecrire')
      && Boolean(d.getElementById('nous-ecrire'));
  })());
  v('aucune clé d’envoi dans la page publique',
    !/BREVO_API_KEY|RESEND_API_KEY|xkeysib-|re_[A-Za-z0-9]{20,}/.test(html));

  console.log('\nMODE TEST');
  v('aucun bandeau de test par défaut',
    d.getElementById('bandeauTest').hidden === true);
  v('le bandeau apparaît avec ?test=1',
    domTest.window.document.getElementById('bandeauTest').hidden === false);
  v('il dit que l\'essai ne comptera pas', (() => {
    const t = domTest.window.document.getElementById('bandeauTest').textContent;
    // Le bandeau ne renvoie plus à l'adresse : le mode se retient d'une
    // page à l'autre, et c'est le bouton « Quitter » qui en sort.
    return /totaux publics/.test(t) && /suivi/.test(t)
        && /jauge/.test(t) && /aucun rappel/.test(t)
        && /Quitter le mode test/.test(t);
  })());
  /* --- STATUT DE DÉMONSTRATION -----------------------------------
     Le sens de la sécurité compte plus que la présence du bandeau : il
     doit être visible SANS que rien ne s'exécute, et ne disparaître que
     sur une réponse explicite du serveur. */
  {
    const d = dom.window.document;
    const b = d.getElementById('bandeauDemo');
    v('le bandeau de démonstration existe', Boolean(b));
    // Le banc simule une campagne ouverte, donc le script lève le
    // bandeau à juste titre. Le défaut se vérifie sur le HTML livré,
    // avant qu'aucun script ne s'exécute : c'est ce que voit un
    // visiteur dont le réseau est lent, et un robot d'indexation.
    v('il est visible dans le HTML livré, avant tout script',
      /<div class="bandeau-demo" id="bandeauDemo" role="note">/.test(html));
    v('il dit que les adhésions ne sont pas ouvertes',
      Boolean(b) && /adhésions ne sont pas encore ouvertes/i.test(b.textContent));
    v('il dit quand la campagne démarre',
      Boolean(b) && /février/i.test(b.textContent));
    v('il annonce que le formulaire est désactivé',
      Boolean(b) && /désactivé/i.test(b.textContent));
    v('il n\'invite plus à s\'engager dès maintenant',
      Boolean(b) && !/vous engager dès maintenant/i.test(b.textContent));
    v('il offre une suite : être prévenu de l\'ouverture',
      Boolean(b) && Boolean(b.querySelector('[data-prevenir]')));
    v('il ne se ferme pas d\'un clic : ce n\'est pas une sollicitation',
      Boolean(b) && b.querySelectorAll('button').length === 0);

    const a = d.getElementById('avisDemo');
    v('le même statut est rappelé là où l\'on s\'engage', Boolean(a));
    v('ce rappel est visible lui aussi dans le HTML livré',
      /<div class="avis-demo" id="avisDemo">/.test(html));
    // Et la levée fonctionne : le banc répond collecte_demarree vrai.
    v('une campagne déclarée ouverte lève bien les deux',
      Boolean(b) && b.hidden === true && Boolean(a) && a.hidden === true);
    v('il redit qu\'aucun paiement n\'est effectué',
      Boolean(a) && /aucun paiement/i.test(a.textContent));

    /* --- LA CLÔTURE DU FORMULAIRE -------------------------------
       Le point qui compte : elle doit être dans le HTML livré, pas
       posée par un script. Un visiteur dont le JavaScript ne part
       pas doit trouver le formulaire déjà fermé. */
    v('le formulaire d\'engagement est clos dans le HTML livré',
      /<fieldset id="clotureEngagement" class="cloture" disabled>/.test(html));
    v('la clôture enveloppe le bouton d\'envoi', (() => {
      const cl = html.indexOf('id="clotureEngagement"');
      const fin = html.indexOf('</form>', cl);
      const btn = html.indexOf('id="btnEngagement"');
      return cl > -1 && btn > cl && btn < fin;
    })());
    v('le formulaire reste consultable : il n\'est pas masqué',
      !/\.cloture\[disabled\][^}]*display:\s*none/.test(html));
    v('la réouverture est pilotée par la donnée',
      /cloture\.disabled = false/.test(html)
      && /collecte_demarree === true\) \|\| MODE_TEST_ACTIF/.test(html));

    /* --- LE JOUR DE L'OUVERTURE ---------------------------------
       Le banc répond collecte_demarree: true. Tout doit être revenu
       à l'état normal, sans redéploiement ni intervention. */
    v('à l’ouverture, le formulaire redevient actif',
      d.getElementById('clotureEngagement').disabled === false);
    v('les boutons d’appel retrouvent leur libellé', (() => {
      const cta = [...d.querySelectorAll('[data-cta-adhesion]')];
      return cta.length >= 3 && cta.every((a) => a.textContent.trim() === a.dataset.ouvert);
    })());
    v('et ils mènent de nouveau au formulaire', (() => {
      const cta = [...d.querySelectorAll('[data-cta-adhesion]')];
      return cta.length >= 3 && cta.every((a) => a.getAttribute('href') === '#adherer');
    })());
    v('plus aucun n’envoie vers « être prévenu »',
      d.querySelectorAll('[data-cta-adhesion][data-prevenir]').length === 0);
    v('le libellé d’origine vient du HTML, il n’est pas inventé', (() => {
      const cta = [...d.querySelectorAll('[data-cta-adhesion]')];
      return cta.every((a) => /Adhérer/.test(a.dataset.ouvert || ''));
    })());

    // Le bandeau ne doit se lever que sur collecte_demarree === true.
    const src = html;
    v('la levée est pilotée par la donnée, non par le code',
      /collecte_demarree === true/.test(src));
    v('aucune autre condition ne peut la lever',
      (src.match(/bandeauDemo/g) || []).length === 2);
  }

  v('il indique comment revenir au mode normal', (() => {
    const d = domTest.window.document;
    const barre = d.getElementById('barreTest');
    return Boolean(barre) && Boolean(d.getElementById('quitterTest'))
        && /ne comptent pas dans le projet/.test(barre.textContent);
  })());
  v('il se voit avant le formulaire',
    d.getElementById('bandeauTest').compareDocumentPosition(d.getElementById('prenom'))
      & 4);
  v('le drapeau est transmis au serveur',
    /est_test:\s*MODE_TEST/.test(html));
  v('le mode test se lit dans l\'adresse, pas ailleurs',
    /get\('test'\)\s*===\s*'1'/.test(html));
  v('le bouton d\'envoi annonce l\'essai',
    /MODE_TEST \? 'Enregistrement \(test\)…'/.test(html));
  v('le formulaire de dahira n\'est pas touché',
    !/d_site_web[\s\S]{0,200}est_test/.test(html));

  console.log('\nLOGOS DES DEUX STRUCTURES');
  const logosHaut = [...d.querySelectorAll('.topbar img')].map((i) => i.getAttribute('src'));
  const logosBas  = [...d.querySelectorAll('footer .logos img')].map((i) => i.getAttribute('src'));
  v('le logo ACS est en haut de page', logosHaut.some((s) => /logo-acs/.test(s)));
  v('le logo FAF est en haut de page', logosHaut.some((s) => /logofaf/.test(s)));
  v('les deux logos sont côte à côte', (() => {
    const m = d.querySelector('.topbar .marques');
    return Boolean(m) && m.querySelectorAll('img').length === 2;
  })());
  v('le logo ACS est en bas de page', logosBas.some((s) => /logo-acs/.test(s)));
  v('le logo FAF est en bas de page', logosBas.some((s) => /logofaf/.test(s)));
  v('les deux structures sont nommées en bas de page', (() => {
    const t = d.querySelector('footer .logos').textContent;
    return /Connaissance et Savoir/.test(t) && /Ansaruddîne/.test(t);
  })());
  v('la Fédération est nommée dans la signature du haut',
    /Ansaruddîne/.test(d.querySelector('.topbar .brand b').textContent));
  v('chaque logo porte un texte alternatif',
    [...d.querySelectorAll('.topbar img, footer .logos img')]
      .every((i) => (i.getAttribute('alt') || '').trim().length > 0));
  v('les fichiers de logo existent',
    [...new Set([...logosHaut, ...logosBas])]
      .every((chemin) => fs.existsSync(racine + 'public/' + chemin)));

  console.log('\nACCESSIBILITÉ ET MOBILE');
  v('langue déclarée', d.documentElement.lang === 'fr');
  v('viewport présent', Boolean(d.querySelector('meta[name=viewport]')));
  v('toutes les images ont un texte alternatif',
    [...d.querySelectorAll('img')].every(i => i.hasAttribute('alt')));
  v('tous les champs ont une étiquette',
    [...d.querySelectorAll('input:not([type=radio]):not([type=checkbox]), select, textarea')]
      .every(i => !i.id || d.querySelector('label[for="' + i.id + '"]')));
  v('tableaux dans une zone de défilement',
    [...d.querySelectorAll('table')].every(t => t.closest('.scroll-x')));
  v('lien vers la confidentialité', Boolean(d.querySelector('a[href="confidentialite.html"]')));

  // Le siège a été transféré à Poissy le 8 février 2025 (récépissé,
  // RNA W771003798). L'ancienne adresse ne doit réapparaître nulle part :
  // elle contredirait les pièces officielles remises aux bailleurs.
  const pageEntiere = d.documentElement.textContent;
  v('siège social à jour (Poissy)', pageEntiere.includes('4 rue des Monts Chauvets'));

  // Modes de règlement proposés : l'annuel a été ajouté à la demande du
  // bureau. Le serveur ne tient pas de liste fermée, mais le courriel de
  // confirmation ne parle de virement permanent que si le libellé
  // contient « virement » — d'où ce contrôle.
  const reglements = [...d.querySelectorAll('#preference option')].map(o => o.textContent.trim());
  v('virement annuel proposé', reglements.includes('Virement annuel'));

  // La case « je cotise déjà » n'a de valeur que si elle remonte jusqu'au
  // bureau : cochée mais non transmise, elle donnerait une fausse
  // impression d'avoir été prise en compte.
  // Valeurs par défaut demandées par le bureau : la plupart des
  // contributeurs sont en Île-de-France et règlent par virement mensuel.
  const choisi = (id) => {
    const sel = d.getElementById(id);
    const o = [...sel.options].find(x => x.selected) || sel.options[0];
    return o ? o.textContent.trim() : null;
  };
  v('zone par défaut : Île-de-France', choisi('zone') === 'Île-de-France');
  v('règlement par défaut : virement mensuel', choisi('preference') === 'Virement mensuel');

  // Le pays : caché par défaut, révélé par « Hors de France ».
  const pays = d.getElementById('pays');
  v('champ pays présent', Boolean(pays));
  v('champ pays caché au départ', Boolean(d.getElementById('champPays')?.hidden));
  v('champ pays transmis au serveur', /pays:\s*document\.getElementById\('zone'\)\.value/
    .test(d.documentElement.innerHTML));
  v('liste de pays proposée',
    (d.getElementById('listePays')?.querySelectorAll('option').length || 0) >= 20);
  v('pays exigé hors de France',
    /Indiquez votre pays de résidence/.test(d.documentElement.innerHTML));

  const caseDeja = d.getElementById('dejaCotisant');
  v('case « je cotise déjà » présente', Boolean(caseDeja));
  v('case « je cotise déjà » non obligatoire',
    Boolean(caseDeja) && !caseDeja.required);
  v('case « je cotise déjà » transmise au serveur',
    /deja_cotisant:\s*document\.getElementById\('dejaCotisant'\)\.checked/
      .test(d.documentElement.innerHTML));
  v('case « je cotise déjà » invite à s\'enregistrer quand même',
    Boolean(caseDeja) && /quand m[êe]me/i.test(caseDeja.closest('label').textContent));
  v('tous les virements reconnus par le courriel',
    reglements.filter(t => /^Virement/.test(t)).length === 3);

  // Les personnes qui cotisaient avant la mise en ligne doivent
  // s'enregistrer : sans cette note, leur versement reste invisible.
  const avis = d.getElementById('avisDejaCotisant');
  v('note aux cotisants existants présente', Boolean(avis));
  v('note placée avant le formulaire',
    Boolean(avis) && Boolean(avis.compareDocumentPosition(d.getElementById('formEngagement'))
      & 4));
  v('note indique la formule Libre et le virement mensuel',
    Boolean(avis) && /Libre/.test(avis.textContent) && /Virement mensuel/.test(avis.textContent));
  v('ancienne adresse absente',
    !/Petite Grille|Saint-Thibault|77400/.test(pageEntiere));

  console.log('\n' + '─'.repeat(60));
  console.log(ok + ' / ' + total + ' contrôles réussis');
  process.exit(ok === total && erreurs.length === 0 ? 0 : 1);
}, 2500);
