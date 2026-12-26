/* Page d'administration : réservée aux comptes listés dans la table "admins".
   Les droits sont vérifiés par le Worker à chaque action, pas par cette page. */

const $ = function (id) { return document.getElementById(id); };

function el(tag, options, enfants) {
    const n = document.createElement(tag);
    const o = options || {};
    if (o.class) n.className = o.class;
    if (o.text) n.textContent = o.text;
    (enfants || []).forEach(function (e) { if (e) n.appendChild(e); });
    return n;
}

function dire(zone, texte, ok) {
    zone.textContent = texte;
    zone.className = ok ? "form-message-ok" : "form-message-error";
}

async function appel(methode, chemin, corps) {
    const options = { method: methode, credentials: "same-origin", headers: {} };
    if (methode !== "GET") {
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(corps || {});
    }
    let reponse;
    try { reponse = await fetch("/api" + chemin, options); } catch (e) { throw new Error("Service indisponible."); }
    if ((reponse.headers.get("content-type") || "").indexOf("application/json") === -1) throw new Error("Service indisponible.");
    const donnees = await reponse.json();
    if (!reponse.ok) throw Object.assign(new Error(donnees.erreur || "Une erreur est survenue."), { status: reponse.status });
    return donnees;
}

function messageErreur(e) {
    if (e && e.status) return e.message;
    return "Service momentanément indisponible.";
}

/* ---------- Écrans ---------- */

function montrer(nom) {
    $("adminConnexion").hidden = nom !== "connexion";
    $("adminRefuse").hidden = nom !== "refuse";
    $("adminOutils").hidden = nom !== "outils";
}

function remplirSelect(select, valeurs) {
    select.innerHTML = "";
    Object.keys(valeurs).forEach(function (cle) {
        const o = document.createElement("option");
        o.value = cle;
        o.textContent = valeurs[cle];
        select.appendChild(o);
    });
}

async function ouvrirSession(utilisateur) {
    try {
        await appel("GET", "/admin/me");
    } catch (e) {
        if (e.status === 403) {
            $("adminUid").textContent = utilisateur.email;
            montrer("refuse");
            return;
        }
        throw e;
    }
    $("adminQui").textContent = "Connecté : " + utilisateur.email;
    montrer("outils");
    remplirSelect($("mSpecialite"), window.HP_SPECIALITES);
    remplirSelect($("mVille"), window.HP_VILLES);
    remplirSelect($("pVille"), window.HP_VILLES);
    await Promise.all([chargerListesStock(), chargerRendezVous(), chargerPaiements(), chargerReglages()]);
}

/* ---------- Données de démonstration ---------- */

async function chargerDemo() {
    const zone = $("adminSeedMessage");
    dire(zone, "Chargement…", true);
    try {
        await appel("POST", "/admin/seed-demo", {});
        dire(zone, "Données de démonstration chargées.", true);
        await chargerListesStock();
    } catch (e) {
        dire(zone, messageErreur(e), false);
    }
}

/* ---------- Ajouts ---------- */

function brancherFormulaire(idForm, idMessage, chemin, construire, apres) {
    $(idForm).addEventListener("submit", async function (event) {
        event.preventDefault();
        const zone = $(idMessage);
        const corps = construire();
        if (corps.erreur) return dire(zone, corps.erreur, false);
        try {
            await appel("POST", chemin, corps.donnees);
            dire(zone, "Enregistré.", true);
            $(idForm).reset();
            if (apres) await apres();
        } catch (e) {
            dire(zone, messageErreur(e), false);
        }
    });
}

function initFormulaires() {
    brancherFormulaire("formMedecin", "mMessage", "/admin/doctors", function () {
        const nom = $("mNom").value.trim();
        if (!nom) return { erreur: "Le nom est obligatoire." };
        return { donnees: { nom: nom, specialite: $("mSpecialite").value, ville: $("mVille").value,
            lieu: $("mLieu").value.trim(), teleconsultation: $("mTele").checked } };
    });

    brancherFormulaire("formPharmacie", "pMessage", "/admin/pharmacies", function () {
        const nom = $("pNom").value.trim();
        if (!nom) return { erreur: "Le nom est obligatoire." };
        return { donnees: { nom: nom, ville: $("pVille").value, adresse: $("pAdresse").value.trim(),
            telephone: $("pTel").value.trim(), garde: $("pGarde").checked } };
    }, chargerListesStock);

    brancherFormulaire("formMedicament", "dMessage", "/admin/medicines", function () {
        const nom = $("dNom").value.trim();
        if (!nom) return { erreur: "Le nom est obligatoire." };
        return { donnees: { nom: nom, categorie: $("dCategorie").value.trim(), description: $("dDescription").value.trim() } };
    }, chargerListesStock);

    brancherFormulaire("formStock", "sMessage", "/admin/stock", function () {
        const pharmacie = $("sPharmacie").value;
        const medicament = $("sMedicament").value;
        if (!pharmacie || !medicament) return { erreur: "Choisissez une pharmacie et un médicament." };
        const confirme = $("sConfirme").checked;
        const prixTexte = $("sPrix").value.trim();
        if (confirme && !/^\d+$/.test(prixTexte)) return { erreur: "Indiquez un prix entier pour le confirmer." };
        return { donnees: { pharmacieId: pharmacie, medicamentId: medicament, statut: $("sStatut").value,
            prix: confirme ? parseInt(prixTexte, 10) : null, prixConfirme: confirme } };
    });
}

async function chargerListesStock() {
    const r = await appel("GET", "/admin/catalog");
    function remplir(select, liste) {
        select.innerHTML = "";
        liste.forEach(function (x) {
            const o = document.createElement("option");
            o.value = x.id;
            o.textContent = x.nom;
            select.appendChild(o);
        });
    }
    remplir($("sPharmacie"), r.pharmacies);
    remplir($("sMedicament"), r.medicaments);
}

/* ---------- Paiements d'activation ---------- */

const LIBELLES_PAIEMENT = { en_attente: "En attente", valide: "Validé", refuse: "Refusé" };
const NOMS_OPERATEUR = { airtel: "Airtel Money", moov: "Moov Money", especes: "Espèces", offert: "Offert" };

async function chargerPaiements() {
    const zone = $("adminPayListe");
    const message = $("adminPayMessage");
    zone.innerHTML = "";
    try {
        const r = await appel("GET", "/admin/payments");
        if (r.paiements.length === 0) return dire(message, "Aucun paiement déclaré pour le moment.", true);
        const attente = r.paiements.filter(function (p) { return p.statut === "en_attente"; }).length;
        dire(message, attente + " paiement(s) en attente de validation.", true);

        r.paiements.forEach(function (p) {
            const actions = el("div", { class: "rdv-actions" });
            let champMontant = null;
            if (p.statut === "en_attente") {
                champMontant = document.createElement("input");
                champMontant.type = "number";
                champMontant.min = "0";
                champMontant.value = "500";
                champMontant.setAttribute("aria-label", "Montant reçu en F");
                const valider = el("button", { class: "btn btn-primary", text: "Valider" });
                valider.type = "button";
                const refuser = el("button", { class: "btn rdv-cancel", text: "Refuser" });
                refuser.type = "button";
                async function decider(decision) {
                    valider.disabled = refuser.disabled = true;
                    try {
                        await appel("POST", "/admin/payments/" + encodeURIComponent(p.id) + "/decision",
                            decision === "valider" ? { decision, montant: parseInt(champMontant.value, 10) } : { decision, note: "Référence introuvable" });
                        await chargerPaiements();
                    } catch (e) { valider.disabled = refuser.disabled = false; dire(message, messageErreur(e), false); }
                }
                valider.addEventListener("click", function () { decider("valider"); });
                refuser.addEventListener("click", function () { decider("refuser"); });
                actions.appendChild(champMontant);
                actions.appendChild(valider);
                actions.appendChild(refuser);
            }
            zone.appendChild(el("article", { class: "rdv-item" }, [
                el("strong", { text: (NOMS_OPERATEUR[p.operateur] || p.operateur) + " · réf. " + p.reference }),
                el("span", { text: "Patient : " + (p.prenom + " " + p.patientNom).trim() + " · " + p.telephone + " · " + p.email }),
                p.numeroPayeur ? el("span", { text: "Numéro utilisé : " + p.numeroPayeur }) : null,
                el("span", { text: "Déclaré le " + new Date(p.creeLe).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) + (p.montant !== null ? " · reçu : " + p.montant + " F" : "") }),
                p.note ? el("span", { text: "Note : " + p.note }) : null,
                el("span", { class: "rdv-status rdv-" + (p.statut === "valide" ? "confirme" : p.statut === "refuse" ? "annule" : "demande"), text: LIBELLES_PAIEMENT[p.statut] || p.statut }),
                actions
            ]));
        });
    } catch (e) {
        dire(message, messageErreur(e), false);
    }
}

async function chargerReglages() {
    try {
        const r = await appel("GET", "/admin/settings");
        $("rMontant").value = r.montant;
        $("rAirtel").value = r.numeroAirtel;
        $("rMoov").value = r.numeroMoov;
        $("rNom").value = r.beneficiaire;
        $("rIterations").value = r.iterations;
    } catch (e) { dire($("rMessage"), messageErreur(e), false); }
}

function initPaiements() {
    $("adminPayActualiser").addEventListener("click", chargerPaiements);

    $("formReglages").addEventListener("submit", async function (event) {
        event.preventDefault();
        const zone = $("rMessage");
        const montant = parseInt($("rMontant").value, 10);
        if (!(montant >= 1)) return dire(zone, "Indiquez un montant valide.", false);
        try {
            await appel("POST", "/admin/settings", {
                montant: montant, numero_airtel: $("rAirtel").value.trim(), numero_moov: $("rMoov").value.trim(), beneficiaire: $("rNom").value.trim(),
                pbkdf2_iterations: parseInt($("rIterations").value, 10)
            });
            dire(zone, "Paramètres enregistrés.", true);
        } catch (e) { dire(zone, messageErreur(e), false); }
    });

    $("formActivation").addEventListener("submit", async function (event) {
        event.preventDefault();
        const zone = $("aMessage");
        const motif = $("aMotif").value;
        const corps = { email: $("aEmail").value.trim(), motif: motif };
        if (motif === "especes") {
            corps.reference = $("aReference").value.trim();
            corps.montant = parseInt($("aMontant").value, 10);
        }
        try {
            await appel("POST", "/admin/accounts/activate", corps);
            dire(zone, "Compte activé.", true);
            $("formActivation").reset();
            await chargerPaiements();
        } catch (e) { dire(zone, messageErreur(e), false); }
    });
}

/* ---------- Rendez-vous ---------- */

const LIBELLES = { demande: "Demande envoyée", confirme: "Confirmé", annule: "Annulé", termine: "Terminé" };

async function chargerRendezVous() {
    const zone = $("adminRdvListe");
    const message = $("adminRdvMessage");
    zone.innerHTML = "";
    try {
        const r = await appel("GET", "/admin/appointments");
        if (r.rendezVous.length === 0) return dire(message, "Aucune demande pour le moment.", true);
        dire(message, r.rendezVous.length + " demande(s).", true);

        r.rendezVous.forEach(function (x) {
            const actions = el("div", { class: "rdv-actions" });
            [["confirme", "Confirmer"], ["termine", "Terminé"], ["annule", "Annuler"]].forEach(function (a) {
                if (x.statut === a[0]) return;
                const b = el("button", { class: "btn rdv-cancel", text: a[1] });
                b.type = "button";
                b.addEventListener("click", async function () {
                    b.disabled = true;
                    try { await appel("POST", "/admin/appointments/" + encodeURIComponent(x.id) + "/status", { statut: a[0] }); await chargerRendezVous(); }
                    catch (e) { b.disabled = false; dire(message, messageErreur(e), false); }
                });
                actions.appendChild(b);
            });
            zone.appendChild(el("article", { class: "rdv-item" }, [
                el("strong", { text: new Date(x.dateRdv).toLocaleString("fr-FR", { dateStyle: "full", timeStyle: "short" }) }),
                el("span", { text: x.medecin + " · " + ((window.HP_VILLES || {})[x.ville] || x.ville) }),
                el("span", { text: "Patient : " + (x.prenom + " " + x.patientNom).trim() + (x.telephone ? " · " + x.telephone : "") }),
                x.motif ? el("span", { text: "Motif : " + x.motif }) : null,
                el("span", { class: "rdv-status rdv-" + x.statut, text: LIBELLES[x.statut] || x.statut }),
                actions
            ]));
        });
    } catch (e) {
        dire(message, messageErreur(e), false);
    }
}

/* ---------- Mot de passe oublié ---------- */

function initReinitialisation() {
    $("formReinit").addEventListener("submit", async function (event) {
        event.preventDefault();
        const zone = $("reMessage");
        $("reResultat").textContent = "—";
        try {
            const r = await appel("POST", "/admin/accounts/reset-password", { email: $("reEmail").value.trim() });
            $("reResultat").textContent = r.motDePasseTemporaire;
            dire(zone, "Mot de passe réinitialisé. Transmets-le au patient.", true);
        } catch (e) { dire(zone, messageErreur(e), false); }
    });
}

/* ---------- Démarrage ---------- */

async function demarrer() {
    initFormulaires();
    initPaiements();
    initReinitialisation();

    $("adminLoginForm").addEventListener("submit", async function (event) {
        event.preventDefault();
        const zone = $("adminLoginMessage");
        try {
            const r = await appel("POST", "/auth/login", { email: $("adminEmail").value.trim(), password: $("adminPassword").value });
            dire(zone, "", true);
            $("adminPassword").value = "";
            await ouvrirSession(r.utilisateur);
        } catch (e) {
            dire(zone, messageErreur(e), false);
        }
    });

    async function sortir() {
        try { await appel("POST", "/auth/logout", {}); } catch (e) { /* tant pis */ }
        montrer("connexion");
    }
    $("adminDeconnexion").addEventListener("click", sortir);
    $("adminRefuseDeconnexion").addEventListener("click", sortir);
    $("adminSeed").addEventListener("click", chargerDemo);
    $("adminRdvActualiser").addEventListener("click", chargerRendezVous);

    try {
        const r = await appel("GET", "/auth/me");
        if (r.utilisateur) await ouvrirSession(r.utilisateur);
        else montrer("connexion");
    } catch (e) {
        montrer("connexion");
        dire($("adminLoginMessage"), messageErreur(e), false);
    }
}

demarrer();
