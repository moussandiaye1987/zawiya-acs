/* =====================================================================
   DEMANDES DE PARTENARIAT
   ---------------------------------------------------------------------
   ONG, fondations, entreprises, mécènes, bailleurs et particuliers
   proposant un soutien important, ou demandant simplement des documents.

   Ce parcours est volontairement séparé des engagements mensuels :
   - il écrit dans `demandes_partenariat`, jamais dans `engagements` ;
   - il ne déclenche aucun rappel mensuel ;
   - il n'alimente ni le compteur des 1 000, ni le puzzle, ni les sommes
     reçues. Une proposition est une intention, pas un encaissement.
   ===================================================================== */
import { inserer, insererIdempotent, rpc, baseConfiguree, ErreurBase } from './lib/db.mjs';
import { envoyer, gabarit, echapper } from './lib/mail.mjs';
import {
  json, erreur, corpsJSON, nettoyer, estEmail, empreinteIP, suspectRobot,
  fabriquerReference, VERSION_CONSENTEMENT, destinatairesAssociation,
  PROFILS_PARTENAIRE, OBJETS_PARTENARIAT, DOCUMENTS_PARTENARIAT,
  RYTHMES_PARTENARIAT, PREFERENCES_CONTACT, DEVISES_PARTENARIAT,
  MENTION_PARTENARIAT, MENTION_DOCUMENTS,
  fauteAdresseDeTest, destinatairesSelonMode, sujetSelonMode, encartTest, enteteTest,
} from './lib/commun.mjs';

export const config = { path: '/api/partenariat' };

const MAX_PAR_HEURE = 5;

/** Ne garde que les clés connues d'un catalogue. Une valeur inventée côté
 *  navigateur est écartée en silence plutôt que de faire échouer l'envoi. */
function filtrerListe(valeurs, catalogue) {
  if (!Array.isArray(valeurs)) return [];
  const vues = new Set();
  return valeurs
    .map((v) => nettoyer(v, 40))
    .filter((v) => {
      if (!Object.prototype.hasOwnProperty.call(catalogue, v)) return false;
      if (vues.has(v)) return false;
      vues.add(v);
      return true;
    });
}

export default async (req) => {
  if (req.method !== 'POST') return erreur('Méthode non autorisée.', 405);
  if (!baseConfiguree()) {
    return erreur('Le formulaire est momentanément indisponible. Réessayez plus tard.', 503);
  }

  const d = await corpsJSON(req);
  if (!d) return erreur('Requête illisible.', 400);
  if (suspectRobot(d)) {
    return json({ ok: true, reference: 'PARTENAIRE-0000-XXXXXX', ignore: true });
  }

  const champs = {
    profil: nettoyer(d.profil, 40),
    organisme: nettoyer(d.organisme, 160),
    contact_prenom: nettoyer(d.contact_prenom, 80),
    contact_nom: nettoyer(d.contact_nom, 80),
    fonction: nettoyer(d.fonction, 120),
    email: nettoyer(d.email, 160),
    telephone: nettoyer(d.telephone, 40),
    pays: nettoyer(d.pays, 80),
    periode: nettoyer(d.periode, 120),
    nature_description: nettoyer(d.nature_description, 600),
    autre_document: nettoyer(d.autre_document, 200),
    message: nettoyer(d.message, 2000),
    disponibilites: nettoyer(d.disponibilites, 300),
  };

  const objets = filtrerListe(d.objets, OBJETS_PARTENARIAT);
  const documents = filtrerListe(d.documents, DOCUMENTS_PARTENARIAT);
  const fautes = {};

  // --- profil et contact : le strict nécessaire pour pouvoir répondre
  if (!Object.prototype.hasOwnProperty.call(PROFILS_PARTENAIRE, champs.profil)) {
    fautes.profil = 'Indiquez qui vous êtes.';
  }
  if (!champs.contact_prenom) fautes.contact_prenom = 'Indiquez votre prénom.';
  if (!champs.contact_nom) fautes.contact_nom = 'Indiquez votre nom.';
  const estTest = d.est_test === true;
  if (!estEmail(champs.email)) {
    fautes.email = 'Indiquez une adresse e-mail valide : c’est par là que nous vous répondrons.';
  }
  // Mode test : l'accusé part à cette adresse ; elle doit donc figurer
  // dans la liste autorisée côté serveur.
  const fauteTest = fauteAdresseDeTest(estTest, champs.email);
  if (!fautes.email && fauteTest) fautes.email = fauteTest;
  if (!objets.length) fautes.objets = 'Indiquez au moins l’objet de votre démarche.';

  // --- proposition financière. Aucun montant minimum : une prise de contact
  //     ne doit jamais être refusée parce que la somme paraît modeste.
  const financier = objets.includes('soutien_financier');
  const montantDiscuter = d.montant_a_discuter === true;
  let montant = null;
  if (!montantDiscuter && d.montant_propose !== undefined
      && d.montant_propose !== null && d.montant_propose !== '') {
    montant = Number(String(d.montant_propose).replace(',', '.'));
    if (!Number.isFinite(montant) || montant < 0 || montant > 1e12) {
      fautes.montant_propose = 'Indiquez un montant valide, ou cochez « Montant à discuter ».';
      montant = null;
    }
  }

  const devise = nettoyer(d.devise, 10);
  if (devise && !Object.prototype.hasOwnProperty.call(DEVISES_PARTENARIAT, devise)) {
    fautes.devise = 'Devise inconnue.';
  }
  if (financier && montant !== null && !devise) {
    fautes.devise = 'Précisez la devise du montant envisagé.';
  }

  const rythme = nettoyer(d.rythme, 40);
  if (rythme && !Object.prototype.hasOwnProperty.call(RYTHMES_PARTENARIAT, rythme)) {
    fautes.rythme = 'Rythme inconnu.';
  }

  // --- soutien en nature : une description courte est indispensable, sinon
  //     le bureau reçoit une demande sur laquelle il ne peut rien faire.
  if (objets.includes('soutien_nature') && !champs.nature_description) {
    fautes.nature_description = 'Décrivez en quelques mots le soutien que vous proposez.';
  }

  // --- documents : « autre document » exige d'être précisé
  if (documents.includes('autre') && !champs.autre_document) {
    fautes.autre_document = 'Précisez le document souhaité.';
  }

  const preference = nettoyer(d.preference_contact, 20);
  if (preference && !Object.prototype.hasOwnProperty.call(PREFERENCES_CONTACT, preference)) {
    fautes.preference_contact = 'Préférence de contact inconnue.';
  }
  if (d.consentement_donnees !== true) {
    fautes.consentement_donnees =
      'Cochez cette case : sans votre accord, nous ne pouvons pas traiter votre demande.';
  }

  if (Object.keys(fautes).length) {
    return erreur('Certains champs sont à corriger.', 422, { fautes });
  }

  const ip_hash = empreinteIP(req);
  try {
    const recents = await rpc('compte_soumissions_recentes', { p_ip_hash: ip_hash, p_minutes: 60 });
    if (Number(recents) >= MAX_PAR_HEURE) {
      return erreur("Trop d'envois depuis cet appareil. Réessayez dans une heure.", 429);
    }
  } catch { /* ne bloque jamais un envoi légitime */ }

  const ligne = {
    reference: fabriquerReference('PARTENAIRE'),
    ...champs,
    objets,
    documents,
    montant_propose: montantDiscuter ? null : montant,
    montant_a_discuter: montantDiscuter,
    devise: devise || null,
    rythme: rythme || null,
    preference_contact: preference || null,
    consentement_donnees: true,
    consentement_version: VERSION_CONSENTEMENT,
    statut: 'Nouvelle demande',
    est_test: estTest,
    ip_hash,
  };

  let enregistrement, deja;
  try {
    ({ enregistrement, deja } = await insererIdempotent(
      'demandes_partenariat', ligne, nettoyer(d.cle_idempotence, 64)
    ));
  } catch (e) {
    if (e instanceof ErreurBase) console.error('partenariat:insertion', e.message);
    else console.error('partenariat:insertion', String(e.message).slice(0, 200));
    return erreur("L'envoi a échoué. Réessayez dans un instant.", 502);
  }

  if (deja) {
    return json({ ok: true, deja: true, reference: enregistrement.reference });
  }

  await notifier(enregistrement);

  return json({
    ok: true,
    reference: enregistrement.reference,
    message: 'Votre demande est enregistrée. L’association vous répondra par e-mail.',
  });
};

/* ------------------------------------------------------------------ */

function listeLisible(cles, catalogue) {
  if (!cles || !cles.length) return '—';
  return cles.map((c) => catalogue[c] || c).join(', ');
}

function montantLisible(f) {
  if (f.montant_a_discuter) return 'à discuter';
  if (f.montant_propose === null || f.montant_propose === undefined) return 'non précisé';
  const n = Number(f.montant_propose);
  const formate = n.toLocaleString('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const d = f.devise;
  if (d === 'EUR') return `${formate} €`;
  if (d === 'XOF') return `${formate} FCFA`;
  return `${formate}${d ? ' ' + d : ''}`;
}

async function notifier(f) {
  // Uniquement les destinataires internes déjà configurés. Aucune adresse
  // n'est ajoutée ici, et la demande de partenariat n'inscrit personne aux
  // rappels mensuels.
  const estTest = f.est_test === true;
  // En mode test, le bureau ne reçoit rien : le message est détourné
  // vers les adresses de test, et la liste vide bloque tout envoi.
  const bureau = destinatairesSelonMode(estTest, destinatairesAssociation(), 'bureau');
  const destAssoc = bureau.adresses;
  const taches = [];
  const nomComplet = `${f.contact_prenom} ${f.contact_nom}`.trim();

  if (destAssoc.length) {
    const corps = `
      ${encartTest(estTest, 'bureau')}
      <p><strong>Nouvelle demande de partenariat.</strong> Aucun montant n'a été encaissé : il s'agit d'une intention à instruire.</p>
      <table cellpadding="4" style="font-size:14px">
        <tr><td style="color:#6b7d71">Référence</td><td><strong>${echapper(f.reference)}</strong></td></tr>
        <tr><td style="color:#6b7d71">Profil</td><td>${echapper(PROFILS_PARTENAIRE[f.profil] || f.profil)}</td></tr>
        <tr><td style="color:#6b7d71">Organisme</td><td>${echapper(f.organisme || '—')}</td></tr>
        <tr><td style="color:#6b7d71">Contact</td><td>${echapper(nomComplet)}${f.fonction ? ' — ' + echapper(f.fonction) : ''}</td></tr>
        <tr><td style="color:#6b7d71">E-mail</td><td>${echapper(f.email)}</td></tr>
        <tr><td style="color:#6b7d71">Téléphone</td><td>${echapper(f.telephone || '—')}</td></tr>
        <tr><td style="color:#6b7d71">Pays</td><td>${echapper(f.pays || '—')}</td></tr>
        <tr><td style="color:#6b7d71">Objet</td><td>${echapper(listeLisible(f.objets, OBJETS_PARTENARIAT))}</td></tr>
        <tr><td style="color:#6b7d71">Montant envisagé</td><td><strong>${echapper(montantLisible(f))}</strong></td></tr>
        <tr><td style="color:#6b7d71">Rythme</td><td>${echapper(f.rythme ? RYTHMES_PARTENARIAT[f.rythme] : '—')}</td></tr>
        <tr><td style="color:#6b7d71">Période envisagée</td><td>${echapper(f.periode || '—')}</td></tr>
        <tr><td style="color:#6b7d71">Soutien en nature</td><td>${echapper(f.nature_description || '—')}</td></tr>
        <tr><td style="color:#6b7d71">Documents demandés</td><td>${echapper(listeLisible(f.documents, DOCUMENTS_PARTENARIAT))}${f.autre_document ? ' — ' + echapper(f.autre_document) : ''}</td></tr>
        <tr><td style="color:#6b7d71">Préférence de contact</td><td>${echapper(f.preference_contact ? PREFERENCES_CONTACT[f.preference_contact] : '—')}</td></tr>
        <tr><td style="color:#6b7d71">Disponibilités</td><td>${echapper(f.disponibilites || '—')}</td></tr>
      </table>
      ${f.message ? `<p style="color:#6b7d71;margin-bottom:2px">Message</p><p style="background:#EFE8DC;padding:10px 14px;white-space:pre-wrap">${echapper(f.message)}</p>` : ''}
      <p style="font-size:13px;color:#6b7d71">Le suivi se fait dans la table <code>demandes_partenariat</code> : statut, montant confirmé et montant reçu y sont trois colonnes distinctes.</p>`;
    taches.push(journaliser(f, destAssoc.join(', '), 'partenariat_association', envoyer({
      destinataire: destAssoc,
      sujet: sujetSelonMode(estTest, 'bureau',
        `Partenariat — ${PROFILS_PARTENAIRE[f.profil] || f.profil} · ${f.organisme || nomComplet} (${f.reference})`),
      texte: enteteTest(estTest, 'bureau') + `Nouvelle demande de partenariat.\nRéférence : ${f.reference}\n`
        + `${PROFILS_PARTENAIRE[f.profil] || f.profil} — ${f.organisme || '—'}\n`
        + `Contact : ${nomComplet} — ${f.email} ${f.telephone || ''}\n`
        + `Objet : ${listeLisible(f.objets, OBJETS_PARTENARIAT)}\n`
        + `Montant envisagé : ${montantLisible(f)}\n`
        + `Documents demandés : ${listeLisible(f.documents, DOCUMENTS_PARTENARIAT)}\n\n`
        + `Aucun montant n'a été encaissé.`,
      html: gabarit('Demande de partenariat', corps),
    })));
  }

  if (!destAssoc.length && bureau.motif) {
    taches.push(journaliser(f, '(aucun)', 'partenariat_association',
      Promise.resolve({ envoye: false, motif: bureau.motif })));
  }

  const corpsDemandeur = `
    ${encartTest(estTest, 'personne')}
    <p>Bonjour ${echapper(f.contact_prenom)},</p>
    <p>Nous avons bien reçu votre démarche auprès de l'Association Connaissance et Savoir, et nous vous en remercions.</p>
    <p>Référence de votre demande : <strong>${echapper(f.reference)}</strong>.</p>
    <table cellpadding="4" style="font-size:14px">
      <tr><td style="color:#6b7d71">Objet</td><td>${echapper(listeLisible(f.objets, OBJETS_PARTENARIAT))}</td></tr>
      ${f.montant_a_discuter || f.montant_propose !== null
        ? `<tr><td style="color:#6b7d71">Montant de contribution envisagé</td><td>${echapper(montantLisible(f))}</td></tr>` : ''}
      ${f.documents && f.documents.length
        ? `<tr><td style="color:#6b7d71">Documents demandés</td><td>${echapper(listeLisible(f.documents, DOCUMENTS_PARTENARIAT))}</td></tr>` : ''}
    </table>
    ${f.documents && f.documents.length
      ? `<p style="background:#EFE8DC;border-left:3px solid #1A6B3B;padding:10px 14px">${echapper(MENTION_DOCUMENTS)}</p>` : ''}
    <p style="font-size:13px;color:#6b7d71">${echapper(MENTION_PARTENARIAT)}</p>
    <p style="font-size:13px;color:#6b7d71">Vous n'êtes inscrit à aucune lettre d'information ni à aucun rappel mensuel.</p>`;
  const personne = destinatairesSelonMode(estTest, [f.email], 'personne');
  if (!personne.adresses.length) {
    taches.push(journaliser(f, '(aucun)', 'partenariat_demandeur',
      Promise.resolve({ envoye: false, motif: personne.motif || 'destinataire absent' })));
    await Promise.allSettled(taches);
    return;
  }
  taches.push(journaliser(f, personne.adresses[0], 'partenariat_demandeur', envoyer({
    destinataire: personne.adresses[0],
    sujet: sujetSelonMode(estTest, 'personne', `Votre démarche est reçue — ${f.reference}`),
    texte: enteteTest(estTest, 'personne') + `Bonjour ${f.contact_prenom},\n\n`
      + `Nous avons bien reçu votre démarche auprès de l'Association Connaissance et Savoir.\n`
      + `Référence : ${f.reference}\n`
      + `Objet : ${listeLisible(f.objets, OBJETS_PARTENARIAT)}\n`
      + `Montant de contribution envisagé : ${montantLisible(f)}\n`
      + (f.documents && f.documents.length
        ? `Documents demandés : ${listeLisible(f.documents, DOCUMENTS_PARTENARIAT)}\n${MENTION_DOCUMENTS}\n` : '')
      + `\n${MENTION_PARTENARIAT}\n`
      + `Vous n'êtes inscrit à aucune lettre d'information ni à aucun rappel mensuel.`,
    html: gabarit('Votre démarche est reçue', corpsDemandeur),
  })));

  await Promise.allSettled(taches);
}

async function journaliser(objet, destinataire, modele, promesse) {
  const resultat = await promesse;
  try {
    await inserer('journal_notifications', {
      type_objet: 'partenariat',
      objet_id: objet.id,
      destinataire,
      modele,
      statut: resultat.envoye ? 'envoye' : 'echec',
      tentatives: 1,
      derniere_erreur: resultat.envoye ? null : String(resultat.motif).slice(0, 300),
      envoye_le: resultat.envoye ? new Date().toISOString() : null,
    });
  } catch (e) {
    console.error('journal_notifications', e.message);
  }
  return resultat;
}
