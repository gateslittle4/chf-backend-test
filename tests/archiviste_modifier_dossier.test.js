// tests/archiviste_modifier_dossier.test.js — l'archiviste corrige le numéro et/ou le nom d'un dossier depuis son onglet (petit crayon, Esdras 08/12).
const { test } = require('node:test');
const assert = require('node:assert');
const source = require('./serveurSource').lireServeur();
const debut = source.indexOf("app.patch('/api/dossiers-papier/dossiers/:id'");
const marqueFin = 'res.json({ success: true, dossier: resultat });\n});';
const fin = source.indexOf(marqueFin, debut) + marqueFin.length;
assert.ok(debut > 0 && fin > debut + marqueFin.length, 'route introuvable dans le serveur');
const code = source.slice(debut, fin);
// La garde d'écriture de l'archivage, prise telle quelle dans le serveur (23/12 : lecture seule pour direction_voir sans fiche_patient_modifier).
const debutGarde = source.indexOf('const MESSAGE_LECTURE_SEULE_ARCHIVE');
const gardeEcriture = source.slice(debutGarde, source.indexOf('\n', source.indexOf('const peutModifierLArchive')) + 1);
assert.ok(debutGarde > 0 && /peutModifierLArchive/.test(gardeEcriture), 'garde d\'écriture introuvable');
const { formaterNomPropre } = require('../utils/dossiers');
const { erreurNumeroDossier } = require('../utils/numeroDossier');
const { anciensNomsApresRenommage } = require('../utils/naissance');

function monter({ droits = ['dossier_numero_saisir'], dossiers = [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '1001', anciens_noms: [] }, { id: 'd2', nom: 'Paul Jean', numero_dossier: '1002' }] } = {}) {
  const routes = {}; const audit = []; const rpc = [];
  const app = { patch: (c, f) => { routes['PATCH ' + c] = f; } };
  const supabase = {
    from: () => {
      const f = []; let corps = null;
      const c = {
        select: () => c, eq: (k, v) => { f.push(r => r[k] === v); return c; }, update: (v) => { corps = v; return c; },
        maybeSingle: async () => ({ data: dossiers.find(x => f.every(g => g(x))) || null, error: null }),
        then: (ok) => { const r = dossiers.filter(x => f.every(g => g(x))); if (corps) r.forEach(x => Object.assign(x, corps)); return ok({ data: r, error: null }); },
      };
      return c;
    },
    rpc: async (nom, args) => {
      rpc.push([nom, args]);
      if (dossiers.some(d => d.id !== args.p_dossier && d.numero_dossier === args.p_numero)) return { data: null, error: { code: 'CHF32', message: `Le numéro ${args.p_numero} est déjà pris.` } };
      const d = dossiers.find(x => x.id === args.p_dossier); const ancien = d.numero_dossier; d.numero_dossier = args.p_numero;
      return { data: { numero: args.p_numero, ancien, inchange: false }, error: null };
    },
  };
  const aPermission = async (_u, cle) => droits.includes(cle);
  const enregistrerAuditServeur = async (_r, action, d) => { audit.push({ action, d }); };
  new Function('app', 'supabase', 'aPermission', 'enregistrerAuditServeur', 'formaterNomPropre', 'erreurNumeroDossier', 'anciensNomsApresRenommage', gardeEcriture + code)(
    app, supabase, aPermission, enregistrerAuditServeur, formaterNomPropre, erreurNumeroDossier, anciensNomsApresRenommage);
  return { route: routes['PATCH /api/dossiers-papier/dossiers/:id'], dossiers, audit, rpc };
}
const reponse = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.corps = b; return r; }; return r; };
const requete = (corps, id = 'd1') => ({ user: { id: 'u1', email: 'archive@chf.com' }, body: corps, params: { id } });

test("archiviste : change le nom (mis en forme) et le numéro ; l'ancien nom est gardé ; audit des deux gestes", async () => {
  const m = monter(); const res = reponse();
  await m.route(requete({ nom: 'marie  josephine', numero_dossier: ' 2001 ' }), res);
  assert.strictEqual(res.code, 200, JSON.stringify(res.corps));
  assert.deepStrictEqual([res.corps.dossier.nom, res.corps.dossier.numero_dossier], [formaterNomPropre('marie  josephine'), '2001']);
  assert.strictEqual(m.dossiers[0].numero_dossier, '2001');
  assert.strictEqual(m.dossiers[0].anciens_noms.length, 1);
  assert.strictEqual(m.dossiers[0].anciens_noms[0].nom, 'Marie Joseph');
  assert.deepStrictEqual(m.audit.map(a => a.action), ['numero_dossier_donne', 'nom_patient_modifie']);
});

test("nom seul : le numéro n'est pas touché ; numéro identique : aucune écriture", async () => {
  const m = monter(); const res = reponse();
  await m.route(requete({ nom: 'Marie Josephine' }), res);
  assert.strictEqual(res.code, 200);
  assert.strictEqual(m.rpc.length, 0);
  assert.strictEqual(m.dossiers[0].numero_dossier, '1001');
  const m2 = monter(); const res2 = reponse();
  await m2.route(requete({ numero_dossier: '1001', nom: 'Marie Joseph' }), res2);
  assert.strictEqual(res2.code, 200);
  assert.strictEqual(m2.rpc.length, 0); assert.strictEqual(m2.audit.length, 0);
});

test("numéro déjà pris : 409 et rien n'est changé (même pas le nom)", async () => {
  const m = monter(); const res = reponse();
  await m.route(requete({ numero_dossier: '1002', nom: 'Autre Nom' }), res);
  assert.strictEqual(res.code, 409);
  assert.strictEqual(m.dossiers[0].nom, 'Marie Joseph');
  assert.strictEqual(m.dossiers[0].numero_dossier, '1001');
  assert.strictEqual(m.audit.length, 0);
});

test("refus : sans droit (403), corps vide, nom vide, numéro réservé, dossier inconnu", async () => {
  const sans = monter({ droits: ['caisse_travailler'] }); const r1 = reponse();
  await sans.route(requete({ nom: 'X Y' }), r1); assert.strictEqual(r1.code, 403);
  const m = monter();
  for (const [corps, id, code] of [[{}, 'd1', 400], [{ nom: '   ' }, 'd1', 400], [{ numero_dossier: '' }, 'd1', 400], [{ numero_dossier: 'AUTO-12' }, 'd1', 400], [{ nom: 'X'.repeat(201) }, 'd1', 400], [{ nom: 'Ok Nom' }, 'inconnu', 404]]) {
    const r = reponse(); await m.route(requete(corps, id), r); assert.strictEqual(r.code, code, JSON.stringify(corps));
  }
  assert.strictEqual(m.dossiers[0].nom, 'Marie Joseph');
});

test("la direction (direction_voir + fiche_patient_modifier) peut aussi, comme pour les coches", async () => {
  const m = monter({ droits: ['direction_voir', 'fiche_patient_modifier'] }); const res = reponse();
  await m.route(requete({ nom: 'Paul Jacques' }, 'd2'), res);
  assert.strictEqual(res.code, 200);
});

test("23/12 (remarque de Codex, PR 237) : un compte en lecture seule (PDG, visiteur : direction_voir sans fiche_patient_modifier) ne change ni le numéro ni le nom", async () => {
  for (const droits of [['direction_voir'], ['direction_voir', 'fiche_patient_voir', 'audit_voir', 'analytics_voir']]) {
    const m = monter({ droits }); const res = reponse();
    await m.route(requete({ nom: 'Autre Nom', numero_dossier: '9999' }), res);
    assert.strictEqual(res.code, 403);
    assert.match(res.corps.error, /lecture seule/);
    assert.deepStrictEqual([m.dossiers[0].nom, m.dossiers[0].numero_dossier], ['Marie Joseph', '1001'], 'rien ne change');
    assert.strictEqual(m.rpc.length, 0); assert.strictEqual(m.audit.length, 0);
  }
});
