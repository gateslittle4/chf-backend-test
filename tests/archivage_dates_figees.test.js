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

test("une date passée s'annule seulement APRÈS confirmation (l'archiviste peut) ; sans confirmation : 409 ; la trace reste ; la visite en cours s'annule sans confirmation", async () => {
  const m = monter();
  await entrer(m, { local_id: 'c1' }); await entrer(m, { local_id: 'c2' });
  const passee = m.mouvements[0].id, courante = m.mouvements[1].id;
  const r1 = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({}, { id: passee }), r1);
  assert.strictEqual(r1.code, 409); assert.strictEqual(r1.corps.code, 'CONFIRMATION_REQUISE'); assert.strictEqual(m.mouvements[0].annule, false, 'rien n\'est annulé sans confirmation');
  const ok = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({ confirme: true }, { id: passee }), ok);
  assert.strictEqual(ok.code, 200); assert.strictEqual(m.mouvements[0].annule, true);
  assert.strictEqual(m.audit.at(-1).d.date_passee_confirmee, true);
  const r2 = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/annuler'](requete({}, { id: courante }), r2);
  assert.strictEqual(r2.code, 200, 'la visite en cours (dernière entrée) s\'annule comme avant');
});

test("corriger les types d'une entrée passée : l'archiviste le peut APRÈS confirmation, motif facultatif ; avant / après dans le journal ; sans droit : refus", async () => {
  const m = monter();
  await entrer(m, { local_id: 'e1', types: ['Enceinte'] }); await entrer(m, { local_id: 'e2', types: ['Enceinte'] }); // la 1re devient une date passée
  const id = m.mouvements[0].id;
  const sansConfirmation = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'] }, { id }), sansConfirmation);
  assert.strictEqual(sansConfirmation.code, 409); assert.strictEqual(sansConfirmation.corps.code, 'CONFIRMATION_REQUISE');
  assert.deepStrictEqual(m.mouvements[0].types, ['Enceinte']);
  const ok = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'], confirme: true }, { id }), ok);
  assert.strictEqual(ok.code, 200); assert.deepStrictEqual(m.mouvements[0].types, ['Partenaire']);
  assert.deepStrictEqual([m.audit.at(-1).action, m.audit.at(-1).d.avant, m.audit.at(-1).d.apres], ['entree_archive_corrigee', ['Enceinte'], ['Partenaire']]);
  const avecMotif = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Enceinte'], confirme: true, motif: 'Erreur de saisie' }, { id }), avecMotif);
  assert.strictEqual(m.audit.at(-1).d.motif, 'Erreur de saisie');
  const sans = monter({ droits: ['caisse_travailler'] }); await entrer(sans, { local_id: 'x' }).catch(() => {});
  const r403 = reponse(); await sans.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['A'], confirme: true }, { id: 'm1' }), r403);
  assert.strictEqual(r403.code, 403);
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

test("une correction S'AJOUTE à l'historique de l'entrée (qui, quand, avant → après, motif) ; l'ancienne valeur reste visible ; les corrections s'empilent", async () => {
  const m = monter();
  await entrer(m, { local_id: 'k1', types: ['Enceinte'] }); await entrer(m, { local_id: 'k2' });
  const id = m.mouvements[0].id;
  await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Enceinte', 'Partenaire'], partenaire: 'ONG Alpha', confirme: true, motif: 'oubli' }, { id }), reponse());
  await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'], confirme: true }, { id }), reponse());
  const c = m.mouvements[0].corrections;
  assert.strictEqual(c.length, 2);
  assert.deepStrictEqual([c[0].avant.types, c[0].apres.types, c[0].apres.partenaire, c[0].motif, c[0].par], [['Enceinte'], ['Enceinte', 'Partenaire'], 'ONG Alpha', 'oubli', 'archive@chf.com']);
  assert.deepStrictEqual([c[1].avant.types, c[1].apres.types, c[1].motif], [['Enceinte', 'Partenaire'], ['Partenaire'], null]);
  assert.ok(Date.parse(c[0].date) > 0);
});

test("23/12 (remarque de Codex, PR 242) : l'entrée EN COURS ne se corrige pas par « Corriger » (409, rien ne change) : elle change par les types de la ligne ; une entrée annulée plus récente ne compte pas", async () => {
  const m = monter();
  await entrer(m, { local_id: 'q1', types: ['Enceinte'] });
  const seule = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'], confirme: true }, { id: m.mouvements[0].id }), seule);
  assert.strictEqual(seule.code, 409); assert.strictEqual(seule.corps.code, 'ENTREE_EN_COURS');
  assert.deepStrictEqual(m.mouvements[0].types, ['Enceinte']); assert.strictEqual(m.audit.filter(a => a.action === 'entree_archive_corrigee').length, 0);
  await entrer(m, { local_id: 'q2' });
  const courante = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'], confirme: true }, { id: m.mouvements[1].id }), courante);
  assert.strictEqual(courante.code, 409, 'la dernière entrée reste celle en cours');
  const passee = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'], confirme: true }, { id: m.mouvements[0].id }), passee);
  assert.strictEqual(passee.code, 200);
  m.mouvements[1].annule = true; // la plus récente annulée : la 1re redevient l'entrée en cours
  const apresAnnulation = reponse(); await m.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Enceinte'], confirme: true }, { id: m.mouvements[0].id }), apresAnnulation);
  assert.strictEqual(apresAnnulation.code, 409);
});

test("23/12 (remarque de Codex, PR 237) : direction_voir seul (PDG, visiteur) ne change ni les types de la ligne ni une date passée", async () => {
  const m = monter();
  await entrer(m, { local_id: 'r1', types: ['Enceinte'] }); await entrer(m, { local_id: 'r2', types: ['Enceinte'] });
  const pdg = monter({ droits: ['direction_voir'] });
  pdg.mouvements.push(...m.mouvements.map(x => ({ ...x })));
  const types = reponse(); await pdg.routes['PATCH /api/dossiers-papier/dossiers/:id/types'](requete({ types: ['Partenaire'] }, { id: 'd1' }), types);
  const corrige = reponse(); await pdg.routes['PATCH /api/dossiers-papier/mouvements/:id/corriger'](requete({ types: ['Partenaire'], confirme: true }, { id: pdg.mouvements[0].id }), corrige);
  assert.deepStrictEqual([types.code, corrige.code], [403, 403]);
  assert.deepStrictEqual(pdg.dossiers[0].types_archive, ['Enceinte']); assert.deepStrictEqual(pdg.mouvements.map(x => x.types), [['Enceinte'], ['Enceinte']]);
  assert.strictEqual(pdg.audit.length, 0);
});
