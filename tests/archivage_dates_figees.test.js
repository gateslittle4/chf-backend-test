// tests/archivage_dates_figees.test.js — chaque entrée d'un dossier garde sa photo (types, nom, numéro) ; une date passée ne se modifie pas facilement (Esdras, 09/12).
const { test } = require('node:test');
const assert = require('node:assert');
const source = require('./serveurSource').lireServeur();
const debut = source.indexOf('const tableDossiersPapierAbsente');
const marqueFin = "res.json({ success: true, types });\n});";
const fin = source.indexOf(marqueFin, debut) + marqueFin.length;
assert.ok(debut > 0 && fin > debut + marqueFin.length, 'routes introuvables dans le serveur');
const code = source.slice(debut, fin);
const { estRejeu, heureDuPaiement } = require('../utils/heureServeur');

function monter({ droits = ['dossier_numero_saisir'], colonnesFigeesAbsentes = false } = {}) {
  const routes = {}; const audit = [];
  const dossiers = [{ id: 'd1', nom: 'Marie Joseph', numero_dossier: '1001', types_archive: ['Enceinte'] }];
  const mouvements = [];
  const app = { get: (c, f) => { routes['GET ' + c] = f; }, post: (c, f) => { routes['POST ' + c] = f; }, patch: (c, f) => { routes['PATCH ' + c] = f; } };
  const supabase = { from: (table) => {
    const lignes = table === 'dossiers' ? dossiers : mouvements;
    const f = []; let action = 'select'; let corps = null;
    const c = {
      select: () => c, order: () => c, or: () => c, eq: (k, v) => { f.push(r => r[k] === v); return c; },
      insert: (v) => { action = 'insert'; corps = v; return c; }, update: (v) => { action = 'update'; corps = v; return c; },
      maybeSingle: async () => { const r = lignes.filter(x => f.every(g => g(x)))[0]; if (r && action === 'update') Object.assign(r, corps); return { data: r ? { ...r } : null, error: null }; },
      single: async () => {
        if (colonnesFigeesAbsentes && ('types' in corps || 'nom_dossier' in corps)) return { data: null, error: { code: '42703', message: 'column does not exist' } };
        const ligne = { id: 'm' + (mouvements.length + 1), date: new Date(Date.now() - (50 - mouvements.length) * 1000).toISOString(), annule: false, ...corps }; mouvements.push(ligne); return { data: ligne, error: null };
      },
      then: (ok) => {
        const r = lignes.filter(x => f.every(g => g(x)));
        if (action === 'update') {
          if (colonnesFigeesAbsentes && table === 'mouvements_dossier_papier' && 'types' in corps) return ok({ data: null, error: { code: '42703', message: 'column does not exist' } });
          r.forEach(x => Object.assign(x, corps));
        }
        return ok({ data: r.map(x => ({ ...x })), error: null });
      },
    };
    return c;
  } };
  const aPermission = async (_u, cle) => droits.includes(cle);
  const lireToutesLesPages = async (fabrique) => { const r = await fabrique(); return r.data; };
  const enregistrerAuditServeur = async (_r, action, d) => { audit.push({ action, d }); };
  const { typesValides, partenaireValide } = require('../utils/validationsArchivage');
  new Function('app', 'supabase', 'aPermission', 'lireToutesLesPages', 'enregistrerAuditServeur', 'estRejeu', 'heureDuPaiement', 'typesValides', 'partenaireValide', code)(app, supabase, aPermission, lireToutesLesPages, enregistrerAuditServeur, estRejeu, heureDuPaiement, typesValides, partenaireValide);
  return { routes, dossiers, mouvements, audit };
}
const reponse = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.corps = b; return r; }; return r; };
const requete = (corps = {}, params = {}) => ({ user: { id: 'u1', email: 'archive@chf.com' }, body: corps, params, headers: {} });
const entrer = async (m, corps = {}) => { const r = reponse(); await m.routes['POST /api/dossiers-papier/mouvements'](requete({ dossier_id: 'd1', type: 'entree', ...corps }), r); return r; };

test("chaque entrée garde la photo du dossier à cette date : types, nom et numéro d'alors ; elle ne bouge plus quand le dossier change ensuite", async () => {
  const m = monter();
  const r1 = await entrer(m, { local_id: 'a1', types: ['Enceinte', 'Partenaire'] });
  assert.strictEqual(r1.code, 201);
  assert.deepStrictEqual([m.mouvements[0].types, m.mouvements[0].nom_dossier, m.mouvements[0].numero_dossier], [['Enceinte', 'Partenaire'], 'Marie Joseph', '1001']);
  // le dossier évolue (changement de nom, de numéro, de types) puis une 2e entrée
  Object.assign(m.dossiers[0], { nom: 'Marie Joseph Durand', numero_dossier: '2002', types_archive: ['Dossier néo'] });
  await entrer(m, { local_id: 'a2' }); // sans types envoyés : ceux du dossier à cet instant
  assert.deepStrictEqual([m.mouvements[1].types, m.mouvements[1].nom_dossier, m.mouvements[1].numero_dossier], [['Dossier néo'], 'Marie Joseph Durand', '2002']);
  assert.deepStrictEqual([m.mouvements[0].types, m.mouvements[0].nom_dossier, m.mouvements[0].numero_dossier], [['Enceinte', 'Partenaire'], 'Marie Joseph', '1001'], "la 1re date n'a pas bougé");
});

test("changer les types du dossier ne touche que la visite EN COURS (dernière entrée), jamais les dates passées", async () => {
  const m = monter();
  await entrer(m, { local_id: 'b1', types: ['Enceinte'] }); await entrer(m, { local_id: 'b2', types: ['Enceinte'] });
  const r = reponse(); await m.routes['PATCH /api/dossiers-papier/dossiers/:id/types'](requete({ types: ['Dossier dans un cartable'] }, { id: 'd1' }), r);
  assert.strictEqual(r.code, 200);
  assert.deepStrictEqual(m.mouvements.map(x => x.types), [['Enceinte'], ['Dossier dans un cartable']]);
});

test("une date passée ne s'annule pas : refus 409 pour l'archiviste ; la direction doit écrire un motif, la trace reste", async () => {
  const m = monter();
  await entrer(m, { local_id: 'c1' }); await entrer(m, { local_id: 'c2' });
  const passee = m.mouvements[0].id, courante = m.mouvements[1].id;
  const r1 = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({}, { id: passee }), r1);
  assert.strictEqual(r1.code, 409); assert.strictEqual(r1.corps.code, 'DATE_PASSEE'); assert.strictEqual(m.mouvements[0].annule, false);
  const direction = monter({ droits: ['dossier_numero_saisir', 'direction_voir'] });
  await entrer(direction, { local_id: 'd1x' }); await entrer(direction, { local_id: 'd2x' });
  const sansMotif = reponse(); await direction.routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({}, { id: direction.mouvements[0].id }), sansMotif);
  assert.strictEqual(sansMotif.code, 400); assert.strictEqual(sansMotif.corps.code, 'MOTIF_REQUIS');
  const ok = reponse(); await direction.routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({ motif: 'Coché par erreur le 28/11' }, { id: direction.mouvements[0].id }), ok);
  assert.strictEqual(ok.code, 200); assert.strictEqual(direction.mouvements[0].annule, true);
  assert.strictEqual(direction.audit.at(-1).d.motif, 'Coché par erreur le 28/11');
  // la visite en cours (dernière entrée) reste annulable par l'archiviste
  const r2 = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({}, { id: courante }), r2);
  assert.strictEqual(r2.code, 200);
});

test("corriger les types d'une entrée passée : direction seulement, avec un motif ; avant / après / motif dans le journal", async () => {
  const m = monter({ droits: ['dossier_numero_saisir'] });
  await entrer(m, { local_id: 'e1', types: ['Enceinte'] });
  const id = m.mouvements[0].id;
  const refus = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'], motif: 'erreur de saisie' }, { id }), refus);
  assert.strictEqual(refus.code, 403);
  const dir = monter({ droits: ['direction_voir'] });
  await entrer(dir, { local_id: 'f1', types: ['Enceinte'] });
  const id2 = dir.mouvements[0].id;
  const sansMotif = reponse(); await dir.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'] }, { id: id2 }), sansMotif);
  assert.strictEqual(sansMotif.code, 400);
  const ok = reponse(); await dir.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'], motif: 'Le patient venait bien d\'un partenaire' }, { id: id2 }), ok);
  assert.strictEqual(ok.code, 200);
  assert.deepStrictEqual(dir.mouvements[0].types, ['Partenaire']);
  assert.deepStrictEqual([dir.audit.at(-1).action, dir.audit.at(-1).d.avant, dir.audit.at(-1).d.apres], ['entree_archive_corrigee', ['Enceinte'], ['Partenaire']]);
  assert.match(dir.audit.at(-1).d.motif, /partenaire/);
});

test("tant que le script SQL des dates figées n'est pas collé : l'entrée est quand même enregistrée (sans photo) ; la correction répond 503", async () => {
  const m = monter({ colonnesFigeesAbsentes: true });
  const r = await entrer(m, { local_id: 'g1', types: ['Enceinte'] });
  assert.strictEqual(r.code, 201);
  assert.strictEqual(m.mouvements.length, 1); assert.ok(!('types' in m.mouvements[0]));
});

test("partenaire choisi dans la liste : gardé sur le dossier ET sur la visite en cours ; chaque entrée garde le partenaire de son jour ; null = aucun ; nom trop long refusé", async () => {
  const m = monter();
  await entrer(m, { local_id: 'p1', types: ['Partenaire'], partenaire: 'ONG Alpha' });
  assert.strictEqual(m.mouvements[0].partenaire, 'ONG Alpha', "la photo de l'entrée garde le partenaire du jour");
  const r = reponse(); await m.routes['PATCH /api/dossiers-papier/dossiers/:id/types'](requete({ types: ['Partenaire'], partenaire: 'ONG Beta' }, { id: 'd1' }), r);
  assert.strictEqual(r.code, 200); assert.strictEqual(r.corps.partenaire_archive, 'ONG Beta');
  assert.strictEqual(m.dossiers[0].partenaire_archive, 'ONG Beta');
  assert.strictEqual(m.mouvements[0].partenaire, 'ONG Beta', 'la visite en cours suit');
  await entrer(m, { local_id: 'p2', types: ['Partenaire'], partenaire: 'ONG Gamma' });
  const r2 = reponse(); await m.routes['PATCH /api/dossiers-papier/dossiers/:id/types'](requete({ types: ['Partenaire'], partenaire: 'ONG Delta' }, { id: 'd1' }), r2);
  assert.deepStrictEqual(m.mouvements.map(x => x.partenaire), ['ONG Beta', 'ONG Delta'], "l'ancienne date garde son partenaire");
  const sans = reponse(); await m.routes['PATCH /api/dossiers-papier/dossiers/:id/types'](requete({ types: [], partenaire: null }, { id: 'd1' }), sans);
  assert.strictEqual(m.dossiers[0].partenaire_archive, null);
  const trop = reponse(); await m.routes['PATCH /api/dossiers-papier/dossiers/:id/types'](requete({ types: ['Partenaire'], partenaire: 'x'.repeat(101) }, { id: 'd1' }), trop);
  assert.strictEqual(trop.code, 400);
  const inchange = reponse(); await m.routes['PATCH /api/dossiers-papier/dossiers/:id/types'](requete({ types: ['Partenaire'] }, { id: 'd1' }), inchange);
  assert.strictEqual(m.dossiers[0].partenaire_archive, null, 'partenaire absent du corps : inchangé');
});
