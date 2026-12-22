// 22/12 : un poste ouvert hors ligne sur un ordinateur en avance de 2 jours était enregistré dans le futur.
const { test } = require('node:test');
const assert = require('node:assert');
const { corrigerOuverturePoste, corrigerFermeturesPoste } = require('../utils/heureServeur');
const maintenant = new Date('2026-12-21T13:04:00.000Z');

function monter() {
  const routes = {}; const appels = [];
  const app = {}; for (const m of ['get', 'post', 'put', 'patch', 'delete']) app[m] = (c, f) => { routes[`${m} ${c}`] = f; };
  const supabase = {
    rpc: async (nom, args) => { appels.push([nom, args]); return { data: args.p_item || [], error: null }; },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { items: [] }, error: null }), single: async () => ({ data: { items: [] }, error: null }) }) }) }),
  };
  require('../routes/catalogue')(app, { PERMISSIONS_PAR_DEFAUT: {}, aPermission: async () => true, supabase });
  return { routes, appels };
}
const reponse = () => ({ status() { return this; }, json(b) { this.corps = b; return this; } });

test("cas réel : ouverture hors ligne datée du 23/12, reçue le 21/12 → heure du serveur, heure de l'appareil gardée", () => {
  const r = corrigerOuverturePoste({ id: 's', ouvertureISO: '2026-12-23T12:58:51.964Z', soldeOuverture: 0 }, { rejeu: true, maintenant });
  assert.deepStrictEqual(r, { id: 's', ouvertureISO: '2026-12-21T13:04:00.000Z', soldeOuverture: 0, heureAppareilOuverture: '2026-12-23T12:58:51.964Z' });
});

test('hors ligne, une ouverture passée est gardée ; en direct, elle est corrigée ; une heure juste ne change pas', () => {
  const passee = { ouvertureISO: '2026-12-21T09:00:00.000Z' };
  assert.strictEqual(corrigerOuverturePoste(passee, { rejeu: true, maintenant }), passee);
  assert.strictEqual(corrigerOuverturePoste(passee, { maintenant }).ouvertureISO, maintenant.toISOString());
  const juste = { ouvertureISO: '2026-12-21T13:03:30.000Z' };
  assert.strictEqual(corrigerOuverturePoste(juste, { maintenant }), juste);
  assert.strictEqual(corrigerOuverturePoste({ ouvertureISO: 'nimporte' }, { maintenant }).ouvertureISO, maintenant.toISOString());
});

test('fermeture : future → maintenant ; passée, absente ou autre champ → inchangés', () => {
  const maj = [{ id: 'a', champs: { statut: 'fermee', fermetureISO: '2026-12-23T20:00:00Z' } }, { id: 'b', champs: { fermetureISO: '2026-12-21T12:00:00Z' } }, { id: 'c', champs: { prolongeJusqua: '2026-12-21T23:00:00Z' } }];
  const r = corrigerFermeturesPoste(maj, maintenant);
  assert.deepStrictEqual(r[0].champs, { statut: 'fermee', fermetureISO: maintenant.toISOString() });
  assert.strictEqual(r[1], maj[1]); assert.strictEqual(r[2], maj[2]);
});

test('routes : le poste enregistré est corrigé ; les autres catalogues ne sont jamais touchés', async () => {
  const { routes, appels } = monter();
  const futur = new Date(Date.now() + 2 * 86400000).toISOString();
  const req = (type, body) => ({ params: { type }, body, user: { id: 'u' }, headers: { 'x-chf-rejeu': '1' } });
  await routes['post /api/catalog/:type/item'](req('sessions_caisse', { item: { id: 's1', ouvertureISO: futur } }), reponse());
  assert.ok(Math.abs(Date.parse(appels.at(-1)[1].p_item.ouvertureISO) - Date.now()) < 5000);
  await routes['patch /api/catalog/:type/champs'](req('sessions_caisse', { maj: [{ id: 's1', champs: { fermetureISO: futur } }] }), reponse());
  assert.ok(Math.abs(Date.parse(appels.at(-1)[1].p_maj[0].champs.fermetureISO) - Date.now()) < 5000);
  const item = { id: 'm1', nom: 'Gants' };
  await routes['post /api/catalog/:type/item'](req('medicaments', { item }), reponse());
  assert.strictEqual(appels.at(-1)[1].p_item, item);
});
