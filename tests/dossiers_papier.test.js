// tests/dossiers_papier.test.js — onglet « Archiviste » (28/11, Esdras) : suivi des dossiers papier, « entré » / « sorti » avec qui et quand. Routes extraites de routes/dossiersPapier.js et exécutées sur une fausse base.
const { test } = require('node:test');
const assert = require('node:assert');
const source = require('./serveurSource').lireServeur();
const debut = source.indexOf('const tableDossiersPapierAbsente');
const marqueFin = "res.json({ success: true, mouvement: data });\n});\n";
const fin = source.lastIndexOf(marqueFin);
assert.ok(debut > 0 && fin > debut, 'routes introuvables dans le serveur');
const code = source.slice(debut, fin + marqueFin.length);

function monter({ droits = ['dossier_numero_saisir'], mouvements = [], dossiers = [{ id: 'd1', nom: 'Marie Joseph' }], tableAbsente = false } = {}) {
  const routes = {}; const audit = [];
  const app = { get: (c, f) => { routes['GET ' + c] = f; }, post: (c, f) => { routes['POST ' + c] = f; }, patch: (c, f) => { routes['PATCH ' + c] = f; } };
  const erreurAbsente = { message: 'relation "public.mouvements_dossier_papier" does not exist', code: '42P01' };
  const supabase = {
    from: (table) => {
      const lignes = table === 'dossiers' ? dossiers : mouvements;
      const f = []; let action = 'select'; let corps = null;
      const sansTable = () => table === 'mouvements_dossier_papier' && tableAbsente;
      const c = {
        select: () => c, order: () => c, or: () => c, eq: (k, v) => { f.push(r => r[k] === v); return c; },
        insert: (v) => { action = 'insert'; corps = v; return c; }, update: (v) => { action = 'update'; corps = v; return c; },
        maybeSingle: async () => {
          if (sansTable()) return { data: null, error: erreurAbsente };
          const r = lignes.filter(x => f.every(g => g(x)));
          if (action === 'update') { r.forEach(x => Object.assign(x, corps)); return { data: r[0] || null, error: null }; }
          return { data: r[0] || null, error: null };
        },
        single: async () => {
          if (sansTable()) return { data: null, error: erreurAbsente };
          if (corps.local_id && mouvements.some(m => m.local_id === corps.local_id)) return { data: null, error: { code: '23505', message: 'doublon' } };
          const ligne = { id: 'm' + (mouvements.length + 1), date: '2026-11-28T14:00:00.000Z', annule: false, ...corps }; mouvements.push(ligne); return { data: ligne, error: null };
        },
        then: (ok) => { if (sansTable()) return ok({ data: null, error: erreurAbsente }); return ok({ data: lignes.filter(x => f.every(g => g(x)) && !x.annule), error: null }); },
      };
      return c;
    },
  };
  const aPermission = async (_uid, cle) => droits.includes(cle);
  const lireToutesLesPages = async (fabrique) => { const r = await fabrique(); if (r.error) throw new Error(r.error.message); return r.data; };
  const enregistrerAuditServeur = async (_req, action, d) => { audit.push({ action, d }); };
  const { estRejeu, heureDuPaiement } = require('../utils/heureServeur');
  const { typesValides, partenaireValide } = require('../utils/validationsArchivage');
  new Function('app', 'supabase', 'aPermission', 'lireToutesLesPages', 'enregistrerAuditServeur', 'estRejeu', 'heureDuPaiement', 'typesValides', 'partenaireValide', code)(app, supabase, aPermission, lireToutesLesPages, enregistrerAuditServeur, estRejeu, heureDuPaiement, typesValides, partenaireValide);
  return { routes, mouvements, audit };
}
const reponse = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.corps = b; return r; }; return r; };
const requete = (corps = {}, params = {}, headers = {}) => ({ user: { id: 'u1', email: 'archive@chf.com' }, body: corps, params, headers });

test('Entrée d\'un dossier : une ligne est écrite avec qui et quand (heure du serveur), l\'audit est posé', async () => {
  const { routes, mouvements, audit } = monter();
  const res = reponse();
  await routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'entree', note: '  classé  ', local_id: 'x1' }), res);
  assert.strictEqual(res.code, 201);
  assert.strictEqual(mouvements.length, 1);
  assert.deepStrictEqual([mouvements[0].dossier_id, mouvements[0].type, mouvements[0].par, mouvements[0].par_uid, mouvements[0].note], ['d1', 'entree', 'archive@chf.com', 'u1', 'classé']);
  assert.strictEqual(audit[0].action, 'dossier_papier_entree');
  assert.strictEqual(audit[0].d.nom, 'Marie Joseph');
});

test('Sortie manuelle : même chose, type sortie ; un rejeu hors ligne (même local_id) ne crée pas de doublon', async () => {
  const { routes, mouvements, audit } = monter();
  const r1 = reponse(); await routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'sortie', local_id: 'x2' }), r1);
  assert.strictEqual(r1.code, 201);
  const r2 = reponse(); await routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'sortie', local_id: 'x2' }), r2);
  assert.strictEqual(r2.code, 200); assert.strictEqual(r2.corps.deja_enregistre, true);
  assert.strictEqual(mouvements.length, 1);
  assert.strictEqual(audit.length, 1);
  assert.strictEqual(audit[0].action, 'dossier_papier_sortie');
});

test('Refus : sans droit (403), type invalide, dossier absent ou inconnu', async () => {
  const sans = monter({ droits: ['caisse_travailler'] });
  for (const [cle, req] of [['POST /api/dossiers-papier/mouvements', requete({ dossier_id: 'd1', type: 'entree' })], ['GET /api/dossiers-papier/mouvements', requete()], ['PATCH /api/dossiers-papier/mouvements/:id/annuler', requete({}, { id: 'm1' })]]) {
    const res = reponse(); await sans.routes[cle](req, res); assert.strictEqual(res.code, 403, cle);
  }
  const { routes, mouvements } = monter();
  let res = reponse(); await routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'autre' }), res); assert.strictEqual(res.code, 400);
  res = reponse(); await routes['POST /api/dossiers-papier/mouvements'](requete({ type: 'entree' }), res); assert.strictEqual(res.code, 400);
  res = reponse(); await routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'inconnu', type: 'entree' }), res); assert.strictEqual(res.code, 404);
  assert.strictEqual(mouvements.length, 0);
});

test("23/12 (remarque de Codex, PR 237) : direction_voir seul (PDG, visiteur) LIT l'archivage mais n'y écrit rien : ni coche, ni annulation (types et correction : archivage_dates_figees.test.js)", async () => {
  const lecture = monter({ droits: ['direction_voir'], mouvements: [{ id: 'm1', dossier_id: 'd1', type: 'entree', annule: false, date: '2026-11-28T14:00:00.000Z' }] });
  const lu = reponse(); await lecture.routes['GET /api/dossiers-papier/mouvements'](requete(), lu);
  assert.strictEqual(lu.code, 200);
  const coche = reponse(); await lecture.routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'entree', local_id: 'z1' }), coche);
  const annule = reponse(); await lecture.routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({}, { id: 'm1' }), annule);
  assert.deepStrictEqual([coche.code, annule.code], [403, 403]);
  assert.strictEqual(lecture.mouvements.length, 1); assert.strictEqual(lecture.mouvements[0].annule, false);
  assert.strictEqual(lecture.audit.length, 0);
  // la direction qui modifie les fiches (direction, administrateur) garde le droit d'écrire
  const direction = monter({ droits: ['direction_voir', 'fiche_patient_modifier'] });
  const ok = reponse(); await direction.routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'entree', local_id: 'z2' }), ok);
  assert.strictEqual(ok.code, 201);
});

test('La direction (direction_voir) a aussi le droit ; la lecture ne renvoie pas les mouvements annulés', async () => {
  const { routes } = monter({ droits: ['direction_voir'], mouvements: [{ id: 'a', dossier_id: 'd1', type: 'entree', annule: false }, { id: 'b', dossier_id: 'd1', type: 'sortie', annule: true }] });
  const res = reponse(); await routes['GET /api/dossiers-papier/mouvements'](requete(), res);
  assert.deepStrictEqual(res.corps.map(m => m.id), ['a']);
});

test('Annulation : le mouvement est marqué annulé (qui, quand), jamais effacé ; une 2e annulation répond 404', async () => {
  const { routes, mouvements, audit } = monter({ mouvements: [{ id: 'm1', dossier_id: 'd1', type: 'entree', annule: false }] });
  let res = reponse(); await routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({}, { id: 'm1' }), res);
  assert.strictEqual(res.code, 200);
  assert.strictEqual(mouvements.length, 1);
  assert.deepStrictEqual([mouvements[0].annule, mouvements[0].annule_par, mouvements[0].annule_par_uid], [true, 'archive@chf.com', 'u1']);
  assert.ok(mouvements[0].annule_le);
  assert.strictEqual(audit[0].action, 'dossier_papier_annule');
  res = reponse(); await routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({}, { id: 'm1' }), res);
  assert.strictEqual(res.code, 404);
});

test('Tant que le SQL n\'est pas appliqué : la lecture renvoie une liste vide, l\'écriture répond 503 avec la consigne', async () => {
  const { routes } = monter({ tableAbsente: true });
  let res = reponse(); await routes['GET /api/dossiers-papier/mouvements'](requete(), res); assert.deepStrictEqual(res.corps, []);
  res = reponse(); await routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'entree' }), res);
  assert.strictEqual(res.code, 503); assert.match(res.corps.error, /mouvements_dossier_papier\.sql/);
});

test('Le chemin de l\'argent n\'est pas touché : POST /api/paiements ne mentionne pas les dossiers papier', () => {
  const debutPaiements = source.indexOf("app.post('/api/paiements'");
  const finPaiements = source.indexOf("app.get('/api/depenses-caisse'");
  assert.ok(debutPaiements > 0 && finPaiements > debutPaiements);
  assert.ok(!/dossiers?_papier|dossiers-papier/.test(source.slice(debutPaiements, finPaiements)));
});

test('Le fichier SQL est additif : une table, RLS activée, annulation par marque (pas de suppression)', () => {
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'sql', 'mouvements_dossier_papier.sql'), 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.mouvements_dossier_papier/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.ok(!/DROP |DELETE |ALTER TABLE public\.(dossiers|paiements|episodes|fiches)/i.test(sql), 'rien d\'existant n\'est modifié ni supprimé');
  assert.match(sql, /annule boolean NOT NULL DEFAULT false/);
});

// ===== GET /api/dossiers-papier/suivi : la liste de l'onglet, sur une fausse base à 5 tables =====
const { construireSuivi, fenetreJourHaiti } = require('../utils/suiviDossiersPapier');
const debutSuivi = source.indexOf('const tableDossiersPapierAbsente');
const codeComplet = source.slice(debutSuivi, source.lastIndexOf("res.json({ success: true, mouvement: data });\n});\n") + "res.json({ success: true, mouvement: data });\n});\n".length);

function monterSuivi({ droits = ['dossier_numero_saisir'], base, maintenant = '2026-11-28T20:00:00Z' }) {
  const routes = {};
  const app = { get: (c, f) => { routes['GET ' + c] = f; }, post: () => {}, patch: () => {} };
  const supabase = {
    from: (table) => {
      let lignes = [...(base[table] || [])]; let limite = Infinity;
      const c = {
        select: () => c, order: () => c, or: () => c, limit: (n) => { limite = n; return c; },
        eq: (k, v) => { lignes = lignes.filter(r => r[k] === v); return c; },
        in: (k, vs) => { lignes = lignes.filter(r => vs.includes(r[k])); return c; },
        is: (k, v) => { lignes = lignes.filter(r => (r[k] == null) === (v === null)); return c; },
        gte: (k, v) => { lignes = lignes.filter(r => Date.parse(r[k]) >= Date.parse(v)); return c; },
        lt: (k, v) => { lignes = lignes.filter(r => Date.parse(r[k]) < Date.parse(v)); return c; },
        ilike: (k, motif) => { const re = new RegExp('^' + motif.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i'); lignes = lignes.filter(r => re.test(String(r[k] || ''))); return c; },
        then: (ok) => ok({ data: lignes.filter(r => !('annule' in r) || r.annule === false || r.annule == null || table === 'mouvements_dossier_papier').slice(0, limite), error: null }),
      };
      return c;
    },
  };
  const aPermission = async (_u, cle) => droits.includes(cle);
  const lireToutesLesPages = async (fabrique) => { const r = await fabrique(); if (r.error) throw new Error(r.error.message); return r.data; };
  const lireParLotsDIds = async (ids, fabrique) => (ids.length ? lireToutesLesPages(() => fabrique(ids)) : []);
  new Function('app', 'supabase', 'aPermission', 'lireToutesLesPages', 'lireParLotsDIds', 'enregistrerAuditServeur', 'construireSuivi', 'fenetreJourHaiti', codeComplet)(app, supabase, aPermission, lireToutesLesPages, lireParLotsDIds, async () => {}, construireSuivi, fenetreJourHaiti);
  // 10/12 : la liste d'un jour PASSÉ ne montre que les entrées ; l'horloge est donc fixée (par défaut : le soir du 28/11/2026, heure d'Haïti = « aujourd'hui » pour les tests du 28/11).
  const msMaintenant = Date.parse(maintenant);
  for (const cle of Object.keys(routes)) {
    const f = routes[cle];
    routes[cle] = async (...args) => { const vrai = Date.now; Date.now = () => msMaintenant; try { return await f(...args); } finally { Date.now = vrai; } };
  }
  return routes;
}
const BASE = () => ({
  dossiers: [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '120', fusionne_dans: null }, { id: 'd2', nom: 'Jean Pierre', numero_dossier: '121', fusionne_dans: null }, { id: 'd9', nom: 'Marie Ancienne', numero_dossier: '5', fusionne_dans: 'd1' }],
  episodes: [{ id: 'e1', dossier_id: 'd1', supprime_le: null }, { id: 'e2', dossier_id: 'd2', supprime_le: null }],
  fiches: [{ id: 'f1', breakdown: { med: 300 } }, { id: 'f2', breakdown: { labo: 900 } }],
  paiements: [
    { id: 'p1', numero_paiement: 516, episode_id: 'e1', fiche_id: 'f1', mode: 'cash', date_paiement: '2026-11-28T15:30:00Z', annule: false, supprime_le: null },
    { id: 'p2', numero_paiement: 515, episode_id: 'e2', fiche_id: 'f2', mode: 'cash', date_paiement: '2026-11-28T16:00:00Z', annule: false, supprime_le: null },
    { id: 'p3', numero_paiement: 300, episode_id: 'e2', fiche_id: 'f2', mode: 'cash', date_paiement: '2026-11-20T16:00:00Z', annule: false, supprime_le: null },
  ],
  mouvements_dossier_papier: [{ id: 'm1', dossier_id: 'd1', type: 'entree', date: '2026-11-28T14:00:00Z', par: 'archive@chf.com', annule: false }],
});

const SUIVI = '/api/dossiers-papier/suivi';
const appeler = async (routes, query) => { const res = reponse(); await routes['GET ' + SUIVI]({ user: { id: 'u1' }, query }, res); return res; };

test("Suivi du jour : la liste = les dossiers ENTRÉS ce jour-là par l'archive ; un patient qui a payé à la caisse mais n'est pas dans l'archive n'y est pas ; la sortie automatique vient du médicament acheté après l'entrée", async () => {
  const routes = monterSuivi({ base: BASE() });
  const res = await appeler(routes, { jour: '2026-11-28' });
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(res.corps.lignes.map(l => [l.nom, l.etat]), [['Marie Joseph', 'sorti']], 'Jean Pierre a payé mais l\'archive ne l\'a jamais enregistré : il n\'apparaît pas');
  const marie = res.corps.lignes[0];
  assert.deepStrictEqual([marie.sortie.origine, marie.sortie.numero_paiement, marie.entree.date], ['automatique', 516, '2026-11-28T14:00:00Z']);
});

test("10/12 (Esdras) : les dossiers de la CAISSE ne viennent plus dans l'archivage — ni les patients qui ont payé, ni les dossiers créés ailleurs ; seuls comptent les entrées et les dossiers créés par l'archive (cree_par_archive)", async () => {
  const base = BASE();
  base.dossiers.push({ id: 'd8', nom: 'Paul Cree Caisse', numero_dossier: '140', fusionne_dans: null, date_creation: '2026-11-28T13:00:00Z' });
  base.dossiers.push({ id: 'd7', nom: 'Anne Cree Archive', numero_dossier: '141', fusionne_dans: null, date_creation: '2026-11-28T13:30:00Z', cree_par_archive: true });
  const routes = monterSuivi({ base });
  const res = await appeler(routes, { jour: '2026-11-28' });
  assert.deepStrictEqual(res.corps.lignes.map(l => l.nom).sort(), ['Anne Cree Archive', 'Marie Joseph'], 'créé par la caisse = absent ; créé par l\'archive aujourd\'hui = présent même sans entrée');
  const anne = res.corps.lignes.find(l => l.nom === 'Anne Cree Archive');
  assert.strictEqual(anne.etat, 'pas_entre');
});

test("Suivi : un jour PASSÉ ne montre QUE les dossiers réellement entrés ce jour-là (même un dossier créé par l'archive ce jour-là mais jamais entré n'y est plus) ; un jour sans entrée = liste vide", async () => {
  const base = BASE();
  base.dossiers.push({ id: 'd7', nom: 'Anne Cree Archive', numero_dossier: '141', fusionne_dans: null, date_creation: '2026-11-28T13:30:00Z', cree_par_archive: true });
  base.mouvements_dossier_papier.push({ id: 'm9', dossier_id: 'd1', type: 'entree', date: '2026-11-20T10:00:00Z', par: 'archive@chf.com', annule: false });
  const lendemain = monterSuivi({ base, maintenant: '2026-11-29T20:00:00Z' });
  assert.deepStrictEqual((await appeler(lendemain, { jour: '2026-11-28' })).corps.lignes.map(l => l.nom), ['Marie Joseph']);
  assert.deepStrictEqual((await appeler(lendemain, { jour: '2026-11-20' })).corps.lignes.map(l => l.nom), ['Marie Joseph'], 'jour passé : l\'entrée du 20/11');
  assert.deepStrictEqual((await appeler(lendemain, { jour: '2026-11-01' })).corps.lignes, []);
  const aujourdhui = monterSuivi({ base, maintenant: '2026-11-28T20:00:00Z' });
  assert.deepStrictEqual((await appeler(aujourdhui, { jour: '2026-11-29' })).corps.lignes, [], 'un jour futur sans rien : liste vide');
});

test("Suivi : la RECHERCHE ne trouve que les dossiers de l'archive (créés par elle ou déjà entrés), sans les dossiers fusionnés ni ceux de la caisse ; 2 lettres au moins", async () => {
  const base = BASE();
  base.dossiers.push({ id: 'd7', nom: 'Anne Nouvelle', numero_dossier: '130', fusionne_dans: null, cree_par_archive: true });
  const routes = monterSuivi({ base });
  let res = await appeler(routes, { q: 'mari' });
  assert.deepStrictEqual(res.corps.lignes.map(l => l.nom), ['Marie Joseph'], 'Marie Joseph est entrée dans l\'archive ; le dossier fusionné n\'apparaît pas');
  res = await appeler(routes, { q: '121' });
  assert.deepStrictEqual(res.corps.lignes, [], 'Jean Pierre (n° 121) n\'existe que dans la caisse : introuvable dans l\'archive');
  res = await appeler(routes, { q: 'jean' });
  assert.deepStrictEqual(res.corps.lignes, []);
  res = await appeler(routes, { q: 'nouvelle' });
  assert.deepStrictEqual(res.corps.lignes.map(l => [l.nom, l.nb_transactions, l.etat]), [['Anne Nouvelle', 0, 'pas_entre']], 'un dossier créé par l\'archive se trouve même sans entrée ni transaction');
  res = await appeler(routes, { q: 'm' }); assert.strictEqual(res.code, 400);
});

test('Suivi : refusé sans droit ; l\'archiviste n\'a pas besoin de lire les paiements ; jour illisible = 400', async () => {
  let routes = monterSuivi({ droits: ['caisse_travailler'], base: BASE() });
  let res = reponse(); await routes['GET /api/dossiers-papier/suivi']({ user: { id: 'u1' }, query: { jour: '2026-11-28' } }, res); assert.strictEqual(res.code, 403);
  routes = monterSuivi({ droits: ['dossier_numero_saisir'], base: BASE() }); // l'archiviste : pas de fiche_patient_voir_finances, mais il voit l'état et la date de sortie
  res = reponse(); await routes['GET /api/dossiers-papier/suivi']({ user: { id: 'u1' }, query: { jour: 'hier' } }, res); assert.strictEqual(res.code, 400);
  res = reponse(); await routes['GET /api/dossiers-papier/suivi']({ user: { id: 'u1' }, query: { jour: '2026-11-28' } }, res);
  assert.strictEqual(res.code, 200);
  assert.ok(!JSON.stringify(res.corps).includes('"montant"'), 'aucun montant d\'argent dans la réponse');
});

test("Coche faite hors ligne puis rejouée (X-CHF-Rejeu) : l'heure réelle du geste est gardée, jamais dans le futur ; en direct, l'heure du serveur fait foi", async () => {
  const geste = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  const rejeu = monter(); const r1 = reponse();
  await rejeu.routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'entree', local_id: 'h1', date: geste }, {}, { 'x-chf-rejeu': '1' }), r1);
  assert.strictEqual(r1.code, 201);
  assert.strictEqual(rejeu.mouvements[0].date, geste, "l'heure du geste est gardée au rejeu");
  const futur = monter(); const r2 = reponse();
  await futur.routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'entree', local_id: 'h2', date: new Date(Date.now() + 3600 * 1000).toISOString() }, {}, { 'x-chf-rejeu': '1' }), r2);
  assert.ok(Date.parse(futur.mouvements[0].date) <= Date.now() + 1000, "un geste « dans le futur » est ramené à l'heure du serveur");
  const direct = monter(); const r3 = reponse();
  await direct.routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'entree', local_id: 'h3', date: geste }), r3);
  assert.notStrictEqual(direct.mouvements[0].date, geste, "en direct, la date envoyée par l'appareil est ignorée");
});
