-- =========================================
-- HEALTH PLATFORM — schéma Cloudflare D1 (SQLite)
-- Rejouable sans danger (IF NOT EXISTS).
-- Les comptes et mots de passe sont gérés par Firebase Authentication :
-- ici, "users.id" est l'identifiant (UID) du compte Firebase.
-- =========================================

CREATE TABLE IF NOT EXISTS villes (
    slug TEXT PRIMARY KEY,
    nom  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS specialites (
    slug TEXT PRIMARY KEY,
    nom  TEXT NOT NULL
);

INSERT OR IGNORE INTO villes (slug, nom) VALUES
    ('libreville', 'Libreville'), ('owendo', 'Owendo'), ('akanda', 'Akanda'),
    ('port-gentil', 'Port-Gentil'), ('franceville', 'Franceville'), ('oyem', 'Oyem');

INSERT OR IGNORE INTO specialites (slug, nom) VALUES
    ('generaliste', 'Médecine générale'), ('pediatre', 'Pédiatrie'), ('cardiologue', 'Cardiologie'),
    ('dentiste', 'Dentisterie'), ('dermatologue', 'Dermatologie'), ('gynecologue', 'Gynécologie');

CREATE TABLE IF NOT EXISTS users (
    id             TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    nom            TEXT NOT NULL CHECK (length(nom) BETWEEN 1 AND 100),
    prenom         TEXT NOT NULL CHECK (length(prenom) BETWEEN 1 AND 100),
    email          TEXT NOT NULL CHECK (length(email) <= 254),
    telephone      TEXT NOT NULL CHECK (length(telephone) BETWEEN 8 AND 20),
    date_naissance TEXT NOT NULL CHECK (date_naissance GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    sexe           TEXT NOT NULL CHECK (sexe IN ('homme', 'femme', 'autre', 'non_precise')),
    consent_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users (lower(email));

-- Administrateurs : ajoutés à la main (jamais depuis le site)
CREATE TABLE IF NOT EXISTS admins (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS doctors (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
    nom              TEXT NOT NULL,
    specialite       TEXT NOT NULL REFERENCES specialites (slug),
    ville            TEXT NOT NULL REFERENCES villes (slug),
    lieu             TEXT,
    teleconsultation INTEGER NOT NULL DEFAULT 0 CHECK (teleconsultation IN (0, 1)),
    actif            INTEGER NOT NULL DEFAULT 1 CHECK (actif IN (0, 1)),
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (nom, ville)
);

CREATE INDEX IF NOT EXISTS doctors_ville_idx ON doctors (ville);
CREATE INDEX IF NOT EXISTS doctors_specialite_idx ON doctors (specialite);

CREATE TABLE IF NOT EXISTS pharmacies (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
    nom        TEXT NOT NULL,
    ville      TEXT NOT NULL REFERENCES villes (slug),
    adresse    TEXT,
    telephone  TEXT,
    garde      INTEGER NOT NULL DEFAULT 0 CHECK (garde IN (0, 1)),
    actif      INTEGER NOT NULL DEFAULT 1 CHECK (actif IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (nom, ville)
);

CREATE INDEX IF NOT EXISTS pharmacies_ville_idx ON pharmacies (ville);

CREATE TABLE IF NOT EXISTS medicaments (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
    nom         TEXT NOT NULL UNIQUE,
    categorie   TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT ''
);

-- Un prix n'est jamais publié tant qu'il n'est pas confirmé par la pharmacie.
CREATE TABLE IF NOT EXISTS stock (
    pharmacie_id  TEXT NOT NULL REFERENCES pharmacies (id) ON DELETE CASCADE,
    medicament_id TEXT NOT NULL REFERENCES medicaments (id) ON DELETE CASCADE,
    statut        TEXT NOT NULL DEFAULT 'a_confirmer' CHECK (statut IN ('disponible', 'indisponible', 'a_confirmer')),
    prix          INTEGER CHECK (prix IS NULL OR prix >= 0),
    prix_confirme INTEGER NOT NULL DEFAULT 0 CHECK (prix_confirme IN (0, 1)),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (pharmacie_id, medicament_id),
    CHECK (prix_confirme = 0 OR prix IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS rendez_vous (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    doctor_id  TEXT NOT NULL REFERENCES doctors (id),
    date_rdv   TEXT NOT NULL,
    motif      TEXT NOT NULL DEFAULT '' CHECK (length(motif) <= 300),
    statut     TEXT NOT NULL DEFAULT 'demande' CHECK (statut IN ('demande', 'confirme', 'annule', 'termine')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (user_id, doctor_id, date_rdv)
);

CREATE INDEX IF NOT EXISTS rendez_vous_user_idx ON rendez_vous (user_id, date_rdv);

-- =========================================
-- RÈGLE D'ACCÈS : compte activé après paiement unique (500 F par défaut)
-- Un compte est "actif" s'il a au moins un paiement au statut 'valide' (ou s'il est admin).
-- =========================================

CREATE TABLE IF NOT EXISTS reglages (
    cle    TEXT PRIMARY KEY,
    valeur TEXT NOT NULL
);

INSERT OR IGNORE INTO reglages (cle, valeur) VALUES
    ('montant', '500'), ('numero_airtel', ''), ('numero_moov', ''), ('beneficiaire', '');

CREATE TABLE IF NOT EXISTS paiements (
    id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))),
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    operateur     TEXT NOT NULL CHECK (operateur IN ('airtel', 'moov', 'especes', 'offert')),
    reference     TEXT NOT NULL CHECK (length(reference) BETWEEN 1 AND 140),
    numero_payeur TEXT CHECK (numero_payeur IS NULL OR length(numero_payeur) BETWEEN 8 AND 20),
    montant       INTEGER CHECK (montant IS NULL OR montant >= 0),
    statut        TEXT NOT NULL DEFAULT 'en_attente' CHECK (statut IN ('en_attente', 'valide', 'refuse')),
    note          TEXT CHECK (note IS NULL OR length(note) <= 200),
    valide_par    TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    decide_le     TEXT,
    UNIQUE (operateur, reference)
);

CREATE INDEX IF NOT EXISTS paiements_user_idx ON paiements (user_id, statut);

-- =========================================
-- COMPTES GÉRÉS PAR LE WORKER (sans Firebase)
-- users.id = UUID généré à l'inscription.
-- Le mot de passe n'est jamais stocké : seulement son empreinte PBKDF2 (avec sel).
-- Les sessions : seule l'empreinte SHA-256 du jeton est stockée.
-- =========================================

CREATE TABLE IF NOT EXISTS identifiants (
    user_id      TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    mot_de_passe TEXT NOT NULL,
    cree_le      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    maj_le       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS sessions (
    id_hash    TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expiration_idx ON sessions (expires_at);

-- Limitation des tentatives (connexion, inscription) : clé = type + empreinte, jamais d'e-mail en clair
CREATE TABLE IF NOT EXISTS tentatives (
    cle   TEXT PRIMARY KEY,
    n     INTEGER NOT NULL,
    debut TEXT NOT NULL
);

INSERT OR IGNORE INTO reglages (cle, valeur) VALUES ('pbkdf2_iterations', '100000');
