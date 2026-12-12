/**
 * Fabrication du CSV joint aux e-mails de l'association.
 *
 * Destination : Excel en français. D'où le point-virgule comme
 * séparateur, la virgule décimale, les dates en JJ/MM/AAAA et le BOM en
 * tête du fichier — sans lui, Excel lit l'UTF-8 comme du latin-1 et les
 * accents deviennent illisibles.
 */

/** Caractères qui, en tête de cellule, font d'un texte une formule. */
const DEBUTS_DANGEREUX = ['=', '+', '-', '@', '\t', '\r', '\n'];

/**
 * Neutralise l'injection de formule.
 *
 * Une cellule commençant par « = » ou « + » est exécutée par Excel et
 * LibreOffice. Un participant qui saisirait `=HYPERLINK(...)` dans son
 * nom ou son message pourrait ainsi piéger celui qui ouvre le fichier.
 * L'apostrophe en tête force la lecture en texte ; Excel ne l'affiche
 * pas. Seul effet visible : un téléphone saisi « +33… » apparaît avec
 * une apostrophe dans certains tableurs.
 */
export function neutraliser(valeur) {
  const t = String(valeur ?? '');
  if (!t) return '';
  return DEBUTS_DANGEREUX.includes(t[0]) ? `'${t}` : t;
}

/** Cellule texte : neutralisée, guillemetée, guillemets internes doublés. */
function texte(valeur) {
  if (valeur === null || valeur === undefined || valeur === '') return '""';
  const t = neutraliser(valeur).replace(/[\r\n]+/g, ' ').trim();
  return `"${t.replace(/"/g, '""')}"`;
}

/** Nombre : virgule décimale, sans guillemets, pour qu'Excel le calcule. */
function nombre(valeur, decimales = 2) {
  if (valeur === null || valeur === undefined || valeur === '') return '';
  const n = Number(valeur);
  if (!Number.isFinite(n)) return '';
  return n.toFixed(decimales).replace('.', ',');
}

function entier(valeur) {
  if (valeur === null || valeur === undefined || valeur === '') return '';
  const n = Number(valeur);
  return Number.isFinite(n) ? String(Math.round(n)) : '';
}

/** Date et heure en JJ/MM/AAAA HH:MM, heure de Paris. */
function horodatage(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit',
      year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(d).map((x) => [x.type, x.value])
  );
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/** Date seule en JJ/MM/AAAA. */
function dateSeule(valeur) {
  if (!valeur) return '';
  const d = new Date(valeur);
  if (Number.isNaN(d.getTime())) return '';
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', year: 'numeric',
    }).formatToParts(d).map((x) => [x.type, x.value])
  );
  return `${p.day}/${p.month}/${p.year}`;
}

const oui = (v) => (v ? 'Oui' : 'Non');

const NOM_FORFAIT = { bronze: 'Bronze', argent: 'Argent', gold: 'Gold', libre: 'Libre' };
const NOM_DEVISE = { EUR: 'EUR', XOF: 'FCFA' };

/** Colonnes du fichier : intitulé affiché, et comment lire la ligne. */
const COLONNES = [
  ['Référence',               (e) => texte(e.reference)],
  ['Reçu le',                 (e) => horodatage(e.recu_le)],
  ['Prénom',                  (e) => texte(e.prenom)],
  ['Nom',                     (e) => texte(e.nom)],
  ['E-mail',                  (e) => texte(e.email)],
  ['Téléphone',               (e) => texte(e.telephone)],
  ['Code postal',             (e) => texte(e.code_postal)],
  ['Ville',                   (e) => texte(e.ville)],
  ['Département',             (e) => texte(e.departement)],
  ['Zone',                    (e) => texte(e.zone)],
  ['Pays',                    (e) => texte(e.pays || (e.zone === 'Hors de France' ? '' : 'France'))],
  ['Dahira',                  (e) => texte(e.dahira)],
  ['Forfait',                 (e) => texte(NOM_FORFAIT[e.forfait] || e.forfait)],
  // Le franc CFA ne se divise pas : aucune décimale pour lui.
  ['Montant déclaré',         (e) => nombre(e.montant_mensuel_declare, e.devise === 'XOF' ? 0 : 2)],
  ['Devise',                  (e) => texte(NOM_DEVISE[e.devise] || e.devise || 'EUR')],
  ['Périodicité',             (e) => texte(e.periodicite === 'mensuelle' ? 'Mensuelle' : e.periodicite)],
  ['Durée (mois)',            (e) => entier(e.duree_mois)],
  ['Total prévisionnel',      (e) => nombre(e.total_previsionnel, e.devise === 'XOF' ? 0 : 2)],
  ['Préférence de règlement', (e) => texte(e.preference_reglement)],
  ['Cotise déjà',             (e) => texte(oui(e.deja_cotisant))],
  ['Statut',                  (e) => texte(e.statut)],
  ['Début',                   (e) => dateSeule(e.debut_engagement)],
  ['Fin prévue',              (e) => dateSeule(e.fin_engagement)],
  ['Rappel e-mail',           (e) => texte(oui(e.rappel_email))],
  ['Rappel WhatsApp',         (e) => texte(oui(e.rappel_whatsapp))],
  ['Consentement le',         (e) => horodatage(e.consentement_le)],
  ['Message',                 (e) => texte(e.message)],
];

/**
 * @param {Array<object>} lignes  engagements, déjà filtrés des tests
 * @returns {string} le contenu du fichier, BOM compris
 */
export function fabriquerCSV(lignes) {
  const entete = COLONNES.map(([nom]) => `"${nom}"`).join(';');
  const corps = (lignes || []).map((e) => COLONNES.map(([, lire]) => lire(e)).join(';'));
  return '﻿' + [entete, ...corps].join('\r\n') + '\r\n';
}

/* ---------------------------------------------------------------------
   DEMANDES DE PARTENARIAT
   ---------------------------------------------------------------------
   Export distinct de celui des engagements. Les trois montants restent
   dans trois colonnes séparées : proposé par le demandeur, confirmé par
   l'association, réellement reçu. Les additionner serait une faute.
   --------------------------------------------------------------------- */
const NOM_PROFIL = {
  particulier: 'Particulier', entreprise: 'Entreprise',
  association_ong: 'Association ou ONG', fondation: 'Fondation',
  bailleur: 'Bailleur de fonds', autre: 'Autre',
};
const NOM_RYTHME = {
  ponctuel: 'Ponctuel', plusieurs_versements: 'Plusieurs versements',
  a_discuter: 'À discuter',
};
const NOM_PREFERENCE = { email: 'E-mail', telephone: 'Téléphone', visio: 'Visioconférence' };
const liste = (v) => (Array.isArray(v) ? v.join(' | ') : texte(v));

const COLONNES_PARTENARIAT = [
  ['Référence',                (e) => texte(e.reference)],
  ['Reçue le',                 (e) => horodatage(e.recu_le)],
  ['Statut',                   (e) => texte(e.statut)],
  ['Profil',                   (e) => texte(NOM_PROFIL[e.profil] || e.profil)],
  ['Organisme',                (e) => texte(e.organisme)],
  ['Prénom',                   (e) => texte(e.contact_prenom)],
  ['Nom',                      (e) => texte(e.contact_nom)],
  ['Fonction',                 (e) => texte(e.fonction)],
  ['E-mail',                   (e) => texte(e.email)],
  ['Téléphone',                (e) => texte(e.telephone)],
  ['Pays',                     (e) => texte(e.pays)],
  ['Objet de la démarche',     (e) => liste(e.objets)],
  ['Montant proposé',          (e) => (e.montant_a_discuter ? texte('À discuter')
                                        : nombre(e.montant_propose, e.devise === 'XOF' ? 0 : 2))],
  ['Devise proposée',          (e) => texte(e.devise === 'XOF' ? 'FCFA' : e.devise)],
  ['Rythme',                   (e) => texte(NOM_RYTHME[e.rythme] || e.rythme)],
  ['Période envisagée',        (e) => texte(e.periode)],
  ['Montant confirmé',         (e) => nombre(e.montant_confirme, e.devise_confirmee === 'XOF' ? 0 : 2)],
  ['Montant réellement reçu',  (e) => nombre(e.montant_recu, e.devise_confirmee === 'XOF' ? 0 : 2)],
  ['Devise confirmée',         (e) => texte(e.devise_confirmee === 'XOF' ? 'FCFA' : e.devise_confirmee)],
  ['Soutien en nature',        (e) => texte(e.nature_description)],
  ['Documents demandés',       (e) => liste(e.documents)],
  ['Autre document',           (e) => texte(e.autre_document)],
  ['Préférence de contact',    (e) => texte(NOM_PREFERENCE[e.preference_contact] || e.preference_contact)],
  ['Disponibilités',           (e) => texte(e.disponibilites)],
  ['Message',                  (e) => texte(e.message)],
  ['Note interne',             (e) => texte(e.note_interne)],
];

/**
 * @param {Array<object>} lignes  demandes de partenariat, tests déjà écartés
 * @returns {string} le contenu du fichier, BOM compris
 */
export function fabriquerCSVPartenariats(lignes) {
  const entete = COLONNES_PARTENARIAT.map(([nom]) => `"${nom}"`).join(';');
  const corps = (lignes || []).map(
    (e) => COLONNES_PARTENARIAT.map(([, lire]) => lire(e)).join(';')
  );
  return '﻿' + [entete, ...corps].join('\r\n') + '\r\n';
}

/** partenariats-zawiya-2026-12-11.csv */
export function nomFichierCSVPartenariats(date = new Date(), estTest = false) {
  return nomFichierCSV(date, estTest).replace('engagements-', 'partenariats-');
}

/* ---------------------------------------------------------------------
   ANNUAIRE DES DAHIRAS
   ---------------------------------------------------------------------
   Troisième export, distinct des deux autres. Une Dahira référencée
   n'est ni un engagement ni un soutien : aucun montant ne figure ici,
   et l'effectif déclaré ne se confond avec aucun chiffre de collecte.
   --------------------------------------------------------------------- */
const COLONNES_DAHIRA = [
  ['Référence',                (d) => texte(d.reference)],
  ['Reçue le',                 (d) => horodatage(d.recu_le)],
  ['Statut',                   (d) => texte(d.statut)],
  ['Dahira',                   (d) => texte(d.nom)],
  ['Guide',                    (d) => texte(d.guide)],
  ['Zone',                     (d) => texte(d.zone)],
  ['Ville',                    (d) => texte(d.ville)],
  ['Code postal',              (d) => texte(d.code_postal)],
  ['Département',              (d) => texte(d.departement)],
  ['Lieu des activités',       (d) => texte(d.lieu_activites)],
  ['Responsable',              (d) => texte(d.responsable_nom)],
  ['E-mail du responsable',    (d) => texte(d.responsable_email)],
  ['Téléphone du responsable', (d) => texte(d.responsable_telephone)],
  ['Téléphone public',         (d) => texte(d.contact_public_telephone)],
  ['Affichage du téléphone autorisé', (d) => texte(oui(d.contact_public_autorise))],
  ['Khadara du vendredi',      (d) => texte(oui(d.khadara_vendredi))],
  ['Horaire de la Khadara',    (d) => texte(d.khadara_horaire)],
  ['Wazifa quotidienne',       (d) => texte(oui(d.wazifa_quotidienne))],
  ['Horaire de la Wazifa',     (d) => texte(d.wazifa_horaire)],
  // Déclaré par la Dahira elle-même, jamais vérifié ni rapproché des
  // engagements : l'intitulé le dit, pour qu'aucune lecture ne l'oublie.
  ['Disciples déclarés',       (d) => entier(d.effectif)],
  ['Version du consentement',  (d) => texte(d.consentement_version)],
  ['Note interne',             (d) => texte(d.note_interne)],
];

/**
 * @param {Array<object>} lignes  fiches de Dahiras, tests déjà écartés
 * @returns {string} le contenu du fichier, BOM compris
 */
export function fabriquerCSVDahiras(lignes) {
  const entete = COLONNES_DAHIRA.map(([nom]) => `"${nom}"`).join(';');
  const corps = (lignes || []).map(
    (d) => COLONNES_DAHIRA.map(([, lire]) => lire(d)).join(';')
  );
  return '﻿' + [entete, ...corps].join('\r\n') + '\r\n';
}

/** dahiras-zawiya-2026-12-12.csv, ou TEST-dahiras-… pour un essai. */
export function nomFichierCSVDahiras(date = new Date(), estTest = false) {
  return nomFichierCSV(date, estTest).replace('engagements-', 'dahiras-');
}

/**
 * Récapitulatif de l'annuaire : combien de fiches, dans quel état, dans
 * quelles zones.
 *
 * L'effectif déclaré est rendu avec le nombre de fiches qui l'ont
 * renseigné. Sans cette précision, une somme portant sur trois fiches
 * sur douze se lirait comme le total de l'annuaire.
 */
export function totauxDahiras(lignes) {
  const fiches = lignes || [];
  const compter = (cle, defaut) => {
    const m = new Map();
    for (const d of fiches) {
      const v = (d[cle] || '').trim() || defaut;
      m.set(v, (m.get(v) || 0) + 1);
    }
    return [...m.entries()]
      .map(([libelle, nombre]) => ({ libelle, nombre }))
      .sort((a, b) => b.nombre - a.nombre || a.libelle.localeCompare(b.libelle, 'fr'));
  };

  let somme = 0;
  let renseignees = 0;
  for (const d of fiches) {
    const n = Number(d.effectif);
    if (Number.isFinite(n) && n > 0) { somme += n; renseignees++; }
  }

  return {
    nombre: fiches.length,
    parStatut: compter('statut', 'statut non renseigné'),
    parZone: compter('zone', 'zone non précisée'),
    effectifDeclare: { somme, renseignees },
  };
}

/**
 * engagements-zawiya-2026-10-25.csv — ou TEST-engagements-… pour un
 * fichier d'essai. Le préfixe est en tête du nom, et en capitales : dans
 * un dossier de téléchargements, un fichier d'essai ne doit jamais
 * pouvoir passer pour le fichier de suivi réel.
 */
export function nomFichierCSV(date = new Date(), estTest = false) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('fr-CA', {
      timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date).map((x) => [x.type, x.value])
  );
  return `${estTest ? 'TEST-' : ''}engagements-zawiya-${p.year}-${p.month}-${p.day}.csv`;
}

/**
 * Totaux par devise. Les devises ne sont jamais additionnées entre elles :
 * la fonction renvoie une entrée par devise rencontrée.
 */
export function totauxParDevise(lignes) {
  const parDevise = new Map();
  for (const e of lignes || []) {
    const d = e.devise || 'EUR';
    if (!parDevise.has(d)) {
      parDevise.set(d, {
        devise: d,
        libelle: NOM_DEVISE[d] || d,
        nombre: 0,
        mensuel: 0,
        horizon24: 0,
        toutesDurees: 0,
        periodicites: new Set(),
      });
    }
    const t = parDevise.get(d);
    const montant = Number(e.montant_mensuel_declare) || 0;
    const duree = Number(e.duree_mois) || 0;
    t.nombre += 1;
    t.mensuel += montant;
    t.horizon24 += montant * Math.min(duree, 24);
    t.toutesDurees += montant * duree;
    t.periodicites.add(e.periodicite === 'mensuelle' ? 'mensuelle' : (e.periodicite || 'mensuelle'));
  }
  return [...parDevise.values()]
    .map((t) => ({ ...t, periodicites: [...t.periodicites] }))
    .sort((a, b) => (a.devise === 'EUR' ? -1 : b.devise === 'EUR' ? 1 : a.devise.localeCompare(b.devise)));
}

/** Montant formaté dans sa devise. */
export function montant(valeur, devise = 'EUR') {
  const n = Number(valeur) || 0;
  if (devise === 'XOF') {
    return n.toLocaleString('fr-FR', { maximumFractionDigits: 0 }) + ' FCFA';
  }
  return n.toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' €';
}
