// utils/doublonsActes.js — Achat Express (30/11, Esdras) : « personne ne peut avoir 2 sonos à moins de 10 minutes d'intervalle, ni 2 accouchements, 2 césariennes, 2 ECG, 2 pap tests — en gros une même fiche dans Express.
// On va écrire le nom de la personne même dans la vente au comptoir. Sauf pour consultation (« xx »). » — « Je veux pas de doublons pour empêcher l'entrée du même argent 2 fois. »
// Le SERVEUR fait foi : la même règle que l'application (chf-app2 utils/doublonsActes.js) est revérifiée ici, sur TOUS les paiements des N dernières minutes (tous les postes, y compris ceux que le poste qui vend n'a pas encore reçus).
// Vente EN DIRECT : refusée (409). Rejeu de la file hors ligne : jamais refusé (l'argent est déjà dans le tiroir) — seulement signalé dans le journal d'audit pour que la direction le voie. Consultations : jamais vérifiées.
const CATEGORIES_SANS_DOUBLON = ['sono', 'accouchement', 'cesarienne', 'ecg', 'pap'];
const LIBELLES = { sono: 'Sonographie', accouchement: 'Accouchement', cesarienne: 'Césarienne', ecg: 'ECG', pap: 'PAP Test' };
const MODES_SANS_ACTE = new Set(['depot', 'remboursement_credit', 'remboursement_patient', 'transfert_hospitalisation']);

// Nom comparable : sans accents ni ponctuation, en minuscules, mots triés (« Joseph, MARIE » = « marie joseph »).
function nomPourComparer(nom) {
  return String(nom || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).sort().join(' ');
}

// Nom utilisable pour la vérification : au moins 3 lettres, pas la même lettre répétée (« xx »), pas « Client comptoir ».
function nomValidePourActeProtege(nom) {
  const c = nomPourComparer(nom);
  const lettres = c.replace(/ /g, '');
  if (lettres.length < 3 || /^(.)\1*$/.test(lettres)) return false;
  return c !== 'client comptoir';
}

// Catégories protégées d'une ou plusieurs fiches (d'après leur ventilation par service : montant > 0).
function categoriesProtegeesDesFiches(fiches) {
  const trouvees = new Set();
  for (const f of fiches || []) {
    const b = (f && f.breakdown) || {};
    for (const k of CATEGORIES_SANS_DOUBLON) if (Number(b[k]) > 0) trouvees.add(k);
  }
  return [...trouvees];
}

// Le paiement le plus récent, dans les `minutes` dernières minutes, du MÊME nom, dont la fiche contient une des catégories protégées. paiements : [{ numero_paiement, patient_nom, date_paiement, mode, breakdown }].
function trouverDoublon({ categories, nom, paiements, maintenantMs, minutes }) {
  if (!(Number(minutes) > 0) || !categories || categories.length === 0) return null;
  const cle = nomPourComparer(nom);
  if (!cle) return null;
  let meilleur = null;
  for (const p of paiements || []) {
    if (!p || p.annule || MODES_SANS_ACTE.has(p.mode) || nomPourComparer(p.patient_nom) !== cle) continue;
    const t = Date.parse(p.date_paiement);
    if (!Number.isFinite(t) || t > maintenantMs + 60000 || maintenantMs - t >= minutes * 60000) continue;
    for (const categorie of categories) {
      if (!(Number(p.breakdown && p.breakdown[categorie]) > 0)) continue;
      if (!meilleur || t > meilleur.t) meilleur = { t, categorie, libelle: LIBELLES[categorie] || categorie, minutesDepuis: Math.max(0, Math.floor((maintenantMs - t) / 60000)), numero: p.numero_paiement != null ? p.numero_paiement : null };
    }
  }
  if (!meilleur) return null;
  const { t, ...resultat } = meilleur;
  return resultat;
}

// 01/12 : DEUX ventes envoyées à quelques millisecondes d'écart (double clic, deux postes) passaient TOUTES LES DEUX : le contrôle ci-dessus lit les PAIEMENTS, or le paiement d'une vente n'est enregistré que ~1 seconde
// APRÈS la création de son épisode — la 2e vente ne voyait donc encore rien. Solution : une RÉSERVATION en mémoire, posée de façon SYNCHRONE (rien d'asynchrone entre la lecture et l'écriture, donc deux requêtes
// simultanées ne peuvent pas passer ensemble) pour chaque couple (nom, catégorie) au moment où une vente passe le contrôle. Elle dure peu (le temps que le paiement soit écrit, 15 s) ; elle est libérée si la vente échoue ;
// une relance de LA MÊME vente (même identifiant local) n'est pas un doublon. Serveur à une seule instance : la mémoire du processus suffit.
const DUREE_RESERVATION_MS = 15 * 1000;
const reservations = new Map(); // « nom comparable|catégorie » -> { jusqua, localId }
const cleReservation = (nom, categorie) => `${nomPourComparer(nom)}|${categorie}`;

// Pose les réservations, ou renvoie le conflit { categorie, libelle } si l'une des catégories est déjà réservée par une AUTRE vente. Synchrone : à appeler AVANT toute lecture en base.
function reserverActes({ categories, nom, localId, maintenantMs, duree = DUREE_RESERVATION_MS }) {
  for (const [cle, r] of reservations) if (r.jusqua <= maintenantMs) reservations.delete(cle);
  const cles = (categories || []).map(c => ({ categorie: c, cle: cleReservation(nom, c) }));
  const conflit = cles.find(({ cle }) => { const r = reservations.get(cle); return r && r.jusqua > maintenantMs && !(localId && r.localId === localId); });
  if (conflit) return { conflit: { categorie: conflit.categorie, libelle: LIBELLES[conflit.categorie] || conflit.categorie }, cles: [] };
  for (const { cle } of cles) if (!reservations.has(cle)) reservations.set(cle, { jusqua: maintenantMs + duree, localId: localId || null }); // une relance de la même vente ne prolonge pas la réservation
  return { conflit: null, cles: cles.map(c => c.cle) };
}
const libererReservations = (cles) => { for (const cle of cles || []) reservations.delete(cle); };
const viderReservations = () => reservations.clear();
const messageDoublonEnCours = (libelle, nom) => `⛔ ${nom} a déjà « ${libelle} » en cours d'enregistrement à l'instant (une autre vente vient d'être envoyée pour cette personne). Attends quelques secondes et vérifie le reçu avant de recommencer.`;

const libelles = (cles) => cles.map(k => LIBELLES[k] || k).join(', ');
const messageNomObligatoire = (cles) => `Écris le nom de la personne (au moins 3 lettres) : ${libelles(cles)} — une même personne ne peut pas l'avoir deux fois de suite, et la vérification se fait par nom. (Pour une consultation, aucun nom n'est exigé.)`;
const messageDoublon = (d, nom, minutes) => `⛔ ${nom} a déjà « ${d.libelle} » enregistré${d.minutesDepuis === 0 ? " à l'instant" : ` il y a ${d.minutesDepuis} min`}${d.numero != null ? ` (reçu n° ${d.numero})` : ''}. Une même personne ne peut pas avoir deux fois « ${d.libelle} » à moins de ${minutes} minutes d'intervalle.`;

// Contrôle complet d'une vente comptoir (corps de POST /api/episodes) : renvoie null (rien à dire) ou { statut, code, message, details }.
// `lire` = { lireToutesLesPages, lireParLotsDIds } (lecteurs paginés partagés du serveur) ; `supabase` ; `minutes` = délai réglé par la direction (0 = coupé) ; `maintenantMs` = l'heure du SERVEUR.
async function controleDoublonActeExpress({ corps, supabase, lire, minutes, maintenantMs }) {
  if (!(Number(minutes) > 0) || !corps || corps.voie_entree !== 'vente_comptoir' || corps.import_sauvegarde === true) return null;
  const fiches = (Array.isArray(corps.fiches) ? corps.fiches : []).filter(f => f && !f.paiementAnnule);
  const categories = categoriesProtegeesDesFiches(fiches);
  if (categories.length === 0) return null; // consultation, pharmacie, labo… : jamais vérifiés
  if (!nomValidePourActeProtege(corps.nom_patient)) {
    return { statut: 400, code: 'NOM_REQUIS_ACTE', message: messageNomObligatoire(categories), details: { categories } };
  }
  // Les paiements des N dernières minutes, tous postes confondus (ni annulés, ni à la corbeille).
  const depuis = new Date(maintenantMs - minutes * 60000).toISOString();
  const recents = await lire.lireToutesLesPages(() => supabase.from('paiements').select('id, numero_paiement, patient_nom, date_paiement, fiche_id, episode_id, mode, annule')
    .or('annule.eq.false,annule.is.null').is('supprime_le', null).gte('date_paiement', depuis).order('date_paiement').order('id'));
  const cle = nomPourComparer(corps.nom_patient);
  const memes = recents.filter(p => !MODES_SANS_ACTE.has(p.mode) && nomPourComparer(p.patient_nom) === cle);
  if (memes.length === 0) return null;
  // Leur fiche : celle que le paiement désigne ; à défaut (paiement hors ligne non encore lié), l'unique fiche de son épisode.
  const idsFiches = [...new Set(memes.map(p => p.fiche_id).filter(Boolean))];
  const idsEpisodesSansFiche = [...new Set(memes.filter(p => !p.fiche_id && p.episode_id).map(p => p.episode_id))];
  const [fichesDirectes, fichesParEpisode] = await Promise.all([
    lire.lireParLotsDIds(idsFiches, lot => supabase.from('fiches').select('id, episode_id, breakdown').in('id', lot).is('supprime_le', null).order('id')),
    lire.lireParLotsDIds(idsEpisodesSansFiche, lot => supabase.from('fiches').select('id, episode_id, breakdown').in('episode_id', lot).is('supprime_le', null).order('id')),
  ]);
  const parId = new Map(fichesDirectes.map(f => [f.id, f]));
  const parEpisode = new Map();
  for (const f of fichesParEpisode) parEpisode.set(f.episode_id, [...(parEpisode.get(f.episode_id) || []), f]);
  const paiements = memes.map(p => {
    const f = p.fiche_id ? parId.get(p.fiche_id) : ((parEpisode.get(p.episode_id) || []).length === 1 ? parEpisode.get(p.episode_id)[0] : null);
    return { ...p, breakdown: f ? f.breakdown : null };
  });
  const doublon = trouverDoublon({ categories, nom: corps.nom_patient, paiements, maintenantMs, minutes });
  if (!doublon) return null;
  const nomAffiche = String(corps.nom_patient).trim();
  return { statut: 409, code: 'DOUBLON_ACTE_RECENT', message: messageDoublon(doublon, nomAffiche, minutes), details: { ...doublon, nom: nomAffiche, minutes } };
}

module.exports = { reserverActes, libererReservations, viderReservations, messageDoublonEnCours, DUREE_RESERVATION_MS, CATEGORIES_SANS_DOUBLON, MODES_SANS_ACTE, nomPourComparer, nomValidePourActeProtege, categoriesProtegeesDesFiches, trouverDoublon, messageNomObligatoire, messageDoublon, controleDoublonActeExpress };
