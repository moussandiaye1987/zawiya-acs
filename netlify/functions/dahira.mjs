import { inserer, insererIdempotent, lire, rpc, baseConfiguree, ErreurBase } from './lib/db.mjs';
import { envoyer, gabarit, echapper } from './lib/mail.mjs';
import { geocoder } from './lib/geocodage.mjs';
import { fabriquerCSVDahiras, nomFichierCSVDahiras, totauxDahiras } from './lib/csv.mjs';
import {
  json, erreur, corpsJSON, nettoyer, estEmail, empreinteIP, suspectRobot,
  departementDepuisCP, fabriquerReference, VERSION_CONSENTEMENT, ZONES,
  destinatairesAssociation,
  fauteAdresseDeTest, destinatairesSelonMode, sujetSelonMode, encartTest, enteteTest,
} from './lib/commun.mjs';

export const config = { path: '/api/dahira' };

const MAX_PAR_HEURE = 5;

export default async (req) => {
  if (req.method !== 'POST') return erreur('Méthode non autorisée.', 405);
  if (!baseConfiguree()) {
    return erreur("Le référencement est momentanément indisponible. Réessayez plus tard.", 503);
  }

  const d = await corpsJSON(req);
  if (!d) return erreur('Requête illisible.', 400);
  if (suspectRobot(d)) return json({ ok: true, reference: 'DAHIRA-0000-XXXXXX', ignore: true });

  const champs = {
    nom: nettoyer(d.nom, 120),
    guide: nettoyer(d.guide, 120),
    zone: nettoyer(d.zone, 60),
    ville: nettoyer(d.ville, 120),
    code_postal: nettoyer(d.code_postal, 10),
    lieu_activites: nettoyer(d.lieu_activites, 300),
    responsable_nom: nettoyer(d.responsable_nom, 120),
    responsable_email: nettoyer(d.responsable_email, 160),
    responsable_telephone: nettoyer(d.responsable_telephone, 40),
    contact_public_telephone: nettoyer(d.contact_public_telephone, 40),
    khadara_horaire: nettoyer(d.khadara_horaire, 160),
    wazifa_horaire: nettoyer(d.wazifa_horaire, 160),
  };
  const fautes = {};

  if (!champs.nom) fautes.nom = 'Indiquez le nom de la Dahira.';
  if (!champs.ville) fautes.ville = 'Indiquez la ville.';
  if (!champs.code_postal || !/^\d{5}$/.test(champs.code_postal)) {
    fautes.code_postal = 'Indiquez un code postal à 5 chiffres.';
  }
  if (!champs.responsable_nom) fautes.responsable_nom = 'Indiquez la personne responsable.';
  if (!estEmail(champs.responsable_email)) {
    fautes.responsable_email = 'Indiquez un e-mail valide pour le responsable.';
  }
  // Mode test : l'adresse doit appartenir à la liste autorisée.
  const estTest = d.est_test === true;
  const fauteTest = fauteAdresseDeTest(estTest, champs.responsable_email);
  if (!fautes.responsable_email && fauteTest) fautes.responsable_email = fauteTest;
  if (champs.zone && !ZONES.includes(champs.zone)) fautes.zone = 'Zone inconnue.';
  if (d.consentement_publication !== true) {
    fautes.consentement_publication =
      "Cochez la case : sans votre accord, la fiche ne peut pas être publiée.";
  }

  let effectif = null;
  if (d.effectif !== undefined && d.effectif !== null && d.effectif !== '') {
    effectif = Number(d.effectif);
    if (!Number.isInteger(effectif) || effectif < 0 || effectif > 100000) {
      fautes.effectif = 'Indiquez un nombre de disciples valide.';
    }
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

  // Position sur la carte, calculée à l'enregistrement. Un échec n'est
  // pas bloquant : la fiche entre dans l'annuaire, simplement sans point.
  const point = await geocoder({
    adresse: champs.lieu_activites,
    code_postal: champs.code_postal,
    ville: champs.ville,
  });

  const ligne = {
    reference: fabriquerReference('DAHIRA'),
    ...champs,
    latitude: point ? point.latitude : null,
    longitude: point ? point.longitude : null,
    departement: departementDepuisCP(champs.code_postal),
    contact_public_autorise: d.contact_public_autorise === true,
    khadara_vendredi: d.khadara_vendredi === true,
    wazifa_quotidienne: d.wazifa_quotidienne === true,
    effectif,
    consentement_publication: true,
    consentement_version: VERSION_CONSENTEMENT,
    statut: 'En attente',            // jamais publiée automatiquement
    est_test: estTest,
    ip_hash,
  };

  let enregistrement, deja;
  try {
    ({ enregistrement, deja } = await insererIdempotent(
      'dahiras', ligne, nettoyer(d.cle_idempotence, 64)
    ));
  } catch (e) {
    if (e instanceof ErreurBase && e.code === '23505') {
      return erreur(
        'Une Dahira portant ce nom est déjà référencée dans cette ville. Contactez l’association si vous souhaitez la modifier.',
        409
      );
    }
    console.error('dahira:insertion', e.message);
    return erreur("L'envoi a échoué. Réessayez dans un instant.", 502);
  }

  if (deja) {
    return json({ ok: true, deja: true, reference: enregistrement.reference });
  }

  await notifier(enregistrement);

  return json({
    ok: true,
    reference: enregistrement.reference,
    statut: 'En attente',
    message: "Votre fiche est enregistrée. Elle sera publiée dans l'annuaire après vérification par l'association.",
  });
};

async function notifier(f) {
  const estTest = f.est_test === true;
  // En mode test, le bureau ne reçoit rien : son message est détourné
  // vers les adresses de test, et la liste vide bloque tout envoi.
  const bureau = destinatairesSelonMode(estTest, destinatairesAssociation(), 'bureau');
  const destAssoc = bureau.adresses;
  const taches = [];

  // Comme pour les engagements : le message est bâti une seule fois, puis
  // adressé séparément à chaque destinataire. Chacun laisse sa propre
  // ligne dans le journal, avec la référence rendue par le fournisseur,
  // de sorte qu'une adresse en échec n'empêche pas les autres de recevoir
  // et que l'on sache laquelle a échoué.
  if (destAssoc.length) {
    const message = await composerMailAssociation(f);
    for (const adresse of destAssoc) {
      taches.push(journaliser(f, adresse, 'dahira_association',
        envoyer({ ...message, destinataire: adresse })));
    }
  } else if (bureau.motif) {
    taches.push(journaliser(f, '(aucun)', 'dahira_association',
      Promise.resolve({ envoye: false, motif: bureau.motif })));
  }

  const personne = destinatairesSelonMode(estTest, [f.responsable_email], 'personne');
  if (!personne.adresses.length && f.responsable_email && personne.motif) {
    taches.push(journaliser(f, '(aucun)', 'dahira_responsable',
      Promise.resolve({ envoye: false, motif: personne.motif })));
  }
  if (personne.adresses.length) {
    const corps = `
      ${encartTest(estTest, 'personne')}
      <p>Bonjour ${echapper(f.responsable_nom)},</p>
      <p>Nous avons bien reçu la fiche de la Dahira <strong>${echapper(f.nom)}</strong>.</p>
      <p style="background:#EFE8DC;border-left:3px solid #1E7A43;padding:10px 14px">
        <strong>Sa publication dans l'annuaire est soumise à la validation de l'association.</strong>
        Elle n'apparaît pas encore sur le site. Comptez quelques jours.
      </p>
      <p>Référence de votre demande : <strong>${echapper(f.reference)}</strong>.</p>
      <p style="font-size:13px;color:#6b7d71">Aucun paiement n'a été effectué et ce référencement n'engage aucune contribution financière.</p>`;
    taches.push(journaliser(f, personne.adresses[0], 'dahira_responsable', envoyer({
      destinataire: personne.adresses[0],
      sujet: sujetSelonMode(estTest, 'personne', `Votre demande de référencement est reçue — ${f.reference}`),
      texte: enteteTest(estTest, 'personne')
        + `Bonjour ${f.responsable_nom},\n\nNous avons bien reçu la fiche de la Dahira ${f.nom}.\nSa publication dans l'annuaire est soumise à la validation de l'association : elle n'apparaît pas encore sur le site.\nRéférence : ${f.reference}\n\nAucun paiement n'a été effectué.`,
      html: gabarit('Demande de référencement reçue', corps),
    })));
  }

  await Promise.allSettled(taches);
}

/* ---------------------------------------------------------------------
   E-MAIL À L'ASSOCIATION
   La fiche nouvelle, le récapitulatif de l'annuaire à l'instant de
   l'envoi, et le fichier CSV en pièce jointe. Aucun montant n'y figure :
   un référencement n'est pas une contribution.
   --------------------------------------------------------------------- */
async function composerMailAssociation(f) {
  const estTest = f.est_test === true;

  // Récapitulatif et export : toutes les fiches, les essais exclus.
  // En mode test, la source s'inverse — on ne lit QUE les essais, pour
  // qu'un message d'essai n'emporte jamais les coordonnées des vrais
  // responsables de Dahira vers une boîte de test.
  let lignes = [];
  let lectureEnEchec = false;
  try {
    lignes = await lire('v_export_dahiras',
      `select=*&est_test=is.${estTest ? 'true' : 'false'}`);
  } catch (err) {
    console.error('mailDahiraAssociation:lecture', err.message);
    lectureEnEchec = true;
  }

  const t = totauxDahiras(lignes);
  const maintenant = new Date();
  const horodatage = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', dateStyle: 'long', timeStyle: 'short',
  }).format(maintenant);

  const laFiche = `
    <h2 style="font-family:Georgia,serif;font-weight:400;font-size:17px;margin:0 0 10px">La fiche reçue</h2>
    <table cellpadding="4" style="font-size:14px;border-collapse:collapse">
      <tr><td style="color:#6b7d71">Référence</td><td><strong>${echapper(f.reference)}</strong></td></tr>
      <tr><td style="color:#6b7d71">Dahira</td><td>${echapper(f.nom)}</td></tr>
      <tr><td style="color:#6b7d71">Guide</td><td>${echapper(f.guide || '—')}</td></tr>
      <tr><td style="color:#6b7d71">Lieu</td><td>${echapper(f.ville)} (${echapper(f.code_postal)}) · ${echapper(f.zone || 'zone non précisée')}</td></tr>
      <tr><td style="color:#6b7d71">Lieu des activités</td><td>${echapper(f.lieu_activites || 'non précisé')}</td></tr>
      <tr><td style="color:#6b7d71">Responsable</td><td>${echapper(f.responsable_nom)} — ${echapper(f.responsable_email)} ${echapper(f.responsable_telephone || '')}</td></tr>
      <tr><td style="color:#6b7d71">Téléphone public</td><td>${f.contact_public_autorise ? echapper(f.contact_public_telephone || '—') : 'non autorisé à l’affichage'}</td></tr>
      <tr><td style="color:#6b7d71">Khadara du vendredi</td><td>${f.khadara_vendredi ? 'oui' : 'non'} ${echapper(f.khadara_horaire || '')}</td></tr>
      <tr><td style="color:#6b7d71">Wazifa quotidienne</td><td>${f.wazifa_quotidienne ? 'oui' : 'non'} ${echapper(f.wazifa_horaire || '')}</td></tr>
      <tr><td style="color:#6b7d71">Disciples déclarés</td><td>${f.effectif ?? '—'}</td></tr>
    </table>`;

  const ligneCompte = (liste) => liste.map((x) =>
    `<tr><td style="color:#6b7d71">${echapper(x.libelle)}</td><td><strong>${x.nombre}</strong></td></tr>`
  ).join('');

  // Un échec de lecture se dit, et ne se remplace jamais par un zéro :
  // « aucune fiche » et « la base n'a pas répondu » ne veulent pas dire
  // la même chose pour qui lit ce message.
  const recapitulatif = lectureEnEchec
    ? `<p style="color:#B4342A">Le récapitulatif de l'annuaire n'a pas pu être calculé : la base n'a pas répondu. La fiche ci-dessus est bien enregistrée. Ce n'est pas un annuaire vide.</p>`
    : `
    <h2 style="font-family:Georgia,serif;font-weight:400;font-size:17px;margin:22px 0 4px">${estTest ? "Les fiches de test" : "L'annuaire des Dahiras"}</h2>
    <p style="font-size:13px;color:#6b7d71;margin:0 0 10px">Arrêté au ${horodatage}. ${estTest
      ? "Ce récapitulatif ne porte que sur les essais : aucune fiche réelle n'y figure."
      : 'Les fiches de test sont exclues.'}</p>
    ${t.nombre === 0
      ? '<p style="font-size:14px">Aucune fiche enregistrée à ce jour.</p>'
      : `
    <table cellpadding="5" width="280" style="font-size:14px;border-collapse:collapse;border:1px solid #d9d2c4;margin-bottom:10px">
      <tr style="background:#EFE8DC"><td colspan="2"><strong>${t.nombre} fiche${t.nombre > 1 ? 's' : ''} au total</strong></td></tr>
      ${ligneCompte(t.parStatut)}
    </table>
    <table cellpadding="5" width="280" style="font-size:14px;border-collapse:collapse;border:1px solid #d9d2c4;margin-bottom:10px">
      <tr style="background:#EFE8DC"><td colspan="2"><strong>Par zone</strong></td></tr>
      ${ligneCompte(t.parZone)}
    </table>
    ${t.effectifDeclare.renseignees
      ? `<p style="font-size:13px;color:#6b7d71">Disciples déclarés : <strong>${t.effectifDeclare.somme.toLocaleString('fr-FR')}</strong>, sur ${t.effectifDeclare.renseignees} fiche${t.effectifDeclare.renseignees > 1 ? 's' : ''} qui ont renseigné ce nombre sur ${t.nombre}. Chiffre déclaré par les Dahiras elles-mêmes : il ne correspond ni à des adhésions ni à des engagements de contribution.</p>`
      : '<p style="font-size:13px;color:#6b7d71">Aucune fiche n\'a renseigné son nombre de disciples.</p>'}`}`;

  // Un fichier sans aucune ligne n'apprend rien et se lit mal — « le
  // détail des 0 fiches ». Rien n'est joint tant que l'annuaire est vide.
  const pieceJointe = (lectureEnEchec || t.nombre === 0) ? [] : [{
    nom: nomFichierCSVDahiras(maintenant, estTest),
    base64: Buffer.from(fabriquerCSVDahiras(lignes), 'utf8').toString('base64'),
  }];

  const corps = `
    ${encartTest(estTest, 'bureau')}
    <p><strong>Nouvelle demande de référencement.</strong> La fiche est en attente et n'apparaît pas encore sur le site.</p>
    ${laFiche}
    <p>Pour publier : passer le statut de « En attente » à « Publiée » dans la table <code>dahiras</code>, depuis votre tableau de bord Supabase.</p>
    ${recapitulatif}
    ${pieceJointe.length
      ? `<p style="font-size:13px;color:#6b7d71">Le fichier <strong>${echapper(pieceJointe[0].nom)}</strong> joint à ce message contient le détail des ${t.nombre} fiche${t.nombre > 1 ? 's' : ''}. Il s'ouvre directement dans Excel. Il contient les coordonnées des responsables&#8239;: il est réservé au bureau, ne le transférez pas.</p>`
      : ''}`;

  const texte = [
    enteteTest(estTest, 'bureau') + 'Nouvelle demande de référencement en attente de validation.',
    '',
    `Référence : ${f.reference}`,
    `${f.nom} — ${f.ville} ${f.code_postal}`,
    `Zone : ${f.zone || 'non précisée'}`,
    `Responsable : ${f.responsable_nom} ${f.responsable_email}`,
    `Disciples déclarés : ${f.effectif ?? 'non précisé'}`,
    '',
    `${estTest ? 'Les fiches de test' : "L'annuaire des Dahiras"}, arrêté au ${horodatage} :`,
    ...(lectureEnEchec
      ? ["Récapitulatif indisponible : la base n'a pas répondu. Ce n'est pas un annuaire vide."]
      : t.nombre === 0
        ? ['Aucune fiche enregistrée à ce jour.']
        : [
            `${t.nombre} fiche(s) au total.`,
            'Par statut :',
            ...t.parStatut.map((x) => `- ${x.libelle} : ${x.nombre}`),
            'Par zone :',
            ...t.parZone.map((x) => `- ${x.libelle} : ${x.nombre}`),
            '',
            ...(t.effectifDeclare.renseignees
              ? [`- Disciples déclarés : ${t.effectifDeclare.somme} sur ${t.effectifDeclare.renseignees} fiche(s) renseignée(s) ; chiffre déclaratif, sans lien avec les engagements`]
              : []),
          ]),
    '',
    ...(pieceJointe.length ? [`Fichier joint : ${pieceJointe[0].nom}`] : []),
  ].join('\n');

  return {
    sujet: sujetSelonMode(estTest, 'bureau', `Dahira à valider — ${f.nom} (${f.ville})`),
    texte,
    html: gabarit('Dahira à valider', corps),
    pieces: pieceJointe,
  };
}

async function journaliser(objet, destinataire, modele, promesse) {
  const resultat = await promesse;
  try {
    await inserer('journal_notifications', {
      type_objet: 'dahira',
      objet_id: objet.id,
      destinataire,
      modele,
      // « envoye » veut dire accepté par le fournisseur, pas remis au
      // destinataire. reference_fournisseur permet de retrouver cet
      // envoi précis dans ses journaux, et donc de statuer sur la remise.
      statut: resultat.envoye ? 'envoye' : 'echec',
      reference_fournisseur: resultat.id || null,
      tentatives: 1,
      derniere_erreur: resultat.envoye ? null : String(resultat.motif).slice(0, 300),
      envoye_le: resultat.envoye ? new Date().toISOString() : null,
    });
  } catch (e) {
    console.error('journal_notifications', e.message);
  }
  return resultat;
}
