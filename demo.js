/* Données de démonstration FICTIVES (chargées depuis la page d'administration). */

export const MEDECINS = [
    ["Dr Exemple A.", "generaliste", "libreville", "Cabinet démo – Louis", 1],
    ["Dr Exemple B.", "pediatre", "libreville", "Cabinet démo – Glass", 1],
    ["Dr Exemple C.", "cardiologue", "owendo", "Cabinet démo – Owendo centre", 0],
    ["Dr Exemple D.", "dentiste", "port-gentil", "Cabinet démo – Port-Gentil", 0],
    ["Dr Exemple E.", "dermatologue", "libreville", "Cabinet démo – Akébé", 1],
    ["Dr Exemple F.", "gynecologue", "franceville", "Cabinet démo – Franceville", 0],
    ["Dr Exemple G.", "generaliste", "akanda", "Cabinet démo – Akanda", 1]
];

export const PHARMACIES = [
    ["Pharmacie Démo – Louis", "libreville", "Quartier Louis", 0],
    ["Pharmacie Démo – Glass", "libreville", "Quartier Glass", 1],
    ["Pharmacie Démo – Owendo", "owendo", "Centre d'Owendo", 0],
    ["Pharmacie Démo – Akanda", "akanda", "Akanda", 0],
    ["Pharmacie Démo – Port-Gentil", "port-gentil", "Centre-ville", 1],
    ["Pharmacie Démo – Franceville", "franceville", "Centre-ville", 0]
];

export const MEDICAMENTS = [
    ["Paracétamol 500 mg", "Douleur et fièvre", "Antalgique et antipyrétique d'usage courant.", ["Louis", "Glass", "Owendo", "Port-Gentil"]],
    ["Ibuprofène 400 mg", "Douleur et inflammation", "Anti-inflammatoire. Demandez conseil à votre pharmacien avant usage.", ["Louis", "Glass", "Akanda"]],
    ["Sels de réhydratation orale", "Diarrhée et déshydratation", "Aide à compenser les pertes en eau et en sels minéraux.", ["Louis", "Owendo", "Port-Gentil", "Franceville"]],
    ["Cétirizine 10 mg", "Allergies", "Antihistaminique contre les symptômes d'allergie.", ["Glass", "Akanda", "Franceville"]],
    ["Antiseptique cutané", "Soins de la peau", "Nettoyage et désinfection des petites plaies.", ["Louis", "Glass", "Owendo", "Akanda", "Port-Gentil", "Franceville"]],
    ["Vitamine C 500 mg", "Compléments", "Complément alimentaire.", ["Glass", "Port-Gentil"]]
];
