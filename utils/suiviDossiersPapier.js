// utils/suiviDossiersPapier.js — onglet « Archiviste » (28/11, Esdras : « je peux savoir quand un dossier entre dans l'archive, avec sa date, mais je ne sais pas quand il en sort »).
// Fonctions pures : l'ÉTAT d'un dossier papier (dans l'archive / sorti) d'après ses mouvements cochés à la main et les achats de médicaments faits à la caisse.
//
// Règle de la sortie :
//  - « Entré à l'archiviste » = un mouvement 'entree' coché par l'archiviste (avec date et heure du serveur). Le DERNIER fait foi (un dossier peut revenir plusieurs fois).
//  - « Sorti de l'archiviste » = le PLUS TÔT de : une sortie cochée à la main APRÈS cette entrée, ou le premier achat de médicament à la caisse APRÈS cette entrée (sortie automatique :
//    dès qu'un médicament est donné au patient et acheté, le dossier est forcément sorti). En cas d'égalité, la sortie à la main l'emporte.
//  - Un dossier jamais entré n'a pas de sortie : « pas entré ».
// Les modes qui ne sont pas un achat (dépôt, remboursements, transfert d'hospitalisation) ne déclenchent jamais la sortie ; un paiement annulé ou à la corbeille non plus.
const MODES_SANS_ACHAT = new Set(['depot', 'remboursement_credit', 'remboursement_patient', 'transfert_hospitalisation']);
const temps = (d) => { const t = Date.parse(d); return Number.isFinite(t) ? t : NaN; };

// Un paiement compte comme un achat de médicament si sa fiche a une part « pharmacie » (breakdown.med > 0) et si ce n'est ni un dépôt, ni un remboursement, ni un paiement annulé / supprimé.
function estAchatMedicament(paiement, fiche) {
  if (!paiement || paiement.annule || paiement.supprime_le || MODES_SANS_ACHAT.has(paiement.mode)) return false;
  const med = Number(fiche && fiche.breakdown && fiche.breakdown.med);
  return Number.isFinite(med) && med > 0;
}

// mouvements : ceux d'UN dossier, non annulés [{ id, type, date, par }] ; achats : ses achats de médicament [{ date, numero_paiement }].
// Renvoie { etat: 'pas_entre' | 'dans_archive' | 'sorti', entree, sortie } ; sortie.origine = 'manuel' | 'automatique'.
function etatDossierPapier(mouvements, achats) {
  const valides = (mouvements || []).filter(m => m && !m.annule && Number.isFinite(temps(m.date))).sort((a, b) => temps(a.date) - temps(b.date));
  const entrees = valides.filter(m => m.type === 'entree');
  if (entrees.length === 0) return { etat: 'pas_entre', entree: null, sortie: null };
  const e = entrees[entrees.length - 1];
  const te = temps(e.date);
  const entree = { id: e.id || null, date: e.date, par: e.par || null };
  const manuelle = valides.find(m => m.type === 'sortie' && temps(m.date) >= te);
  const achat = (achats || []).filter(a => a && Number.isFinite(temps(a.date)) && temps(a.date) > te).sort((a, b) => temps(a.date) - temps(b.date))[0];
  let sortie = null;
  if (manuelle && (!achat || temps(manuelle.date) <= temps(achat.date))) sortie = { id: manuelle.id || null, date: manuelle.date, origine: 'manuel', par: manuelle.par || null, numero_paiement: null };
  else if (achat) sortie = { id: null, date: achat.date, origine: 'automatique', par: null, numero_paiement: achat.numero_paiement == null ? null : achat.numero_paiement };
  return { etat: sortie ? 'sorti' : 'dans_archive', entree, sortie };
}

// 09/12 (Esdras : « un dossier peut entrer plusieurs fois dans l'archive, à des dates différentes ») : l'HISTORIQUE des passages d'un dossier, du plus ancien au plus récent.
// Un passage = une entrée (cochée par l'archiviste) et sa sortie : la sortie cochée à la main, ou le premier achat de médicament à la caisse, APRÈS cette entrée et AVANT l'entrée suivante.
// Un passage sans sortie est « encore dans l'archive » (le dernier), ou jamais sorti avant la nouvelle entrée. Le DERNIER passage est exactement celui que décrit etatDossierPapier.
function passagesDossierPapier(mouvements, achats) {
  const valides = (mouvements || []).filter(m => m && !m.annule && Number.isFinite(temps(m.date))).sort((a, b) => temps(a.date) - temps(b.date));
  const entrees = valides.filter(m => m.type === 'entree');
  const achatsTries = (achats || []).filter(a => a && Number.isFinite(temps(a.date))).sort((a, b) => temps(a.date) - temps(b.date));
  return entrees.map((e, i) => {
    const te = temps(e.date);
    const fin = i + 1 < entrees.length ? temps(entrees[i + 1].date) : Infinity;
    const manuelle = valides.find(m => m.type === 'sortie' && temps(m.date) >= te && temps(m.date) < fin);
    const achat = achatsTries.find(a => temps(a.date) > te && temps(a.date) < fin);
    let sortie = null;
    if (manuelle && (!achat || temps(manuelle.date) <= temps(achat.date))) sortie = { id: manuelle.id || null, date: manuelle.date, origine: 'manuel', par: manuelle.par || null, numero_paiement: null };
    else if (achat) sortie = { id: null, date: achat.date, origine: 'automatique', par: null, numero_paiement: achat.numero_paiement == null ? null : achat.numero_paiement };
    return { entree: { id: e.id || null, date: e.date, par: e.par || null, types: Array.isArray(e.types) ? e.types : null, nom: e.nom_dossier || null, numero: e.numero_dossier || null, partenaire: e.partenaire || null, corrections: Array.isArray(e.corrections) ? e.corrections : [] }, sortie };
  });
}

// Fenêtre [debut, fin[ (ISO, UTC) du jour d'HAÏTI « AAAA-MM-JJ » : minuit à minuit heure d'Haïti, heure d'été comprise (Intl, America/Port-au-Prince). null si le jour est illisible.
const FUSEAU = 'America/Port-au-Prince';
const formatParties = new Intl.DateTimeFormat('en-CA', { timeZone: FUSEAU, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const partiesHaiti = (ms) => { const p = {}; for (const x of formatParties.formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = x.value; return p; };
function minuitHaiti(jour) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(jour || ''));
  if (!m) return null;
  const [a, mo, j] = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (const decalage of [5, 4]) { // UTC−5 (hiver) puis UTC−4 (heure d'été)
    const ms = Date.UTC(a, mo - 1, j, decalage);
    const p = partiesHaiti(ms);
    if (`${p.year}-${p.month}-${p.day}` === jour && p.hour === '00' && p.minute === '00') return ms;
  }
  return null;
}
function fenetreJourHaiti(jour) {
  const debut = minuitHaiti(jour);
  if (debut === null) return null;
  const suivant = new Date(Date.parse(`${jour}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const fin = minuitHaiti(suivant);
  return fin === null ? null : { debut: new Date(debut).toISOString(), fin: new Date(fin).toISOString() };
}

// Assemble les lignes de l'écran. dossiers [{ id, nom, numero_dossier }], paiements (non annulés, non supprimés, avec episode_id, date_paiement, fiche_id, mode, numero_paiement),
// episodes [{ id, dossier_id }], fiches [{ id, breakdown }], mouvements [{ dossier_id, ... }]. fenetre { debut, fin } optionnelle : ne compte alors comme « transactions » que celles de la fenêtre.
// inclureSansTransaction (recherche par nom, 28/11) : un dossier qui n'a encore AUCUNE transaction (patient tout juste ajouté) apparaît aussi, avec nb_transactions = 0, pour que l'archiviste puisse le cocher « entré ».
// 09/12 (Esdras : « une colonne pour choisir le type de dossier : enceinte, partenaire, cartable, néo… ») : chaque ligne porte aussi
//  - sexe (« Enceinte » n'est proposé qu'à une fille / femme),
//  - types_archive : les types choisis à la main (tableau, ou null = jamais choisi),
//  - est_partenaire / est_neo : ce que le site sait déjà (un épisode de patient partenaire ; un nouveau-né lié à sa mère) — l'écran s'en sert pour PRÉ-REMPLIR, sans rien enregistrer.
function construireSuivi({ dossiers, episodes, paiements, fiches, mouvements, fenetre, inclureSansTransaction = false, idsForces = new Set() }) {
  const partenaires = new Set((episodes || []).filter(e => e && e.type_patient === 'partenaire').map(e => e.dossier_id));
  const partenaireConnu = new Map(); // dossier_id → nom du partenaire d'un de ses épisodes (sert à PRÉ-REMPLIR la liste, rien n'est enregistré)
  for (const e of episodes || []) { if (e && e.type_patient === 'partenaire' && e.ong_partenaire && !partenaireConnu.has(e.dossier_id)) partenaireConnu.set(e.dossier_id, e.ong_partenaire); }
  const dossierDeEpisode = new Map((episodes || []).map(e => [e.id, e.dossier_id]));
  const ficheParId = new Map((fiches || []).map(f => [f.id, f]));
  const parDossier = new Map();
  const noeud = (id) => { let n = parDossier.get(id); if (!n) { n = { paiements: [], achats: [], mouvements: [] }; parDossier.set(id, n); } return n; };
  for (const p of paiements || []) {
    if (!p || p.annule || p.supprime_le) continue;
    const d = dossierDeEpisode.get(p.episode_id);
    if (!d) continue;
    noeud(d).paiements.push(p);
    if (estAchatMedicament(p, ficheParId.get(p.fiche_id))) noeud(d).achats.push({ date: p.date_paiement, numero_paiement: p.numero_paiement });
  }
  for (const m of mouvements || []) { if (m && !m.annule && m.dossier_id) noeud(m.dossier_id).mouvements.push(m); }
  const dansFenetre = (p) => !fenetre || (temps(p.date_paiement) >= temps(fenetre.debut) && temps(p.date_paiement) < temps(fenetre.fin));
  const lignes = [];
  for (const d of dossiers || []) {
    const n = parDossier.get(d.id) || { paiements: [], achats: [], mouvements: [] };
    const transactions = n.paiements.filter(dansFenetre);
    if (transactions.length === 0 && !inclureSansTransaction && !idsForces.has(d.id)) continue; // dans la liste du jour, seuls les patients qui ont fait une transaction apparaissent
    const derniere = transactions.map(p => temps(p.date_paiement)).filter(Number.isFinite).sort((a, b) => b - a)[0];
    lignes.push({
      dossier_id: d.id, nom: d.nom || '', numero_dossier: d.numero_dossier || null, nb_transactions: transactions.length,
      derniere_transaction: Number.isFinite(derniere) ? new Date(derniere).toISOString() : null,
      sexe: d.sexe || null, types_archive: Array.isArray(d.types_archive) ? d.types_archive : null, est_partenaire: partenaires.has(d.id), partenaire: d.partenaire_archive || null, partenaire_auto: partenaireConnu.get(d.id) || null, est_neo: !!d.mere_dossier_id,
      ...etatDossierPapier(n.mouvements, n.achats), passages: passagesDossierPapier(n.mouvements, n.achats),
    });
  }
  // Dernière transaction d'abord ; les dossiers sans transaction à la fin, par ordre alphabétique.
  return lignes.sort((a, b) => String(b.derniere_transaction || '').localeCompare(String(a.derniere_transaction || '')) || a.nom.localeCompare(b.nom, 'fr'));
}

module.exports = { MODES_SANS_ACHAT, estAchatMedicament, etatDossierPapier, passagesDossierPapier, fenetreJourHaiti, construireSuivi };
