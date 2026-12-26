/* Adaptateur : le site (app.js) appelle api("GET", "/doctors"...).
   Ici, chaque appel devient une requête vers l'API du Worker (/api/...), sur le même site.
   La session est un cookie HttpOnly posé par le serveur : ce fichier ne manipule aucun jeton. */

/* Erreur AVEC statut = le serveur a répondu ; SANS statut = service injoignable (comme app.js l'attend) */
function erreur(statut, message, champs, code) {
    const e = new Error(message);
    e.status = statut;
    if (champs) e.champs = champs;
    if (code) e.code = code;   /* ex. "compte_inactif" : paiement requis */
    return e;
}

async function request(methode, chemin, corps) {
    const options = { method: methode, credentials: "same-origin", headers: {} };
    if (methode !== "GET") {
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(corps || {});
    }

    let reponse;
    try {
        reponse = await fetch("/api" + chemin, options);
    } catch (e) {
        throw new Error("Service indisponible.");
    }
    if ((reponse.headers.get("content-type") || "").indexOf("application/json") === -1) {
        throw new Error("Service indisponible.");
    }
    const donnees = await reponse.json();
    if (!reponse.ok) throw erreur(reponse.status, donnees.erreur || "Une erreur est survenue.", donnees.champs, donnees.code);
    return donnees;
}

window.HP_BACKEND = { request: request };
