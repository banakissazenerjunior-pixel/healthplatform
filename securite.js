/* Mots de passe, jetons de session et comparaisons sûres.
   Uniquement WebCrypto (intégré à Cloudflare Workers) : aucune bibliothèque. */

const ENC = new TextEncoder();

export function versBase64(octets) {
    let s = "";
    for (const o of octets) s += String.fromCharCode(o);
    return btoa(s);
}

export function depuisBase64(texte) {
    const binaire = atob(texte);
    const octets = new Uint8Array(binaire.length);
    for (let i = 0; i < binaire.length; i++) octets[i] = binaire.charCodeAt(i);
    return octets;
}

/* Comparaison en temps constant : ne révèle pas à partir de quel octet deux valeurs diffèrent */
export function egalConstant(a, b) {
    if (a.length !== b.length) return false;
    let difference = 0;
    for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
    return difference === 0;
}

export async function sha256Hex(texte) {
    const empreinte = new Uint8Array(await crypto.subtle.digest("SHA-256", ENC.encode(texte)));
    return Array.from(empreinte, function (o) { return o.toString(16).padStart(2, "0"); }).join("");
}

/* Jeton de session : 256 bits aléatoires. Seule son empreinte SHA-256 est gardée dans la base. */
export function jetonAleatoire() {
    return versBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/* ---------- Mots de passe : PBKDF2-SHA256 + sel aléatoire ---------- */

async function deriver(motDePasse, sel, iterations) {
    const cle = await crypto.subtle.importKey("raw", ENC.encode(motDePasse), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: sel, iterations: iterations }, cle, 256));
}

/* Format : pbkdf2$sha256$<itérations>$<sel>$<empreinte> : le nombre d'itérations est stocké avec
   l'empreinte, on peut donc le changer plus tard sans casser les anciens comptes. */
export async function hasherMotDePasse(motDePasse, iterations) {
    const sel = crypto.getRandomValues(new Uint8Array(16));
    const empreinte = await deriver(motDePasse, sel, iterations);
    return ["pbkdf2", "sha256", iterations, versBase64(sel), versBase64(empreinte)].join("$");
}

export async function verifierMotDePasse(motDePasse, stocke) {
    const m = String(stocke).split("$");
    if (m.length !== 5 || m[0] !== "pbkdf2" || m[1] !== "sha256") return false;
    const iterations = parseInt(m[2], 10);
    if (!(iterations >= 1000 && iterations <= 1000000)) return false;
    try {
        const calcule = await deriver(motDePasse, depuisBase64(m[3]), iterations);
        return egalConstant(calcule, depuisBase64(m[4]));
    } catch (e) {
        return false;
    }
}

/* Même travail qu'une vraie vérification quand l'e-mail n'existe pas :
   on ne révèle pas, par le temps de réponse, quels comptes existent. */
export async function verifierContreFactice(motDePasse, iterations) {
    await deriver(motDePasse, new Uint8Array(16), iterations);
    return false;
}

/* Mot de passe temporaire lisible (sans 0/O/1/l/I), avec au moins une lettre et un chiffre */
export function motDePasseTemporaire() {
    const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
    for (;;) {
        let t = "";
        while (t.length < 12) {
            const octet = crypto.getRandomValues(new Uint8Array(1))[0];
            if (octet < 248) t += alphabet[octet % alphabet.length];   /* 248 = 31 × 8 : pas de biais */
        }
        if (/[a-z]/.test(t) && /\d/.test(t)) return t;
    }
}
