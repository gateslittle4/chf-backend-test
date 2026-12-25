// utils/fermetureAutoPostes.js — fermeture AUTOMATIQUE des postes de caisse (15/10, Esdras : « que le poste ne reste pas ouvert : de 8h à 16h, de 16h à 8h,
// demander de le garder actif 15, 10, 5 min avant, si la personne dit de le garder, redemander toutes les 10 minutes, sans réponse le poste se ferme tout seul »).
//
// Règle (la MÊME est dans chf-app2/utils/sessionsCaisse.js, côté écran) :
//   - heure habituelle de fin, en heure d'HAÏTI : poste jour 16h, poste nuit 8h (la première après l'ouverture) ;
//   - « Garder actif » écrit session.prolongeJusqua = limite + 10 min ; la limite effective est la plus tardive des deux ;
//   - passé la limite effective, le serveur ferme le poste : fermetureISO = la limite (l'heure à laquelle il aurait dû se fermer, pas l'heure du réveil du serveur,
//     qui peut être bien plus tard), argent NON compté (comptantRemis/fondConserve null, fermetureAuto: true) — aucun chiffre n'est inventé.
const { lireReglagesDirection, heuresFinPoste, fermetureAutoActive } = require('./reglagesDirection');
const FUSEAU_HAITI = 'America/Port-au-Prince';
const HEURE_FIN = { jour: 16, nuit: 8 }; // valeurs d'origine ; la direction les règle dans Paramètres (heureFinPosteJour / heureFinPosteNuit, voir utils/reglagesDirection.js) et elles arrivent ici en paramètre `heures`
const PROLONGATION_MS = 10 * 60 * 1000;

// Parties de date/heure d'un instant, en heure d'Haïti.
function partiesHaiti(ms) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: FUSEAU_HAITI, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { an: +p.year, mois: +p.month, jour: +p.day, heure: +p.hour, minute: +p.minute, seconde: +p.second };
}

// L'instant (ms) où il est `heure`:00 à Haïti ce jour-là (an, mois, jour) — sans décalage fixe : Haïti change d'heure (UTC-5 / UTC-4).
function instantHaiti(an, mois, jour, heure) {
  let ms = Date.UTC(an, mois - 1, jour, heure, 0, 0);
  for (let i = 0; i < 3; i++) {
    const p = partiesHaiti(ms);
    const ecartMin = (Date.UTC(an, mois - 1, jour, heure, 0, 0) - Date.UTC(p.an, p.mois - 1, p.jour, p.heure, p.minute, p.seconde)) / 60000;
    if (ecartMin === 0) break;
    ms += ecartMin * 60000;
  }
  return ms;
}

// Heure habituelle de fin (ms) : la première heure de fin (16h pour jour, 8h pour nuit, heure d'Haïti) STRICTEMENT après l'ouverture.
function limiteHabituelle(session, heures = HEURE_FIN) {
  const ouverture = new Date(session && session.ouvertureISO).getTime();
  const heureFin = heures[session && session.poste] ?? heures.jour;
  if (!Number.isFinite(ouverture)) return null;
  const p = partiesHaiti(ouverture);
  let fin = instantHaiti(p.an, p.mois, p.jour, heureFin);
  // 25/12 : ouvert APRÈS l'heure de fin du jour (ex. poste Jour ouvert à 18:25, fin 17h) → l'heure de fin du LENDEMAIN (date d'Haïti + 1 jour). Avant : « + 36 h » sautait un jour
  // dès que l'heure de fin était l'après-midi (17h + 36 h = le surlendemain 5h → fermeture le surlendemain 17h, ~47 h après l'ouverture). Cas réel : poste ouvert le 23/12 à 18:25, resté ouvert jusqu'au 25/12 17h.
  if (fin <= ouverture) { const d = new Date(Date.UTC(p.an, p.mois - 1, p.jour + 1)); fin = instantHaiti(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), heureFin); }
  return fin;
}

// Limite effective : la plus tardive entre l'heure habituelle et la prolongation demandée.
function limiteEffective(session, heures = HEURE_FIN) {
  const base = limiteHabituelle(session, heures);
  if (base === null) return null;
  const prolonge = new Date(session.prolongeJusqua).getTime();
  return Number.isFinite(prolonge) ? Math.max(base, prolonge) : base;
}

function sessionsAFermer(sessions, maintenantMs, heures = HEURE_FIN) {
  return (sessions || []).filter(s => s && s.statut === 'ouverte').map(s => ({ session: s, limite: limiteEffective(s, heures) }))
    .filter(x => x.limite !== null && maintenantMs >= x.limite);
}

// Lit les postes OUVERTS seulement (fonction SQL sessions_caisse_ouvertes, sql/croissance_index_et_postes_ouverts.sql) : la liste complète des sessions grossit sans fin et
// cette lecture a lieu chaque minute. Tant que la fonction n'existe pas en base, ou si elle échoue, on retombe sur l'ancienne lecture complète — jamais de poste oublié ouvert pour ça.
// Renvoie la liste, ou null si rien n'est lisible (déjà journalisé).
async function lireSessionsOuvertes(supabase, journal) {
  try {
    const { data, error } = await supabase.rpc('sessions_caisse_ouvertes');
    if (!error && Array.isArray(data)) return data;
  } catch (_) { /* repli ci-dessous */ }
  const { data: ligne, error } = await supabase.from('catalog').select('items').eq('type', 'sessions_caisse').maybeSingle();
  if (error) { if (error.code !== '42P01') journal.warn('Fermeture auto des postes : lecture impossible — ' + error.message); return null; }
  return (ligne && ligne.items) || [];
}

// 02/12 : jamais fermer un poste AVANT sa dernière opération. Cas réel : la direction a mis la fin du poste Jour à 17h ; le poste d'une caissière ouvert le 30/11 à 16:00:39 (limite d'origine : le lendemain 16h) a alors vu sa limite
// « reculer » au 30/11 17:00, déjà passée depuis longtemps — le poste a été fermé À CETTE DATE alors qu'elle avait encaissé jusqu'au lendemain après-midi : 25 ventes (40 450 Gdes) n'étaient plus dans aucun poste.
// Règle : fermeture = la plus tardive entre la limite et la dernière opération de la personne dans ce poste (paiement, autre revenu, sortie de caisse accordée) + 1 s. En marche normale (le serveur ferme à la minute de la limite,
// plus aucune vente possible ensuite) la dernière opération est avant la limite : rien ne change. Lecture impossible : on garde la limite (comportement d'avant), jamais d'échec.
const MARGE_MS = 1000;
async function derniereOperation(supabase, session) {
  if (!supabase || !session || !session.uid || !session.ouvertureISO) return null;
  const sources = [
    { table: 'paiements', uid: 'traite_par_uid', date: 'date_paiement', nulle: 'supprime_le' },
    { table: 'autres_revenus', uid: 'caissier_uid', date: 'date_revenu' },
    { table: 'depenses_caisse', uid: 'caissier_uid', date: 'date_reponse', egal: ['statut', 'accorde'] },
  ];
  let meilleur = null;
  for (const src of sources) {
    try {
      let q = supabase.from(src.table).select(src.date).eq(src.uid, session.uid).gte(src.date, session.ouvertureISO);
      if (src.egal) q = q.eq(src.egal[0], src.egal[1]);
      if (src.nulle) q = q.is(src.nulle, null);
      const { data, error } = await q.order(src.date, { ascending: false }).limit(1);
      if (error || !Array.isArray(data) || data.length === 0) continue;
      const t = Date.parse(data[0][src.date]);
      if (Number.isFinite(t) && (meilleur === null || t > meilleur)) meilleur = t;
    } catch (_) { /* lecture impossible : on garde la limite */ }
  }
  return meilleur;
}
// → { fermeture (ms), ajustee: bool }
async function dateDeFermeture(supabase, session, limite, maintenantMs) {
  const derniere = await derniereOperation(supabase, session);
  if (derniere === null || derniere + MARGE_MS <= limite) return { fermeture: limite, ajustee: false };
  return { fermeture: Math.min(derniere + MARGE_MS, Math.max(limite, maintenantMs)), ajustee: true };
}

// Ferme tous les postes expirés. Relit la liste juste avant d'écrire. Ne lève jamais : renvoie le nombre de postes fermés.
async function fermerPostesExpires({ supabase, maintenant = () => Date.now(), journal = console }) {
  try {
    const sessions = await lireSessionsOuvertes(supabase, journal);
    if (sessions === null) return 0;
    if (!sessions.some(x => x && x.statut === 'ouverte')) return 0; // aucun poste ouvert : rien à lire de plus (cette fonction tourne chaque minute)
    const reglages = await lireReglagesDirection(supabase);
    if (!fermetureAutoActive(reglages)) return 0; // 28/10 : fermeture manuelle — chaque personne ferme son poste après avoir compté l'argent, rien n'est fermé tout seul
    const aFermer = sessionsAFermer(sessions, maintenant(), heuresFinPoste(reglages));
    if (aFermer.length === 0) return 0;
    const fins = await Promise.all(aFermer.map(({ session, limite }) => dateDeFermeture(supabase, session, limite, maintenant())));
    const maj = aFermer.map(({ session }, i) => ({ id: session.id, champs: {
      fermetureISO: new Date(fins[i].fermeture).toISOString(), comptantRemis: null, fondConserve: null, statut: 'fermee', fermetureAuto: true,
      justification: "Fermeture automatique : aucune réponse à « garder le poste actif ? » — argent non compté." + (fins[i].ajustee ? " Fermé à l'heure de la dernière opération de la personne (elle avait continué après l'heure limite)." : ''),
    } }));
    const { error: erreurEcriture } = await supabase.rpc('definir_champs_catalogue_lot', { p_type: 'sessions_caisse', p_maj: maj });
    if (erreurEcriture) { journal.warn('Fermeture auto des postes : écriture impossible — ' + erreurEcriture.message); return 0; }
    for (const [i, { session, limite }] of aFermer.entries()) {
      try {
        await supabase.from('audit_log').insert({
          id: require('node:crypto').randomUUID(), action: 'fermeture_auto_session_caisse', effectue_par: 'système', effectue_par_uid: null,
          details: { poste: session.poste, caissier: session.nom, uid: session.uid, ouverture: session.ouvertureISO, fermeture: new Date(fins[i].fermeture).toISOString(), ...(fins[i].ajustee ? { limite: new Date(limite).toISOString(), ajustee_derniere_operation: true } : {}) },
          date: new Date(maintenant()).toISOString(),
        });
      } catch (e) { journal.warn('Audit de fermeture auto non enregistré : ' + e.message); }
    }
    journal.log(`🔒 ${aFermer.length} poste(s) de caisse fermé(s) automatiquement.`);
    return aFermer.length;
  } catch (e) {
    journal.warn('Fermeture auto des postes : ' + e.message);
    return 0;
  }
}

module.exports = { derniereOperation, dateDeFermeture, FUSEAU_HAITI, PROLONGATION_MS, partiesHaiti, instantHaiti, limiteHabituelle, limiteEffective, sessionsAFermer, fermerPostesExpires };
