/* Validation côté serveur : on ne fait jamais confiance au navigateur. Aucune dépendance. */

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z][a-z-]{0,39}$/;
export const VILLES = ["libreville", "owendo", "akanda", "port-gentil", "franceville", "oyem"];
export const SPECIALITES = ["generaliste", "pediatre", "cardiologue", "dentiste", "dermatologue", "gynecologue"];
const SEXES = ["homme", "femme", "autre", "non_precise"];
const STATUTS_STOCK = ["disponible", "indisponible", "a_confirmer"];

function texte(valeur, max) {
    return typeof valeur === "string" ? valeur.trim().slice(0, max) : "";
}

export function telephoneValide(valeur) {
    const chiffres = valeur.replace(/[\s.\-()+]/g, "");
    return /^\d+$/.test(chiffres) && chiffres.length >= 8 && chiffres.length <= 12;
}

export function dateNaissanceValide(valeur) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(valeur)) return false;
    const date = new Date(valeur + "T00:00:00Z");
    if (isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== valeur) return false;
    const maintenant = new Date();
    const limite = new Date();
    limite.setUTCFullYear(maintenant.getUTCFullYear() - 120);
    return date <= maintenant && date >= limite;
}

/* Profil patient (l'e-mail vient du jeton Firebase, jamais du formulaire) */
export function validerProfil(corps) {
    const c = corps || {};
    const nom = texte(c.nom, 100);
    const prenom = texte(c.prenom, 100);
    const telephone = texte(c.telephone, 20);
    const dateNaissance = texte(c.dateNaissance, 10);
    const sexe = texte(c.sexe, 20);

    if (!nom) return { erreur: "Veuillez saisir votre nom.", champ: "nom" };
    if (!prenom) return { erreur: "Veuillez saisir votre prénom.", champ: "prenom" };
    if (!telephoneValide(telephone)) return { erreur: "Veuillez saisir un numéro de téléphone valide.", champ: "telephone" };
    if (!dateNaissanceValide(dateNaissance)) return { erreur: "Veuillez saisir une date de naissance valide.", champ: "dateNaissance" };
    if (SEXES.indexOf(sexe) === -1) return { erreur: "Veuillez sélectionner une option pour le sexe.", champ: "sexe" };
    if (c.conditions !== true) return { erreur: "Veuillez accepter les conditions d'utilisation.", champ: "conditions" };
    return { valeur: { nom, prenom, telephone, dateNaissance, sexe } };
}

export function validerRendezVous(corps, maintenant) {
    const c = corps || {};
    const maintenantMs = (maintenant || new Date()).getTime();

    if (typeof c.doctorId !== "string" || !UUID.test(c.doctorId)) return { erreur: "Médecin invalide." };
    const date = new Date(c.dateRdv);
    if (typeof c.dateRdv !== "string" || isNaN(date.getTime())) return { erreur: "Date de rendez-vous invalide." };
    if (date.getTime() < maintenantMs + 30 * 60 * 1000) {
        return { erreur: "Choisissez un créneau dans le futur (au moins 30 minutes à l'avance)." };
    }
    if (date.getTime() > maintenantMs + 365 * 24 * 3600 * 1000) {
        return { erreur: "Le rendez-vous doit avoir lieu dans les 12 prochains mois." };
    }
    const motif = typeof c.motif === "string" ? c.motif.trim() : "";
    if (motif.length > 300) return { erreur: "Le motif est limité à 300 caractères." };
    return { valeur: { doctorId: c.doctorId, dateRdv: date.toISOString(), motif } };
}

/* Filtre de type "slug" (ville, spécialité). "" ou absent = pas de filtre. */
export function slugOuNull(valeur) {
    if (valeur === undefined || valeur === null || valeur === "") return { valeur: null };
    if (typeof valeur !== "string" || !SLUG.test(valeur)) return { erreur: true };
    return { valeur };
}

/* ---------- Administration ---------- */

function optionnel(valeur, min, max) {
    if (valeur === undefined || valeur === null || valeur === "") return { ok: true, valeur: null };
    const t = typeof valeur === "string" ? valeur.trim() : "";
    return t.length >= min && t.length <= max ? { ok: true, valeur: t } : { ok: false };
}

export function validerMedecin(c) {
    c = c || {};
    const nom = texte(c.nom, 100);
    if (!nom) return { erreur: "Le nom est obligatoire." };
    if (SPECIALITES.indexOf(c.specialite) === -1) return { erreur: "Spécialité invalide." };
    if (VILLES.indexOf(c.ville) === -1) return { erreur: "Ville invalide." };
    const lieu = texte(c.lieu, 150);
    return { valeur: { nom, specialite: c.specialite, ville: c.ville, lieu, teleconsultation: c.teleconsultation === true ? 1 : 0 } };
}

export function validerPharmacie(c) {
    c = c || {};
    const nom = texte(c.nom, 100);
    if (!nom) return { erreur: "Le nom est obligatoire." };
    if (VILLES.indexOf(c.ville) === -1) return { erreur: "Ville invalide." };
    const adresse = optionnel(c.adresse, 1, 150);
    const tel = optionnel(c.telephone, 8, 20);
    if (!adresse.ok) return { erreur: "Adresse invalide (150 caractères maximum)." };
    if (!tel.ok) return { erreur: "Téléphone : entre 8 et 20 caractères." };
    return { valeur: { nom, ville: c.ville, adresse: adresse.valeur, telephone: tel.valeur, garde: c.garde === true ? 1 : 0 } };
}

export function validerMedicament(c) {
    c = c || {};
    const nom = texte(c.nom, 100);
    if (!nom) return { erreur: "Le nom est obligatoire." };
    return { valeur: { nom, categorie: texte(c.categorie, 100), description: texte(c.description, 300) } };
}

export function validerStock(c) {
    c = c || {};
    if (typeof c.pharmacieId !== "string" || !UUID.test(c.pharmacieId)) return { erreur: "Pharmacie invalide." };
    if (typeof c.medicamentId !== "string" || !UUID.test(c.medicamentId)) return { erreur: "Médicament invalide." };
    if (STATUTS_STOCK.indexOf(c.statut) === -1) return { erreur: "Disponibilité invalide." };
    const confirme = c.prixConfirme === true;
    if (confirme && !(Number.isInteger(c.prix) && c.prix >= 0 && c.prix <= 100000000)) {
        return { erreur: "Indiquez un prix entier pour le confirmer." };
    }
    return { valeur: { pharmacieId: c.pharmacieId, medicamentId: c.medicamentId, statut: c.statut, prix: confirme ? c.prix : null, prixConfirme: confirme ? 1 : 0 } };
}

export function validerStatutRendezVous(c) {
    return c && ["confirme", "annule", "termine"].indexOf(c.statut) !== -1 ? { valeur: c.statut } : { erreur: "Statut invalide." };
}

/* ---------- Paiement de l'activation du compte ---------- */

const REFERENCE = /^[A-Z0-9][A-Z0-9._-]{4,39}$/;

export function validerDeclarationPaiement(c) {
    c = c || {};
    if (["airtel", "moov"].indexOf(c.operateur) === -1) return { erreur: "Choisissez Airtel Money ou Moov Money." };
    const reference = typeof c.reference === "string" ? c.reference.trim().toUpperCase() : "";
    if (!REFERENCE.test(reference)) return { erreur: "Référence de transaction invalide (5 à 40 caractères : lettres, chiffres, . _ -)." };
    let numero = null;
    if (c.numero !== undefined && c.numero !== null && c.numero !== "") {
        if (typeof c.numero !== "string" || !telephoneValide(c.numero.trim())) return { erreur: "Numéro utilisé pour payer invalide." };
        numero = c.numero.trim();
    }
    return { valeur: { operateur: c.operateur, reference, numero } };
}

export function validerDecisionPaiement(c, montantRequis) {
    c = c || {};
    const note = typeof c.note === "string" ? c.note.trim().slice(0, 200) : "";
    if (c.decision === "refuser") return { valeur: { statut: "refuse", montant: null, note } };
    if (c.decision === "valider") {
        if (!(Number.isInteger(c.montant) && c.montant >= montantRequis && c.montant <= 100000000)) {
            return { erreur: "Montant reçu insuffisant : " + montantRequis + " F minimum." };
        }
        return { valeur: { statut: "valide", montant: c.montant, note } };
    }
    return { erreur: "Décision invalide." };
}

export function validerReglages(c) {
    c = c || {};
    const sortie = {};
    if (c.montant !== undefined) {
        if (!(Number.isInteger(c.montant) && c.montant >= 1 && c.montant <= 1000000)) return { erreur: "Montant invalide." };
        sortie.montant = String(c.montant);
    }
    for (const cle of ["numero_airtel", "numero_moov"]) {
        if (c[cle] !== undefined) {
            const t = typeof c[cle] === "string" ? c[cle].trim() : null;
            if (t === null || (t !== "" && !telephoneValide(t))) return { erreur: "Numéro invalide : " + cle.replace("numero_", "") + "." };
            sortie[cle] = t;
        }
    }
    if (c.mode_demo !== undefined) {
        if (typeof c.mode_demo !== "boolean") return { erreur: "Mode démo invalide." };
        sortie.mode_demo = c.mode_demo ? "1" : "0";
    }
    if (c.pbkdf2_iterations !== undefined) {
        if (!(Number.isInteger(c.pbkdf2_iterations) && c.pbkdf2_iterations >= 10000 && c.pbkdf2_iterations <= 100000)) {
            return { erreur: "Itérations : un nombre entre 10 000 et 100 000." };
        }
        sortie.pbkdf2_iterations = String(c.pbkdf2_iterations);
    }
    if (c.beneficiaire !== undefined) {
        if (typeof c.beneficiaire !== "string" || c.beneficiaire.trim().length > 100) return { erreur: "Nom du bénéficiaire trop long." };
        sortie.beneficiaire = c.beneficiaire.trim();
    }
    return Object.keys(sortie).length ? { valeur: sortie } : { erreur: "Rien à enregistrer." };
}

export function validerActivationManuelle(c, montantRequis) {
    c = c || {};
    const email = typeof c.email === "string" ? c.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { erreur: "E-mail invalide." };
    if (c.motif === "offert") return { valeur: { email, operateur: "offert", reference: null, montant: 0 } };
    if (c.motif === "especes") {
        const reference = typeof c.reference === "string" ? c.reference.trim().toUpperCase() : "";
        if (!REFERENCE.test(reference)) return { erreur: "Numéro de reçu invalide (5 à 40 caractères)." };
        if (!(Number.isInteger(c.montant) && c.montant >= montantRequis)) return { erreur: "Montant reçu insuffisant : " + montantRequis + " F minimum." };
        return { valeur: { email, operateur: "especes", reference, montant: c.montant } };
    }
    return { erreur: "Motif invalide." };
}

/* ---------- Comptes (gérés par le Worker) ---------- */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function motDePasseValide(valeur) {
    return typeof valeur === "string" && valeur.length >= 8 && valeur.length <= 128 &&
        /[A-Za-z]/.test(valeur) && /\d/.test(valeur);
}

const MESSAGE_MOT_DE_PASSE = "Le mot de passe doit contenir 8 caractères minimum, avec au moins une lettre et un chiffre.";

export function validerInscription(corps) {
    const c = corps || {};
    const profil = validerProfil(c);
    if (profil.erreur) return profil;
    const email = texte(c.email, 254).toLowerCase();
    if (!EMAIL.test(email)) return { erreur: "Veuillez saisir une adresse e-mail valide.", champ: "email" };
    if (!motDePasseValide(c.password)) return { erreur: MESSAGE_MOT_DE_PASSE, champ: "password" };
    return { valeur: Object.assign({ email, password: c.password }, profil.valeur) };
}

export function validerConnexion(corps) {
    const c = corps || {};
    const email = texte(c.email, 254).toLowerCase();
    if (!EMAIL.test(email) || typeof c.password !== "string" || c.password === "" || c.password.length > 128) {
        return { erreur: "E-mail ou mot de passe incorrect." };
    }
    return { valeur: { email, password: c.password } };
}

export function validerChangementMotDePasse(corps) {
    const c = corps || {};
    if (typeof c.ancien !== "string" || c.ancien === "" || c.ancien.length > 128) return { erreur: "Saisissez votre mot de passe actuel.", champ: "ancien" };
    if (!motDePasseValide(c.nouveau)) return { erreur: MESSAGE_MOT_DE_PASSE, champ: "nouveau" };
    if (c.nouveau === c.ancien) return { erreur: "Le nouveau mot de passe doit être différent de l'ancien.", champ: "nouveau" };
    return { valeur: { ancien: c.ancien, nouveau: c.nouveau } };
}

export function validerReinitialisation(corps) {
    const email = texte((corps || {}).email, 254).toLowerCase();
    return EMAIL.test(email) ? { valeur: { email } } : { erreur: "E-mail invalide." };
}

/* ---------- Comptes professionnels (pharmacies, médecins/spécialistes) ---------- */

const NUMERO_PRO = /^[A-Za-z0-9][A-Za-z0-9 ./_-]{2,39}$/;

export function validerInscriptionPro(corps) {
    const c = corps || {};
    if (["pharmacie", "specialiste"].indexOf(c.type) === -1) return { erreur: "Type de compte invalide.", champ: "type" };
    const nom = texte(c.nom, 100);
    const prenom = texte(c.prenom, 100);
    const telephone = texte(c.telephone, 20);
    const structure = texte(c.structure, 100);
    const adresse = texte(c.adresse, 150);
    const numeroPro = texte(c.numeroPro, 40);
    const email = texte(c.email, 254).toLowerCase();

    if (!nom) return { erreur: "Veuillez saisir le nom du responsable.", champ: "nom" };
    if (!prenom) return { erreur: "Veuillez saisir le prénom du responsable.", champ: "prenom" };
    if (!telephoneValide(telephone)) return { erreur: "Veuillez saisir un numéro de téléphone valide.", champ: "telephone" };
    if (!EMAIL.test(email)) return { erreur: "Veuillez saisir une adresse e-mail valide.", champ: "email" };
    if (structure.length < 2) {
        return { erreur: c.type === "pharmacie" ? "Veuillez saisir le nom de la pharmacie." : "Veuillez saisir le nom du cabinet ou de la structure.", champ: "structure" };
    }
    if (VILLES.indexOf(c.ville) === -1) return { erreur: "Veuillez choisir une ville.", champ: "ville" };
    if (c.type === "pharmacie" && adresse.length < 3) return { erreur: "Veuillez saisir l'adresse de la pharmacie.", champ: "adresse" };
    let specialite = null;
    if (c.type === "specialiste") {
        if (SPECIALITES.indexOf(c.specialite) === -1) return { erreur: "Veuillez choisir une spécialité.", champ: "specialite" };
        specialite = c.specialite;
    }
    if (!NUMERO_PRO.test(numeroPro)) {
        return { erreur: c.type === "pharmacie" ? "Veuillez saisir votre numéro d'agrément (3 à 40 caractères)." : "Veuillez saisir votre numéro d'ordre (3 à 40 caractères).", champ: "numeroPro" };
    }
    if (!motDePasseValide(c.password)) return { erreur: MESSAGE_MOT_DE_PASSE, champ: "password" };
    if (c.conditions !== true) return { erreur: "Veuillez accepter les conditions d'utilisation.", champ: "conditions" };

    return { valeur: { type: c.type, nom, prenom, telephone, email, password: c.password, structure, ville: c.ville, adresse: adresse || null, specialite, numeroPro } };
}

export function validerMajPharmacieProfil(c) {
    c = c || {};
    const adresse = texte(c.adresse, 150);
    const tel = optionnel(c.telephone, 8, 20);
    if (adresse.length < 3) return { erreur: "Veuillez saisir l'adresse." };
    if (!tel.ok) return { erreur: "Téléphone : entre 8 et 20 caractères." };
    return { valeur: { adresse, telephone: tel.valeur, garde: c.garde === true ? 1 : 0 } };
}

export function validerMajMedecinProfil(c) {
    c = c || {};
    return { valeur: { lieu: texte(c.lieu, 150), teleconsultation: c.teleconsultation === true ? 1 : 0 } };
}

export function validerStockPro(c) {
    c = c || {};
    if (typeof c.medicamentId !== "string" || !UUID.test(c.medicamentId)) return { erreur: "Médicament invalide." };
    if (STATUTS_STOCK.indexOf(c.statut) === -1) return { erreur: "Disponibilité invalide." };
    const confirme = c.prixConfirme === true;
    if (confirme && !(Number.isInteger(c.prix) && c.prix >= 0 && c.prix <= 100000000)) return { erreur: "Indiquez un prix entier pour le confirmer." };
    return { valeur: { medicamentId: c.medicamentId, statut: c.statut, prix: confirme ? c.prix : null, prixConfirme: confirme ? 1 : 0 } };
}

export function validerDecisionPro(c) {
    c = c || {};
    const note = typeof c.note === "string" ? c.note.trim().slice(0, 200) : "";
    if (["valider", "refuser", "suspendre"].indexOf(c.decision) === -1) return { erreur: "Décision invalide." };
    return { valeur: { decision: c.decision, note } };
}
