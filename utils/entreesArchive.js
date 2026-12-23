// utils/entreesArchive.js — Archivage en deux onglets (23/12, Esdras).
// Ses règles, dans ses mots :
//  - « l'archiviste entre le numéro de la personne, son nom, son sexe » et, depuis le 23/12, son partenaire (MSF, ALIMA…) et si elle est enceinte ; « la date d'aujourd'hui est enregistrée automatiquement » ;
//  - « le formulaire ne doit pas s'auto-remplir ; chaque jour doit être indépendant, car un dossier peut entrer dans l'archive plusieurs jours de suite, et plusieurs personnes peuvent avoir le même nom » ;
//  - « toute entrée dans l'archive doit être faite par l'archiviste ; aucun autre dossier (ceux de la caisse) ne peut y figurer ».
// Donc : une ENTRÉE est une ligne de mouvements_dossier_papier qui garde ce que l'archiviste a tapé ce jour-là (nom, sexe, numéro, types, partenaire). Le dossier n'est retrouvé que par son NUMÉRO,
// jamais par le nom. Fonctions pures, testées dans tests/archivage_entrees.test.js.
const { formaterNomPropre } = require('./dossiers');
const { erreurNumeroDossier } = require('./numeroDossier');
const { typesValides, partenaireValide } = require('./validationsArchivage');
const { fenetreJourHaiti } = require('./suiviDossiersPapier');

const sansAccent = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const estTypeEnceinte = (nom) => sansAccent(nom).startsWith('enceinte');
const estTypePartenaire = (nom) => sansAccent(nom).includes('partenaire');

// Corps d'une nouvelle entrée : { numero_dossier?, nom, sexe: 'M'|'F', types?, partenaire? }. Renvoie { erreur } ou { valeurs: { numero, nom, sexe, types, partenaire } }.
// numero vide = l'archive donne le prochain numéro de la suite commune. « Enceinte » est refusé pour un homme. Un partenaire choisi ajoute le type « Partenaire » s'il manque, et
// le type « Partenaire » sans partenaire nommé est retiré (la liste du formulaire commence par « Aucun (privé) »).
// Remarque libre de l'archiviste (23/12, Esdras : ce qu'il note dans le cahier, « d c d », etc.), gardée dans la colonne note. null si vide ; false si trop longue.
function remarqueValide(r) {
  if (r === undefined || r === null) return null;
  if (typeof r !== 'string') return false;
  const t = r.trim().replace(/\s+/g, ' ');
  if (!t) return null;
  return t.length > 300 ? false : t;
}
function validerNouvelleEntree(corps) {
  const c = corps && typeof corps === 'object' ? corps : {};
  if (typeof c.nom !== 'string' || !c.nom.trim()) return { erreur: 'Écris le nom du patient.' };
  if (c.nom.length > 200) return { erreur: 'Le nom est trop long (200 caractères au plus).' };
  const nom = formaterNomPropre(c.nom);
  if (!nom || nom.length < 2) return { erreur: 'Écris le nom du patient.' };
  if (c.sexe !== 'M' && c.sexe !== 'F') return { erreur: 'Choisis Homme ou Femme.' };
  let numero = '';
  if (c.numero_dossier !== undefined && c.numero_dossier !== null && String(c.numero_dossier).trim() !== '') {
    const e = erreurNumeroDossier(c.numero_dossier);
    if (e) return { erreur: e };
    numero = String(c.numero_dossier).trim();
  }
  const types = c.types === undefined || c.types === null ? [] : typesValides(c.types);
  if (!types) return { erreur: 'Les types sont une liste de 30 noms au plus (1 à 60 caractères chacun).' };
  const partenaire = partenaireValide(c.partenaire);
  if (partenaire === false) return { erreur: 'Le partenaire est un nom de 1 à 100 caractères.' };
  const typesFinals = typesAvecPartenaire(types, partenaire || null);
  if (c.sexe === 'M' && typesFinals.some(estTypeEnceinte)) return { erreur: '« Enceinte » ne peut pas être choisi pour un homme.' };
  const remarque = remarqueValide(c.remarque);
  if (remarque === false) return { erreur: 'La remarque est trop longue (300 caractères au plus).' };
  return { valeurs: { numero, nom, sexe: c.sexe, types: typesFinals, partenaire: partenaire || null, remarque } };
}

// Le type « Partenaire » suit le partenaire choisi : présent s'il y a un partenaire, absent sinon.
function typesAvecPartenaire(types, partenaire) {
  const sans = (types || []).filter(t => !estTypePartenaire(t));
  if (!partenaire) return sans;
  const existant = (types || []).find(estTypePartenaire);
  return [...sans, existant || 'Partenaire'];
}

// Correction d'une entrée (n'importe quelle date) : { nom?, sexe?, types?, partenaire?, motif? }. `avant` = la ligne actuelle. Renvoie { erreur } ou { colonnes, avantPhoto, apresPhoto, motif }.
// Le numéro ne se corrige pas ici : il rattache l'entrée à un dossier (une erreur de numéro = annuler l'entrée et la refaire).
function validerCorrection(corps, avant) {
  const c = corps && typeof corps === 'object' ? corps : {};
  const colonnes = {};
  if (c.nom !== undefined) {
    if (typeof c.nom !== 'string' || !c.nom.trim()) return { erreur: 'Le nom ne peut pas être vide.' };
    if (c.nom.length > 200) return { erreur: 'Le nom est trop long (200 caractères au plus).' };
    colonnes.nom_dossier = formaterNomPropre(c.nom);
  }
  if (c.sexe !== undefined) {
    if (c.sexe !== 'M' && c.sexe !== 'F') return { erreur: 'Choisis Homme ou Femme.' };
    colonnes.sexe = c.sexe;
  }
  let partenaire = avant && avant.partenaire ? avant.partenaire : null;
  if (c.partenaire !== undefined) {
    const p = partenaireValide(c.partenaire);
    if (p === false) return { erreur: 'Le partenaire est un nom de 1 à 100 caractères.' };
    partenaire = p || null;
    colonnes.partenaire = partenaire;
  }
  if (c.types !== undefined || c.partenaire !== undefined) {
    const brut = c.types !== undefined ? typesValides(c.types) : (Array.isArray(avant && avant.types) ? avant.types : []);
    if (!brut) return { erreur: 'Les types sont une liste de 30 noms au plus (1 à 60 caractères chacun).' };
    colonnes.types = typesAvecPartenaire(brut, partenaire);
  }
  if (c.remarque !== undefined) {
    const r = remarqueValide(c.remarque);
    if (r === false) return { erreur: 'La remarque est trop longue (300 caractères au plus).' };
    colonnes.note = r;
  }
  if (Object.keys(colonnes).length === 0) return { erreur: 'Rien à corriger.' };
  const sexeFinal = colonnes.sexe !== undefined ? colonnes.sexe : (avant && avant.sexe) || null;
  const typesFinals = colonnes.types !== undefined ? colonnes.types : (Array.isArray(avant && avant.types) ? avant.types : []);
  if (sexeFinal === 'M' && typesFinals.some(estTypeEnceinte)) return { erreur: '« Enceinte » ne peut pas être choisi pour un homme.' };
  const photo = (l) => ({ nom: (l && l.nom_dossier) || null, sexe: (l && l.sexe) || null, types: Array.isArray(l && l.types) ? l.types : null, partenaire: (l && l.partenaire) || null, remarque: (l && l.note) || null });
  const motif = typeof c.motif === 'string' && c.motif.trim() ? c.motif.trim().slice(0, 300) : null;
  return { colonnes, avantPhoto: photo(avant), apresPhoto: photo({ ...avant, ...colonnes }), motif };
}

// Période [du, au] en jours d'Haïti (AAAA-MM-JJ), chacun facultatif. Renvoie { erreur } ou { debut?, fin? } (ISO, fin exclue).
function fenetrePeriode(du, au) {
  const r = {};
  if (du) { const f = fenetreJourHaiti(du); if (!f) return { erreur: 'La date « du » est illisible (AAAA-MM-JJ).' }; r.debut = f.debut; }
  if (au) { const f = fenetreJourHaiti(au); if (!f) return { erreur: 'La date « au » est illisible (AAAA-MM-JJ).' }; r.fin = f.fin; }
  if (r.debut && r.fin && r.debut >= r.fin) return { erreur: 'La date « du » doit être avant la date « au ».' };
  return r;
}

// Texte cherché : sans les caractères qui ont un sens dans un filtre PostgREST (virgule, parenthèses, jokers). Vide si moins de 2 caractères.
function rechercheNettoyee(q) {
  const t = typeof q === 'string' ? q.replace(/[,()%_*\\"'.:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  return t.length >= 2 ? t : '';
}

// Une ligne de l'écran : ce que l'archiviste a tapé ce jour-là ; pour une ancienne entrée (avant le 09/12, sans photo), ce que dit le dossier.
// Le numéro affiché : celui tapé ce jour-là. Une entrée faite sans numéro reste sans numéro ; un numéro provisoire EN-ATTENTE- n'est jamais montré.
function numeroAffiche(m, d) {
  const aPhoto = typeof m.nom_dossier === 'string' && m.nom_dossier !== '';
  const n = aPhoto ? m.numero_dossier : (m.numero_dossier || d.numero_dossier);
  return n && !String(n).toUpperCase().startsWith('EN-ATTENTE-') ? n : null;
}
function ligneEntree(m, dossier) {
  const d = dossier || {};
  const types = Array.isArray(m.types) ? m.types : [];
  return {
    id: m.id, dossier_id: m.dossier_id, date: m.date, par: m.par || null, local_id: m.local_id || null,
    nom: m.nom_dossier || d.nom || '', numero: numeroAffiche(m, d), sexe: m.sexe || d.sexe || null,
    types, partenaire: m.partenaire || null, enceinte: types.some(estTypeEnceinte), remarque: m.note || null,
    corrections: Array.isArray(m.corrections) ? m.corrections : [],
  };
}

// Ce qui reconnaît une entrée (Esdras, 23/12) : le nom, le numéro, le partenaire et le jour ENSEMBLE, jamais le numéro seul.
// Même nom + même numéro + même partenaire le même jour = doublon ; il suffit qu'un des trois diffère pour que ce soit une autre entrée.
const normaliserIdentite = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
function cleIdentite({ nom, numero, partenaire }) {
  return [numero, nom, partenaire].map(normaliserIdentite).join('|');
}

// Liste des types de l'archive (catalogue « types_dossier_archive ») modifiée UN type à la fois (23/12, Esdras : « permets de modifier la liste des types sans internet »).
// Un geste fait hors ligne part dans la file et s'applique au retour d'internet sur la liste DU MOMENT : deux postes qui ajoutent ou retirent des types différents ne s'écrasent pas.
// Liste jamais enregistrée = les quatre types d'origine. Ajouter un type déjà là, ou retirer un type absent, ne change rien. Le dernier type ne se retire pas.
const TYPES_ARCHIVE_PAR_DEFAUT = ['Enceinte', 'Partenaire', 'Décédé', 'Dossier dans un cartable', 'Dossier néo']; // même liste de départ que l'app (utils/archivisteDossiers.js)
function appliquerGesteType(listeActuelle, { action, nom } = {}) {
  const base = Array.isArray(listeActuelle) && listeActuelle.filter(t => typeof t === 'string' && t.trim()).length ? listeActuelle.filter(t => typeof t === 'string' && t.trim()) : TYPES_ARCHIVE_PAR_DEFAUT.slice();
  if (action !== 'ajouter' && action !== 'retirer') return { erreur: "L'action est « ajouter » ou « retirer »." };
  const n = typeof nom === 'string' ? nom.trim().replace(/\s+/g, ' ') : '';
  if (!n) return { erreur: 'Écris le nom du type.' };
  if (n.length > 60) return { erreur: 'Le nom est trop long (60 caractères au plus).' };
  const cle = sansAccent(n);
  const present = base.find(t => sansAccent(t) === cle);
  if (action === 'ajouter') {
    if (present) return { liste: base, change: false };
    if (base.length >= 30) return { erreur: 'La liste a déjà 30 types.' };
    return { liste: [...base, n], change: true };
  }
  if (!present) return { liste: base, change: false };
  if (base.length <= 1) return { erreur: 'Garde au moins un type dans la liste : ajoute le nouveau type avant de retirer le dernier.', code: 'DERNIER_TYPE' };
  return { liste: base.filter(t => t !== present), change: true };
}

module.exports = { TYPES_ARCHIVE_PAR_DEFAUT, appliquerGesteType, cleIdentite, validerNouvelleEntree, validerCorrection, typesAvecPartenaire, fenetrePeriode, rechercheNettoyee, ligneEntree, estTypeEnceinte, estTypePartenaire };
