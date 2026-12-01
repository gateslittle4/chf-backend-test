// tests/doublons_actes_serveur.test.js — « pas de doublons, pour empêcher l'entrée du même argent 2 fois » (30/11, Esdras) : une vente comptoir (Achat Express) ne peut pas contenir une sonographie, un accouchement,
// une césarienne, un ECG ou un PAP test pour une personne qui vient déjà d'en avoir un (même nom, tous postes) dans le délai réglé. Consultations jamais vérifiées. Rejeu hors ligne : jamais refusé, seulement signalé.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../utils/doublonsActes');
const { delaiDoublonActes, DEFAUTS } = require('../utils/reglagesDirection');
const source = require('./serveurSource').lireServeur();

const MAINTENANT = Date.parse('2026-11-30T15:00:00Z');
const il_y_a = (m) => new Date(MAINTENANT - m * 60000).toISOString();

// ---------- règles pures ----------
test('Catégories protégées : sonographie, accouchement, césarienne, ECG, PAP test ; la consultation et la pharmacie jamais', () => {
  assert.deepStrictEqual(u.CATEGORIES_SANS_DOUBLON, ['sono', 'accouchement', 'cesarienne', 'ecg', 'pap']);
  assert.deepStrictEqual(u.categoriesProtegeesDesFiches([{ breakdown: { sono: 2000, service: 500, med: 100, labo: 900 } }, { breakdown: { ecg: 800, cesarienne: 0 } }]), ['sono', 'ecg']);
  assert.deepStrictEqual(u.categoriesProtegeesDesFiches([{ breakdown: { service: 500, med: 700 } }]), []);
});

test('Nom : sans accents ni majuscules, ordre des mots indifférent ; valide = 3 lettres, pas « xx », pas « Client comptoir »', () => {
  assert.strictEqual(u.nomPourComparer('  Joseph, MARIE '), u.nomPourComparer('marie joseph'));
  assert.strictEqual(u.nomPourComparer('Éloïse Père'), u.nomPourComparer('eloise pere'));
  for (const mauvais of ['', 'xx', 'XXX', 'x x', 'aa', '--', 'Client comptoir', 'client  Comptoir', null, undefined]) assert.strictEqual(u.nomValidePourActeProtege(mauvais), false, String(mauvais));
  for (const bon of ['Marie Joseph', 'Éli Pierre', 'Ann']) assert.strictEqual(u.nomValidePourActeProtege(bon), true, bon);
});

test('Réglage de la direction : 10 minutes par défaut ; 0 coupe ; hors bornes ou illisible = 10 (la protection reste active)', () => {
  assert.strictEqual(DEFAUTS.delaiDoublonActesMinutes, 10);
  assert.strictEqual(delaiDoublonActes({}), 10);
  assert.strictEqual(delaiDoublonActes(undefined), 10);
  assert.strictEqual(delaiDoublonActes({ delaiDoublonActesMinutes: 0 }), 0);
  assert.strictEqual(delaiDoublonActes({ delaiDoublonActesMinutes: 30 }), 30);
  assert.strictEqual(delaiDoublonActes({ delaiDoublonActesMinutes: '15' }), 15);
  for (const mauvais of [-1, 121, 2.5, 'abc', null]) assert.strictEqual(delaiDoublonActes({ delaiDoublonActesMinutes: mauvais }), 10, String(mauvais));
});

// ---------- contrôle complet sur une fausse base ----------
function faussesTables(tables) {
  const supabase = {
    from: (table) => {
      let lignes = [...(tables[table] || [])]; let borne = null;
      const c = {
        select: () => c, order: () => c,
        or: () => { lignes = lignes.filter(r => r.annule === false || r.annule == null); return c; },
        is: (k, v) => { lignes = lignes.filter(r => (r[k] == null) === (v === null)); return c; },
        gte: (k, v) => { borne = v; lignes = lignes.filter(r => Date.parse(r[k]) >= Date.parse(v)); return c; },
        in: (k, vs) => { lignes = lignes.filter(r => vs.includes(r[k])); return c; },
        then: (ok) => ok({ data: lignes, error: null }),
      };
      return c;
    },
  };
  const lireToutesLesPages = async (f) => { const r = await f(); if (r.error) throw new Error(r.error.message); return r.data; };
  const lireParLotsDIds = async (ids, f) => (ids.length ? lireToutesLesPages(() => f(ids)) : []);
  return { supabase, lire: { lireToutesLesPages, lireParLotsDIds } };
}
const TABLES = () => ({
  paiements: [
    { id: 'p1', numero_paiement: 516, patient_nom: 'Marie Joseph', date_paiement: il_y_a(4), fiche_id: 'f1', episode_id: 'e1', mode: 'cash', annule: false, supprime_le: null },
    { id: 'p2', numero_paiement: 517, patient_nom: 'xx', date_paiement: il_y_a(1), fiche_id: 'f2', episode_id: 'e2', mode: 'cash', annule: false, supprime_le: null },
    { id: 'p3', numero_paiement: 518, patient_nom: 'Anne Claire', date_paiement: il_y_a(30), fiche_id: 'f3', episode_id: 'e3', mode: 'cash', annule: false, supprime_le: null },
    { id: 'p4', numero_paiement: 519, patient_nom: 'Jean Pierre', date_paiement: il_y_a(3), fiche_id: null, episode_id: 'e4', mode: 'cash', annule: false, supprime_le: null },
    { id: 'p5', numero_paiement: 520, patient_nom: 'Rose Michel', date_paiement: il_y_a(2), fiche_id: 'f5', episode_id: 'e5', mode: 'cash', annule: true, supprime_le: null },
  ],
  fiches: [
    { id: 'f1', episode_id: 'e1', breakdown: { sono: 2000 }, supprime_le: null }, { id: 'f2', episode_id: 'e2', breakdown: { service: 500 }, supprime_le: null },
    { id: 'f3', episode_id: 'e3', breakdown: { sono: 2000 }, supprime_le: null }, { id: 'f4', episode_id: 'e4', breakdown: { ecg: 800 }, supprime_le: null },
    { id: 'f5', episode_id: 'e5', breakdown: { sono: 2000 }, supprime_le: null },
  ],
});
const vente = (nom, breakdown, extra = {}) => ({ nom_patient: nom, voie_entree: 'vente_comptoir', fiches: [{ breakdown, totalGlobal: 1000 }], ...extra });
const controle = (corps, minutes = 10, tables = TABLES()) => { const { supabase, lire } = faussesTables(tables); return u.controleDoublonActeExpress({ corps, supabase, lire, minutes, maintenantMs: MAINTENANT }); };

test('Sonographie pour la même personne (nom écrit autrement) à moins de 10 min, venue d\'un AUTRE poste : refusée (409) avec le temps écoulé et le n° du reçu', async () => {
  const r = await controle(vente('JOSEPH marie', { sono: 2000 }));
  assert.strictEqual(r.statut, 409); assert.strictEqual(r.code, 'DOUBLON_ACTE_RECENT');
  assert.deepStrictEqual([r.details.categorie, r.details.libelle, r.details.minutesDepuis, r.details.numero], ['sono', 'Sonographie', 4, 516]);
  assert.match(r.message, /JOSEPH marie a déjà « Sonographie » enregistré il y a 4 min \(reçu n° 516\)\. Une même personne ne peut pas avoir deux fois « Sonographie » à moins de 10 minutes d'intervalle\./);
});

test('Pas de doublon : autre nom, déjà 30 min, paiement annulé, autre type d\'acte, délai 0, import de sauvegarde, vente qui n\'est pas au comptoir', async () => {
  assert.strictEqual(await controle(vente('Marie Josephine', { sono: 2000 })), null, 'autre nom');
  assert.strictEqual(await controle(vente('Anne Claire', { sono: 2000 })), null, 'la sono d\'Anne Claire date de 30 min');
  assert.strictEqual(await controle(vente('Rose Michel', { sono: 2000 })), null, 'son paiement est annulé');
  assert.strictEqual(await controle(vente('Marie Joseph', { ecg: 800 })), null, 'un ECG après une sono : autre acte');
  assert.strictEqual(await controle(vente('Marie Joseph', { sono: 2000 }), 0), null, 'délai 0 = coupé');
  assert.strictEqual(await controle(vente('Marie Joseph', { sono: 2000 }, { import_sauvegarde: true })), null, 'jamais à la restauration d\'une sauvegarde');
  assert.strictEqual(await controle(vente('Marie Joseph', { sono: 2000 }, { voie_entree: 'consultation' })), null, 'seulement la vente comptoir');
  assert.ok(await controle(vente('Marie Joseph', { sono: 2000 }), 45), 'un délai plus long attrape plus loin');
});

test('EXCEPTION consultation (et pharmacie, labo) : jamais vérifiées, aucun nom exigé — « xx » passe', async () => {
  assert.strictEqual(await controle(vente('xx', { service: 500 })), null);
  assert.strictEqual(await controle(vente('xx', { service: 500, med: 300 })), null);
  assert.strictEqual(await controle(vente('Client Comptoir', { labo: 900 })), null);
});

test('Nom obligatoire pour un acte protégé : « xx », « Client Comptoir », vide → 400 avant toute recherche', async () => {
  for (const nom of ['xx', 'XXX', 'Client Comptoir', '  ']) {
    const r = await controle(vente(nom, { sono: 2000 }));
    assert.deepStrictEqual([r.statut, r.code], [400, 'NOM_REQUIS_ACTE'], nom);
  }
});

test('Paiement hors ligne non encore lié à sa fiche (fiche_id vide) : on lit l\'unique fiche de son épisode', async () => {
  const r = await controle(vente('Jean Pierre', { ecg: 800 }));
  assert.strictEqual(r.code, 'DOUBLON_ACTE_RECENT'); assert.strictEqual(r.details.categorie, 'ecg');
});

test('Dépôts, remboursements et fiches à la corbeille ne comptent pas', async () => {
  const t = TABLES();
  t.paiements[0].mode = 'depot';
  assert.strictEqual(await controle(vente('Marie Joseph', { sono: 2000 }), 10, t), null, 'un dépôt n\'est pas un acte');
  const t2 = TABLES(); t2.fiches[0].supprime_le = il_y_a(1); // fiche retirée de la caisse
  assert.strictEqual(await controle(vente('Marie Joseph', { sono: 2000 }), 10, t2), null);
});

// ---------- la route ----------
function executerBloc({ corps, rejeu = false, minutesReglees = 10, tables = TABLES() }) {
  const debut = source.indexOf("// 30/11 (Esdras : « pas de doublons, pour empêcher l'entrée du même argent 2 fois »)");
  const fin = source.indexOf("// 15/10 : cette route crée aussi le DOSSIER", debut);
  assert.ok(debut > 0 && fin > debut, 'bloc anti-doublon introuvable dans POST /api/episodes');
  const { supabase, lire } = faussesTables(tables);
  const audits = []; const fins = []; const res = { code: 200, corps: null, statusCode: 200, status(c) { this.code = c; this.statusCode = c; return this; }, json(b) { this.corps = b; return this; }, once(ev, fn) { if (ev === 'finish') fins.push(fn); } };
  const f = new (Object.getPrototypeOf(async function () {}).constructor)('req', 'res', 'd', 'estRejeu', 'enregistrerAuditServeur', 'controleDoublonActeExpress', 'supabase', 'lireToutesLesPages', 'lireParLotsDIds', 'lireReglagesDirection', 'delaiDoublonActes', 'console', 'Date', 'reserverActes', 'libererReservations', 'messageDoublonEnCours', 'categoriesProtegeesDesFiches', 'nomValidePourActeProtege', source.slice(debut, fin));
  const FauxDate = { now: () => MAINTENANT };
  const exec = f({ headers: {}, body: corps }, res, corps, () => rejeu, (_r, a, dt) => audits.push({ a, dt }),
    (args) => u.controleDoublonActeExpress({ ...args, supabase, lire }), supabase, lire.lireToutesLesPages, lire.lireParLotsDIds, async () => ({ delaiDoublonActesMinutes: minutesReglees }), delaiDoublonActes, { ...console, error() {} }, FauxDate, u.reserverActes, u.libererReservations, u.messageDoublonEnCours, u.categoriesProtegeesDesFiches, u.nomValidePourActeProtege);
  return exec.then((retour) => ({ res, audits, retour, terminer: () => fins.forEach(fn => fn()) }));
}

test('Route : vente EN DIRECT en doublon → 409 avec le code et le message, audit « doublon_acte_refuse », rien n\'est créé (la route s\'arrête avant tout insert)', async () => {
  const { res, audits } = await executerBloc({ corps: vente('Marie Joseph', { sono: 2000 }) });
  assert.strictEqual(res.code, 409); assert.strictEqual(res.corps.code, 'DOUBLON_ACTE_RECENT'); assert.match(res.corps.error, /a déjà « Sonographie »/);
  assert.strictEqual(res.corps.numero, 516);
  assert.strictEqual(audits[0].a, 'doublon_acte_refuse');
});

test('Route : REJEU de la file hors ligne en doublon → JAMAIS refusé (l\'argent est déjà dans le tiroir), seulement signalé « doublon_acte_suspect »', async () => {
  const { res, audits } = await executerBloc({ corps: vente('Marie Joseph', { sono: 2000 }), rejeu: true });
  assert.strictEqual(res.code, 200, 'pas de refus');
  assert.deepStrictEqual(audits.map(x => x.a), ['doublon_acte_suspect']);
  assert.strictEqual(audits[0].dt.hors_ligne, true);
});

test('Route : « xx » pour une sonographie → 400 ; consultation « xx » → passe ; réglage à 0 → passe ; contrôle en panne → la vente passe (jamais bloquer l\'argent par une panne de ce contrôle)', async () => {
  assert.strictEqual((await executerBloc({ corps: vente('xx', { sono: 2000 }) })).res.code, 400);
  assert.strictEqual((await executerBloc({ corps: vente('xx', { service: 500 }) })).res.code, 200);
  assert.strictEqual((await executerBloc({ corps: vente('Marie Joseph', { sono: 2000 }), minutesReglees: 0 })).res.code, 200);
  const debut = source.indexOf("// 30/11 (Esdras : « pas de doublons"); const fin = source.indexOf("// 15/10 : cette route crée aussi le DOSSIER", debut);
  assert.match(source.slice(debut, fin), /\.catch\(\(e\) => \{ console\.error\('Contrôle anti-doublon des actes indisponible \(vente laissée passer\)/);
});

test('Câblage : le contrôle se fait APRÈS la vérification du prix de la fiche et AVANT toute création du dossier ; le chemin de l\'argent (POST /api/paiements) n\'est pas touché', () => {
  const i = source.indexOf("app.post('/api/episodes'");
  const bloc = source.slice(i, i + 12000);
  assert.ok(bloc.indexOf('verifierTotalFiche(') < bloc.indexOf('controleDoublonActeExpress({'), 'après la vérification du prix');
  assert.ok(bloc.indexOf('controleDoublonActeExpress({') < bloc.indexOf(".from('dossiers')"), 'avant la création du dossier');
  assert.ok(bloc.indexOf('controleDoublonActeExpress({') < bloc.indexOf('numeroProvisoire()'), 'avant la création du dossier (numéro)');
  const debutPaiements = source.indexOf("app.post('/api/paiements'"); const finPaiements = source.indexOf("app.get('/api/depenses-caisse'");
  assert.ok(!/doublonsActes|controleDoublonActeExpress|doublon_acte/.test(source.slice(debutPaiements, finPaiements)));
});

// ---------- 01/12 : deux ventes simultanées (double clic) — #620 et #621 de « Jean Freana », 2 000 Gdes chacune, à 0,03 s d'écart, passaient TOUTES LES DEUX ----------
test('Réservation : la 2e vente du même acte pour la même personne, reçue pendant que la 1re s\'enregistre, est refusée (le paiement de la 1re n\'existe pas encore)', () => {
  u.viderReservations();
  const t0 = MAINTENANT;
  const r1 = u.reserverActes({ categories: ['sono'], nom: 'Jean Freana', localId: 'local-A', maintenantMs: t0 });
  assert.strictEqual(r1.conflit, null);
  const r2 = u.reserverActes({ categories: ['sono'], nom: 'freana JEAN', localId: 'local-B', maintenantMs: t0 + 30 });
  assert.deepStrictEqual(r2.conflit, { categorie: 'sono', libelle: 'Sonographie' }, 'même personne (ordre et casse indifférents), autre vente → refus');
  assert.deepStrictEqual(r2.cles, []);
  assert.strictEqual(u.reserverActes({ categories: ['sono'], nom: 'Jean Freana', localId: 'local-A', maintenantMs: t0 + 400 }).conflit, null, 'la relance de LA MÊME vente (même identifiant local) n\'est pas un doublon');
  assert.strictEqual(u.reserverActes({ categories: ['sono'], nom: 'Autre Personne', localId: 'local-C', maintenantMs: t0 + 40 }).conflit, null, 'une autre personne passe');
  assert.strictEqual(u.reserverActes({ categories: ['ecg'], nom: 'Jean Freana', localId: 'local-D', maintenantMs: t0 + 50 }).conflit, null, 'un autre acte pour la même personne passe');
  assert.strictEqual(u.reserverActes({ categories: ['sono'], nom: 'Jean Freana', localId: 'local-E', maintenantMs: t0 + u.DUREE_RESERVATION_MS + 1 }).conflit, null, 'la réservation expire (60 s) : on ne bloque pas plus longtemps que nécessaire');
  u.viderReservations();
});

test('Réservation libérée quand la vente échoue : on peut recommencer tout de suite', () => {
  u.viderReservations();
  const r1 = u.reserverActes({ categories: ['sono', 'ecg'], nom: 'Marie Joseph', localId: 'a', maintenantMs: MAINTENANT });
  assert.ok(u.reserverActes({ categories: ['ecg'], nom: 'Marie Joseph', localId: 'b', maintenantMs: MAINTENANT + 10 }).conflit);
  u.libererReservations(r1.cles);
  assert.strictEqual(u.reserverActes({ categories: ['sono'], nom: 'Marie Joseph', localId: 'b', maintenantMs: MAINTENANT + 20 }).conflit, null);
  u.viderReservations();
});

test('Route : deux ventes simultanées pour la même personne et le même acte, base VIDE → UNE passe, l\'autre est refusée (409) ; en revanche une consultation « xx » ou un rejeu hors ligne passent toujours', async () => {
  u.viderReservations();
  const vide = () => ({ paiements: [], fiches: [] });
  const corps = (loc) => ({ ...vente('Jean Freana', { sono: 2000 }), local_id: loc });
  const [a, b] = await Promise.all([executerBloc({ corps: corps('local-1'), tables: vide() }), executerBloc({ corps: corps('local-2'), tables: vide() })]);
  const codes = [a.res.code, b.res.code].sort();
  assert.deepStrictEqual(codes, [200, 409], 'une seule passe');
  const refusee = a.res.code === 409 ? a : b;
  assert.strictEqual(refusee.res.corps.code, 'DOUBLON_ACTE_RECENT'); assert.match(refusee.res.corps.error, /en cours d'enregistrement/);
  assert.strictEqual(refusee.audits[0].a, 'doublon_acte_refuse');
  // Le rejeu hors ligne n'est jamais refusé, même avec une réservation en cours.
  assert.strictEqual((await executerBloc({ corps: corps('local-3'), rejeu: true, tables: vide() })).res.code, 200);
  // Une consultation « xx » n'est jamais réservée ni refusée.
  assert.strictEqual((await executerBloc({ corps: vente('xx', { service: 500 }), tables: vide() })).res.code, 200);
  assert.strictEqual((await executerBloc({ corps: vente('xx', { service: 500 }), tables: vide() })).res.code, 200);
  u.viderReservations();
});

test('Route : si la vente est refusée ou échoue (statut >= 400), sa réservation est libérée à la fin de la réponse ; une vente réussie la garde', async () => {
  u.viderReservations();
  const t = () => ({ paiements: [], fiches: [] });
  const c = (loc) => ({ ...vente('Rose Pierre', { ecg: 800 }), local_id: loc });
  const a = await executerBloc({ corps: c('l1'), tables: t() });
  assert.strictEqual(a.res.code, 200);
  assert.strictEqual((await executerBloc({ corps: c('l2'), tables: t() })).res.code, 409, 'vente réussie : la réservation reste');
  a.res.statusCode = 500; a.terminer(); // la 1re finit par une erreur serveur
  assert.strictEqual((await executerBloc({ corps: c('l3'), tables: t() })).res.code, 200, 'réservation libérée après l\'échec');
  u.viderReservations();
});

test('Câblage : la réservation est posée AVANT la lecture des paiements, de façon synchrone, et seulement pour une vente en direct avec nom valide', () => {
  const debut = source.indexOf("// 30/11 (Esdras : « pas de doublons"); const fin = source.indexOf("// 15/10 : cette route crée aussi le DOSSIER", debut);
  const bloc = source.slice(debut, fin);
  assert.ok(bloc.indexOf('reserverActes(') > 0 && bloc.indexOf('reserverActes(') < bloc.indexOf('controleDoublonActeExpress({'), 'réservation avant le contrôle en base');
  assert.match(bloc, /nomValidePourActeProtege\(d\.nom_patient\) && !estRejeu\(req\)/);
  assert.match(bloc, /res\.once\('finish', \(\) => \{ if \(res\.statusCode >= 400\) libererReservations\(reservation\.cles\); \}\)/);
  const entre = bloc.slice(bloc.indexOf('const reservation = reserverActes('), bloc.indexOf('if (reservation.conflit)'));
  assert.ok(!/await/.test(entre), 'aucun await entre la lecture et l\'écriture de la réservation');
});
