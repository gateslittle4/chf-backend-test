// utils/reglagesDirection.js — réglages de la direction que le SERVEUR relit lui-même (28/10, Esdras : « que beaucoup de choses soient modifiables sans passer par Claude »).
// Stockés dans le catalogue « parametres » (Paramètres, réservé à parametres_gerer). Le serveur fait foi : il relit la valeur au moment d'agir et ne se fie jamais à l'écran. Un réglage absent ou invalide
// donne la valeur d'origine ci-dessous — donc rien ne change tant que la direction n'y touche pas.
//   exonerationPourcentageMaxCaisse (100)  plus gros % d'exonération que la CAISSE peut accorder (la direction, elle, va toujours jusqu'à 100 %).
//   plafondCreditEpisode (0)               plus grosse dette (en gourdes) qu'un épisode peut porter après un crédit ou un paiement partiel de la caisse ; 0 = pas de limite. La direction n'est pas limitée.
//   fermetureAutoPostes (true)             false : plus aucun poste n'est fermé automatiquement — chaque personne ferme le sien après avoir compté l'argent (28/10, Esdras).
//   stockIllimite (false)                  true : le stock ne bloque jamais une vente ni une réquisition et ses quantités ne bougent plus (17/11, Esdras : « met tous les stocks de façon infinie pour l'instant »). Voir utils/stockIllimite.js.
//   delaiDoublonActesMinutes (10)         Achat Express : une même personne (même nom) ne peut pas avoir deux sonographies / accouchements / césariennes / ECG / PAP tests à moins de N minutes ; 0 = vérification coupée (30/11, Esdras : « pas de doublons, pour empêcher l'entrée du même argent 2 fois »).
//   joursCorbeille (30)                    nombre de jours (7 à 365) pendant lesquels un dossier, une fiche, une pièce jointe, un médicament ou un acte supprimé reste récupérable dans la corbeille ; après, la purge quotidienne le supprime pour de bon (26/11, Esdras).
//   heureFinPosteJour (16), heureFinPosteNuit (8)   heures d'Haïti (0 à 23) où un poste oublié ouvert est fermé automatiquement (voir utils/fermetureAutoPostes.js).
const DEFAUTS = { delaiDoublonActesMinutes: 10, exonerationPourcentageMaxCaisse: 100, plafondCreditEpisode: 0, fermetureAutoPostes: true, heureFinPosteJour: 16, heureFinPosteNuit: 8, joursCorbeille: 30 };

async function lireReglagesDirection(supabase) {
  try {
    const { data } = await supabase.from('catalog').select('items').eq('type', 'parametres').maybeSingle();
    return data && data.items && !Array.isArray(data.items) ? data.items : {};
  } catch (_) { return {}; }
}

function nombreOuDefaut(valeur, defaut, { min, max, entier = false } = {}) {
  const n = typeof valeur === 'number' ? valeur : (typeof valeur === 'string' && valeur.trim() !== '' ? Number(valeur) : NaN);
  if (!Number.isFinite(n) || (entier && !Number.isInteger(n)) || (min !== undefined && n < min) || (max !== undefined && n > max)) return defaut;
  return n;
}

// Pourcentage d'exonération (0 à 100) : une valeur à 0 bloquerait toute exonération de la caisse — c'est permis (la direction peut vouloir tout garder pour elle).
const exonerationMaxCaisse = (reglages) => nombreOuDefaut(reglages && reglages.exonerationPourcentageMaxCaisse, DEFAUTS.exonerationPourcentageMaxCaisse, { min: 0, max: 100 });
// 0 = coupé ; 1 à 120 minutes ; une valeur absente ou illisible garde les 10 minutes d'origine (la protection reste active).
const delaiDoublonActes = (reglages) => nombreOuDefaut(reglages && reglages.delaiDoublonActesMinutes, DEFAUTS.delaiDoublonActesMinutes, { min: 0, max: 120, entier: true });
// 09/12 (Esdras : « fais que l'âge ne soit plus obligatoire ») : false par défaut ; true = la date de naissance (ou l'âge approximatif) est exigée à la création d'un dossier, comme avant.
const ageObligatoireDossier = (reglages) => !!(reglages && reglages.ageObligatoireNouveauDossier === true);
const plafondCredit = (reglages) => nombreOuDefaut(reglages && reglages.plafondCreditEpisode, DEFAUTS.plafondCreditEpisode, { min: 0 });
// Active sauf si la direction l'a EXPLICITEMENT coupée (une valeur absente ou illisible garde la fermeture automatique : jamais de poste oublié ouvert par accident).
const fermetureAutoActive = (reglages) => !(reglages && reglages.fermetureAutoPostes === false);
// Inactif sauf si la direction l'a EXPLICITEMENT activé (true) : une valeur absente ou illisible garde le stock réel.
const stockIllimiteActif = (reglages) => !!(reglages && reglages.stockIllimite === true);
function heuresFinPoste(reglages) {
  return {
    jour: nombreOuDefaut(reglages && reglages.heureFinPosteJour, DEFAUTS.heureFinPosteJour, { min: 0, max: 23, entier: true }),
    nuit: nombreOuDefaut(reglages && reglages.heureFinPosteNuit, DEFAUTS.heureFinPosteNuit, { min: 0, max: 23, entier: true }),
  };
}

// Durée de la corbeille : valeur absente ou illisible = 30 jours (jamais plus court par accident : une purge est irréversible) ; réglage valide = entier de 7 à 365.
const joursCorbeille = (reglages, defaut = DEFAUTS.joursCorbeille) => nombreOuDefaut(reglages && reglages.joursCorbeille, defaut, { min: 7, max: 365, entier: true });

const messageExonerationTropElevee = (pourcentage, max) => `La caisse peut accorder une exonération de ${max} % au plus (demandée : ${pourcentage} %). Au-delà, la direction doit l'accorder.`;
const messagePlafondCredit = (dette, plafond) => `Cette fiche laisserait ${dette} Gdes à crédit sur cet épisode ; la limite fixée par la direction est de ${plafond} Gdes. Encaisse davantage maintenant, ou demande à la direction.`;

module.exports = { DEFAUTS, lireReglagesDirection, nombreOuDefaut, ageObligatoireDossier, delaiDoublonActes, exonerationMaxCaisse, plafondCredit, heuresFinPoste, joursCorbeille, fermetureAutoActive, stockIllimiteActif, messageExonerationTropElevee, messagePlafondCredit };
