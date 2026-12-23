// tests/archivage_entrees.test.js — Archivage en deux onglets (23/12, Esdras) : une entrée = ce que l'archiviste tape ce jour-là ; le dossier papier est retrouvé par son NUMÉRO ; une entrée se reconnaît au nom + numéro + partenaire + jour ensemble ;
// chaque jour est indépendant ; « Enceinte » jamais pour un homme ; le partenaire vient de la liste (« Aucun » = privé). Routes de routes/archivageEntrees.js sur une fausse base.
const { test } = require('node:test');
const assert = require('node:assert');
const { validerNouvelleEntree, validerCorrection, fenetrePeriode, rechercheNettoyee, ligneEntree, typesAvecPartenaire, appliquerGesteType } = require('../utils/entreesArchive');
const monter = require('../routes/archivageEntrees');

// Fausse base : assez de PostgREST pour ces routes (filtres eq / is / ilike exact / gte / lt / contains / or, insert, update, rpc).
function fausseBase({ dossiers = [], mouvements = [], sansColonneSexe = false, numeroPropose = '1001', catalog = [] } = {}) {
  const tables = { dossiers, mouvements_dossier_papier: mouvements, catalog };
  const appels = [];
  const likeVersRegex = (motif) => new RegExp('^' + String(motif).replace(/\\([\\%_])/g, '\u0000$1').replace(/[.*+?^${}()|[\]]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.').replace(/\u0000(.)/g, (_, c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) + '$', 'i');
  const from = (table) => {
    const lignes = tables[table]; const filtres = []; let action = 'select'; let corps = null; let plage = null; let limite = null;
    const b = {
      select: () => b, order: () => b, limit: (n) => { limite = n; return b; }, range: (a, z) => { plage = [a, z]; return b; },
      eq: (k, v) => { filtres.push(r => r[k] === v); return b; }, is: (k, v) => { filtres.push(r => (r[k] === undefined ? null : r[k]) === v); return b; },
      in: (k, vs) => { filtres.push(r => vs.includes(r[k])); return b; }, gte: (k, v) => { filtres.push(r => r[k] >= v); return b; }, lt: (k, v) => { filtres.push(r => r[k] < v); return b; },
      ilike: (k, motif) => { const re = likeVersRegex(motif); filtres.push(r => re.test(String(r[k] || ''))); return b; },
      contains: (k, vs) => { filtres.push(r => Array.isArray(r[k]) && vs.every(v => r[k].includes(v))); return b; },
      or: (texte) => {
        const conds = texte.match(/[a-z_]+\.(ilike|in)\.(\([^)]*\)|[^,]+)/g).map(c => { const [k, op, ...v] = c.split('.'); const val = v.join('.'); return op === 'in' ? (r => val.slice(1, -1).split(',').includes(r[k])) : (r => likeVersRegex(val).test(String(r[k] || ''))); });
        filtres.push(r => conds.some(f => f(r))); return b;
      },
      insert: (v) => { action = 'insert'; corps = v; return b; }, update: (v) => { action = 'update'; corps = v; return b; },
      upsert: (v) => { action = 'upsert'; corps = v; return b; },
      run() {
        if (action === 'insert') {
          if (table === 'mouvements_dossier_papier' && sansColonneSexe && 'sexe' in corps) return { data: null, error: { code: '42703', message: 'column sexe does not exist' } };
          if (table === 'dossiers' && corps.numero_dossier && lignes.some(d => String(d.numero_dossier).toLowerCase() === String(corps.numero_dossier).toLowerCase())) return { data: null, error: { code: '23505', message: 'doublon' } };
          if (corps.local_id && lignes.some(x => x.local_id === corps.local_id)) return { data: null, error: { code: '23505', message: 'doublon' } };
          const l = { id: (table === 'dossiers' ? 'd' : 'm') + (lignes.length + 1), ...(table === 'mouvements_dossier_papier' ? { date: new Date().toISOString(), annule: false } : {}), ...corps };
          lignes.push(l); appels.push(['insert', table, corps]); return { data: [l], error: null };
        }
        if (action === 'upsert') { const i = lignes.findIndex(x => x.type === corps.type); if (i >= 0) lignes[i] = { ...lignes[i], ...corps }; else lignes.push({ ...corps }); appels.push(['upsert', table, corps]); return { data: [corps], error: null }; }
        let r = lignes.filter(x => filtres.every(f => f(x)));
        if (action === 'update') { r.forEach(x => Object.assign(x, corps)); appels.push(['update', table, corps]); return { data: r, error: null }; }
        r = [...r].sort((a, z) => String(z.date || '').localeCompare(String(a.date || '')));
        if (plage) r = r.slice(plage[0], plage[1] + 1); if (limite) r = r.slice(0, limite);
        return { data: r, error: null };
      },
      single: async () => { const x = b.run(); return { data: x.data && x.data[0] || null, error: x.error }; },
      maybeSingle: async () => { const x = b.run(); return { data: x.data && x.data[0] || null, error: x.error }; },
      then: (ok, ko) => Promise.resolve(b.run()).then(ok, ko),
    };
    return b;
  };
  const rpc = async (nom, args) => {
    appels.push(['rpc', nom, args]);
    if (nom === 'numero_dossier_propose') return { data: numeroPropose, error: null };
    if (nom === 'attribuer_numero_dossier') { const d = dossiers.find(x => x.id === args.p_dossier); d.numero_dossier = args.p_numero; return { data: { numero: args.p_numero }, error: null }; }
    return { data: null, error: { code: '42883' } };
  };
  return { supabase: { from, rpc }, appels, dossiers, mouvements, catalog };
}

function routes(options = {}, droits = ['dossier_numero_saisir']) {
  const base = fausseBase(options); const r = {}; const audit = [];
  const app = { get: (c, f) => { r['GET ' + c] = f; }, post: (c, f) => { r['POST ' + c] = f; }, patch: (c, f) => { r['PATCH ' + c] = f; } };
  monter(app, { aPermission: async (_u, cle) => droits.includes(cle), enregistrerAuditServeur: async (_req, action, d) => audit.push({ action, d }), lireParLotsDIds: async (ids, f) => (ids.length ? (await f(ids)).data : []), supabase: base.supabase });
  return { r, audit, ...base };
}
const rep = () => { const x = { code: 200 }; x.status = (c) => { x.code = c; return x; }; x.json = (b) => { x.corps = b; return x; }; return x; };
const req = (body = {}, query = {}, params = {}, headers = {}) => ({ user: { id: 'u1', email: 'archive@chf.com' }, body, query, params, headers });

test('Validation : nom, sexe obligatoires ; « Enceinte » refusé pour un homme ; le partenaire ajoute ou retire « Partenaire »', () => {
  assert.match(validerNouvelleEntree({ sexe: 'F' }).erreur, /nom/);
  assert.match(validerNouvelleEntree({ nom: 'Marie' }).erreur, /Homme ou Femme/);
  assert.match(validerNouvelleEntree({ nom: 'Jean', sexe: 'M', types: ['Enceinte'] }).erreur, /homme/);
  assert.match(validerNouvelleEntree({ nom: 'Jean', sexe: 'M', numero_dossier: 'EN-ATTENTE-12' }).erreur, /réservé/);
  const v = validerNouvelleEntree({ nom: '  marie   joseph ', sexe: 'F', numero_dossier: ' 123 ', types: ['Enceinte'], partenaire: 'ALIMA' }).valeurs;
  assert.deepStrictEqual(v, { numero: '123', nom: 'Marie Joseph', sexe: 'F', types: ['Enceinte', 'Partenaire'], partenaire: 'ALIMA', remarque: null });
  assert.deepStrictEqual(validerNouvelleEntree({ nom: 'Marie', sexe: 'F', types: ['Partenaire', 'Dossier néo'], partenaire: null }).valeurs.types, ['Dossier néo']);
  assert.deepStrictEqual(typesAvecPartenaire(['Partenaire ONG'], 'MSF'), ['Partenaire ONG']);
});

test('Nouvelle entrée : numéro connu = rattachée à CE dossier, avec ce que l\'archiviste a tapé ce jour-là (le dossier ne change pas)', async () => {
  const { r, mouvements, dossiers, audit } = routes({ dossiers: [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '123', sexe: 'F' }] });
  const res = rep();
  await r['POST /api/dossiers-papier/entrees'](req({ numero_dossier: '123', nom: 'Marie Josephine', sexe: 'F', types: ['Enceinte'], partenaire: 'MSF-France', local_id: 'L1' }), res);
  assert.strictEqual(res.code, 201);
  assert.strictEqual(mouvements.length, 1);
  assert.deepStrictEqual([mouvements[0].dossier_id, mouvements[0].type, mouvements[0].nom_dossier, mouvements[0].numero_dossier, mouvements[0].sexe, mouvements[0].partenaire], ['d1', 'entree', 'Marie Josephine', '123', 'F', 'MSF-France']);
  assert.deepStrictEqual(mouvements[0].types, ['Enceinte', 'Partenaire']);
  assert.strictEqual(dossiers.length, 1); assert.strictEqual(dossiers[0].nom, 'Marie Joseph', 'le dossier garde son nom : l\'entrée garde celui du jour');
  assert.strictEqual(res.corps.dossier_cree, false);
  assert.strictEqual(res.corps.entree.enceinte, true);
  assert.strictEqual(audit[0].action, 'dossier_papier_entree');
});

test('Remarque libre (« d c d », lieu dans l\'archive…) : gardée dans la colonne note, renvoyée, corrigeable', async () => {
  assert.match(validerNouvelleEntree({ nom: 'Marie', sexe: 'F', remarque: 'x'.repeat(301) }).erreur, /remarque/);
  const { r, mouvements } = routes({ dossiers: [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '123', sexe: 'F' }] });
  const res = rep(); await r['POST /api/dossiers-papier/entrees'](req({ numero_dossier: '123', nom: 'Marie Joseph', sexe: 'F', remarque: '  d c d  ', types: ['Décédé'] }), res);
  assert.strictEqual(res.code, 201); assert.strictEqual(mouvements[0].note, 'd c d'); assert.strictEqual(res.corps.entree.remarque, 'd c d');
  assert.deepStrictEqual(mouvements[0].types, ['Décédé']);
  const v = validerCorrection({ remarque: '' }, mouvements[0]);
  assert.strictEqual(v.colonnes.note, null); assert.strictEqual(v.avantPhoto.remarque, 'd c d');
});

test('Chaque jour est indépendant : le même dossier peut entrer un autre jour ; un rejeu (même local_id) n\'ajoute rien', async () => {
  const hier = new Date(Date.now() - 36 * 3600 * 1000).toISOString();
  const { r, mouvements } = routes({ dossiers: [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '123', sexe: 'F' }], mouvements: [{ id: 'm0', dossier_id: 'd1', type: 'entree', annule: false, date: hier, nom_dossier: 'Marie Joseph', numero_dossier: '123', partenaire: null }] });
  for (const id of ['L1', 'L1']) { const res = rep(); await r['POST /api/dossiers-papier/entrees'](req({ numero_dossier: '123', nom: 'Marie Joseph', sexe: 'F', local_id: id }), res); assert.ok([200, 201].includes(res.code), JSON.stringify(res.corps)); }
  assert.strictEqual(mouvements.length, 2, 'hier + aujourd\'hui, le rejeu n\'ajoute rien');
});

test('Doublon du jour : même nom + même numéro + même partenaire le même jour = refusé ; un seul des trois différent = autre entrée', async () => {
  const { r, mouvements } = routes({ dossiers: [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '123', sexe: 'F' }] });
  const poster = async (corps) => { const res = rep(); await r['POST /api/dossiers-papier/entrees'](req({ numero_dossier: '123', sexe: 'F', ...corps }), res); return res; };
  assert.strictEqual((await poster({ nom: 'Marie Joseph', partenaire: 'MSF-France', local_id: 'A' })).code, 201);
  const doublon = await poster({ nom: '  marie   JOSÉPH ', partenaire: 'MSF-France', local_id: 'B' });
  assert.strictEqual(doublon.code, 409); assert.strictEqual(doublon.corps.code, 'DOUBLON_DU_JOUR');
  assert.strictEqual((await poster({ nom: 'Marie Joseph', partenaire: 'ALIMA', local_id: 'C' })).code, 201, 'autre partenaire');
  assert.strictEqual((await poster({ nom: 'Marie Josephine', partenaire: 'MSF-France', local_id: 'D' })).code, 201, 'autre nom');
  assert.strictEqual((await poster({ nom: 'Marie Joseph', local_id: 'E' })).code, 201, 'privé');
  mouvements[0].annule = true;
  assert.strictEqual((await poster({ nom: 'Marie Joseph', partenaire: 'MSF-France', local_id: 'F' })).code, 201, 'une entrée annulée ne bloque pas');
});

test('Même nom, numéros différents : deux personnes distinctes, jamais réunies par le nom', async () => {
  const { r, dossiers, mouvements } = routes({ dossiers: [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '123', sexe: 'F' }] });
  const res = rep();
  await r['POST /api/dossiers-papier/entrees'](req({ numero_dossier: '456', nom: 'Marie Joseph', sexe: 'F' }), res);
  assert.strictEqual(res.code, 201);
  assert.strictEqual(dossiers.length, 2, 'un nouveau dossier pour le numéro 456');
  assert.strictEqual(mouvements[0].dossier_id, dossiers[1].id);
  assert.strictEqual(dossiers[1].cree_par_archive, true);
  assert.strictEqual(res.corps.dossier_cree, true);
});

test('Numéro vide : l\'entrée reste sans numéro, aucun numéro n\'est donné à la place de l\'archiviste ; doublon = même nom + partenaire + jour, sans numéro', async () => {
  const { r, mouvements, appels } = routes({ numeroPropose: '2050' });
  const poster = async (corps) => { const res = rep(); await r['POST /api/dossiers-papier/entrees'](req({ sexe: 'M', ...corps }), res); return res; };
  const res = await poster({ nom: 'Paul Pierre', local_id: 'A' });
  assert.strictEqual(res.code, 201);
  assert.strictEqual(mouvements[0].numero_dossier, null);
  assert.strictEqual(res.corps.entree.numero, null, 'le numéro provisoire interne n\'est jamais montré');
  assert.ok(!appels.some(a => a[0] === 'rpc'), 'aucun numéro automatique demandé');
  const doublon = await poster({ nom: 'paul  PIERRE', local_id: 'B' });
  assert.strictEqual(doublon.code, 409); assert.match(doublon.corps.error, /sans numéro/);
  assert.strictEqual((await poster({ nom: 'Paul Pierre', partenaire: 'ALIMA', local_id: 'C' })).code, 201, 'autre partenaire');
  assert.strictEqual((await poster({ nom: 'Paul Pierre', numero_dossier: '77', local_id: 'D' })).code, 201, 'avec un numéro : autre entrée');
  assert.strictEqual(mouvements.length, 3);
  const liste = rep(); await r['GET /api/dossiers-papier/entrees'](req({}, { sans_numero: '1' }), liste);
  assert.deepStrictEqual(liste.corps.entrees.map(e => e.nom).sort(), ['Paul Pierre', 'Paul Pierre'], '« À rechercher » : seulement les entrées sans numéro');
});

test('Hors ligne : l\'heure réelle du geste est gardée au rejeu ; sans la colonne sexe, l\'entrée est quand même enregistrée', async () => {
  const { r, mouvements } = routes({ dossiers: [{ id: 'd1', nom: 'Marie', numero_dossier: '123', sexe: 'F' }], sansColonneSexe: true });
  const res = rep();
  const ilYaUneHeure = new Date(Date.now() - 3600 * 1000).toISOString();
  await r['POST /api/dossiers-papier/entrees'](req({ numero_dossier: '123', nom: 'Marie', sexe: 'F', date: ilYaUneHeure, local_id: 'L9' }, {}, {}, { 'x-chf-rejeu': '1' }), res);
  assert.strictEqual(res.code, 201);
  assert.strictEqual(mouvements[0].date, ilYaUneHeure);
  assert.ok(!('sexe' in mouvements[0]));
  assert.strictEqual(res.corps.entree.sexe, 'F');
});

test('Droits : lecture seule (PDG) ne peut ni entrer ni corriger ; sans droit, rien ne se lit', async () => {
  const pdg = routes({}, ['direction_voir']);
  let res = rep(); await pdg.r['POST /api/dossiers-papier/entrees'](req({ nom: 'A B', sexe: 'F' }), res); assert.strictEqual(res.code, 403);
  res = rep(); await pdg.r['PATCH /api/dossiers-papier/entrees/:id'](req({ nom: 'X', confirme: true }, {}, { id: 'm1' }), res); assert.strictEqual(res.code, 403);
  res = rep(); await pdg.r['GET /api/dossiers-papier/entrees'](req({}, {}), res); assert.strictEqual(res.code, 200);
  const caisse = routes({}, ['caisse_travailler']);
  res = rep(); await caisse.r['GET /api/dossiers-papier/entrees'](req({}, {}), res); assert.strictEqual(res.code, 403);
});

test('Liste : seulement les entrées (jamais un dossier de la caisse), la plus récente d\'abord, filtres période / partenaire / type / nom', async () => {
  const mouvements = [
    { id: 'm1', dossier_id: 'd1', type: 'entree', annule: false, date: '2026-12-21T15:00:00.000Z', nom_dossier: 'Marie Joseph', numero_dossier: '123', sexe: 'F', types: ['Enceinte'], partenaire: null },
    { id: 'm2', dossier_id: 'd1', type: 'entree', annule: false, date: '2026-12-22T15:00:00.000Z', nom_dossier: 'Marie Joseph', numero_dossier: '123', sexe: 'F', types: ['Partenaire'], partenaire: 'ALIMA' },
    { id: 'm3', dossier_id: 'd2', type: 'entree', annule: true, date: '2026-12-22T16:00:00.000Z', nom_dossier: 'Annulé', numero_dossier: '9', types: [] },
    { id: 'm4', dossier_id: 'd2', type: 'sortie', annule: false, date: '2026-12-22T17:00:00.000Z' },
    { id: 'm5', dossier_id: 'd3', type: 'entree', annule: false, date: '2026-12-23T14:00:00.000Z', nom_dossier: null, numero_dossier: null, types: null, partenaire: null },
  ];
  const dossiers = [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '123', sexe: 'F' }, { id: 'd3', nom: 'Ancien Patient', numero_dossier: '77', sexe: 'M' }, { id: 'd9', nom: 'Dossier Caisse', numero_dossier: '555' }];
  const { r } = routes({ mouvements, dossiers });
  const lire = async (query) => { const res = rep(); await r['GET /api/dossiers-papier/entrees'](req({}, query), res); assert.strictEqual(res.code, 200, JSON.stringify(res.corps)); return res.corps.entrees.map(e => e.id); };
  assert.deepStrictEqual(await lire({}), ['m5', 'm2', 'm1']);
  assert.deepStrictEqual(await lire({ du: '2026-12-22', au: '2026-12-22' }), ['m2']);
  assert.deepStrictEqual(await lire({ partenaire: 'ALIMA' }), ['m2']);
  assert.deepStrictEqual(await lire({ partenaire: 'aucun' }), ['m5', 'm1']);
  assert.deepStrictEqual(await lire({ type: 'Enceinte' }), ['m1']);
  assert.deepStrictEqual(await lire({ q: 'ancien' }), ['m5'], 'une ancienne entrée sans photo se retrouve par le nom du dossier');
  assert.deepStrictEqual(await lire({ q: 'caisse' }), []);
  const res = rep(); await r['GET /api/dossiers-papier/entrees'](req({}, {}), res);
  const ancienne = res.corps.entrees.find(e => e.id === 'm5');
  assert.deepStrictEqual([ancienne.nom, ancienne.numero, ancienne.sexe], ['Ancien Patient', '77', 'M']);
  const page = rep(); await r['GET /api/dossiers-papier/entrees'](req({}, { limite: '2' }), page);
  assert.deepStrictEqual([page.corps.entrees.length, page.corps.plus], [2, true]);
  const mauvais = rep(); await r['GET /api/dossiers-papier/entrees'](req({}, { du: '2026-13-40' }), mauvais); assert.strictEqual(mauvais.code, 400);
});

test('Correction d\'une entrée : demande confirmation, garde l\'avant / après et le motif ; « Enceinte » refusé si le sexe devient Homme', async () => {
  const mouvements = [{ id: 'm1', dossier_id: 'd1', type: 'entree', annule: false, date: '2026-12-23T14:00:00.000Z', nom_dossier: 'Marie', numero_dossier: '123', sexe: 'F', types: ['Enceinte'], partenaire: null }];
  const { r, audit } = routes({ mouvements });
  let res = rep(); await r['PATCH /api/dossiers-papier/entrees/:id'](req({ nom: 'Maria' }, {}, { id: 'm1' }), res); assert.strictEqual(res.code, 409);
  res = rep(); await r['PATCH /api/dossiers-papier/entrees/:id'](req({ sexe: 'M', confirme: true }, {}, { id: 'm1' }), res); assert.strictEqual(res.code, 400);
  res = rep(); await r['PATCH /api/dossiers-papier/entrees/:id'](req({ nom: 'maria joseph', partenaire: 'AVSI', motif: 'faute de frappe', confirme: true }, {}, { id: 'm1' }), res);
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual([mouvements[0].nom_dossier, mouvements[0].partenaire], ['Maria Joseph', 'AVSI']);
  assert.deepStrictEqual(mouvements[0].types, ['Enceinte', 'Partenaire']);
  assert.strictEqual(mouvements[0].corrections.length, 1);
  assert.deepStrictEqual([mouvements[0].corrections[0].avant.nom, mouvements[0].corrections[0].apres.nom, mouvements[0].corrections[0].motif], ['Marie', 'Maria Joseph', 'faute de frappe']);
  assert.strictEqual(audit[0].action, 'entree_archive_corrigee');
});

test('Petits outils : période, recherche nettoyée, ligne d\'une ancienne entrée', () => {
  assert.ok(fenetrePeriode('2026-12-01', '2026-12-23').debut);
  assert.match(fenetrePeriode('2026-12-23', '2026-12-01').erreur, /avant/);
  assert.strictEqual(rechercheNettoyee('a'), '');
  assert.strictEqual(rechercheNettoyee('ma,rie(%)'), 'ma rie');
  assert.deepStrictEqual(validerCorrection({}, {}).erreur, 'Rien à corriger.');
  assert.strictEqual(ligneEntree({ id: 'm', types: ['Enceinte'] }, { nom: 'X' }).enceinte, true);
});

test('Liste des types modifiée un type à la fois (rejouable hors ligne) : deux postes ne s\'écrasent pas ; le dernier type reste ; catalogue_gerer requis', async () => {
  assert.deepStrictEqual(appliquerGesteType(null, { action: 'ajouter', nom: ' Cartable  Chirurgie ' }).liste, ['Enceinte', 'Partenaire', 'Décédé', 'Dossier dans un cartable', 'Dossier néo', 'Cartable Chirurgie']);
  assert.strictEqual(appliquerGesteType(['Décédé'], { action: 'ajouter', nom: 'decede' }).change, false, 'déjà là (accents, majuscules)');
  assert.strictEqual(appliquerGesteType(['A'], { action: 'retirer', nom: 'A' }).code, 'DERNIER_TYPE');
  assert.strictEqual(appliquerGesteType(['A', 'B'], { action: 'retirer', nom: 'C' }).change, false);
  const { r, catalog } = routes({ catalog: [{ type: 'types_dossier_archive', items: ['Enceinte', 'Dossier néo'] }] }, ['catalogue_gerer']);
  const poster = async (corps) => { const res = rep(); await r['POST /api/dossiers-papier/types-archive'](req(corps), res); return res; };
  assert.strictEqual((await poster({ action: 'ajouter', nom: 'Cartable Chirurgie' })).code, 200); // poste 1, rejoué au retour d'internet
  assert.strictEqual((await poster({ action: 'retirer', nom: 'Dossier néo' })).code, 200);        // poste 2, fait hors ligne de son côté
  assert.deepStrictEqual(catalog[0].items, ['Enceinte', 'Cartable Chirurgie'], 'les deux gestes sont gardés');
  assert.strictEqual((await poster({ action: 'ajouter', nom: 'Cartable Chirurgie' })).corps.change, false, 'rejeu : rien de double');
  const sansDroit = routes({}, ['dossier_numero_saisir']); const res = rep();
  await sansDroit.r['POST /api/dossiers-papier/types-archive'](req({ action: 'ajouter', nom: 'X' }), res); assert.strictEqual(res.code, 403);
});
