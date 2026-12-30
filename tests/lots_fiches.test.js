// tests/lots_fiches.test.js — Archivage, « Fiches par lot » (30/12, Esdras) : importer, vérifier, enregistrer, rouvrir. Fausse base ; patients INVENTÉS.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const { validerGeste, validerImport, differences } = require('../utils/lotsFiches');
const monter = require('../routes/lotsFiches');

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const estUnVraiUuid = (x) => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const LOT = uuid(1); const A = uuid(11); const B = uuid(12);
const corpsImport = (extra = {}) => ({ id: LOT, numero: '99100', fiches: [{ id: A, nom: 'Exemple', prenom: 'Ana', sexe: 'F', dateAdmission: '22/?/?', immatriculation: '000100001' }, { id: B, nom: 'Fictif', prenom: 'Bob', sexe: 'M' }], ...extra });

function serveur({ droits = ['fiches_lot_gerer'], absente = false } = {}) {
  const tables = { lots_fiches: [], fiches_lot: [] }; const audit = []; let horloge = 0;
  const from = (t) => {
    const filtres = []; let action = 'select'; let corps; let plage;
    const lancer = () => {
      if (absente) return { data: null, error: { code: '42P01', message: `relation "public.${t}" does not exist` } };
      const l = tables[t];
      if (action === 'insert') { if (l.some(x => x.id === corps.id || x.numero === corps.numero)) return { data: null, error: { code: '23505', message: 'doublon' } }; const x = { statut: 'a_verifier', evenements: [], maj_le: ++horloge, ...corps }; l.push(x); return { data: [x], error: null }; }
      if (action === 'upsert') { const n = corps.filter(c => !l.some(x => x.id === c.id)).map(c => ({ verifiee: false, corrections: [], ...c })); l.push(...n); return { data: n, error: null }; }
      let r = l.filter(x => filtres.every(f => f(x)));
      if (action === 'update') r.forEach(x => Object.assign(x, corps, t === 'lots_fiches' ? { maj_le: ++horloge } : {}));
      if (plage) r = r.slice(plage[0], plage[1] + 1);
      return { data: r.map(x => ({ ...x })), error: null };
    };
    const b = { select: () => b, order: () => b, range: (a, z) => { plage = [a, z]; return b; }, eq: (k, v) => { filtres.push(x => x[k] === v); return b; }, insert: (c) => { action = 'insert'; corps = c; return b; }, update: (c) => { action = 'update'; corps = c; return b; }, upsert: (c) => { action = 'upsert'; corps = c; return b; },
      maybeSingle: async () => { const r = lancer(); return { data: (r.data && r.data[0]) || null, error: r.error }; }, then: (ok, ko) => Promise.resolve(lancer()).then(ok, ko) };
    return b;
  };
  const r = {}; const app = {}; for (const m of ['get', 'post', 'patch']) app[m] = (c, f) => { r[`${m.toUpperCase()} ${c.replace('/api/dossiers-papier/lots', '')}`] = f; };
  monter(app, { aPermission: async (_u, d) => droits.includes(d), enregistrerAuditServeur: async (_r, action, d) => audit.push([action, d]), estUnVraiUuid, supabase: { from } });
  const appeler = async (cle, { body = {}, params = {}, rejeu = false, uid = 'u1' } = {}) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(c) { this.corps = c; return this; } };
    await r[cle]({ user: { id: uid, email: `${uid}@exemple.test` }, body, params, query: {}, headers: rejeu ? { 'x-chf-rejeu': '1' } : {} }, res); return res;
  };
  const cocher = (id, body = { verifiee: true }, o = {}) => appeler('PATCH /:id/fiches/:ficheId', { body, params: { id: LOT, ficheId: id }, ...o });
  return { tables, audit, appeler, cocher, routes: r, lot: () => tables.lots_fiches[0], fiche: (id) => tables.fiches_lot.find(f => f.id === id) };
}

test('Validation : champs connus, sexe F ou M, longueurs ; import : numéro en chiffres, au moins un patient, ids uniques', () => {
  assert.match(validerGeste({}).erreur, /Rien/); assert.match(validerGeste({ champs: { lot_id: 'x' } }).erreur, /inconnu/); assert.match(validerGeste({ champs: { sexe: 'X' } }).erreur, /F ou M/);
  assert.match(validerGeste({ champs: { nom: 'x'.repeat(121) } }).erreur, /trop long/); assert.match(validerGeste({ verifiee: 'oui' }).erreur, /illisible/); assert.match(validerGeste({ champs: { constructor: 'x' } }).erreur, /inconnu/);
  assert.deepStrictEqual(validerGeste({ champs: { naissance: ' 2000-01-02 ', residence: '' }, verifiee: true }), { colonnes: { date_naissance: '2000-01-02', residence: null }, verifiee: true });
  assert.deepStrictEqual(differences({ nom: 'A', age: null }, { nom: 'B', age: null }), { colonnes: { nom: 'B' }, avant: { nom: 'A' }, apres: { nom: 'B' } });
  const imp = (e) => validerImport(corpsImport(e), estUnVraiUuid);
  assert.strictEqual(imp().lignes.length, 2); assert.strictEqual(imp().lignes[0].date_admission, '22/?/?'); assert.strictEqual(imp({ numero: '300-399' }).numero, '300-399');
  for (const e of [{ numero: '' }, { numero: 'abc' }, { id: 'x' }, { fiches: [] }, { fiches: null }, { fiches: [{ id: A }, { id: A }] }]) assert.ok(imp(e).erreur, JSON.stringify(e));
  assert.match(imp({ fiches: [{ id: A, nom: 'Ok' }, { id: B, sexe: 'Z' }] }).erreur, /Patient 2/);
});

test('Parcours : importer (jamais vérifié d\'avance), cocher, corriger avec historique, enregistrer seulement si tout est vérifié, rouvrir avec qui et quand', async () => {
  const s = serveur();
  assert.strictEqual((await s.appeler('POST ', { body: corpsImport({ fiches: corpsImport().fiches }) })).code, 201);
  assert.ok(s.tables.fiches_lot.every(f => f.verifiee === false));
  const enregistrer = (body = {}, o = {}) => s.appeler('PATCH /:id/enregistrer', { body, params: { id: LOT }, ...o });
  assert.strictEqual((await enregistrer()).corps.code, 'LOT_INCOMPLET');
  await s.cocher(A);
  const c = await s.cocher(B, { champs: { residence: 'Santo', nom: 'Fictif' }, verifiee: true }, { uid: 'u2' });
  assert.strictEqual(c.corps.fiche.residence, 'Santo'); assert.strictEqual(s.fiche(B).verifiee_par, 'u2@exemple.test');
  assert.deepStrictEqual([s.fiche(B).corrections.length, s.fiche(B).corrections[0].avant, s.fiche(B).corrections[0].apres], [1, { residence: null }, { residence: 'Santo' }], 'le nom inchangé n\'est pas une correction');
  assert.strictEqual((await enregistrer()).code, 200); assert.strictEqual(s.lot().statut, 'verifie'); assert.strictEqual(s.lot().verifie_par, 'u1@exemple.test');
  assert.strictEqual((await enregistrer()).corps.deja_enregistre, true);
  assert.strictEqual((await s.cocher(A, { champs: { nom: 'Autre' } })).corps.code, 'LOT_DEJA_VERIFIE'); assert.strictEqual(s.fiche(A).nom, 'Exemple');
  const r = await s.appeler('PATCH /:id/rouvrir', { params: { id: LOT }, uid: 'u2' });
  assert.strictEqual(r.corps.lot.statut, 'a_verifier'); assert.deepStrictEqual(r.corps.lot.evenements.map(e => [e.action, e.par]), [['enregistre', 'u1@exemple.test'], ['rouvert', 'u2@exemple.test']]);
  assert.ok(s.fiche(A).verifiee && s.fiche(B).verifiee, 'les fiches restent cochées');
  assert.strictEqual((await s.cocher(A, { champs: { nom: 'Autre' }, verifiee: true })).code, 200); assert.strictEqual((await enregistrer()).code, 200);
  assert.deepStrictEqual(s.audit.map(a => a[0]), ['lot_fiches_importe', 'fiche_lot_corrigee', 'lot_fiches_enregistre', 'lot_fiches_rouvert', 'fiche_lot_corrigee', 'lot_fiches_enregistre']);
});

test('Import : le même envoi rejoué ne double rien et garde les vérifications ; un numéro déjà présent est refusé, jamais remplacé', async () => {
  const s = serveur(); await s.appeler('POST ', { body: corpsImport() }); await s.cocher(A);
  assert.strictEqual((await s.appeler('POST ', { body: corpsImport(), rejeu: true })).code, 200);
  assert.strictEqual(s.tables.fiches_lot.length, 2); assert.strictEqual(s.fiche(A).verifiee, true);
  const autre = await s.appeler('POST ', { body: corpsImport({ id: uuid(2), fiches: [{ id: uuid(21), nom: 'Autre' }] }) });
  assert.deepStrictEqual([autre.code, autre.corps.code], [409, 'LOT_DEJA_PRESENT']); assert.strictEqual(s.tables.fiches_lot.length, 2);
});

test('Hors ligne : « Enregistrer » arrivé avant la dernière coche compte les fiches cochées sur l\'appareil ; la correction en retard de la même personne passe, celle d\'une autre non', async () => {
  const s = serveur(); await s.appeler('POST ', { body: corpsImport() });
  const t = (min) => new Date(Date.now() - min * 60000).toISOString();
  await s.cocher(A, { verifiee: true, date: t(10) }, { rejeu: true }); assert.strictEqual(s.fiche(A).verifiee_le, s.fiche(A).verifiee_le && new Date(s.fiche(A).verifiee_le).toISOString());
  assert.strictEqual((await s.appeler('PATCH /:id/enregistrer', { params: { id: LOT }, rejeu: true, body: { fiches: [A], date: t(5) } })).code, 409, 'B n\'est cochée nulle part');
  assert.strictEqual((await s.appeler('PATCH /:id/enregistrer', { params: { id: LOT }, rejeu: true, body: { fiches: [A, B], date: t(5) } })).code, 200);
  assert.strictEqual(s.fiche(B).verifiee, true);
  const correction = { champs: { residence: 'Santo' }, verifiee: true, date: t(6) };
  assert.strictEqual((await s.cocher(B, correction, { rejeu: true, uid: 'u2' })).code, 409);
  assert.strictEqual((await s.cocher(B, correction, { rejeu: true })).code, 200); assert.strictEqual(s.fiche(B).residence, 'Santo');
  assert.strictEqual((await s.cocher(B, { ...correction, date: t(1) }, { rejeu: true })).code, 409, 'un geste fait APRÈS l\'enregistrement est refusé');
});

test('Droits : « fiches_lot_gerer » seulement (archiviste, administrateur) ; pharmacie, direction, PDG et visiteur : rien, même en lecture', async () => {
  for (const [droits, code] of [[['fiches_lot_gerer'], 200], [['dossier_numero_saisir', 'caisse_travailler'], 403], [['direction_voir', 'fiche_patient_modifier'], 403], [['direction_voir'], 403]]) {
    const s = serveur({ droits }); assert.strictEqual((await s.appeler('GET ')).code, code, droits.join());
    if (code === 403) for (const cle of Object.keys(s.routes)) assert.strictEqual((await s.appeler(cle, { params: { id: LOT, ficheId: A }, body: corpsImport() })).code, 403, cle);
  }
});

test('Lecture : la liste sans les fiches, un lot avec ses fiches ; id illisible = 404 ; script SQL pas collé = liste vide, écriture 503', async () => {
  const s = serveur(); await s.appeler('POST ', { body: corpsImport() });
  const l = (await s.appeler('GET ')).corps.lots; assert.deepStrictEqual([l.length, l[0].numero, 'fiches' in l[0]], [1, '99100', false]);
  const un = (await s.appeler('GET /:id', { params: { id: LOT } })).corps.lot; assert.deepStrictEqual(un.fiches.map(f => [f.nom, f.dateAdmission, f.verifiee]), [['Exemple', '22/?/?', false], ['Fictif', '', false]]);
  assert.strictEqual((await s.appeler('GET /:id', { params: { id: 'x' } })).code, 404);
  const vide = serveur({ absente: true }); assert.deepStrictEqual((await vide.appeler('GET ')).corps, { lots: [] });
  const ecrit = await vide.appeler('POST ', { body: corpsImport() }); assert.strictEqual(ecrit.code, 503); assert.match(ecrit.corps.error, /fiches_par_lot\.sql/);
});

test('Droit par défaut : l\'archiviste seul (l\'administrateur a toujours tout)', () => {
  const lignes = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8').split('\n').filter(l => /^\s*\{ role: '/.test(l) && l.includes("'fiches_lot_gerer'"));
  assert.strictEqual(lignes.length, 1); assert.match(lignes[0], /role: 'archiviste'/);
});

test('SQL : seulement deux nouvelles tables, vides, fermées au public ; dépôt public = aucune donnée de patient', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'sql', 'fiches_par_lot.sql'), 'utf8').replace(/--.*$/gm, '');
  for (const t of ['lots_fiches', 'fiches_lot']) { assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${t}`)); assert.match(sql, new RegExp(`ALTER TABLE public\\.${t} ENABLE ROW LEVEL SECURITY`)); }
  assert.doesNotMatch(sql, /\bINSERT INTO\b|\bDELETE FROM\b|\bTRUNCATE\b|\bDROP TABLE\b|CREATE POLICY/i);
});
