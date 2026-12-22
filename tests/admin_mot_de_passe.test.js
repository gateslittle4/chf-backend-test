// 22/12 (Esdras) : l'administrateur choisit le nouveau mot de passe d'un utilisateur — POST /api/admin/users/:uid/mot-de-passe.
const { test } = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const appels = { updateUser: [], revoke: [] };
let erreurFirebase = null;
const charge = Module._load;
Module._load = function (req, ...r) {
  if (req === 'firebase-admin/auth') return { getAuth: () => ({
    updateUser: async (uid, o) => { if (erreurFirebase) throw erreurFirebase; appels.updateUser.push([uid, o]); },
    revokeRefreshTokens: async (uid) => { appels.revoke.push(uid); },
  }) };
  return charge.call(this, req, ...r);
};

function monter({ droit = true, roles = {}, utilisateurs = {} } = {}) {
  const routes = {};
  const app = { post: (c, f) => { routes['POST ' + c] = f; }, get() {}, put() {}, patch() {}, delete() {}, use() {} };
  const audits = [];
  const supabase = { from: (table) => ({
    select: () => ({ eq: (_c, id) => ({ maybeSingle: async () => ({ data: table === 'users' ? (utilisateurs[id] || null) : null, error: null }) }) }),
    insert: async (ligne) => { audits.push(ligne); return { error: null }; },
  }) };
  require('../routes/administration')(app, { ORIGINE_FRONTEND: '', ROLES_INVITABLES: [], aPermission: async () => droit, envoyerCallMeBot() {}, supabase });
  return { route: routes['POST /api/admin/users/:uid/mot-de-passe'], audits };
}
const requete = (uid, password, appelant = 'admin1') => ({ params: { uid }, body: { password }, user: { id: appelant, email: 'admin@chf.com' } });
function reponse() { const r = { code: 200, corps: null }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.corps = b; return r; }; return r; }

const UTILISATEURS = {
  u1: { id: 'u1', email: 'infirmier1@chf.com', display_name: 'Infirmier Un', role: 'infirmier' },
  a2: { id: 'a2', email: 'admin2@chf.com', display_name: 'Admin Deux', role: 'administrateur' },
  admin1: { id: 'admin1', email: 'admin@chf.com', display_name: 'Admin', role: 'administrateur' },
};

test('droit utilisateurs_gerer requis', async () => {
  const { route } = monter({ droit: false, utilisateurs: UTILISATEURS }); const res = reponse();
  await route(requete('u1', 'motdepasse1'), res);
  assert.equal(res.code, 403); assert.equal(appels.updateUser.length, 0);
});

test('moins de 8 caractères : refusé sans toucher au compte', async () => {
  const { route } = monter({ utilisateurs: UTILISATEURS }); const res = reponse();
  await route(requete('u1', 'court'), res);
  assert.equal(res.code, 400); assert.equal(appels.updateUser.length, 0);
});

test('utilisateur inconnu : 404', async () => {
  const { route } = monter({ utilisateurs: UTILISATEURS }); const res = reponse();
  await route(requete('inconnu', 'motdepasse1'), res);
  assert.equal(res.code, 404);
});

test('changement réussi : mot de passe posé, sessions fermées, audit SANS le mot de passe', async () => {
  const { route, audits } = monter({ utilisateurs: UTILISATEURS }); const res = reponse();
  await route(requete('u1', 'NouveauMdp123'), res);
  assert.deepEqual(res.corps, { success: true });
  assert.deepEqual(appels.updateUser.at(-1), ['u1', { password: 'NouveauMdp123' }]);
  assert.equal(appels.revoke.at(-1), 'u1');
  assert.equal(audits.length, 1); assert.equal(audits[0].action, 'changement_mot_de_passe');
  assert.equal(audits[0].details.utilisateurCible, 'u1');
  assert.ok(!JSON.stringify(audits[0]).includes('NouveauMdp123'), 'le mot de passe ne doit jamais être journalisé');
});

test('compte administrateur : réservé à un administrateur', async () => {
  const { route } = monter({ utilisateurs: { ...UTILISATEURS, gest: { id: 'gest', email: 'g@chf.com', display_name: 'G', role: 'gestionnaire' } } }); const res = reponse();
  const avant = appels.updateUser.length;
  await route(requete('a2', 'NouveauMdp123', 'gest'), res);
  assert.equal(res.code, 403); assert.equal(appels.updateUser.length, avant);
  const res2 = reponse(); await route(requete('a2', 'NouveauMdp123', 'admin1'), res2);
  assert.equal(res2.code, 200);
});

test('erreurs Firebase : mot de passe refusé = 400, compte absent = 404', async () => {
  const { route } = monter({ utilisateurs: UTILISATEURS });
  erreurFirebase = Object.assign(new Error('trop faible'), { code: 'auth/invalid-password' });
  let res = reponse(); await route(requete('u1', 'NouveauMdp123'), res); assert.equal(res.code, 400);
  erreurFirebase = Object.assign(new Error('x'), { code: 'auth/user-not-found' });
  res = reponse(); await route(requete('u1', 'NouveauMdp123'), res); assert.equal(res.code, 404);
  erreurFirebase = null;
});
