/* Health Platform — Cloudflare Worker : site + API + base D1, tout sur Cloudflare.
   Comptes : mot de passe haché (PBKDF2 + sel) dans D1, sessions en base, cookie HttpOnly. */

import ASSETS from "./assets.js";
import * as v from "./validate.js";
import * as demo from "./demo.js";
import * as sec from "./securite.js";

const CSP = [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
    "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"
].join("; ");

const MAX_DEMANDES_PAR_JOUR = 10;

class ErreurHttp extends Error {
    constructor(statut, message, code) {
        super(message);
        this.statut = statut;
        this.code = code;
    }
}

function json(statut, objet, entetes) {
    return new Response(JSON.stringify(objet), {
        status: statut,
        headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, entetes || {})
    });
}

function avecSecurite(reponse) {
    const r = new Response(reponse.body, reponse);
    r.headers.set("Content-Security-Policy", CSP);
    r.headers.set("X-Content-Type-Options", "nosniff");
    r.headers.set("X-Frame-Options", "DENY");
    r.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    r.headers.set("Cross-Origin-Opener-Policy", "same-origin");
    r.headers.set("Permissions-Policy", "geolocation=(), camera=(), microphone=()");
    r.headers.set("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
    return r;
}

async function lireJson(request) {
    const type = request.headers.get("content-type") || "";
    if (type.indexOf("application/json") === -1) throw new ErreurHttp(415, "Format non supporté.");
    if (parseInt(request.headers.get("content-length") || "0", 10) > 10 * 1024) throw new ErreurHttp(413, "Requête trop volumineuse.");
    const texte = await request.text();
    if (texte.length > 10 * 1024) throw new ErreurHttp(413, "Requête trop volumineuse.");
    if (texte === "") return {};
    try {
        const valeur = JSON.parse(texte);
        return valeur && typeof valeur === "object" && !Array.isArray(valeur) ? valeur : {};
    } catch (e) {
        throw new ErreurHttp(400, "Requête invalide.");
    }
}

function estViolationUnicite(erreur) {
    return /UNIQUE constraint failed/i.test(String(erreur && erreur.message));
}

function normaliser(texte) {
    return String(texte || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

function contientTousLesMots(texte, recherche) {
    const cible = normaliser(texte);
    return normaliser(recherche).split(/\s+/).filter(Boolean).every(function (mot) { return cible.indexOf(mot) !== -1; });
}

/* ---------- Identité : sessions en base, cookie HttpOnly ---------- */

const NOM_COOKIE = "hp_session";
const DUREE_SESSION_JOURS = 14;
const FENETRE_CONNEXION_MS = 15 * 60 * 1000;

function maintenantIso(decalageMs) {
    return new Date(Date.now() + (decalageMs || 0)).toISOString();
}

function lireCookie(request, nom) {
    const entete = request.headers.get("cookie") || "";
    for (const morceau of entete.split(";")) {
        const i = morceau.indexOf("=");
        if (i !== -1 && morceau.slice(0, i).trim() === nom) return morceau.slice(i + 1).trim();
    }
    return null;
}

/* Secure uniquement en HTTPS (toujours le cas sur workers.dev) */
function cookieSession(jeton, request, secondes) {
    const https = new URL(request.url).protocol === "https:";
    return NOM_COOKIE + "=" + jeton + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + secondes + (https ? "; Secure" : "");
}

function adresseIp(request) {
    return request.headers.get("cf-connecting-ip") || "inconnue";
}

async function ouvrirSession(db, uid) {
    const jeton = sec.jetonAleatoire();
    await db.batch([
        db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(maintenantIso()),
        db.prepare("INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)")
            .bind(await sec.sha256Hex(jeton), uid, maintenantIso(DUREE_SESSION_JOURS * 24 * 3600 * 1000))
    ]);
    return jeton;
}

async function utilisateurDepuis(request, env) {
    const jeton = lireCookie(request, NOM_COOKIE);
    if (!jeton || jeton.length < 20 || jeton.length > 100) return null;
    const ligne = await env.DB.prepare(
        "SELECT s.user_id AS uid, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?"
    ).bind(await sec.sha256Hex(jeton), maintenantIso()).first();
    return ligne ? { uid: ligne.uid, email: ligne.email } : null;
}

async function exigerUtilisateur(ctx) {
    const u = await utilisateurDepuis(ctx.request, ctx.env);
    if (!u) throw new ErreurHttp(401, "Connexion requise.");
    return u;
}

/* Limitation des tentatives : fenêtre fixe depuis la première tentative */
async function estBloque(db, cle, max, fenetreMs) {
    const l = await db.prepare("SELECT n FROM tentatives WHERE cle = ? AND debut > ?").bind(cle, maintenantIso(-fenetreMs)).first();
    return !!l && l.n >= max;
}

async function noterTentative(db, cle, fenetreMs) {
    await db.prepare(
        `INSERT INTO tentatives (cle, n, debut) VALUES (?1, 1, ?2)
         ON CONFLICT (cle) DO UPDATE SET
             n = CASE WHEN debut > ?3 THEN n + 1 ELSE 1 END,
             debut = CASE WHEN debut > ?3 THEN debut ELSE ?2 END`
    ).bind(cle, maintenantIso(), maintenantIso(-fenetreMs)).run();
}

async function oublierTentatives(db, cle) {
    await db.prepare("DELETE FROM tentatives WHERE cle = ?").bind(cle).run();
}

async function exigerAdmin(ctx) {
    const u = await exigerUtilisateur(ctx);
    const ligne = await ctx.env.DB.prepare("SELECT 1 AS ok FROM admins WHERE user_id = ?").bind(u.uid).first();
    if (!ligne) throw new ErreurHttp(403, "Accès réservé aux administrateurs.");
    return u;
}

/* ---------- Règle d'accès : compte activé = paiement validé (ou administrateur) ---------- */

async function lireReglages(db) {
    const { results } = await db.prepare("SELECT cle, valeur FROM reglages").all();
    const r = {};
    results.forEach(function (x) { r[x.cle] = x.valeur; });
    return {
        montant: parseInt(r.montant, 10) > 0 ? parseInt(r.montant, 10) : 500,
        numeroAirtel: r.numero_airtel || "",
        numeroMoov: r.numero_moov || "",
        beneficiaire: r.beneficiaire || "",
        iterations: Math.min(100000, Math.max(1000, parseInt(r.pbkdf2_iterations, 10) || 100000)),
        modeDemo: r.mode_demo === "1"
    };
}

async function etatCompte(db, uid) {
    const l = await db.prepare(
        `SELECT (SELECT count(*) FROM admins WHERE user_id = ?1) AS adm,
                (SELECT count(*) FROM paiements WHERE user_id = ?1 AND statut = 'valide') AS ok,
                (SELECT count(*) FROM paiements WHERE user_id = ?1 AND statut = 'en_attente') AS att,
                (SELECT valeur FROM reglages WHERE cle = 'mode_demo') AS demo,
                (SELECT type FROM professionnels WHERE user_id = ?1) AS pro_type,
                (SELECT statut FROM professionnels WHERE user_id = ?1) AS pro_statut,
                (SELECT note FROM professionnels WHERE user_id = ?1) AS pro_note`
    ).bind(uid).first();
    /* Mode démo (réglage admin) : tout compte connecté a accès à tout, sans paiement */
    const demo = l.demo === "1";
    return {
        compteActif: demo || l.adm > 0 || l.ok > 0,
        paiementEnAttente: l.att > 0,
        modeDemo: demo,
        role: l.adm > 0 ? "admin" : (l.pro_type || "patient"),
        statutPro: l.pro_type ? { type: l.pro_type, statut: l.pro_statut, note: l.pro_note } : null
    };
}

/* Un professionnel n'a pas de date de naissance ni de sexe : on ne montre pas les valeurs neutres */
function presenter(ligne, etat) {
    const u = Object.assign({}, ligne, etat);
    if (etat.role === "pharmacie" || etat.role === "specialiste") {
        u.dateNaissance = "";
        u.sexe = "";
    }
    return u;
}

/* À utiliser sur TOUTE fonctionnalité réservée aux comptes activés */
async function exigerCompteActif(ctx) {
    const u = await exigerUtilisateur(ctx);
    const etat = await etatCompte(ctx.env.DB, u.uid);
    if (!etat.compteActif) {
        const { montant } = await lireReglages(ctx.env.DB);
        throw new ErreurHttp(403, "Compte non activé : le paiement de " + montant + " F est requis.", "compte_inactif");
    }
    return u;
}

const COLONNES_UTILISATEUR = "id, nom, prenom, email, telephone, sexe, date_naissance AS dateNaissance";

/* ---------- Comptes ---------- */

async function moi(ctx) {
    const u = await utilisateurDepuis(ctx.request, ctx.env);
    if (!u) return json(200, { utilisateur: null });
    const ligne = await ctx.env.DB.prepare(`SELECT ${COLONNES_UTILISATEUR} FROM users WHERE id = ?`).bind(u.uid).first();
    if (!ligne) return json(200, { utilisateur: null });
    return json(200, { utilisateur: presenter(ligne, await etatCompte(ctx.env.DB, u.uid)) });
}

async function inscription(ctx) {
    const db = ctx.env.DB;
    const verif = v.validerInscription(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur, champs: [verif.champ] });
    const d = verif.valeur;

    const cleIp = "reg:ip:" + adresseIp(ctx.request);
    if (await estBloque(db, cleIp, 10, 3600 * 1000)) return json(429, { erreur: "Trop d'inscriptions depuis cette connexion. Réessayez plus tard." });
    await noterTentative(db, cleIp, 3600 * 1000);

    const { iterations } = await lireReglages(db);
    const empreinte = await sec.hasherMotDePasse(d.password, iterations);
    const id = crypto.randomUUID();

    let lots;
    try {
        lots = await db.batch([
            db.prepare(
                `INSERT INTO users (id, nom, prenom, email, telephone, date_naissance, sexe)
                 VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${COLONNES_UTILISATEUR}`
            ).bind(id, d.nom, d.prenom, d.email, d.telephone, d.dateNaissance, d.sexe),
            db.prepare("INSERT INTO identifiants (user_id, mot_de_passe) VALUES (?, ?)").bind(id, empreinte)
        ]);
    } catch (erreur) {
        if (estViolationUnicite(erreur)) return json(409, { erreur: "Un compte existe déjà avec cette adresse e-mail.", champs: ["email"] });
        throw erreur;
    }

    const jeton = await ouvrirSession(db, id);
    return json(201, { utilisateur: Object.assign({}, lots[0].results[0], await etatCompte(db, id)) },
        { "Set-Cookie": cookieSession(jeton, ctx.request, DUREE_SESSION_JOURS * 24 * 3600) });
}

async function connexion(ctx) {
    const db = ctx.env.DB;
    const verif = v.validerConnexion(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;

    const cleEmail = "login:e:" + await sec.sha256Hex(d.email);
    const cleIp = "login:ip:" + adresseIp(ctx.request);
    if (await estBloque(db, cleEmail, 5, FENETRE_CONNEXION_MS) || await estBloque(db, cleIp, 30, FENETRE_CONNEXION_MS)) {
        return json(429, { erreur: "Trop de tentatives. Réessayez dans quelques minutes." });
    }

    const ligne = await db.prepare(
        `SELECT ${COLONNES_UTILISATEUR}, i.mot_de_passe AS empreinte
         FROM users u JOIN identifiants i ON i.user_id = u.id WHERE lower(u.email) = ?`
    ).bind(d.email).first();

    const { iterations } = await lireReglages(db);
    const correct = ligne
        ? await sec.verifierMotDePasse(d.password, ligne.empreinte)
        : await sec.verifierContreFactice(d.password, iterations);

    if (!ligne || !correct) {
        await noterTentative(db, cleEmail, FENETRE_CONNEXION_MS);
        await noterTentative(db, cleIp, FENETRE_CONNEXION_MS);
        return json(401, { erreur: "E-mail ou mot de passe incorrect." });
    }

    await oublierTentatives(db, cleEmail);
    const utilisateur = Object.assign({}, ligne);
    delete utilisateur.empreinte;
    const jeton = await ouvrirSession(db, ligne.id);
    return json(200, { utilisateur: presenter(utilisateur, await etatCompte(db, ligne.id)) },
        { "Set-Cookie": cookieSession(jeton, ctx.request, DUREE_SESSION_JOURS * 24 * 3600) });
}

async function deconnexion(ctx) {
    await lireJson(ctx.request);
    const jeton = lireCookie(ctx.request, NOM_COOKIE);
    if (jeton) await ctx.env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(await sec.sha256Hex(jeton)).run();
    return json(200, { ok: true }, { "Set-Cookie": cookieSession("", ctx.request, 0) });
}

async function changerMotDePasse(ctx) {
    const u = await exigerUtilisateur(ctx);
    const db = ctx.env.DB;
    const verif = v.validerChangementMotDePasse(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur, champs: [verif.champ] });
    const d = verif.valeur;

    const cle = "pwd:" + u.uid;
    if (await estBloque(db, cle, 5, FENETRE_CONNEXION_MS)) return json(429, { erreur: "Trop de tentatives. Réessayez dans quelques minutes." });

    const ligne = await db.prepare("SELECT mot_de_passe AS empreinte FROM identifiants WHERE user_id = ?").bind(u.uid).first();
    if (!ligne || !(await sec.verifierMotDePasse(d.ancien, ligne.empreinte))) {
        await noterTentative(db, cle, FENETRE_CONNEXION_MS);
        return json(401, { erreur: "Mot de passe actuel incorrect.", champs: ["ancien"] });
    }
    await oublierTentatives(db, cle);

    const { iterations } = await lireReglages(db);
    const nouvelle = await sec.hasherMotDePasse(d.nouveau, iterations);
    const jetonCourant = lireCookie(ctx.request, NOM_COOKIE);
    await db.batch([
        db.prepare("UPDATE identifiants SET mot_de_passe = ?, maj_le = ? WHERE user_id = ?").bind(nouvelle, maintenantIso(), u.uid),
        /* toutes les AUTRES sessions sont fermées (appareil perdu, accès volé…) */
        db.prepare("DELETE FROM sessions WHERE user_id = ? AND id_hash != ?").bind(u.uid, await sec.sha256Hex(jetonCourant || ""))
    ]);
    return json(200, { ok: true });
}

/* ---------- Recherche publique ---------- */

async function medecins(ctx) {
    await exigerCompteActif(ctx);
    const q = ctx.url.searchParams;
    const specialite = v.slugOuNull(q.get("specialite"));
    const ville = v.slugOuNull(q.get("ville"));
    if (specialite.erreur || ville.erreur) return json(400, { erreur: "Filtre invalide." });
    let limite = parseInt(q.get("limit"), 10);
    if (!(limite >= 1)) limite = 100;
    limite = Math.min(limite, 100);

    const { results } = await ctx.env.DB.prepare(
        `SELECT id, nom, specialite, ville, lieu, teleconsultation
         FROM doctors
         WHERE actif = 1 AND (?1 IS NULL OR specialite = ?1) AND (?2 IS NULL OR ville = ?2)
         ORDER BY nom
         LIMIT ?3`
    ).bind(specialite.valeur, ville.valeur, limite).all();

    return json(200, { medecins: results.map(function (m) { return Object.assign({}, m, { teleconsultation: m.teleconsultation === 1 }); }) });
}

async function pharmacies(ctx) {
    await exigerCompteActif(ctx);
    const ville = v.slugOuNull(ctx.url.searchParams.get("ville"));
    if (ville.erreur) return json(400, { erreur: "Filtre invalide." });
    const q = (ctx.url.searchParams.get("q") || "").slice(0, 60);

    const { results } = await ctx.env.DB.prepare(
        `SELECT id, nom, ville, adresse, telephone, garde FROM pharmacies
         WHERE actif = 1 AND (?1 IS NULL OR ville = ?1) ORDER BY nom`
    ).bind(ville.valeur).all();

    const trouvees = results
        .filter(function (p) { return !q.trim() || contientTousLesMots(p.nom, q); })
        .slice(0, 100)
        .map(function (p) { return Object.assign({}, p, { garde: p.garde === 1 }); });
    return json(200, { pharmacies: trouvees });
}

async function medicaments(ctx) {
    await exigerCompteActif(ctx);
    const ville = v.slugOuNull(ctx.url.searchParams.get("ville"));
    if (ville.erreur) return json(400, { erreur: "Filtre invalide." });
    const q = (ctx.url.searchParams.get("q") || "").slice(0, 60);
    if (normaliser(q).length < 2) return json(400, { erreur: "Saisissez au moins 2 caractères." });

    const db = ctx.env.DB;
    const tous = (await db.prepare("SELECT id, nom, categorie, description FROM medicaments ORDER BY nom").all()).results;
    const trouves = tous.filter(function (m) { return contientTousLesMots(m.nom + " " + m.categorie, q); }).slice(0, 50);
    if (trouves.length === 0) return json(200, { medicaments: [] });

    /* Le prix n'est renvoyé que s'il est confirmé. Une seule "vague" de requêtes pour tous les médicaments. */
    const requetes = trouves.map(function (m) {
        return db.prepare(
            `SELECT s.statut, s.prix_confirme, CASE WHEN s.prix_confirme = 1 THEN s.prix END AS prix,
                    p.id, p.nom, p.ville, p.adresse, p.telephone
             FROM stock s JOIN pharmacies p ON p.id = s.pharmacie_id
             WHERE s.medicament_id = ?1 AND p.actif = 1 AND (?2 IS NULL OR p.ville = ?2)
             ORDER BY p.nom`
        ).bind(m.id, ville.valeur);
    });
    const lots = await db.batch(requetes);

    return json(200, {
        medicaments: trouves.map(function (m, i) {
            const stock = lots[i].results.map(function (s) {
                return {
                    pharmacieId: s.id, statut: s.statut, prix: s.prix, prixConfirme: s.prix_confirme === 1,
                    pharmacie: { id: s.id, nom: s.nom, ville: s.ville, adresse: s.adresse, telephone: s.telephone }
                };
            });
            return Object.assign({}, m, { stock });
        })
    });
}

/* ---------- Rendez-vous ---------- */

async function listerRendezVous(ctx) {
    const u = await exigerCompteActif(ctx);
    const { results } = await ctx.env.DB.prepare(
        `SELECT r.id, r.date_rdv AS dateRdv, r.statut, r.motif,
                d.id AS did, d.nom AS dnom, d.specialite, d.ville, d.lieu
         FROM rendez_vous r JOIN doctors d ON d.id = r.doctor_id
         WHERE r.user_id = ? ORDER BY r.date_rdv DESC LIMIT 200`
    ).bind(u.uid).all();

    return json(200, {
        rendezVous: results.map(function (r) {
            return { id: r.id, dateRdv: r.dateRdv, statut: r.statut, motif: r.motif,
                     medecin: { id: r.did, nom: r.dnom, specialite: r.specialite, ville: r.ville, lieu: r.lieu } };
        })
    });
}

async function creerRendezVous(ctx) {
    const u = await exigerCompteActif(ctx);
    const verif = v.validerRendezVous(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    const db = ctx.env.DB;

    if (!(await db.prepare("SELECT 1 AS ok FROM users WHERE id = ?").bind(u.uid).first())) {
        return json(403, { erreur: "Profil incomplet : reconnectez-vous ou recréez votre profil." });
    }
    if (!(await db.prepare("SELECT 1 AS ok FROM doctors WHERE id = ? AND actif = 1").bind(d.doctorId).first())) {
        return json(404, { erreur: "Médecin introuvable." });
    }
    /* Limite anti-abus : pas plus de MAX_DEMANDES_PAR_JOUR demandes par patient et par 24 h */
    const recent = await db.prepare(
        "SELECT count(*) AS n FROM rendez_vous WHERE user_id = ? AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')"
    ).bind(u.uid).first();
    if (recent.n >= MAX_DEMANDES_PAR_JOUR) return json(429, { erreur: "Trop de demandes aujourd'hui. Réessayez demain." });

    try {
        const ligne = await db.prepare(
            `INSERT INTO rendez_vous (user_id, doctor_id, date_rdv, motif) VALUES (?, ?, ?, ?)
             RETURNING id, date_rdv AS dateRdv, statut`
        ).bind(u.uid, d.doctorId, d.dateRdv, d.motif).first();
        return json(201, { rendezVous: ligne });
    } catch (erreur) {
        if (estViolationUnicite(erreur)) return json(409, { erreur: "Vous avez déjà demandé ce créneau avec ce médecin." });
        throw erreur;
    }
}

async function annulerRendezVous(ctx) {
    const u = await exigerCompteActif(ctx);
    const id = ctx.params[0];
    if (!v.UUID.test(id)) return json(404, { erreur: "Rendez-vous introuvable." });
    const ligne = await ctx.env.DB.prepare(
        `UPDATE rendez_vous SET statut = 'annule'
         WHERE id = ? AND user_id = ? AND statut IN ('demande', 'confirme') RETURNING id`
    ).bind(id, u.uid).first();
    if (!ligne) return json(404, { erreur: "Rendez-vous introuvable ou déjà annulé." });
    return json(200, { ok: true });
}

/* ---------- Administration ---------- */

async function adminMoi(ctx) {
    await exigerAdmin(ctx);
    return json(200, { admin: true });
}

async function adminCatalogue(ctx) {
    await exigerAdmin(ctx);
    const db = ctx.env.DB;
    const [p, m] = await db.batch([
        db.prepare("SELECT id, nom FROM pharmacies ORDER BY nom"),
        db.prepare("SELECT id, nom FROM medicaments ORDER BY nom")
    ]);
    return json(200, { pharmacies: p.results, medicaments: m.results });
}

async function adminAjouterMedecin(ctx) {
    await exigerAdmin(ctx);
    const verif = v.validerMedecin(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    try {
        const ligne = await ctx.env.DB.prepare(
            "INSERT INTO doctors (nom, specialite, ville, lieu, teleconsultation) VALUES (?, ?, ?, ?, ?) RETURNING id"
        ).bind(d.nom, d.specialite, d.ville, d.lieu, d.teleconsultation).first();
        return json(201, { id: ligne.id });
    } catch (e) {
        if (estViolationUnicite(e)) return json(409, { erreur: "Ce médecin existe déjà dans cette ville." });
        throw e;
    }
}

async function adminAjouterPharmacie(ctx) {
    await exigerAdmin(ctx);
    const verif = v.validerPharmacie(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    try {
        const ligne = await ctx.env.DB.prepare(
            "INSERT INTO pharmacies (nom, ville, adresse, telephone, garde) VALUES (?, ?, ?, ?, ?) RETURNING id"
        ).bind(d.nom, d.ville, d.adresse, d.telephone, d.garde).first();
        return json(201, { id: ligne.id });
    } catch (e) {
        if (estViolationUnicite(e)) return json(409, { erreur: "Cette pharmacie existe déjà dans cette ville." });
        throw e;
    }
}

async function adminAjouterMedicament(ctx) {
    await exigerAdmin(ctx);
    const verif = v.validerMedicament(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    try {
        const ligne = await ctx.env.DB.prepare(
            "INSERT INTO medicaments (nom, categorie, description) VALUES (?, ?, ?) RETURNING id"
        ).bind(d.nom, d.categorie, d.description).first();
        return json(201, { id: ligne.id });
    } catch (e) {
        if (estViolationUnicite(e)) return json(409, { erreur: "Ce médicament existe déjà." });
        throw e;
    }
}

async function adminStock(ctx) {
    await exigerAdmin(ctx);
    const verif = v.validerStock(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    try {
        await ctx.env.DB.prepare(
            `INSERT INTO stock (pharmacie_id, medicament_id, statut, prix, prix_confirme) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (pharmacie_id, medicament_id) DO UPDATE SET
                 statut = excluded.statut, prix = excluded.prix, prix_confirme = excluded.prix_confirme,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        ).bind(d.pharmacieId, d.medicamentId, d.statut, d.prix, d.prixConfirme).run();
        return json(200, { ok: true });
    } catch (e) {
        if (/FOREIGN KEY/i.test(String(e.message))) return json(400, { erreur: "Pharmacie ou médicament introuvable." });
        throw e;
    }
}

async function adminRendezVous(ctx) {
    await exigerAdmin(ctx);
    const { results } = await ctx.env.DB.prepare(
        `SELECT r.id, r.date_rdv AS dateRdv, r.statut, r.motif,
                d.nom AS medecin, d.ville,
                u.prenom, u.nom AS patientNom, u.telephone
         FROM rendez_vous r
         JOIN doctors d ON d.id = r.doctor_id
         JOIN users u ON u.id = r.user_id
         ORDER BY r.date_rdv DESC LIMIT 200`
    ).all();
    return json(200, { rendezVous: results });
}

async function adminStatutRendezVous(ctx) {
    await exigerAdmin(ctx);
    const id = ctx.params[0];
    if (!v.UUID.test(id)) return json(404, { erreur: "Rendez-vous introuvable." });
    const verif = v.validerStatutRendezVous(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const ligne = await ctx.env.DB.prepare("UPDATE rendez_vous SET statut = ? WHERE id = ? RETURNING id").bind(verif.valeur, id).first();
    if (!ligne) return json(404, { erreur: "Rendez-vous introuvable." });
    return json(200, { ok: true });
}

async function adminDemo(ctx) {
    await exigerAdmin(ctx);
    await lireJson(ctx.request);
    const db = ctx.env.DB;

    await db.batch([].concat(
        demo.MEDECINS.map(function (m) {
            return db.prepare("INSERT OR IGNORE INTO doctors (nom, specialite, ville, lieu, teleconsultation) VALUES (?, ?, ?, ?, ?)").bind(m[0], m[1], m[2], m[3], m[4]);
        }),
        demo.PHARMACIES.map(function (p) {
            return db.prepare("INSERT OR IGNORE INTO pharmacies (nom, ville, adresse, garde) VALUES (?, ?, ?, ?)").bind(p[0], p[1], p[2], p[3]);
        }),
        demo.MEDICAMENTS.map(function (m) {
            return db.prepare("INSERT OR IGNORE INTO medicaments (nom, categorie, description) VALUES (?, ?, ?)").bind(m[0], m[1], m[2]);
        })
    ));

    const liens = [];
    demo.MEDICAMENTS.forEach(function (m) {
        m[3].forEach(function (quartier) {
            liens.push(db.prepare(
                `INSERT OR IGNORE INTO stock (pharmacie_id, medicament_id)
                 SELECT p.id, m.id FROM pharmacies p, medicaments m WHERE p.nom = ? AND m.nom = ?`
            ).bind("Pharmacie Démo – " + quartier, m[0]));
        });
    });
    await db.batch(liens);
    return json(200, { ok: true });
}

/* ---------- Paiement d'activation (500 F, validation manuelle par un admin) ---------- */

async function paiementInfos(ctx) {
    const r = await lireReglages(ctx.env.DB);
    return json(200, { montant: r.montant, numeroAirtel: r.numeroAirtel, numeroMoov: r.numeroMoov, beneficiaire: r.beneficiaire, modeDemo: r.modeDemo });
}

async function paiementStatut(ctx) {
    const u = await exigerUtilisateur(ctx);
    const etat = await etatCompte(ctx.env.DB, u.uid);
    const dernier = await ctx.env.DB.prepare(
        "SELECT operateur, reference, statut, note, created_at AS creeLe FROM paiements WHERE user_id = ? ORDER BY created_at DESC LIMIT 1"
    ).bind(u.uid).first();
    return json(200, Object.assign({}, etat, { dernierPaiement: dernier || null }));
}

async function declarerPaiement(ctx) {
    const u = await exigerUtilisateur(ctx);
    const verif = v.validerDeclarationPaiement(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    const db = ctx.env.DB;

    if (!(await db.prepare("SELECT 1 AS ok FROM users WHERE id = ?").bind(u.uid).first())) {
        return json(403, { erreur: "Profil incomplet : reconnectez-vous ou recréez votre profil." });
    }
    const etat = await etatCompte(db, u.uid);
    if (etat.compteActif) return json(409, { erreur: "Votre compte est déjà activé." });
    if (etat.paiementEnAttente) return json(409, { erreur: "Un paiement est déjà en cours de vérification." });
    const recent = await db.prepare(
        "SELECT count(*) AS n FROM paiements WHERE user_id = ? AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')"
    ).bind(u.uid).first();
    if (recent.n >= 5) return json(429, { erreur: "Trop de déclarations aujourd'hui. Réessayez demain." });

    try {
        const ligne = await db.prepare(
            "INSERT INTO paiements (user_id, operateur, reference, numero_payeur) VALUES (?, ?, ?, ?) RETURNING id, statut"
        ).bind(u.uid, d.operateur, d.reference, d.numero).first();
        return json(201, { paiement: ligne });
    } catch (e) {
        if (estViolationUnicite(e)) return json(409, { erreur: "Cette référence de transaction a déjà été utilisée." });
        throw e;
    }
}

async function adminPaiements(ctx) {
    await exigerAdmin(ctx);
    const { results } = await ctx.env.DB.prepare(
        `SELECT p.id, p.operateur, p.reference, p.numero_payeur AS numeroPayeur, p.montant, p.statut, p.note,
                p.created_at AS creeLe, u.prenom, u.nom AS patientNom, u.telephone, u.email
         FROM paiements p JOIN users u ON u.id = p.user_id
         ORDER BY CASE p.statut WHEN 'en_attente' THEN 0 ELSE 1 END, p.created_at DESC LIMIT 200`
    ).all();
    return json(200, { paiements: results });
}

async function adminDecisionPaiement(ctx) {
    const admin = await exigerAdmin(ctx);
    const id = ctx.params[0];
    if (!v.UUID.test(id)) return json(404, { erreur: "Paiement introuvable." });
    const { montant: requis } = await lireReglages(ctx.env.DB);
    const verif = v.validerDecisionPaiement(await lireJson(ctx.request), requis);
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    const ligne = await ctx.env.DB.prepare(
        `UPDATE paiements SET statut = ?, montant = ?, note = ?, valide_par = ?, decide_le = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND statut = 'en_attente' RETURNING id`
    ).bind(d.statut, d.montant, d.note || null, admin.uid, id).first();
    if (!ligne) return json(404, { erreur: "Paiement introuvable ou déjà traité." });
    return json(200, { ok: true });
}

async function adminReglages(ctx) {
    await exigerAdmin(ctx);
    return json(200, await lireReglages(ctx.env.DB));
}

async function adminMajReglages(ctx) {
    await exigerAdmin(ctx);
    const verif = v.validerReglages(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const db = ctx.env.DB;
    await db.batch(Object.keys(verif.valeur).map(function (cle) {
        return db.prepare("INSERT INTO reglages (cle, valeur) VALUES (?, ?) ON CONFLICT (cle) DO UPDATE SET valeur = excluded.valeur").bind(cle, verif.valeur[cle]);
    }));
    return json(200, await lireReglages(db));
}

/* Activation sans passer par Mobile Money : paiement en espèces (reçu) ou compte offert */
async function adminActiverCompte(ctx) {
    const admin = await exigerAdmin(ctx);
    const db = ctx.env.DB;
    const { montant: requis } = await lireReglages(db);
    const verif = v.validerActivationManuelle(await lireJson(ctx.request), requis);
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;

    const patient = await db.prepare("SELECT id FROM users WHERE lower(email) = ?").bind(d.email).first();
    if (!patient) return json(404, { erreur: "Aucun compte avec cet e-mail." });
    if ((await etatCompte(db, patient.id)).compteActif) return json(409, { erreur: "Ce compte est déjà activé." });

    const reference = d.reference || ("OFFERT-" + patient.id);
    try {
        await db.batch([
            db.prepare(`INSERT INTO paiements (user_id, operateur, reference, montant, statut, valide_par, decide_le)
                        VALUES (?, ?, ?, ?, 'valide', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
                .bind(patient.id, d.operateur, reference, d.montant, admin.uid),
            db.prepare(`UPDATE paiements SET statut = 'refuse', note = 'Compte activé autrement', decide_le = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                        WHERE user_id = ? AND statut = 'en_attente'`).bind(patient.id)
        ]);
    } catch (e) {
        if (estViolationUnicite(e)) return json(409, { erreur: "Ce numéro de reçu a déjà été utilisé." });
        throw e;
    }
    return json(200, { ok: true });
}

/* Mot de passe oublié sans e-mail : l'admin génère un mot de passe temporaire et le transmet au patient */
async function adminReinitialiserMotDePasse(ctx) {
    await exigerAdmin(ctx);
    const db = ctx.env.DB;
    const verif = v.validerReinitialisation(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const patient = await db.prepare("SELECT id FROM users WHERE lower(email) = ?").bind(verif.valeur.email).first();
    if (!patient) return json(404, { erreur: "Aucun compte avec cet e-mail." });

    const temporaire = sec.motDePasseTemporaire();
    const { iterations } = await lireReglages(db);
    const empreinte = await sec.hasherMotDePasse(temporaire, iterations);
    await db.batch([
        db.prepare("UPDATE identifiants SET mot_de_passe = ?, maj_le = ? WHERE user_id = ?").bind(empreinte, maintenantIso(), patient.id),
        db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(patient.id),
        db.prepare("DELETE FROM tentatives WHERE cle = ?").bind("login:e:" + await sec.sha256Hex(verif.valeur.email))
    ]);
    return json(200, { motDePasseTemporaire: temporaire });
}

/* ---------- Comptes professionnels : pharmacies et médecins/spécialistes ---------- */

async function inscriptionPro(ctx) {
    const db = ctx.env.DB;
    const verif = v.validerInscriptionPro(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur, champs: [verif.champ] });
    const d = verif.valeur;

    const cleIp = "reg:ip:" + adresseIp(ctx.request);
    if (await estBloque(db, cleIp, 10, 3600 * 1000)) return json(429, { erreur: "Trop d'inscriptions depuis cette connexion. Réessayez plus tard." });
    await noterTentative(db, cleIp, 3600 * 1000);

    const { iterations } = await lireReglages(db);
    const empreinte = await sec.hasherMotDePasse(d.password, iterations);
    const id = crypto.randomUUID();

    let lots;
    try {
        lots = await db.batch([
            db.prepare(
                `INSERT INTO users (id, nom, prenom, email, telephone, date_naissance, sexe)
                 VALUES (?, ?, ?, ?, ?, '1900-01-01', 'non_precise') RETURNING ${COLONNES_UTILISATEUR}`
            ).bind(id, d.nom, d.prenom, d.email, d.telephone),
            db.prepare("INSERT INTO identifiants (user_id, mot_de_passe) VALUES (?, ?)").bind(id, empreinte),
            db.prepare(
                `INSERT INTO professionnels (user_id, type, structure, ville, adresse, specialite, numero_pro)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).bind(id, d.type, d.structure, d.ville, d.adresse, d.specialite, d.numeroPro)
        ]);
    } catch (erreur) {
        if (estViolationUnicite(erreur)) return json(409, { erreur: "Un compte existe déjà avec cette adresse e-mail.", champs: ["email"] });
        throw erreur;
    }

    const jeton = await ouvrirSession(db, id);
    return json(201, { utilisateur: presenter(lots[0].results[0], await etatCompte(db, id)) },
        { "Set-Cookie": cookieSession(jeton, ctx.request, DUREE_SESSION_JOURS * 24 * 3600) });
}

/* Le professionnel connecté. type / valide : restrictions demandées par la fonction appelée. */
async function proActuel(ctx, options) {
    const o = options || {};
    const u = await exigerUtilisateur(ctx);
    const p = await ctx.env.DB.prepare("SELECT * FROM professionnels WHERE user_id = ?").bind(u.uid).first();
    if (!p) throw new ErreurHttp(403, "Réservé aux comptes professionnels.");
    if (o.type && p.type !== o.type) throw new ErreurHttp(403, "Cette fonction ne correspond pas à votre type de compte.");
    if (o.valide && p.statut !== "valide") {
        throw new ErreurHttp(403, p.statut === "refuse" ? "Votre demande n'a pas été acceptée." : "Votre compte est en attente de validation par l'administrateur.", "pro_non_valide");
    }
    return { u, p };
}

async function proMoi(ctx) {
    const { p } = await proActuel(ctx);
    const pro = { type: p.type, statut: p.statut, note: p.note, structure: p.structure, ville: p.ville, adresse: p.adresse, specialite: p.specialite, numeroPro: p.numero_pro };
    let fiche = null;
    if (p.statut === "valide" && p.fiche_id) {
        fiche = p.type === "pharmacie"
            ? await ctx.env.DB.prepare("SELECT id, nom, ville, adresse, telephone, garde FROM pharmacies WHERE id = ?").bind(p.fiche_id).first()
            : await ctx.env.DB.prepare("SELECT id, nom, specialite, ville, lieu, teleconsultation FROM doctors WHERE id = ?").bind(p.fiche_id).first();
        if (fiche && p.type === "pharmacie") fiche.garde = fiche.garde === 1;
        if (fiche && p.type === "specialiste") fiche.teleconsultation = fiche.teleconsultation === 1;
    }
    return json(200, { pro, fiche: fiche || null });
}

async function proMajPharmacie(ctx) {
    const { p } = await proActuel(ctx, { type: "pharmacie", valide: true });
    const verif = v.validerMajPharmacieProfil(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    await ctx.env.DB.prepare("UPDATE pharmacies SET adresse = ?, telephone = ?, garde = ? WHERE id = ?").bind(d.adresse, d.telephone, d.garde, p.fiche_id).run();
    return json(200, { ok: true });
}

async function proStock(ctx) {
    const { p } = await proActuel(ctx, { type: "pharmacie", valide: true });
    const { results } = await ctx.env.DB.prepare(
        `SELECT m.id, m.nom, m.categorie, s.statut, s.prix_confirme, CASE WHEN s.prix_confirme = 1 THEN s.prix END AS prix
         FROM medicaments m LEFT JOIN stock s ON s.medicament_id = m.id AND s.pharmacie_id = ?
         ORDER BY m.nom`
    ).bind(p.fiche_id).all();
    return json(200, { medicaments: results.map(function (m) {
        return { id: m.id, nom: m.nom, categorie: m.categorie, statut: m.statut || null, prix: m.prix, prixConfirme: m.prix_confirme === 1 };
    }) });
}

async function proMajStock(ctx) {
    const { p } = await proActuel(ctx, { type: "pharmacie", valide: true });
    const verif = v.validerStockPro(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const d = verif.valeur;
    try {
        /* la pharmacie vient de la SESSION, jamais de la requête : impossible de toucher le stock d'une autre */
        await ctx.env.DB.prepare(
            `INSERT INTO stock (pharmacie_id, medicament_id, statut, prix, prix_confirme) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (pharmacie_id, medicament_id) DO UPDATE SET
                 statut = excluded.statut, prix = excluded.prix, prix_confirme = excluded.prix_confirme,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        ).bind(p.fiche_id, d.medicamentId, d.statut, d.prix, d.prixConfirme).run();
        return json(200, { ok: true });
    } catch (e) {
        if (/FOREIGN KEY/i.test(String(e.message))) return json(400, { erreur: "Médicament introuvable." });
        throw e;
    }
}

async function proMajMedecin(ctx) {
    const { p } = await proActuel(ctx, { type: "specialiste", valide: true });
    const verif = v.validerMajMedecinProfil(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    await ctx.env.DB.prepare("UPDATE doctors SET lieu = ?, teleconsultation = ? WHERE id = ?").bind(verif.valeur.lieu, verif.valeur.teleconsultation, p.fiche_id).run();
    return json(200, { ok: true });
}

async function proRendezVous(ctx) {
    const { p } = await proActuel(ctx, { type: "specialiste", valide: true });
    const { results } = await ctx.env.DB.prepare(
        `SELECT r.id, r.date_rdv AS dateRdv, r.statut, r.motif, u.prenom, u.nom AS patientNom, u.telephone
         FROM rendez_vous r JOIN users u ON u.id = r.user_id
         WHERE r.doctor_id = ? ORDER BY r.date_rdv DESC LIMIT 200`
    ).bind(p.fiche_id).all();
    return json(200, { rendezVous: results });
}

async function proStatutRendezVous(ctx) {
    const { p } = await proActuel(ctx, { type: "specialiste", valide: true });
    const id = ctx.params[0];
    if (!v.UUID.test(id)) return json(404, { erreur: "Rendez-vous introuvable." });
    const verif = v.validerStatutRendezVous(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    /* seulement les demandes adressées à CE médecin */
    const ligne = await ctx.env.DB.prepare("UPDATE rendez_vous SET statut = ? WHERE id = ? AND doctor_id = ? RETURNING id").bind(verif.valeur, id, p.fiche_id).first();
    if (!ligne) return json(404, { erreur: "Rendez-vous introuvable." });
    return json(200, { ok: true });
}

/* ---------- Administration : tableau de bord et validation des professionnels ---------- */

async function adminResume(ctx) {
    await exigerAdmin(ctx);
    const l = await ctx.env.DB.prepare(
        `SELECT (SELECT count(*) FROM paiements WHERE statut = 'en_attente') AS paiements,
                (SELECT count(*) FROM professionnels WHERE statut = 'en_attente') AS professionnels,
                (SELECT count(*) FROM rendez_vous WHERE statut = 'demande') AS rendezVous,
                (SELECT count(*) FROM users WHERE id NOT IN (SELECT user_id FROM professionnels) AND id NOT IN (SELECT user_id FROM admins)) AS patients,
                (SELECT count(*) FROM professionnels WHERE statut = 'valide') AS professionnelsValides`
    ).first();
    return json(200, l);
}

async function adminProfessionnels(ctx) {
    await exigerAdmin(ctx);
    const { results } = await ctx.env.DB.prepare(
        `SELECT p.user_id AS userId, p.type, p.statut, p.note, p.structure, p.ville, p.adresse, p.specialite, p.numero_pro AS numeroPro,
                p.created_at AS creeLe, u.prenom, u.nom, u.email, u.telephone
         FROM professionnels p JOIN users u ON u.id = p.user_id
         ORDER BY CASE p.statut WHEN 'en_attente' THEN 0 ELSE 1 END, p.created_at DESC LIMIT 200`
    ).all();
    return json(200, { professionnels: results });
}

async function adminDecisionPro(ctx) {
    const admin = await exigerAdmin(ctx);
    const userId = ctx.params[0];
    if (!v.UUID.test(userId)) return json(404, { erreur: "Compte introuvable." });
    const verif = v.validerDecisionPro(await lireJson(ctx.request));
    if (verif.erreur) return json(400, { erreur: verif.erreur });
    const { decision, note } = verif.valeur;
    const db = ctx.env.DB;

    const p = await db.prepare(
        `SELECT p.*, u.nom AS resp_nom, u.prenom AS resp_prenom, u.telephone AS resp_tel
         FROM professionnels p JOIN users u ON u.id = p.user_id WHERE p.user_id = ?`
    ).bind(userId).first();
    if (!p) return json(404, { erreur: "Compte professionnel introuvable." });

    const maintenant = maintenantIso();
    const tableFiche = p.type === "pharmacie" ? "pharmacies" : "doctors";

    if (decision === "refuser") {
        if (p.statut !== "en_attente") return json(409, { erreur: "Cette demande a déjà été traitée." });
        await db.prepare("UPDATE professionnels SET statut = 'refuse', note = ?, valide_par = ?, decide_le = ? WHERE user_id = ?").bind(note || null, admin.uid, maintenant, userId).run();
        return json(200, { ok: true });
    }

    if (decision === "suspendre") {
        if (p.statut !== "valide") return json(409, { erreur: "Seul un compte validé peut être suspendu." });
        const lots = [db.prepare("UPDATE professionnels SET statut = 'refuse', note = ?, valide_par = ?, decide_le = ? WHERE user_id = ?").bind(note || "Compte suspendu", admin.uid, maintenant, userId)];
        if (p.fiche_id) lots.push(db.prepare(`UPDATE ${tableFiche} SET actif = 0 WHERE id = ?`).bind(p.fiche_id));
        await db.batch(lots);
        return json(200, { ok: true });
    }

    /* valider */
    if (p.statut === "valide") return json(409, { erreur: "Ce compte est déjà validé." });

    /* Déjà relié à une fiche (compte suspendu puis réactivé) */
    if (p.fiche_id) {
        await db.batch([
            db.prepare(`UPDATE ${tableFiche} SET actif = 1 WHERE id = ?`).bind(p.fiche_id),
            db.prepare("UPDATE professionnels SET statut = 'valide', note = NULL, valide_par = ?, decide_le = ? WHERE user_id = ?").bind(admin.uid, maintenant, userId)
        ]);
        return json(200, { ok: true });
    }

    const nomFiche = p.type === "pharmacie" ? p.structure : ("Dr " + p.resp_prenom + " " + p.resp_nom).slice(0, 100);
    const existante = await db.prepare(`SELECT id FROM ${tableFiche} WHERE nom = ? AND ville = ?`).bind(nomFiche, p.ville).first();

    let ficheId;
    const lots = [];
    if (existante) {
        /* Une fiche créée par l'administrateur existe déjà : on la relie, sauf si un autre compte la possède */
        const prise = await db.prepare("SELECT 1 AS ok FROM professionnels WHERE fiche_id = ?").bind(existante.id).first();
        if (prise) return json(409, { erreur: "Une fiche « " + nomFiche + " » existe déjà et appartient à un autre compte." });
        ficheId = existante.id;
        lots.push(db.prepare(`UPDATE ${tableFiche} SET actif = 1 WHERE id = ?`).bind(ficheId));
    } else {
        ficheId = crypto.randomUUID();
        if (p.type === "pharmacie") {
            lots.push(db.prepare("INSERT INTO pharmacies (id, nom, ville, adresse, telephone, garde) VALUES (?, ?, ?, ?, ?, 0)").bind(ficheId, nomFiche, p.ville, p.adresse, p.resp_tel));
        } else {
            const lieu = (p.structure + (p.adresse ? " – " + p.adresse : "")).slice(0, 150);
            lots.push(db.prepare("INSERT INTO doctors (id, nom, specialite, ville, lieu, teleconsultation) VALUES (?, ?, ?, ?, ?, 0)").bind(ficheId, nomFiche, p.specialite, p.ville, lieu));
        }
    }
    lots.push(db.prepare("UPDATE professionnels SET statut = 'valide', note = NULL, fiche_id = ?, valide_par = ?, decide_le = ? WHERE user_id = ?").bind(ficheId, admin.uid, maintenant, userId));
    await db.batch(lots);
    return json(200, { ok: true });
}

/* ---------- Aiguillage ---------- */

const ROUTES = [
    ["GET",  /^\/api\/health$/, async function (ctx) { await ctx.env.DB.prepare("SELECT 1").first(); return json(200, { ok: true }); }],
    ["GET",  /^\/api\/auth\/me$/, moi],
    ["POST", /^\/api\/auth\/register$/, inscription],
    ["POST", /^\/api\/auth\/register-pro$/, inscriptionPro],
    ["POST", /^\/api\/auth\/login$/, connexion],
    ["POST", /^\/api\/auth\/logout$/, deconnexion],
    ["POST", /^\/api\/auth\/password$/, changerMotDePasse],
    ["GET",  /^\/api\/doctors$/, medecins],
    ["GET",  /^\/api\/pharmacies$/, pharmacies],
    ["GET",  /^\/api\/medicines$/, medicaments],
    ["GET",  /^\/api\/appointments$/, listerRendezVous],
    ["POST", /^\/api\/appointments$/, creerRendezVous],
    ["POST", /^\/api\/appointments\/([^/]+)\/cancel$/, annulerRendezVous],
    ["GET",  /^\/api\/admin\/me$/, adminMoi],
    ["GET",  /^\/api\/admin\/catalog$/, adminCatalogue],
    ["POST", /^\/api\/admin\/doctors$/, adminAjouterMedecin],
    ["POST", /^\/api\/admin\/pharmacies$/, adminAjouterPharmacie],
    ["POST", /^\/api\/admin\/medicines$/, adminAjouterMedicament],
    ["POST", /^\/api\/admin\/stock$/, adminStock],
    ["GET",  /^\/api\/admin\/appointments$/, adminRendezVous],
    ["POST", /^\/api\/admin\/appointments\/([^/]+)\/status$/, adminStatutRendezVous],
    ["POST", /^\/api\/admin\/seed-demo$/, adminDemo],
    ["GET",  /^\/api\/payment\/info$/, paiementInfos],
    ["GET",  /^\/api\/payment\/status$/, paiementStatut],
    ["POST", /^\/api\/payment\/declare$/, declarerPaiement],
    ["GET",  /^\/api\/admin\/payments$/, adminPaiements],
    ["POST", /^\/api\/admin\/payments\/([^/]+)\/decision$/, adminDecisionPaiement],
    ["GET",  /^\/api\/admin\/settings$/, adminReglages],
    ["POST", /^\/api\/admin\/settings$/, adminMajReglages],
    ["POST", /^\/api\/admin\/accounts\/activate$/, adminActiverCompte],
    ["POST", /^\/api\/admin\/accounts\/reset-password$/, adminReinitialiserMotDePasse],
    ["GET",  /^\/api\/pro\/me$/, proMoi],
    ["POST", /^\/api\/pro\/pharmacy$/, proMajPharmacie],
    ["GET",  /^\/api\/pro\/stock$/, proStock],
    ["POST", /^\/api\/pro\/stock$/, proMajStock],
    ["POST", /^\/api\/pro\/doctor$/, proMajMedecin],
    ["GET",  /^\/api\/pro\/appointments$/, proRendezVous],
    ["POST", /^\/api\/pro\/appointments\/([^/]+)\/status$/, proStatutRendezVous],
    ["GET",  /^\/api\/admin\/summary$/, adminResume],
    ["GET",  /^\/api\/admin\/professionals$/, adminProfessionnels],
    ["POST", /^\/api\/admin\/professionals\/([^/]+)\/decision$/, adminDecisionPro]
];

async function api(request, env, url) {
    for (const [methode, motif, gestionnaire] of ROUTES) {
        if (methode !== request.method) continue;
        const m = motif.exec(url.pathname);
        if (m) return gestionnaire({ request, env, url, params: m.slice(1) });
    }
    return json(404, { erreur: "Route introuvable." });
}

function site(request, url) {
    if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    let chemin;
    try { chemin = decodeURIComponent(url.pathname); } catch (e) { return new Response("Requête invalide", { status: 400 }); }
    if (chemin === "/") chemin = "/index.html";

    const fichier = Object.prototype.hasOwnProperty.call(ASSETS, chemin) ? ASSETS[chemin] : null;
    if (!fichier) return new Response("Page introuvable", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });

    const entetes = { "Content-Type": fichier.type, "Cache-Control": "no-cache", "ETag": '"' + fichier.etag + '"' };
    if (request.headers.get("if-none-match") === entetes.ETag) return new Response(null, { status: 304, headers: entetes });
    return new Response(request.method === "HEAD" ? null : fichier.body, { status: 200, headers: entetes });
}

export default {
    async fetch(request, env) {
        try {
            const url = new URL(request.url);
            /* Cookie de session => protection CSRF : une requête d'écriture venue d'un autre site est refusée */
            if (url.pathname.startsWith("/api/") && request.method !== "GET" && request.method !== "HEAD") {
                const origine = request.headers.get("origin");
                if (origine && origine !== url.origin) return avecSecurite(json(403, { erreur: "Origine non autorisée." }));
            }
            const reponse = url.pathname.startsWith("/api/") ? await api(request, env, url) : site(request, url);
            return avecSecurite(reponse);
        } catch (erreur) {
            if (erreur instanceof ErreurHttp) return avecSecurite(json(erreur.statut, erreur.code ? { erreur: erreur.message, code: erreur.code } : { erreur: erreur.message }));
            console.error("[erreur]", erreur && erreur.message);
            return avecSecurite(json(500, { erreur: "Erreur du serveur. Réessayez plus tard." }));
        }
    }
};
