// tests/verification_comptable.test.js — DOUBLE VÉRIFICATION des transactions par le comptable (16/12, Esdras). La VRAIE route (routes/caisse.js) contre un faux Supabase en mémoire.
// Règles : droit « transactions_verifier » ; jamais ses propres transactions (règle des deux personnes) ; pas d'annulée ; pas deux fois ; retirer = seulement son auteur (ou un administrateur) ; audit à chaque appel.
const { test } = require('node:test');
const assert = require('node:assert');
const { creerFauxSupabase } = require('./aides/fauxSupabase');

const U = (n) => `00000000-0000-4000-8000-00000000000${n}`; // uuid valides
function monter({ role = 'comptable', droits = ['transactions_verifier'], uid = 'moi' } = {}) {
  const routes = {};
  const app = new Proxy({}, { get: (_, m) => (chemin, ...h) => { routes[`${String(m).toUpperCase()} ${chemin}`] = h[h.length - 1]; } });
  const audits = [];
  const supabase = creerFauxSupabase({
    users: [{ id: 'moi', role, active: true }],
    paiements: [
      { id: U(1), traite_par_uid: 'caissiere', annule: false, numero_paiement: 11, montant: 500 },
      { id: U(2), traite_par_uid: 'moi', annule: false, numero_paiement: 12, montant: 300 },
      { id: U(3), traite_par_uid: 'caissiere', annule: true, numero_paiement: 13, montant: 100 },
      { id: U(4), traite_par_uid: 'caissiere', annule: false, numero_paiement: 14, montant: 200, verifie_le: '2026-12-10T10:00:00Z', verifie_par: 'autre@chf.com', verifie_par_uid: 'autre' },
      { id: U(5), traite_par_uid: 'caissiere', annule: false, numero_paiement: 15, montant: 250, verifie_le: '2026-12-11T10:00:00Z', verifie_par: 'moi@chf.com', verifie_par_uid: 'moi' },
    ],
  });
  require('../routes/caisse.js')(app, { aPermission: async (_, d) => droits.includes(d), calculerSoldeDepot: () => ({}), enregistrerAuditServeur: async (_, a, d) => { audits.push({ a, d }); }, estUnVraiUuid: (x) => /^[0-9a-f-]{36}$/.test(String(x)), lireToutesLesPages: async () => [], supabase, synchroListes: {} });
  const appeler = async (corps) => { let statut = 200; let json; const res = { status(s) { statut = s; return this; }, json(j) { json = j; return this; } }; await routes['PATCH /api/paiements/verifier']({ params: {}, body: corps, user: { id: uid, email: `${uid}@chf.com` } }, res); return { statut, json }; };
  return { appeler, audits, p: (id) => supabase.tables.paiements.find(x => x.id === id) };
}

test("Sans le droit « transactions_verifier » : 403, rien n'est modifié", async () => {
  const m = monter({ droits: [] });
  const r = await m.appeler({ ids: [U(1)] });
  assert.strictEqual(r.statut, 403); assert.strictEqual(m.p(U(1)).verifie_le, undefined); assert.strictEqual(m.audits.length, 0);
});

test("Vérifier : qui et quand sont enregistrés ; ses propres transactions, les annulées et les déjà vérifiées sont IGNORÉES avec leur raison ; une ligne d'audit", async () => {
  const m = monter();
  const r = await m.appeler({ ids: [U(1), U(2), U(3), U(4), U(9)] });
  assert.strictEqual(r.statut, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.faites, 1);
  assert.deepStrictEqual(Object.fromEntries(r.json.ignorees.map(x => [x.id, x.raison])), { [U(2)]: 'encaissée par toi-même', [U(3)]: 'annulée', [U(4)]: 'déjà vérifiée', [U(9)]: 'introuvable' });
  const v = m.p(U(1)); assert.strictEqual(v.verifie_par, 'moi@chf.com'); assert.strictEqual(v.verifie_par_uid, 'moi'); assert.ok(Date.parse(v.verifie_le) > 0);
  assert.strictEqual(m.p(U(2)).verifie_le, undefined, 'la sienne : jamais');
  assert.strictEqual(m.p(U(4)).verifie_par, 'autre@chf.com', 'une vérification existante n\'est pas écrasée');
  const a = m.audits.find(x => x.a === 'paiements_verifies'); assert.ok(a); assert.strictEqual(a.d.nombre, 1); assert.deepStrictEqual(a.d.numeros, [11]);
});

test("Retirer une vérification : seulement celle qu'on a faite (sinon ignoré) ; un administrateur peut retirer celle d'un autre ; audit dédié", async () => {
  const m = monter();
  const r = await m.appeler({ ids: [U(4), U(5)], verifie: false });
  assert.strictEqual(r.json.faites, 1);
  assert.strictEqual(r.json.ignorees[0].raison, "vérifiée par quelqu'un d'autre");
  assert.strictEqual(m.p(U(5)).verifie_le, null); assert.strictEqual(m.p(U(5)).verifie_par, null);
  assert.strictEqual(m.p(U(4)).verifie_par, 'autre@chf.com');
  assert.ok(m.audits.some(x => x.a === 'verification_paiements_retiree'));
  const admin = monter({ role: 'administrateur' });
  assert.strictEqual((await admin.appeler({ ids: [U(4)], verifie: false })).json.faites, 1);
});

test("Entrées invalides : liste vide, plus de 500, identifiant qui n'est pas un uuid → 400 ; une transaction non vérifiée ne peut pas être « retirée »", async () => {
  const m = monter();
  assert.strictEqual((await m.appeler({ ids: [] })).statut, 400);
  assert.strictEqual((await m.appeler({})).statut, 400);
  assert.strictEqual((await m.appeler({ ids: Array.from({ length: 501 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`) })).statut, 400);
  assert.strictEqual((await m.appeler({ ids: ['pas-un-uuid'] })).statut, 400);
  assert.strictEqual((await m.appeler({ ids: [U(1)], verifie: false })).json.ignorees[0].raison, 'pas vérifiée');
});

test("Droit par défaut : direction, comptable et auditeur ; fichier SQL relançable (colonnes if not exists), sans DROP ni REVOKE", () => {
  const fs = require('node:fs'); const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  for (const role of ['direction', 'comptable', 'auditeur']) assert.match(server, new RegExp(`role: '${role}', permissions: \\[[^\\]]*'transactions_verifier'`), role);
  const sql = fs.readFileSync(path.join(__dirname, '..', 'sql', 'verification_comptable.sql'), 'utf8');
  for (const col of ['verifie_par text', 'verifie_par_uid text', 'verifie_le timestamptz']) assert.match(sql, new RegExp(`add column if not exists ${col}`));
  assert.doesNotMatch(sql, /\b(drop|revoke|delete|truncate)\b/i);
});
