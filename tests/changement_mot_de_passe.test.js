// tests/changement_mot_de_passe.test.js — l'ADMINISTRATEUR change directement le mot de passe d'un compte (17/12, Esdras). Règles : seulement l'administrateur actif ; 8 caractères minimum ; compte introuvable = 404 ;
// sessions du compte fermées ; une ligne d'audit SANS le mot de passe.
const { test } = require('node:test');
const assert = require('node:assert');
const { creerFauxSupabase } = require('./aides/fauxSupabase');
const { changerMotDePasse, erreurMotDePasse } = require('../utils/changementMotDePasse');

function monter({ roleAppelant = 'administrateur', active = true, erreurFirebase = null } = {}) {
  const supabase = creerFauxSupabase({ users: [{ id: 'adm', role: roleAppelant, active, email: 'adm@chf.com' }, { id: 'u1', role: 'comptable', email: 'compta@chf.com' }, { id: 'u2', role: 'administrateur', email: 'autre-adm@chf.com' }] });
  const appels = []; const audits = [];
  const auth = {
    updateUser: async (uid, d) => { appels.push(['updateUser', uid, d]); if (erreurFirebase) throw Object.assign(new Error('x'), { code: erreurFirebase }); },
    revokeRefreshTokens: async (uid) => { appels.push(['revoke', uid]); },
  };
  const lancer = (cibleUid, motDePasse, appelantId = 'adm') => changerMotDePasse({ auth, supabase, audit: async (a, d) => { audits.push({ a, d }); }, appelantId, cibleUid, motDePasse });
  return { lancer, appels, audits };
}

test("L'administrateur change le mot de passe d'un compte : Firebase le pose, les sessions de ce compte sont fermées, audit SANS le mot de passe", async () => {
  const m = monter();
  const r = await m.lancer('u1', 'Nouveau-mdp-123');
  assert.deepStrictEqual([r.statut, r.corps.success], [200, true]);
  assert.deepStrictEqual(m.appels, [['updateUser', 'u1', { password: 'Nouveau-mdp-123' }], ['revoke', 'u1']]);
  assert.strictEqual(m.audits.length, 1); assert.strictEqual(m.audits[0].a, 'mot_de_passe_modifie_par_administrateur');
  assert.strictEqual(m.audits[0].d.utilisateur_cible, 'u1'); assert.strictEqual(m.audits[0].d.email, 'compta@chf.com');
  assert.ok(!JSON.stringify(m.audits).includes('Nouveau-mdp-123'), 'le mot de passe n\'est jamais dans le journal');
});

test("Pas administrateur (direction, comptable…) ou administrateur désactivé : 403, rien n'est changé — sinon on prendrait le contrôle du compte administrateur", async () => {
  for (const role of ['direction', 'comptable', 'auditeur']) {
    const m = monter({ roleAppelant: role });
    const r = await m.lancer('u2', 'Nouveau-mdp-123');
    assert.strictEqual(r.statut, 403, role); assert.deepStrictEqual(m.appels, []); assert.strictEqual(m.audits.length, 0);
  }
  const desactive = monter({ active: false });
  assert.strictEqual((await desactive.lancer('u1', 'Nouveau-mdp-123')).statut, 403);
  assert.strictEqual((await monter().lancer('u1', 'Nouveau-mdp-123', 'inconnu')).statut, 403, 'appelant inconnu');
});

test("Mot de passe trop court / trop long / caractères de contrôle : 400 ; compte introuvable : 404 ; erreurs Firebase traduites", async () => {
  const m = monter();
  for (const mdp of ['court', '1234567', '', undefined, 12345678, 'x'.repeat(129), 'abcdefgh\n']) assert.strictEqual((await m.lancer('u1', mdp)).statut, 400, String(mdp));
  assert.strictEqual((await m.lancer('absent', 'Nouveau-mdp-123')).statut, 404);
  assert.strictEqual((await m.lancer('', 'Nouveau-mdp-123')).statut, 400);
  assert.deepStrictEqual(m.appels, [], 'rien n\'est envoyé à Firebase en cas de refus');
  assert.strictEqual((await monter({ erreurFirebase: 'auth/user-not-found' }).lancer('u1', 'Nouveau-mdp-123')).statut, 404);
  assert.strictEqual((await monter({ erreurFirebase: 'auth/invalid-password' }).lancer('u1', 'Nouveau-mdp-123')).statut, 400);
  assert.strictEqual(erreurMotDePasse('12345678'), null);
});

test("Câblage : POST /api/admin/changer-mot-de-passe dans routes/administration.js, journal d'audit du serveur", () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'routes', 'administration.js'), 'utf8');
  assert.match(src, /app\.post\('\/api\/admin\/changer-mot-de-passe'/);
  assert.match(src, /changerMotDePasse\(\{ auth: getAuth\(\), supabase, audit: \(action, details\) => enregistrerAuditServeur\(req, action, details\), appelantId: req\.user\.id, cibleUid: corps\.uid, motDePasse: corps\.motDePasse \}\)/);
});
