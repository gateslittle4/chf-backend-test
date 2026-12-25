// tests/fermeture_auto_postes.test.js — fermeture automatique des postes de caisse (15/10).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { limiteHabituelle, limiteEffective, sessionsAFermer, fermerPostesExpires, instantHaiti, partiesHaiti } = require('../utils/fermetureAutoPostes');

const iso = (ms) => new Date(ms).toISOString();
// Octobre 2026 : Haïti est en UTC-4 ; décembre : UTC-5.
test("Heure habituelle de fin : jour → 16h d'Haïti ; nuit → 8h d'Haïti le lendemain (ou le même jour si ouverte après minuit) ; l'heure d'hiver est respectée", () => {
  assert.strictEqual(iso(limiteHabituelle({ poste: 'jour', ouvertureISO: '2026-10-14T17:27:50.306Z' })), '2026-10-14T20:00:00.000Z');
  assert.strictEqual(iso(limiteHabituelle({ poste: 'nuit', ouvertureISO: '2026-10-14T20:05:00Z' })), '2026-10-15T12:00:00.000Z');
  assert.strictEqual(iso(limiteHabituelle({ poste: 'nuit', ouvertureISO: '2026-10-15T05:00:00Z' })), '2026-10-15T12:00:00.000Z');
  assert.strictEqual(iso(limiteHabituelle({ poste: 'jour', ouvertureISO: '2026-12-10T14:00:00Z' })), '2026-12-10T21:00:00.000Z');
  assert.strictEqual(limiteHabituelle({ poste: 'jour', ouvertureISO: 'pas une date' }), null);
  assert.deepStrictEqual(partiesHaiti(instantHaiti(2026, 10, 14, 16)).heure, 16);
});

test("« Garder actif » repousse la limite ; une prolongation plus ancienne que l'heure habituelle ne la raccourcit jamais", () => {
  const s = { poste: 'jour', ouvertureISO: '2026-10-15T13:00:00Z' }; // 9h Haïti → fin 16h = 20:00Z
  assert.strictEqual(iso(limiteEffective(s)), '2026-10-15T20:00:00.000Z');
  assert.strictEqual(iso(limiteEffective({ ...s, prolongeJusqua: '2026-10-15T20:10:00Z' })), '2026-10-15T20:10:00.000Z');
  assert.strictEqual(iso(limiteEffective({ ...s, prolongeJusqua: '2026-10-15T15:00:00Z' })), '2026-10-15T20:00:00.000Z');
});

test("sessionsAFermer : seulement les postes ouverts dont la limite est atteinte", () => {
  const ouvert = { id: 'a', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-15T13:00:00Z' };
  const ferme = { id: 'b', statut: 'fermee', poste: 'jour', ouvertureISO: '2026-10-14T13:00:00Z' };
  const t = (z) => new Date(z).getTime();
  assert.deepStrictEqual(sessionsAFermer([ouvert, ferme], t('2026-10-15T19:59:59Z')), []);
  assert.deepStrictEqual(sessionsAFermer([ouvert, ferme], t('2026-10-15T20:00:00Z')).map(x => x.session.id), ['a']);
  assert.deepStrictEqual(sessionsAFermer([{ ...ouvert, prolongeJusqua: '2026-10-15T20:10:00Z' }], t('2026-10-15T20:05:00Z')), []);
});

function faux(items, { erreurEcriture = null, sansFonctionOuvertes = false, reglages = {} } = {}) {
  const ecrit = []; const audits = []; const lectures = { complete: 0, ouvertes: 0 };
  return {
    ecrit, audits, lectures,
    from(table) {
      if (table === 'catalog') return { select: () => ({ eq: (_c, type) => ({ maybeSingle: async () => { if (type === 'parametres') return { data: { items: reglages }, error: null }; lectures.complete++; return { data: { items }, error: null }; } }) }) };
      if (table === 'audit_log') return { insert: async (l) => { audits.push(l); return { error: null }; } };
      throw new Error('table ' + table);
    },
    async rpc(nom, args) {
      if (nom === 'sessions_caisse_ouvertes') {
        if (sansFonctionOuvertes) return { data: null, error: { code: '42883', message: 'function does not exist' } };
        lectures.ouvertes++; return { data: items.filter(s => s.statut === 'ouverte'), error: null };
      }
      ecrit.push([nom, args]); return { data: null, error: erreurEcriture };
    },
  };
}
const silencieux = { log() {}, warn() {} };

test("Le poste oublié d'hier est fermé au réveil, à l'heure de sa LIMITE (pas à l'heure du réveil), argent non compté, avec trace dans le journal", async () => {
  const supabase = faux([
    { id: 'e', uid: 'u1', nom: 'Esdras', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-14T17:27:50.306Z' },
    { id: 't', uid: 'u2', nom: 'Thamar', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-15T15:34:31.239Z' },
  ]);
  const n = await fermerPostesExpires({ supabase, maintenant: () => new Date('2026-10-15T16:55:00Z').getTime(), journal: silencieux });
  assert.strictEqual(n, 1);
  const [nom, args] = supabase.ecrit[0];
  assert.strictEqual(nom, 'definir_champs_catalogue_lot');
  assert.strictEqual(args.p_type, 'sessions_caisse');
  assert.strictEqual(args.p_maj.length, 1);
  assert.strictEqual(args.p_maj[0].id, 'e');
  const c = args.p_maj[0].champs;
  assert.strictEqual(c.fermetureISO, '2026-10-14T20:00:00.000Z');
  assert.strictEqual(c.statut, 'fermee');
  assert.strictEqual(c.fermetureAuto, true);
  assert.strictEqual(c.comptantRemis, null);
  assert.strictEqual(c.fondConserve, null);
  assert.match(c.justification, /Fermeture automatique/);
  assert.strictEqual(supabase.audits.length, 1);
  assert.strictEqual(supabase.audits[0].action, 'fermeture_auto_session_caisse');
  assert.strictEqual(supabase.audits[0].details.caissier, 'Esdras');
});

test("Rien à fermer → aucune écriture ; une erreur d'écriture ne lève jamais et ne journalise pas de fausse fermeture", async () => {
  const rien = faux([{ id: 't', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-15T15:34:31Z' }]);
  assert.strictEqual(await fermerPostesExpires({ supabase: rien, maintenant: () => new Date('2026-10-15T16:00:00Z').getTime(), journal: silencieux }), 0);
  assert.strictEqual(rien.ecrit.length, 0);
  const panne = faux([{ id: 'e', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-14T17:00:00Z' }], { erreurEcriture: { message: 'boum' } });
  assert.strictEqual(await fermerPostesExpires({ supabase: panne, maintenant: () => new Date('2026-10-15T16:00:00Z').getTime(), journal: silencieux }), 0);
  assert.strictEqual(panne.audits.length, 0);
});

test("server.js : vérification chaque minute ET au réveil du serveur", () => {
  const src = require('./serveurSource').lireServeur();
  assert.match(src, /cron\.schedule\('\* \* \* \* \*', \(\) => \{ fermerPostesExpires\(\{ supabase \}\); \}\);/);
  assert.match(src, /setTimeout\(\(\) => \{ fermerPostesExpires\(\{ supabase \}\); \}, 20000\)\.unref\(\);/);
});

test("La fermeture automatique ne lit QUE les postes ouverts (la liste complète grossit sans fin et est relue chaque minute)", async () => {
  const supabase = faux([
    { id: 'vieux', statut: 'fermee', poste: 'jour', ouvertureISO: '2026-10-01T13:00:00Z' },
    { id: 'e', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-14T17:27:50.306Z' },
  ]);
  const n = await fermerPostesExpires({ supabase, maintenant: () => new Date('2026-10-15T16:55:00Z').getTime(), journal: silencieux });
  assert.strictEqual(n, 1);
  assert.deepStrictEqual(supabase.lectures, { complete: 0, ouvertes: 1 }, 'aucune lecture de la liste complète');
});

test("Tant que la fonction SQL n'existe pas en base, on retombe sur l'ancienne lecture complète : un poste oublié est quand même fermé", async () => {
  const supabase = faux([{ id: 'e', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-14T17:27:50.306Z' }], { sansFonctionOuvertes: true });
  const n = await fermerPostesExpires({ supabase, maintenant: () => new Date('2026-10-15T16:55:00Z').getTime(), journal: silencieux });
  assert.strictEqual(n, 1);
  assert.strictEqual(supabase.lectures.complete, 1);
});

test("28/10 : les heures de fin de poste se règlent dans Paramètres (heureFinPosteJour / heureFinPosteNuit) ; sans réglage, 16h et 8h comme avant", async () => {
  const { heuresFinPoste } = require('../utils/reglagesDirection');
  assert.deepStrictEqual(heuresFinPoste({}), { jour: 16, nuit: 8 });
  assert.deepStrictEqual(heuresFinPoste({ heureFinPosteJour: 18, heureFinPosteNuit: 7 }), { jour: 18, nuit: 7 });
  for (const mauvais of [24, -1, 7.5, 'abc', null, '']) assert.deepStrictEqual(heuresFinPoste({ heureFinPosteJour: mauvais, heureFinPosteNuit: mauvais }), { jour: 16, nuit: 8 }, `valeur invalide ${mauvais}`);
  const s = { poste: 'jour', ouvertureISO: '2026-10-14T17:27:50.306Z' }; // 13h27 Haïti
  assert.strictEqual(iso(limiteHabituelle(s, { jour: 18, nuit: 8 })), '2026-10-14T22:00:00.000Z', 'jour jusqu\'à 18h Haïti');
  assert.strictEqual(iso(limiteHabituelle({ poste: 'nuit', ouvertureISO: '2026-10-14T20:05:00Z' }, { jour: 16, nuit: 7 })), '2026-10-15T11:00:00.000Z', 'nuit jusqu\'à 7h Haïti');
  // Fermeture réelle avec le réglage : à 17h Haïti (21:00Z) le poste de jour reste ouvert si la direction a mis 18h, mais il est fermé avec l'heure par défaut.
  const ouvert = [{ id: 'e', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-14T17:27:50.306Z' }];
  const tard = faux(ouvert, { reglages: { heureFinPosteJour: 18 } });
  assert.strictEqual(await fermerPostesExpires({ supabase: tard, maintenant: () => new Date('2026-10-14T21:00:00Z').getTime(), journal: silencieux }), 0);
  assert.strictEqual(await fermerPostesExpires({ supabase: tard, maintenant: () => new Date('2026-10-14T22:00:00Z').getTime(), journal: silencieux }), 1);
  assert.strictEqual(tard.ecrit[0][1].p_maj[0].champs.fermetureISO, '2026-10-14T22:00:00.000Z', 'fermée à l\'heure réglée, pas à l\'heure du réveil');
  const defaut = faux(ouvert);
  assert.strictEqual(await fermerPostesExpires({ supabase: defaut, maintenant: () => new Date('2026-10-14T21:00:00Z').getTime(), journal: silencieux }), 1);
});

test("28/10 : aucun poste ouvert → aucune lecture des réglages (la vérification tourne chaque minute)", async () => {
  const supabase = faux([{ id: 'v', statut: 'fermee', poste: 'jour', ouvertureISO: '2026-10-01T13:00:00Z' }]);
  assert.strictEqual(await fermerPostesExpires({ supabase, maintenant: () => Date.now(), journal: silencieux }), 0);
});

test("28/10 : fermeture automatique coupée dans Paramètres (fermetureAutoPostes = false) → AUCUN poste n'est fermé, même très en retard ; sans réglage ou réglage illisible, elle reste active", async () => {
  const { fermetureAutoActive } = require('../utils/reglagesDirection');
  assert.strictEqual(fermetureAutoActive({}), true);
  assert.strictEqual(fermetureAutoActive(undefined), true);
  for (const illisible of ['false', 0, null, 'non']) assert.strictEqual(fermetureAutoActive({ fermetureAutoPostes: illisible }), true, `valeur ${JSON.stringify(illisible)} : reste active`);
  assert.strictEqual(fermetureAutoActive({ fermetureAutoPostes: false }), false);
  const ouvert = [{ id: 'e', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-10-14T17:27:50.306Z' }];
  const manuel = faux(ouvert, { reglages: { fermetureAutoPostes: false } });
  assert.strictEqual(await fermerPostesExpires({ supabase: manuel, maintenant: () => new Date('2026-10-20T12:00:00Z').getTime(), journal: silencieux }), 0, 'six jours de retard : rien n\'est fermé');
  assert.strictEqual(manuel.ecrit.length, 0, 'aucune écriture');
  assert.strictEqual(manuel.audits.length, 0, 'aucune ligne de journal');
  const auto = faux(ouvert, { reglages: { fermetureAutoPostes: true } });
  assert.strictEqual(await fermerPostesExpires({ supabase: auto, maintenant: () => new Date('2026-10-20T12:00:00Z').getTime(), journal: silencieux }), 1, 'activée : le poste oublié est fermé');
});

// ---------- 02/12 : un poste n'est jamais fermé AVANT sa dernière opération ----------
// Cas réel : fin du poste Jour passée à 17h ; le poste de la caissière ouvert le 30/11 à 16:00:39 (limite d'avant : le lendemain 16h) est devenu « expiré » au 30/11 17:00 et a été fermé À CETTE DATE,
// alors qu'elle avait encaissé jusqu'au lendemain 14:37 : 25 ventes (40 450 Gdes) n'étaient plus dans aucun poste.
function fauxAvecOperations(items, tables, { reglages = {} } = {}) {
  const base = faux(items, { reglages });
  const fromBase = base.from.bind(base);
  base.from = (table) => {
    if (!tables[table]) return fromBase(table);
    const filtres = []; let colTri = null;
    const q = {
      select() { return q; },
      eq(c, v) { filtres.push((r) => r[c] === v); return q; },
      gte(c, v) { filtres.push((r) => String(r[c]) >= v); return q; },
      is(c, v) { filtres.push((r) => (r[c] ?? null) === v); return q; },
      order(c) { colTri = c; return q; },
      limit(n) { return Promise.resolve({ data: tables[table].filter(r => filtres.every(f => f(r))).sort((a, b) => String(b[colTri]).localeCompare(String(a[colTri]))).slice(0, n).map(r => ({ [colTri]: r[colTri] })), error: null }); },
    };
    return q;
  };
  return base;
}
const SESSION_ESTHERLINE = { id: 'est', uid: 'u-est', nom: 'estherline', statut: 'ouverte', poste: 'jour', ouvertureISO: '2026-11-30T21:00:39.226Z' };
const MAINTENANT_INCIDENT = new Date('2026-12-02T09:25:00Z').getTime(); // le serveur s'aperçoit de la nouvelle limite le 02/12 à 04:25 (Haïti)
const REGL_17H = { heureFinPosteJour: 17, heureFinPosteNuit: 9 };

test('Cas réel : limite reculée au 30/11 17:00 par le nouveau réglage, mais la caissière a encaissé jusqu\'au 01/12 14:37 → fermé à sa DERNIÈRE opération (+1 s), pas la veille', async () => {
  const supabase = fauxAvecOperations([SESSION_ESTHERLINE], { paiements: [
    { traite_par_uid: 'u-est', date_paiement: '2026-11-30T21:30:00.000Z', supprime_le: null },
    { traite_par_uid: 'u-est', date_paiement: '2026-11-30T22:06:00.000Z', supprime_le: null },
    { traite_par_uid: 'u-est', date_paiement: '2026-12-01T19:37:05.500Z', supprime_le: null },
    { traite_par_uid: 'u-autre', date_paiement: '2026-12-02T08:00:00.000Z', supprime_le: null }, // une autre personne : ne compte pas
    { traite_par_uid: 'u-est', date_paiement: '2026-12-02T08:30:00.000Z', supprime_le: '2026-12-02T08:31:00Z' }, // à la corbeille : ne compte pas
  ] }, { reglages: REGL_17H });
  assert.strictEqual(await fermerPostesExpires({ supabase, maintenant: () => MAINTENANT_INCIDENT, journal: silencieux }), 1);
  const champs = supabase.ecrit[0][1].p_maj[0].champs;
  assert.strictEqual(champs.fermetureISO, '2026-12-01T19:37:06.500Z', 'dernière opération + 1 s');
  assert.strictEqual(champs.comptantRemis, null); assert.strictEqual(champs.fermetureAuto, true);
  assert.match(champs.justification, /dernière opération/);
  assert.strictEqual(supabase.audits[0].details.fermeture, '2026-12-01T19:37:06.500Z');
  assert.strictEqual(supabase.audits[0].details.limite, '2026-11-30T22:00:00.000Z');
  assert.strictEqual(supabase.audits[0].details.ajustee_derniere_operation, true);
});

test('Marche normale : dernière opération AVANT la limite → fermeture exactement à la limite, comme avant (aucun changement)', async () => {
  const supabase = fauxAvecOperations([{ ...SESSION_ESTHERLINE, ouvertureISO: '2026-12-01T13:08:00.000Z' }], { paiements: [{ traite_par_uid: 'u-est', date_paiement: '2026-12-01T20:59:00.000Z', supprime_le: null }] });
  assert.strictEqual(await fermerPostesExpires({ supabase, maintenant: () => new Date('2026-12-01T21:00:30Z').getTime(), journal: silencieux }), 1);
  assert.strictEqual(supabase.ecrit[0][1].p_maj[0].champs.fermetureISO, '2026-12-01T21:00:00.000Z');
  assert.ok(!/dernière opération/.test(supabase.ecrit[0][1].p_maj[0].champs.justification));
  assert.strictEqual(supabase.audits[0].details.ajustee_derniere_operation, undefined);
});

test('Aucune opération dans le poste → la limite ; autres revenus et sorties de caisse ACCORDÉES comptent aussi (une sortie refusée non)', async () => {
  const sans = fauxAvecOperations([SESSION_ESTHERLINE], { paiements: [], autres_revenus: [], depenses_caisse: [] }, { reglages: REGL_17H });
  await fermerPostesExpires({ supabase: sans, maintenant: () => MAINTENANT_INCIDENT, journal: silencieux });
  assert.strictEqual(sans.ecrit[0][1].p_maj[0].champs.fermetureISO, '2026-11-30T22:00:00.000Z');
  const avec = fauxAvecOperations([SESSION_ESTHERLINE], { paiements: [{ traite_par_uid: 'u-est', date_paiement: '2026-11-30T22:30:00.000Z', supprime_le: null }],
    autres_revenus: [{ caissier_uid: 'u-est', date_revenu: '2026-12-01T15:00:00.000Z' }],
    depenses_caisse: [{ caissier_uid: 'u-est', date_reponse: '2026-12-01T16:00:00.000Z', statut: 'accorde' }, { caissier_uid: 'u-est', date_reponse: '2026-12-01T18:00:00.000Z', statut: 'refuse' }] }, { reglages: REGL_17H });
  await fermerPostesExpires({ supabase: avec, maintenant: () => MAINTENANT_INCIDENT, journal: silencieux });
  assert.strictEqual(avec.ecrit[0][1].p_maj[0].champs.fermetureISO, '2026-12-01T16:00:01.000Z', 'la sortie accordée de 16:00 est la dernière opération ; la refusée de 18:00 ne compte pas');
});

test('Lecture des opérations impossible (table en panne) → la limite, jamais d\'échec de la fermeture ; la fermeture n\'est jamais plus tardive que « maintenant »', async () => {
  const panne = fauxAvecOperations([SESSION_ESTHERLINE], {}, { reglages: REGL_17H }); // aucune table d'opérations : le faux lève « table paiements »
  assert.strictEqual(await fermerPostesExpires({ supabase: panne, maintenant: () => MAINTENANT_INCIDENT, journal: silencieux }), 1);
  assert.strictEqual(panne.ecrit[0][1].p_maj[0].champs.fermetureISO, '2026-11-30T22:00:00.000Z');
  const { dateDeFermeture } = require('../utils/fermetureAutoPostes');
  const futur = fauxAvecOperations([], { paiements: [{ traite_par_uid: 'u-est', date_paiement: '2026-12-09T00:00:00.000Z', supprime_le: null }] });
  const r = await dateDeFermeture(futur, SESSION_ESTHERLINE, Date.parse('2026-11-30T22:00:00Z'), MAINTENANT_INCIDENT);
  assert.strictEqual(r.fermeture, MAINTENANT_INCIDENT, 'plafonné à maintenant');
});

// 25/12 — cas réel : poste Jour ouvert le 23/12 à 18:25 (Haïti), fin du Jour réglée à 17h. Avant : limite le 25/12 17h (« + 36 h » sautait un jour). Attendu : le lendemain 24/12 17h.
test("Poste Jour ouvert APRÈS l'heure de fin : fermé à l'heure de fin du LENDEMAIN, pas du surlendemain", () => {
  const ouvertLeSoir = { poste: 'jour', statut: 'ouverte', ouvertureISO: '2026-12-23T23:25:21.556Z' };
  assert.strictEqual(iso(limiteHabituelle(ouvertLeSoir, { jour: 17, nuit: 9 })), '2026-12-24T22:00:00.000Z', '24/12 17h Haïti');
  assert.strictEqual(iso(limiteHabituelle(ouvertLeSoir)), '2026-12-24T21:00:00.000Z', 'réglage d\'origine 16h : 24/12 16h Haïti');
  assert.strictEqual(iso(limiteHabituelle({ poste: 'jour', ouvertureISO: '2026-12-31T23:00:00Z' }, { jour: 17, nuit: 9 })), '2027-01-01T22:00:00.000Z', 'passage d\'année');
  assert.strictEqual(iso(limiteHabituelle({ poste: 'jour', ouvertureISO: '2026-11-30T21:00:39Z' }, { jour: 16, nuit: 8 })), '2026-12-01T21:00:00.000Z', 'ouvert à 16:00:39 → le lendemain 16h');
  assert.strictEqual(iso(limiteHabituelle({ poste: 'nuit', ouvertureISO: '2026-12-23T23:25:21.556Z' }, { jour: 17, nuit: 9 })), '2026-12-24T14:00:00.000Z', 'la nuit ne change pas');
  // Le 25/12 à 8h, ce poste est désormais à fermer (il ne l'était qu'à partir du 25/12 17h avant).
  assert.strictEqual(sessionsAFermer([ouvertLeSoir], new Date('2026-12-25T13:00:00Z').getTime(), { jour: 17, nuit: 9 }).length, 1);
});
