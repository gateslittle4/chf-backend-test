// tests/une_seule_fois_par_fiche.test.js — « on ne peut pas faire deux unités dans une seule fiche : examen, sono, ECG, PAP test, consultation, urgence ; deux sonos différentes : oui » (02/12, Esdras). Le serveur revérifie la règle de l'écran.
const { test } = require('node:test');
const assert = require('node:assert');
const u = require('../utils/uneSeuleFoisParFiche');
const source = require('./serveurSource').lireServeur();

const acte = (sub, nom, itemId, qte = 1) => ({ type: 'acte', sub, nom, itemId, qte });
const med = (nom, qte = 1) => ({ type: 'med', sub: '', nom, itemId: 'm-' + nom, qte });

// ---------- règle pure (même copie que l'application) ----------
test('Règle : examens, sono, ECG, PAP test, consultations/urgences — le même acte ni en quantité 2 ni sur deux lignes ; deux sonos DIFFÉRENTES permises ; médicaments libres', () => {
  assert.deepStrictEqual(u.CATEGORIES_UNE_FOIS, ['labo', 'sono', 'ecg', 'pap', 'service']);
  assert.deepStrictEqual(u.lignesEnDouble([acte('sono', 'Sonographie Pelvienne', 'a1'), acte('sono', 'Sonographie Abdominale', 'a2'), acte('labo', 'Glycémie', 'l1'), med('Paracétamol', 30), acte('pansement', 'Pansement', 'p', 3)]), []);
  assert.deepStrictEqual(u.lignesEnDouble([acte('labo', 'Glycémie', 'l1'), acte('labo', 'Glycémie', 'l1'), acte('ecg', 'ECG', 'e1', 2), acte('service', 'Consultation Urgences', 'c1', 2)]).map(d => [d.nom, d.raison]), [['Glycémie', 'repete'], ['ECG', 'quantite'], ['Consultation Urgences', 'quantite']]);
});

// ---------- les deux contrôles de routes, sur le vrai texte de routes/fiches.js ----------
function monter({ reglages = {}, rejeu = false, actes = [] } = {}) {
  const debut = source.indexOf("// 02/12 (Esdras : « on ne peut pas faire deux unités");
  const fin = source.indexOf("// Fiches — rattachées à un épisode. Appelée depuis le Calculateur", debut);
  assert.ok(debut > 0 && fin > debut, 'bloc « une seule fois par fiche » introuvable dans routes/fiches.js');
  const mw = {}; const audits = [];
  const app = { use: (chemin, fn) => { mw[chemin] = fn; } };
  const lectures = { actes: 0 };
  const supabase = { from: () => ({ select: () => ({ eq: (_c, type) => ({ maybeSingle: async () => { if (type === 'actes') lectures.actes++; return { data: { items: type === 'actes' ? actes : reglages }, error: null }; } }) }) }) };
  new Function('app', 'supabase', 'enregistrerAuditServeur', 'estRejeu', 'lireReglagesDirection', 'lignesEnDouble', 'actesMultiples', 'regleActive', 'console', source.slice(debut, fin))(
    app, supabase, (_r, a, d) => audits.push({ a, d }), () => rejeu, async (sb) => (await sb.from('catalog').select().eq('type', 'parametres').maybeSingle()).data.items, u.lignesEnDouble, u.actesMultiples, u.regleActive, { ...console, error() {} });
  const appeler = async (chemin, corps, methode = 'POST') => {
    const req = { method: methode, path: '/', body: corps, user: { id: 'u1' } };
    const res = { code: 200, corps: null, status(c) { this.code = c; return this; }, json(b) { this.corps = b; return this; } };
    let suite = false; await mw[chemin](req, res, () => { suite = true; });
    return { res, suite, audits };
  };
  return { appeler, audits, lectures };
}

test('POST /api/fiches : la même sonographie deux fois → 400 ACTE_EN_DOUBLE avec le message ; deux sonos différentes, un médicament en quantité 30 → passent', async () => {
  const { appeler, audits } = monter();
  const refus = await appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [acte('sono', 'Sonographie Pelvienne', 'a1'), acte('sono', 'Sonographie Pelvienne', 'a1')] } });
  assert.strictEqual(refus.suite, false); assert.strictEqual(refus.res.code, 400); assert.strictEqual(refus.res.corps.code, 'ACTE_EN_DOUBLE');
  assert.match(refus.res.corps.error, /« Sonographie Pelvienne » est déjà dans cette fiche/);
  assert.strictEqual(audits[0].a, 'acte_en_double_refuse');
  const ok = await appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [acte('sono', 'Sonographie Pelvienne', 'a1'), acte('sono', 'Sonographie Abdominale', 'a2'), med('Paracétamol', 30)] } });
  assert.strictEqual(ok.suite, true); assert.strictEqual(ok.res.code, 200);
  const qte = await appeler('/api/fiches', { episode_id: 'e', rawState: { lignesCalcul: [acte('labo', 'Glycémie', 'l1', 2)] } });
  assert.strictEqual(qte.res.code, 400, 'quantité 2 d\'un examen (clé rawState aussi)');
});

test('POST /api/episodes (Achat Express) : chaque fiche est vérifiée ; l\'import de sauvegarde, une fiche sans lignes et les autres méthodes passent', async () => {
  const { appeler } = monter();
  const fiches = (...l) => l.map(lignes => ({ rawState: { lignesCalcul: lignes } }));
  assert.strictEqual((await appeler('/api/episodes', { voie_entree: 'vente_comptoir', fiches: fiches([acte('ecg', 'ECG', 'e1')], [acte('ecg', 'ECG', 'e1', 2)]) })).res.code, 400);
  assert.strictEqual((await appeler('/api/episodes', { voie_entree: 'vente_comptoir', fiches: fiches([acte('ecg', 'ECG', 'e1')], [acte('ecg', 'ECG', 'e1')]) })).suite, true, 'un ECG dans CHAQUE fiche : permis (la règle est par fiche)');
  assert.strictEqual((await appeler('/api/episodes', { import_sauvegarde: true, fiches: fiches([acte('ecg', 'ECG', 'e1', 2)]) })).suite, true);
  assert.strictEqual((await appeler('/api/episodes', { fiches: [{}, { rawState: {} }] })).suite, true);
  assert.strictEqual((await appeler('/api/episodes', { fiches: fiches([acte('ecg', 'ECG', 'e1', 2)]) }, 'GET')).suite, true);
});

test('Rejeu de la file hors ligne : jamais refusé (l\'argent est déjà encaissé), seulement signalé « acte_en_double_suspect » ; réglage coupé : tout passe sans trace', async () => {
  const rejeu = monter({ rejeu: true });
  const r = await rejeu.appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [acte('labo', 'Glycémie', 'l1', 2)] } });
  assert.strictEqual(r.suite, true); assert.strictEqual(rejeu.audits[0].a, 'acte_en_double_suspect'); assert.strictEqual(rejeu.audits[0].d.hors_ligne, true);
  const coupe = monter({ reglages: { uneSeuleFoisParFiche: false } });
  const c = await coupe.appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [acte('labo', 'Glycémie', 'l1', 2)] } });
  assert.strictEqual(c.suite, true); assert.strictEqual(coupe.audits.length, 0);
});

test('Câblage : les deux contrôles sont dans routes/fiches.js APRÈS les règles d\'actes de naissance (leurs tests découpent le texte avant) ; une panne du contrôle laisse passer la fiche', () => {
  const iNaissance = source.indexOf("app.use('/api/episodes', (req, res, next) => {");
  const iUneFois = source.indexOf("controleActeEnDouble(req, res, next, [lignes || []], '/api/fiches')");
  assert.ok(iNaissance > 0 && iUneFois > iNaissance);
  assert.match(source, /Contrôle « une seule fois par fiche » indisponible \(fiche laissée passer\)/);
});

// ---------- 04/12 : le MAXIMUM écrit sur chaque acte du catalogue (Tarifs Actes) ----------
test('Maximum d\'un acte (catalogue) : 3 Glycémies passent, la 4e est refusée avec « 3 au plus par fiche » ; une rubrique libre (pansement) peut être limitée ; sans maximum, défaut inchangé', async () => {
  const actes = [{ id: 'g', nom: 'Glycémie', sub: 'labo', maxParFiche: 3 }, { id: 'p', nom: 'Pansement', sub: 'pansement', maxParFiche: 2 }, { id: 's', nom: 'Sonographie Pelvienne', sub: 'sono' }];
  const { appeler, audits } = monter({ actes });
  const ligne = (id, nom, sub, qte) => ({ type: 'acte', itemId: id, nom, sub, qte });
  assert.strictEqual((await appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [ligne('g', 'Glycémie', 'labo', 3)] } })).suite, true, '3 sur un maximum de 3');
  const refus = await appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [ligne('g', 'Glycémie', 'labo', 2), ligne('g', 'Glycémie', 'labo', 2)] } });
  assert.strictEqual(refus.res.code, 400); assert.match(refus.res.corps.error, /« Glycémie » : 3 au plus par fiche/); assert.strictEqual(refus.res.corps.actes[0].max, 3);
  assert.strictEqual((await appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [ligne('p', 'Pansement', 'pansement', 3)] } })).res.code, 400, 'un pansement limité à 2');
  assert.strictEqual((await appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [ligne('p', 'Pansement', 'pansement', 2)] } })).suite, true);
  assert.strictEqual((await appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [ligne('s', 'Sonographie Pelvienne', 'sono', 2)] } })).res.code, 400, 'sans maximum : le défaut (1) reste');
  assert.ok(audits.length >= 3);
});
test('Réglage « une seule fois » coupé : la règle par défaut tombe, mais un maximum écrit sur l\'acte reste appliqué ; une fiche ordinaire ne lit pas le catalogue', async () => {
  const actes = [{ id: 'p', nom: 'Pansement', sub: 'pansement', maxParFiche: 2 }, { id: 's', nom: 'Sonographie Pelvienne', sub: 'sono' }];
  const m = monter({ actes, reglages: { uneSeuleFoisParFiche: false } });
  const ligne = (id, nom, sub, qte) => ({ type: 'acte', itemId: id, nom, sub, qte });
  assert.strictEqual((await m.appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [ligne('s', 'Sonographie Pelvienne', 'sono', 2)] } })).suite, true, 'défaut coupé');
  assert.strictEqual((await m.appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [ligne('p', 'Pansement', 'pansement', 3)] } })).res.code, 400, 'maximum explicite appliqué');
  const ordinaire = monter({ actes });
  await ordinaire.appeler('/api/fiches', { episode_id: 'e', raw_state: { lignesCalcul: [ligne('s', 'Sonographie Pelvienne', 'sono', 1), ligne('p', 'Pansement', 'pansement', 1), { type: 'med', nom: 'Para', qte: 30 }] } });
  assert.strictEqual(ordinaire.lectures.actes, 0, 'aucun acte en double : le catalogue n\'est pas lu');
});
