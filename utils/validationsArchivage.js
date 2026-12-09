// utils/validationsArchivage.js — validations des types et du partenaire d'un dossier (onglet Archivage, 09/12).
// Liste de types valide (noms de 1 à 60 caractères, 30 au plus, sans doublon) ; renvoie null si le contenu n'est pas acceptable.
function typesValides(brut) {
  if (!Array.isArray(brut) || brut.length > 30) return null;
  const types = [];
  for (const t of brut) {
    if (typeof t !== 'string' || !t.trim() || t.trim().length > 60) return null;
    if (!types.includes(t.trim())) types.push(t.trim());
  }
  return types;
}
// Nom d'un partenaire choisi dans la liste : texte de 1 à 100 caractères ; undefined = pas fourni ; null = aucun partenaire ; false = refusé.
function partenaireValide(brut) {
  if (brut === undefined) return undefined;
  if (brut === null || brut === '') return null;
  return typeof brut === 'string' && brut.trim() && brut.trim().length <= 100 ? brut.trim() : false;
}
module.exports = { typesValides, partenaireValide };
