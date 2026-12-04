// utils/uneSeuleFoisParFiche.js — combien d'UNITÉS d'un même acte une fiche peut contenir (02/12 puis 04/12, Esdras).
// 02/12 : « on ne peut pas faire deux unités dans une seule fiche : examen, sono, ECG, PAP test, consultation, urgence ; deux sonos DIFFÉRENTES : oui » → règle PAR DÉFAUT : 1 pour les rubriques labo, sono, ecg, pap, service.
// 04/12 : « un endroit où je peux ajouter un acte et dire combien MAX on peut mettre, comme ça pas besoin de te déranger » → chaque acte du catalogue peut porter son propre `maxParFiche` (Tarifs Actes),
// qui REMPLACE la règle par défaut (plus ou moins de 1, ou une limite sur un acte d'une autre rubrique : pansement, radio…). Vide = la règle par défaut de sa rubrique, sinon aucune limite.
// Le « même acte » = même identifiant du catalogue (à défaut, même nom) ; plusieurs lignes du même acte comptent ENSEMBLE. Deux actes DIFFÉRENTS ne se gênent jamais. Médicaments : jamais concernés.
// Accouchements et césariennes ont déjà leur règle, plus stricte (un seul acte de naissance par épisode : utils/actesNaissance.js).
// Réglage Paramètres > « Un acte une seule fois par fiche » (uneSeuleFoisParFiche, activé par défaut) : coupe seulement la règle PAR DÉFAUT ; un `maxParFiche` écrit sur un acte reste appliqué.
// Fonctions pures, identiques côté application et côté serveur (copie : chf-app2/utils/uneSeuleFoisParFiche.js).
const CATEGORIES_UNE_FOIS = ['labo', 'sono', 'ecg', 'pap', 'service'];
const LIBELLES = { labo: 'examen', sono: 'sonographie', ecg: 'ECG', pap: 'PAP test', service: 'consultation' };

const normaliser = (t) => String(t === undefined || t === null ? '' : t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Une ligne de fiche / de panier : { type: 'acte' | 'med', sub, nom, qte, itemId }.
const estUnActe = (ligne) => !!ligne && ligne.type !== 'med';
function estUneSeuleFois(ligne) { return estUnActe(ligne) && CATEGORIES_UNE_FOIS.includes(ligne.sub); }
const cleActe = (l) => (l.itemId !== undefined && l.itemId !== null && l.itemId !== '' ? `id:${l.itemId}` : `nom:${normaliser(l.nom)}`);
const quantite = (l) => (Number(l && l.qte) > 0 ? Number(l.qte) : 1);

// Le maximum écrit sur un acte du catalogue : un entier ≥ 1, sinon aucun.
function maxExplicite(acte) { const n = Number(acte && acte.maxParFiche); return Number.isInteger(n) && n >= 1 ? n : null; }
function trouverActe(ligne, actes) {
  if (!Array.isArray(actes) || !ligne) return null;
  if (ligne.itemId !== undefined && ligne.itemId !== null && ligne.itemId !== '') { const a = actes.find(x => x && String(x.id) === String(ligne.itemId)); if (a) return a; }
  const n = normaliser(ligne.nom);
  return n ? (actes.find(x => x && normaliser(x.nom) === n) || null) : null;
}
// Combien d'unités de CETTE ligne la fiche accepte : le maximum de l'acte, sinon 1 (règle par défaut de sa rubrique, si active), sinon null = pas de limite.
// opts = { actes: catalogue des actes (avec leur maxParFiche), regleActive: false pour couper la règle par défaut }.
function maxPourLigne(ligne, { actes = null, regleActive = true } = {}) {
  if (!estUnActe(ligne)) return null;
  const explicite = maxExplicite(trouverActe(ligne, actes));
  if (explicite !== null) return explicite;
  return regleActive && estUneSeuleFois(ligne) ? 1 : null;
}

const article = (ligne) => (ligne.sub === 'service' || ligne.sub === 'sono' ? 'e' : '');
const messageDeja = (ligne) => `« ${ligne.nom} » est déjà dans cette fiche : un${article(ligne)} ${LIBELLES[ligne.sub] || 'acte'} ne se compte qu'une fois par fiche.`;
const messageQuantite = (ligne) => `« ${ligne.nom} » : un${article(ligne)} ${LIBELLES[ligne.sub] || 'acte'} ne se compte qu'une fois par fiche (quantité 1).`;
const messageMax = (ligne, max) => (max === 1 ? messageQuantite(ligne) : `« ${ligne.nom} » : ${max} au plus par fiche.`);

const memeActe = (lignes, ligne) => (Array.isArray(lignes) ? lignes : []).filter(l => estUnActe(l) && cleActe(l) === cleActe(ligne));

// Ajout d'un acte à des lignes déjà là : renvoie un message de refus, ou null.
function refusAjout(lignes, nouvelle, opts = {}) {
  const max = maxPourLigne(nouvelle, opts);
  if (max === null) return null;
  const deja = memeActe(lignes, nouvelle).reduce((s, l) => s + quantite(l), 0);
  if (deja + quantite(nouvelle) <= max) return null;
  if (max === 1) return deja > 0 ? messageDeja(nouvelle) : messageQuantite(nouvelle);
  return messageMax(nouvelle, max);
}
// Quantité d'une ligne portée à `qteApres` (bouton +) : message de refus, ou null.
function refusQuantite(ligne, qteApres, opts = {}) {
  const max = maxPourLigne(ligne, opts);
  return max !== null && Number(qteApres) > max ? messageMax(ligne, max) : null;
}
// Toutes les lignes d'une fiche : les actes au-dessus de leur maximum (ligne répétée ou quantité trop haute). → [{ nom, sub, max, raison: 'quantite' | 'repete', message }]
function lignesEnDouble(lignes, opts = {}) {
  const groupes = new Map();
  for (const l of Array.isArray(lignes) ? lignes : []) {
    if (!estUnActe(l)) continue;
    const cle = cleActe(l); const g = groupes.get(cle) || { ligne: l, total: 0, nb: 0 };
    g.total += quantite(l); g.nb += 1; groupes.set(cle, g);
  }
  const trouvees = [];
  for (const { ligne, total, nb } of groupes.values()) {
    const max = maxPourLigne(ligne, opts);
    if (max === null || total <= max) continue;
    trouvees.push({ nom: ligne.nom, sub: ligne.sub, max, raison: nb > 1 ? 'repete' : 'quantite', message: max === 1 ? (nb > 1 ? messageDeja(ligne) : messageQuantite(ligne)) : messageMax(ligne, max) });
  }
  return trouvees;
}
// Les actes qui apparaissent plus d'une fois (ligne répétée ou quantité > 1) — le serveur ne lit le catalogue (maxParFiche) QUE pour ceux-là. → [{ nom, sub, total }]
function actesMultiples(lignes) {
  const groupes = new Map();
  for (const l of Array.isArray(lignes) ? lignes : []) {
    if (!estUnActe(l)) continue;
    const cle = cleActe(l); const g = groupes.get(cle) || { nom: l.nom, sub: l.sub, total: 0 };
    g.total += quantite(l); groupes.set(cle, g);
  }
  return [...groupes.values()].filter(g => g.total > 1);
}
const regleActive = (parametres) => !(parametres && parametres.uneSeuleFoisParFiche === false);

module.exports = { CATEGORIES_UNE_FOIS, estUneSeuleFois, actesMultiples, maxPourLigne, refusAjout, refusQuantite, lignesEnDouble, regleActive };
