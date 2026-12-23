// tests/archivage_types_dossier.test.js — colonne « type de dossier » de l'onglet Archivage (09/12, Esdras) : plusieurs types possibles, pré-remplissage connu du site.
const { test } = require('node:test');
const assert = require('node:assert');
const source = require('./serveurSource').lireServeur();
const { construireSuivi } = require('../utils/suiviDossiersPapier');

const debut = source.indexOf("app.patch('/api/dossiers-papier/dossiers/:id/types'");
const marqueFin = "res.json({ success: true, types_archive: types, ...(partenaire !== undefined ? { partenaire_archive: partenaire } : {}) });\n});";
const fin = source.indexOf(marqueFin, debut) + marqueFin.length;
assert.ok(debut > 0 && fin > debut + marqueFin.length, 'route introuvable dans le serveur');
const code = source.slice(debut, fin);
// La garde d'écriture de l'archivage, prise telle quelle dans le serveur (23/12 : lecture seule pour direction_voir sans fiche_patient_modifier).
const debutGarde = source.indexOf('const MESSAGE_LECTURE_SEULE_ARCHIVE');
const gardeEcriture = source.slice(debutGarde, source.indexOf('\n', source.indexOf('const peutModifierLArchive')) + 1);
assert.ok(debutGarde > 0 && /peutModifierLArchive/.test(gardeEcriture), 'garde d\'écriture introuvable');

function monter({ droits = ['dossier_numero_saisir'], colonneAbsente = false } = {}) {
  const routes = {}; const audit = [];
  const dossiers = [{ id: 'd1', nom: 'Marie Joseph', types_archive: null }];
  const app = { patch: (c, f) => { routes['PATCH ' + c] = f; } };
  const supabase = { from: () => {
    const f = []; let corps = null;
    const c = {
      select: () => c, eq: (k, v) => { f.push(r => r[k] === v); return c; }, update: (v) => { corps = v; return c; },
      maybeSingle: async () => (colonneAbsente ? { data: null, error: { code: '42703', message: 'column dossiers.types_archive does not exist' } } : { data: (() => { const t = dossiers.find(x => f.every(g => g(x))); return t ? { ...t } : null; })(), error: null }),
      then: (ok) => { const r = dossiers.filter(x => f.every(g => g(x))); if (corps) r.forEach(x => Object.assign(x, corps)); return ok({ data: r, error: null }); },
    };
    return c;
  } };
  const aPermission = async (_u, cle) => droits.includes(cle);
  const enregistrerAuditServeur = async (_r, action, d) => { audit.push({ action, d }); };
  new Function('app', 'supabase', 'aPermission', 'enregistrerAuditServeur', 'partenaireValide', gardeEcriture + code)(app, supabase, aPermission, enregistrerAuditServeur, require('../utils/validationsArchivage').partenaireValide);
  return { route: routes['PATCH /api/dossiers-papier/dossiers/:id/types'], dossiers, audit };
}
const reponse = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.corps = b; return r; }; return r; };
const requete = (corps, id = 'd1') => ({ user: { id: 'u1', email: 'archive@chf.com' }, body: corps, params: { id } });

test("plusieurs types à la fois : enregistrés tels quels (sans doublon, espaces retirés), audit avant/après", async () => {
  const m = monter(); const res = reponse();
  await m.route(requete({ types: ['Enceinte', ' Partenaire ', 'Enceinte', 'Cartable bleu'] }), res);
  assert.strictEqual(res.code, 200, JSON.stringify(res.corps));
  assert.deepStrictEqual(m.dossiers[0].types_archive, ['Enceinte', 'Partenaire', 'Cartable bleu']);
  assert.deepStrictEqual(m.audit[0].d.avant, null);
  assert.deepStrictEqual(m.audit[0].d.apres, ['Enceinte', 'Partenaire', 'Cartable bleu']);
  assert.strictEqual(m.audit[0].action, 'types_dossier_archive_modifies');
});

test("un tableau vide = « aucun type » (différent de « jamais choisi ») ; refus : pas un tableau, nom vide ou trop long, sans droit, dossier inconnu", async () => {
  const m = monter(); const ok = reponse();
  await m.route(requete({ types: [] }), ok);
  assert.strictEqual(ok.code, 200); assert.deepStrictEqual(m.dossiers[0].types_archive, []);
  for (const [corps, code] of [[{}, 400], [{ types: 'Enceinte' }, 400], [{ types: ['  '] }, 400], [{ types: ['x'.repeat(61)] }, 400], [{ types: [3] }, 400]]) {
    const r = reponse(); await m.route(requete(corps), r); assert.strictEqual(r.code, code, JSON.stringify(corps));
  }
  const inconnu = reponse(); await m.route(requete({ types: ['A'] }, 'zzz'), inconnu); assert.strictEqual(inconnu.code, 404);
  const sans = monter({ droits: ['caisse_travailler'] }); const r403 = reponse();
  await sans.route(requete({ types: ['A'] }), r403); assert.strictEqual(r403.code, 403);
});

test("tant que le script SQL n'est pas collé : 503 avec la consigne, rien n'est écrit", async () => {
  const m = monter({ colonneAbsente: true }); const res = reponse();
  await m.route(requete({ types: ['Enceinte'] }), res);
  assert.strictEqual(res.code, 503);
  assert.match(res.corps.error, /types_archive_dossiers\.sql/);
});

test("la liste du suivi porte le sexe, les types choisis et ce que le site sait déjà (partenaire, nouveau-né)", () => {
  const lignes = construireSuivi({
    dossiers: [{ id: 'a', nom: 'Anide', numero_dossier: '1', sexe: 'F', types_archive: ['Enceinte'], mere_dossier_id: null }, { id: 'b', nom: 'Bébé', numero_dossier: '2', sexe: 'M', mere_dossier_id: 'a' }],
    episodes: [{ id: 'e1', dossier_id: 'a', type_patient: 'partenaire' }, { id: 'e2', dossier_id: 'b', type_patient: 'prive' }],
    paiements: [], fiches: [], mouvements: [], inclureSansTransaction: true,
  });
  const a = lignes.find(l => l.dossier_id === 'a'), b = lignes.find(l => l.dossier_id === 'b');
  assert.deepStrictEqual([a.sexe, a.types_archive, a.est_partenaire, a.est_neo], ['F', ['Enceinte'], true, false]);
  assert.deepStrictEqual([b.sexe, b.types_archive, b.est_partenaire, b.est_neo], ['M', null, false, true]);
});
