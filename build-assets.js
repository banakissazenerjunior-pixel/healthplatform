/* Transforme le dossier public/ en un module JavaScript (src/assets.js) embarqué dans le Worker.
   Usage : node scripts/build-assets.js */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const racine = path.join(__dirname, "..", "public");
const TYPES = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8"
};

const assets = {};
fs.readdirSync(racine).sort().forEach(function (nom) {
    if (nom.startsWith(".")) return;
    const fichier = path.join(racine, nom);
    if (!fs.statSync(fichier).isFile()) return;
    const type = TYPES[path.extname(nom).toLowerCase()];
    if (!type) throw new Error("Type de fichier non géré : " + nom);
    const corps = fs.readFileSync(fichier, "utf8");
    assets["/" + nom] = { type, etag: crypto.createHash("sha256").update(corps).digest("hex").slice(0, 16), body: corps };
});

fs.writeFileSync(
    path.join(__dirname, "..", "src", "assets.js"),
    "/* FICHIER GÉNÉRÉ par scripts/build-assets.js — ne pas modifier à la main. */\nexport default " + JSON.stringify(assets) + ";\n"
);
console.log("OK :", Object.keys(assets).length, "fichiers embarqués");
