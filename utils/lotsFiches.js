// utils/lotsFiches.js — règles des « Fiches par lot » de l'Archivage (30/12, Esdras). Fonctions pures ; routes : routes/lotsFiches.js.
// Ses mots : « on doit d'abord vérifier les informations des patients ; après avoir vérifié les infos des patients de tout le lot, on enregistre le lot et il passe dans la liste des lots déjà vérifiés » ;
// un lot enregistré peut être rouvert (« oui »), en gardant qui et quand.
// Nom du champ dans l'app (utils/fichesLot.js de chf-app2) → colonne de fiches_lot, et longueur maximale.
const CHAMPS = {
  dateAdmission: ['date_admission', 30], nom: ['nom', 120], prenom: ['prenom', 120], immatriculation: ['immatriculation', 30], age: ['age', 40],
  sexe: ['sexe', 1], residence: ['residence', 200], naissance: ['date_naissance', 30], telephone: ['telephone', 60], remarque: ['remarque', 1000],
};
const estObjet = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Corps d'un geste sur une fiche : { champs: { nom: … }, verifiee: true | false }. Renvoie { colonnes, verifiee } ou { erreur }.
function validerGeste(corps) {
  const c = estObjet(corps) ? corps : {};
  if (c.champs !== undefined && !estObjet(c.champs)) return { erreur: 'Correction illisible.' };
  if (c.verifiee !== undefined && typeof c.verifiee !== 'boolean') return { erreur: 'Vérification illisible.' };
  const colonnes = {};
  for (const [cle, valeur] of Object.entries(c.champs || {})) {
    if (!Object.prototype.hasOwnProperty.call(CHAMPS, cle)) return { erreur: `Champ inconnu : ${String(cle).slice(0, 40)}.` };
    if (valeur !== null && typeof valeur !== 'string') return { erreur: 'Correction illisible.' };
    const [colonne, max] = CHAMPS[cle]; const v = String(valeur || '').trim().replace(/\s+/g, ' ');
    if (cle === 'sexe' && v && v !== 'F' && v !== 'M') return { erreur: 'Le sexe est F ou M.' };
    if (v.length > max) return { erreur: `Texte trop long (${max} caractères au plus).` };
    colonnes[colonne] = v || null;
  }
  if (Object.keys(colonnes).length === 0 && c.verifiee === undefined) return { erreur: 'Rien à changer.' };
  return { colonnes, verifiee: c.verifiee };
}
const NB_FICHES_MAX = 500;
// Import d'un lot (« Importer un lot » : la personne choisit le fichier Excel ; l'app l'a déjà lu) : { id, numero, fiches: [{ id, nom, … }] }. Les ids viennent de l'appareil, pour que
// les vérifications faites hors ligne juste après l'import retrouvent leurs fiches. Un lot importé n'est JAMAIS vérifié d'avance. Renvoie { numero, lignes } ou { erreur }.
function validerImport(corps, estUnVraiUuid) {
  const c = estObjet(corps) ? corps : {};
  const numero = typeof c.numero === 'string' ? c.numero.trim() : '';
  if (!/^\d{1,10}(-\d{1,10})?$/.test(numero)) return { erreur: 'Écris le numéro du lot (des chiffres).' };
  if (!estUnVraiUuid(c.id) || !Array.isArray(c.fiches)) return { erreur: 'Lot illisible.' };
  if (c.fiches.length === 0) return { erreur: 'Ce lot ne contient aucun patient.' };
  if (c.fiches.length > NB_FICHES_MAX) return { erreur: `Un lot a ${NB_FICHES_MAX} patients au plus.` };
  const vus = new Set(); const lignes = [];
  for (const [i, f] of c.fiches.entries()) {
    if (!estObjet(f) || !estUnVraiUuid(f.id) || vus.has(f.id)) return { erreur: `Patient ${i + 1} : fiche illisible.` };
    vus.add(f.id);
    const { id, ...champs } = f; const v = validerGeste({ champs });
    if (v.erreur) return { erreur: `Patient ${i + 1} : ${v.erreur}` };
    lignes.push({ id, lot_id: c.id, ...Object.fromEntries(Object.values(CHAMPS).map(([colonne]) => [colonne, v.colonnes[colonne] || null])) });
  }
  return { numero, lignes };
}
// Seulement ce qui change vraiment : { colonnes, avant, apres }.
function differences(fiche, colonnes) {
  const r = { colonnes: {}, avant: {}, apres: {} };
  for (const [k, v] of Object.entries(colonnes)) if ((fiche[k] || null) !== v) { r.colonnes[k] = v; r.avant[k] = fiche[k] || null; r.apres[k] = v; }
  return r;
}
const ligneLot = (l) => ({ id: l.id, numero: l.numero, statut: l.statut, verifie_le: l.verifie_le || null, verifie_par: l.verifie_par || null, evenements: Array.isArray(l.evenements) ? l.evenements : [], maj_le: l.maj_le });
const ligneFiche = (f) => ({ id: f.id, ...Object.fromEntries(Object.entries(CHAMPS).map(([cle, [colonne]]) => [cle, f[colonne] || ''])), verifiee: f.verifiee === true, verifiee_le: f.verifiee_le || null, verifiee_par: f.verifiee_par || null });

module.exports = { CHAMPS, NB_FICHES_MAX, validerGeste, validerImport, differences, ligneLot, ligneFiche };
