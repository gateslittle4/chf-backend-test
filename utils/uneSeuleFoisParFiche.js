// utils/uneSeuleFoisParFiche.js — certains actes ne se comptent qu'UNE FOIS dans une même fiche (02/12, Esdras : « on ne peut pas faire deux unités dans une seule fiche : examen, sono, ECG, PAP test, consultation, urgence ; deux sonos
// DIFFÉRENTES : oui »). Pour éviter les erreurs de saisie : un clic de trop sur « + », ou le même acte ajouté deux fois.
// Concerne : examens de laboratoire (labo), sonographies (sono), ECG, PAP test, consultations et urgences (rubrique « service »). Le même acte ne peut être ni en quantité 2, ni sur deux lignes ; deux actes DIFFÉRENTS de la même
// rubrique restent permis (une sonographie abdominale ET une pelvienne, deux examens de labo différents). Accouchements et césariennes ont déjà leur règle, plus stricte (un seul acte de naissance par épisode : utils/actesNaissance.js).
// Médicaments, soins, radios, hébergement… : jamais concernés. Réglable : Paramètres > « Un acte une seule fois par fiche » (uneSeuleFoisParFiche, activé par défaut).
// Fonctions pures, identiques côté application et côté serveur (copie : chf-app2/utils/uneSeuleFoisParFiche.js).
const CATEGORIES_UNE_FOIS = ['labo', 'sono', 'ecg', 'pap', 'service'];
const LIBELLES = { labo: 'examen', sono: 'sonographie', ecg: 'ECG', pap: 'PAP test', service: 'consultation' };

const normaliser = (t) => String(t === undefined || t === null ? '' : t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Une ligne de fiche / de panier : { type: 'acte' | 'med', sub, nom, qte, itemId }.
function estUneSeuleFois(ligne) {
  return !!ligne && ligne.type !== 'med' && CATEGORIES_UNE_FOIS.includes(ligne.sub);
}
const cleActe = (l) => (l.itemId ? `id:${l.itemId}` : `nom:${normaliser(l.nom)}`);
const quantite = (l) => (Number(l && l.qte) > 0 ? Number(l.qte) : 1);

const messageDeja = (ligne) => `« ${ligne.nom} » est déjà dans cette fiche : un${ligne.sub === 'service' || ligne.sub === 'sono' ? 'e' : ''} ${LIBELLES[ligne.sub] || 'acte'} ne se compte qu'une fois par fiche.`;
const messageQuantite = (ligne) => `« ${ligne.nom} » : un${ligne.sub === 'service' || ligne.sub === 'sono' ? 'e' : ''} ${LIBELLES[ligne.sub] || 'acte'} ne se compte qu'une fois par fiche (quantité 1).`;

// Ajout d'un acte à des lignes déjà là : renvoie un message de refus, ou null.
function refusAjout(lignes, nouvelle) {
  if (!estUneSeuleFois(nouvelle)) return null;
  if (quantite(nouvelle) > 1) return messageQuantite(nouvelle);
  if ((Array.isArray(lignes) ? lignes : []).some(l => estUneSeuleFois(l) && cleActe(l) === cleActe(nouvelle))) return messageDeja(nouvelle);
  return null;
}
// Quantité d'une ligne portée à `qteApres` (bouton +) : message de refus, ou null.
function refusQuantite(ligne, qteApres) {
  return estUneSeuleFois(ligne) && Number(qteApres) > 1 ? messageQuantite(ligne) : null;
}
// Toutes les lignes d'une fiche : les actes en double ou en quantité > 1. → [{ nom, sub, raison: 'quantite' | 'repete', message }]
function lignesEnDouble(lignes) {
  const vus = new Set(); const trouvees = [];
  for (const l of Array.isArray(lignes) ? lignes : []) {
    if (!estUneSeuleFois(l)) continue;
    const cle = cleActe(l);
    if (vus.has(cle)) trouvees.push({ nom: l.nom, sub: l.sub, raison: 'repete', message: messageDeja(l) });
    else if (quantite(l) > 1) trouvees.push({ nom: l.nom, sub: l.sub, raison: 'quantite', message: messageQuantite(l) });
    vus.add(cle);
  }
  return trouvees;
}
const regleActive = (parametres) => !(parametres && parametres.uneSeuleFoisParFiche === false);

module.exports = { CATEGORIES_UNE_FOIS, estUneSeuleFois, refusAjout, refusQuantite, lignesEnDouble, regleActive };
