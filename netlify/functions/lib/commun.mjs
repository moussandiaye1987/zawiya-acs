import { createHash, randomUUID } from 'node:crypto';

/** Version du texte de consentement. À incrémenter si le texte change. */
export const VERSION_CONSENTEMENT = '2026-10-25';

/**
 * Mention affichée partout où un engagement est pris ou confirmé.
 * Source unique : la page, les e-mails et les réponses de l'API citent
 * cette même phrase, pour qu'aucune formulation ne laisse croire à un paiement.
 */
export const MENTION_SANS_PAIEMENT =
  "Ce formulaire enregistre votre engagement de contribution. Aucun paiement ni prélèvement n'est effectué sur ce site. L'association vous communiquera les modalités de règlement.";

/**
 * Rappel destiné aux contributions par virement. Même phrase sur la page
 * et dans l'e-mail, pour que personne ne croie qu'un prélèvement a été
 * mis en place.
 */
export const MENTION_VIREMENT_PERMANENT =
  "Pour une contribution régulière par virement, vous devez mettre en place vous-même un virement permanent depuis votre compte bancaire. Votre adhésion sur ce site ne déclenche aucun prélèvement ni virement automatique.";

export const FORFAITS = {
  bronze: { nom: 'Bronze', montant: 25 },
  argent: { nom: 'Argent', montant: 50 },
  gold: { nom: 'Gold', montant: 100 },
  libre: { nom: 'Libre', montant: null },
};

export const ZONES = [
  'Île-de-France', 'Nord', 'Grand-Est', 'Loire',
  'Auvergne-Rhône-Alpes', 'Sud', 'Hors de France',
];

export const DUREES = [12, 24, 36];

/* ---------------------------------------------------------------------
   Partenariats : profils, objets de la démarche, documents.
   Validés côté serveur pour que la liste déroulante de la page ne soit
   jamais la seule barrière.
   --------------------------------------------------------------------- */
export const PROFILS_PARTENAIRE = {
  particulier: 'Particulier',
  entreprise: 'Entreprise',
  association_ong: 'Association ou ONG',
  fondation: 'Fondation',
  bailleur: 'Bailleur de fonds',
  autre: 'Autre',
};
export const OBJETS_PARTENARIAT = {
  soutien_financier: 'Proposer un soutien financier',
  soutien_nature: 'Proposer un soutien en nature ou en compétences',
  documents: 'Demander des documents',
  rendez_vous: 'Demander un rendez-vous',
  autre: 'Autre demande',
};
export const DOCUMENTS_PARTENARIAT = {
  dossier_projet: 'Dossier de présentation du projet',
  budget_financement: 'Budget prévisionnel et plan de financement',
  statuts: "Statuts de l'association",
  gouvernance: 'Présentation de la gouvernance',
  avancement: 'État d\'avancement du projet',
  autre: 'Autre document',
};
export const RYTHMES_PARTENARIAT = {
  ponctuel: 'Versement ponctuel',
  plusieurs_versements: 'Plusieurs versements',
  a_discuter: 'À discuter',
};
export const PREFERENCES_CONTACT = {
  email: 'E-mail', telephone: 'Téléphone', visio: 'Visioconférence',
};
export const DEVISES_PARTENARIAT = { EUR: 'Euro (€)', XOF: 'Franc CFA (FCFA)', autre: 'Autre devise' };

// Ce que l'association ne promet jamais, quelle que soit la proposition.
export const MENTION_PARTENARIAT =
  "Cette proposition est une intention à discuter avec l'association. "
  + "Aucun paiement n'est effectué par ce formulaire, et aucun rendement, "
  + "remboursement, droit de propriété ni avantage fiscal n'est attaché à un soutien.";
export const MENTION_DOCUMENTS =
  "Les documents disponibles vous seront transmis par l'association après examen "
  + "de votre demande. Tous ne sont pas encore établis.";

/**
 * Objets proposés dans la boîte « Besoin d'aide ».
 *
 * Liste fermée : la page la propose, le serveur la revalide. Un objet
 * hors liste est refusé — personne ne choisit ce qui arrive dans la
 * boîte de l'association.
 */
export const OBJETS_CONTACT = [
  "Être prévenu de l'ouverture des adhésions",
  'Question sur le projet',
  "Question sur l'adhésion",
  'Référencement de ma dahira',
  'Autre question',
];

/** Devises acceptées. Les totaux ne les additionnent jamais entre elles. */
export const DEVISES = {
  EUR: { nom: 'Euro', symbole: '€', plancher: 5, plafond: 100000 },
  XOF: { nom: 'Franc CFA', symbole: 'FCFA', plancher: 1000, plafond: 50000000 },
};

export function json(donnees, statut = 200, entetes = {}) {
  return new Response(JSON.stringify(donnees), {
    status: statut,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...entetes,
    },
  });
}

export function erreur(message, statut = 400, extra = {}) {
  return json({ ok: false, message, ...extra }, statut);
}

/** Empreinte de l'adresse IP : jamais stockée en clair. */
export function empreinteIP(req) {
  const brut =
    req.headers.get('x-nf-client-connection-ip') ||
    (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
    'inconnue';
  const sel = process.env.SEL_EMPREINTE || 'sel-par-defaut-a-remplacer';
  return createHash('sha256').update(`${sel}:${brut}`).digest('hex').slice(0, 32);
}

/** Jeton signé pour les liens personnels envoyés par e-mail. */
export function signer(valeur) {
  const secret = process.env.SECRET_LIENS || 'secret-par-defaut-a-remplacer';
  return createHash('sha256').update(`${secret}:${valeur}`).digest('hex').slice(0, 24);
}

export function nettoyer(v, max = 300) {
  if (v === undefined || v === null) return null;
  const t = String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

export function estEmail(v) {
  return typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
}

/**
 * Destinataires internes de l'association.
 *
 * EMAIL_ASSOCIATION accepte une ou plusieurs adresses, séparées par une
 * virgule, un point-virgule, un espace ou un retour à la ligne. Les
 * adresses mal formées sont ignorées, et les doublons — y compris ceux
 * qui ne diffèrent que par la casse — sont retirés : un même bureau ne
 * reçoit jamais deux fois le même message.
 *
 * L'ordre de la variable est conservé : la première adresse reste la
 * principale.
 *
 * @returns {string[]} liste éventuellement vide
 */
export function destinatairesAssociation() {
  const vues = new Set();
  return String(process.env.EMAIL_ASSOCIATION || '')
    .split(/[,;\s]+/)
    .map((a) => a.trim())
    .filter((a) => {
      if (!estEmail(a)) return false;
      const cle = a.toLowerCase();
      if (vues.has(cle)) return false;
      vues.add(cle);
      return true;
    });
}

/* =====================================================================
   MODE TEST — garde-fou des envois
   =====================================================================
   Une saisie d'essai ne doit atteindre personne d'autre que les adresses
   que l'association a explicitement autorisées. Tout passe par ici :
   aucune fonction ne décide seule de son destinataire en mode test.

   La règle, annoncée sur la page et répétée dans chaque message :

   - l'accusé part à l'adresse saisie, qui doit appartenir à la liste —
     une autre adresse fait échouer la saisie, avec un message clair ;
   - la notification au bureau est détournée vers la liste de test, au
     lieu des adresses réelles de l'association ;
   - la liste vide bloque tout envoi : aucune adresse de repli, jamais
     celles du bureau ;
   - l'objet est préfixé, et le rôle du message est nommé, de sorte que
     deux rôles arrivant dans la même boîte restent distinguables.
   ===================================================================== */

export const PREFIXE_TEST = '[TEST ZAWIYA]';

/** Les adresses de test autorisées, dans l'ordre de la variable. */
export function destinatairesTest() {
  const vues = new Set();
  return String(process.env.DESTINATAIRES_TEST || '')
    .split(/[,;\s]+/)
    .map((a) => a.trim())
    .filter((a) => {
      if (!estEmail(a)) return false;
      const cle = a.toLowerCase();
      if (vues.has(cle)) return false;
      vues.add(cle);
      return true;
    });
}

export function modeTestConfigure() {
  return destinatairesTest().length > 0;
}

/**
 * Faute à signaler sur le champ e-mail d'une saisie d'essai.
 *
 * La liste n'est jamais citée dans le message : la page est publique, et
 * quiconque ajoute ?test=1 à l'adresse lirait sinon les adresses privées
 * du bureau. Celui qui essaie connaît les siennes.
 *
 * @returns {string|null} le message à afficher, ou null si tout va bien
 */
export function fauteAdresseDeTest(estTest, adresse) {
  if (!estTest || !adresse) return null;
  const autorises = destinatairesTest();
  // Liste vide : ce n'est pas la faute de qui saisit. Rien ne partira,
  // et l'envoi le dira — inutile de refuser la saisie pour autant.
  if (!autorises.length) return null;
  if (!autorises.includes(String(adresse).toLowerCase())) {
    return 'En mode test, seule une adresse de test autorisée est acceptée.';
  }
  return null;
}

/**
 * Les destinataires réels d'un message, selon le mode.
 *
 * @param {boolean} estTest
 * @param {string[]} voulus  destinataires hors mode test
 * @param {'bureau'|'personne'} role
 * @returns {{adresses: string[], motif: string|null}}
 *   `motif` est renseigné quand la liste revient vide alors qu'un envoi
 *   était attendu : il est journalisé tel quel, pour qu'un silence ne
 *   reste jamais inexpliqué.
 */
export function destinatairesSelonMode(estTest, voulus, role) {
  const demandes = (voulus || []).filter(Boolean);
  if (!estTest) return { adresses: demandes, motif: null };

  const autorises = destinatairesTest();
  if (!autorises.length) {
    return {
      adresses: [],
      motif: 'mode test : aucune adresse de test configurée sur le serveur',
    };
  }
  // Le bureau ne reçoit rien d'un essai : son message est détourné.
  if (role === 'bureau') return { adresses: autorises, motif: null };

  // Pour une personne, l'adresse saisie — déjà vérifiée comme autorisée.
  const retenues = demandes.filter((a) => autorises.includes(a.toLowerCase()));
  return {
    adresses: retenues,
    motif: retenues.length ? null : 'mode test : destinataire hors de la liste autorisée',
  };
}

/** `[TEST ZAWIYA] (bureau) Objet du message` */
export function sujetSelonMode(estTest, role, sujet) {
  if (!estTest) return sujet;
  const nom = role === 'bureau' ? 'bureau' : 'participant';
  return `${PREFIXE_TEST} (${nom}) ${sujet}`;
}

/** Encart rappelant, dans le message lui-même, que c'est un essai. */
export function encartTest(estTest, role) {
  if (!estTest) return '';
  const nom = role === 'bureau'
    ? "la notification que recevrait le bureau"
    : "l'accusé que recevrait la personne";
  return `<p style="background:#fdf1e3;border:2px dashed #b4641e;padding:10px 14px;margin-bottom:14px">
    <strong style="color:#b4641e;text-transform:uppercase;letter-spacing:.06em">Message de test</strong><br>
    Ceci est ${nom}. La saisie correspondante est marquée comme un essai :
    elle ne compte ni dans les totaux publics, ni dans les fichiers de suivi,
    et ne déclenchera aucun rappel.</p>`;
}

/** La même mention, en texte brut, en tête du message. */
export function enteteTest(estTest, role) {
  if (!estTest) return '';
  const nom = role === 'bureau'
    ? 'la notification que recevrait le bureau'
    : "l'accusé que recevrait la personne";
  return `*** MESSAGE DE TEST ***\nCeci est ${nom}. La saisie est marquée comme un essai :\n`
    + `elle ne compte dans aucun total et ne déclenchera aucun rappel.\n\n`;
}

export function departementDepuisCP(cp) {
  const chiffres = String(cp || '').replace(/\D/g, '');
  if (chiffres.length < 2) return null;
  return chiffres.startsWith('97') || chiffres.startsWith('98')
    ? chiffres.slice(0, 3)
    : chiffres.slice(0, 2);
}

export function euros(n) {
  return `${Number(n).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} €`;
}

/** Référence lisible et unique : ZAWIYA-2026-A7K3Q2 */
export function fabriquerReference(prefixe = 'ZAWIYA') {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans I, O, 0, 1
  const brut = randomUUID().replace(/-/g, '');
  let suffixe = '';
  for (let i = 0; i < 6; i++) {
    suffixe += alphabet[parseInt(brut.slice(i * 2, i * 2 + 2), 16) % alphabet.length];
  }
  return `${prefixe}-${new Date().getFullYear()}-${suffixe}`;
}

/** Lit le corps JSON en tolérant un corps absent ou mal formé. */
export async function corpsJSON(req) {
  try {
    const t = await req.text();
    return t ? JSON.parse(t) : {};
  } catch {
    return null;
  }
}

/**
 * Pièges anti-robot : un champ caché qui doit rester vide, et un délai
 * minimal entre l'affichage du formulaire et son envoi.
 */
export function suspectRobot(donnees) {
  if (nettoyer(donnees.site_web)) return 'piège rempli';
  const delai = Number(donnees.duree_saisie_ms);
  if (Number.isFinite(delai) && delai > 0 && delai < 2500) return 'envoi trop rapide';
  return null;
}
