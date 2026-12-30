// routes/lotsFiches.js — Archivage, onglet « Fiches par lot » (30/12, Esdras). Tables : sql/fiches_par_lot.sql ; règles : utils/lotsFiches.js.
//  - GET   /api/dossiers-papier/lots                          : la liste des lots, sans les fiches (l'app compare maj_le et ne recharge que les lots changés).
//  - GET   /api/dossiers-papier/lots/:id                      : un lot avec ses fiches.
//  - POST  /api/dossiers-papier/lots                          : importer un lot (ids donnés par l'appareil : rejouable). Un numéro déjà présent est refusé, jamais remplacé.
//  - PATCH /api/dossiers-papier/lots/:id/fiches/:ficheId      : { champs, verifiee, date } — corriger et / ou cocher « vérifié » (chaque correction s'ajoute à l'historique de la fiche).
//  - PATCH /api/dossiers-papier/lots/:id/enregistrer          : { fiches: [ids vérifiées sur l'appareil], date } — seulement si TOUTES les fiches sont vérifiées.
//  - PATCH /api/dossiers-papier/lots/:id/rouvrir              : { date } — le lot revient dans « À vérifier », ses fiches restent cochées ; qui et quand sont gardés.
// Droits : ceux qui ÉCRIVENT dans l'archivage (l'archiviste, la direction, l'administrateur), pour la lecture aussi : ces fiches portent téléphones et dates de naissance.
// Gestes faits hors ligne : rejoués avec leur heure réelle (X-CHF-Rejeu). Si un geste arrive en retard, après « Enregistrer le lot » de la MÊME personne, il fait encore partie de ce lot : accepté.
// Ces fiches ne sont jamais des entrées de l'archive. L'onglet est livré vide : un lot n'entre que par le bouton « Importer un lot », choisi par la personne.
const { validerGeste, validerImport, differences, ligneLot, ligneFiche } = require('../utils/lotsFiches');
const { estRejeu, heureDuPaiement } = require('../utils/heureServeur');

const MESSAGE_DROIT = "Les fiches par lot sont réservées à l'archiviste et à la direction.";
const MESSAGE_SQL = "Les fiches par lot ne sont pas encore activées : colle fiches_par_lot.sql dans le SQL Editor de Supabase.";
const PAGE = 1000;
const tableAbsente = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || (/lots_fiches|fiches_lot/.test(String(e.message)) && /does not exist|schema cache/.test(String(e.message))));

module.exports = function monterLotsFiches(app, { aPermission, enregistrerAuditServeur, estUnVraiUuid, supabase }) {
  const autorise = async (uid) => (await aPermission(uid, 'dossier_numero_saisir')) || ((await aPermission(uid, 'direction_voir')) && (await aPermission(uid, 'fiche_patient_modifier')));
  const route = (f) => async (req, res) => {
    try {
      if (!(await autorise(req.user.id))) return res.status(403).json({ error: MESSAGE_DROIT });
      if ([req.params.id, req.params.ficheId].some(x => x !== undefined && !estUnVraiUuid(x))) return res.status(404).json({ error: 'Lot ou fiche introuvable.' });
      await f(req, res);
    } catch (e) {
      if (tableAbsente(e)) return res.status(503).json({ error: MESSAGE_SQL });
      res.status(500).json({ error: (e && e.message) || 'Erreur.' });
    }
  };
  const lire = async (requete) => { const { data, error } = await requete; if (error) throw error; return data; };
  const toutesLesLignes = async (requete) => { const l = []; for (;;) { const page = (await lire(requete().range(l.length, l.length + PAGE - 1))) || []; l.push(...page); if (page.length < PAGE) return l; } };
  const lireLot = (id) => lire(supabase.from('lots_fiches').select('*').eq('id', id).maybeSingle());
  const lireFiches = (id) => toutesLesLignes(() => supabase.from('fiches_lot').select('*').eq('lot_id', id).order('id'));
  const personne = (req) => req.user.email || req.user.id;
  const dateDuGeste = (req) => heureDuPaiement({ dateClient: req.body && req.body.date, rejeu: estRejeu(req) }).date;

  app.get('/api/dossiers-papier/lots', route(async (_req, res) => {
    let lots;
    try { lots = await toutesLesLignes(() => supabase.from('lots_fiches').select('*').order('id')); }
    catch (e) { if (!tableAbsente(e)) throw e; lots = []; } // script SQL pas encore collé : onglet vide
    res.json({ lots: lots.map(ligneLot) });
  }));

  app.get('/api/dossiers-papier/lots/:id', route(async (req, res) => {
    const lot = await lireLot(req.params.id); // le lot AVANT ses fiches : s'il change entre les deux, son maj_le sera plus récent que celui rendu et l'app le relira
    if (!lot) return res.status(404).json({ error: 'Lot introuvable.' });
    res.json({ lot: { ...ligneLot(lot), fiches: (await lireFiches(lot.id)).map(ligneFiche) } });
  }));

  app.post('/api/dossiers-papier/lots', route(async (req, res) => {
    const v = validerImport(req.body, estUnVraiUuid);
    if (v.erreur) return res.status(400).json({ error: v.erreur });
    const refusNumero = () => res.status(409).json({ code: 'LOT_DEJA_PRESENT', error: `Le lot ${v.numero} est déjà dans l'onglet : rien n'a été importé.` });
    let lot = await lireLot(req.body.id); const rejoue = !!lot;
    if (lot && lot.numero !== v.numero) return refusNumero();
    if (!lot) {
      const r = await supabase.from('lots_fiches').insert({ id: req.body.id, numero: v.numero }).select().maybeSingle();
      if (r.error && r.error.code === '23505') return refusNumero();
      if (r.error) throw r.error;
      lot = r.data;
    }
    // Une seule instruction pour toutes les fiches (tout ou rien). Rejeu : celles déjà là restent comme elles sont, avec leurs vérifications.
    await lire(supabase.from('fiches_lot').upsert(v.lignes, { onConflict: 'id', ignoreDuplicates: true }).select('id'));
    if (!rejoue) await enregistrerAuditServeur(req, 'lot_fiches_importe', { lot_id: lot.id, lot: lot.numero, fiches: v.lignes.length });
    res.status(rejoue ? 200 : 201).json({ success: true, id: lot.id, lot: ligneLot(await lireLot(lot.id)) });
  }));

  app.patch('/api/dossiers-papier/lots/:id/fiches/:ficheId', route(async (req, res) => {
    const v = validerGeste(req.body);
    if (v.erreur) return res.status(400).json({ error: v.erreur });
    const lot = await lireLot(req.params.id);
    const fiche = lot && await lire(supabase.from('fiches_lot').select('*').eq('id', req.params.ficheId).eq('lot_id', lot.id).maybeSingle());
    if (!fiche) return res.status(404).json({ error: 'Fiche introuvable.' });
    const date = dateDuGeste(req);
    const enRetard = lot.statut === 'verifie' && estRejeu(req) && lot.verifie_par_uid === req.user.id && !!lot.verifie_le && Date.parse(date) <= Date.parse(lot.verifie_le);
    if (lot.statut === 'verifie' && !enRetard) return res.status(409).json({ code: 'LOT_DEJA_VERIFIE', error: `Le lot ${lot.numero} est déjà enregistré : rouvre-le pour changer une fiche.` });
    const d = differences(fiche, v.colonnes); const corrigee = Object.keys(d.colonnes).length > 0;
    const maj = { ...d.colonnes };
    if (corrigee) maj.corrections = [...(Array.isArray(fiche.corrections) ? fiche.corrections : []), { date, par: personne(req), avant: d.avant, apres: d.apres }];
    if (v.verifiee !== undefined && v.verifiee !== (fiche.verifiee === true) && !(enRetard && !v.verifiee)) Object.assign(maj, { verifiee: v.verifiee, verifiee_le: v.verifiee ? date : null, verifiee_par: v.verifiee ? personne(req) : null });
    let ligne = fiche;
    if (Object.keys(maj).length > 0) ligne = await lire(supabase.from('fiches_lot').update(maj).eq('id', fiche.id).select().maybeSingle());
    if (corrigee) await enregistrerAuditServeur(req, 'fiche_lot_corrigee', { lot_id: lot.id, lot: lot.numero, fiche_id: fiche.id, avant: d.avant, apres: d.apres });
    res.json({ success: true, fiche: ligneFiche(ligne || fiche) });
  }));

  app.patch('/api/dossiers-papier/lots/:id/enregistrer', route(async (req, res) => {
    const lot = await lireLot(req.params.id);
    if (!lot) return res.status(404).json({ error: 'Lot introuvable.' });
    if (lot.statut === 'verifie') return res.json({ success: true, deja_enregistre: true, lot: ligneLot(lot) });
    const surLAppareil = new Set(Array.isArray(req.body && req.body.fiches) ? req.body.fiches : []);
    const fiches = await lireFiches(lot.id);
    const manquantes = fiches.filter(f => f.verifiee !== true);
    if (fiches.length === 0 || manquantes.some(f => !surLAppareil.has(f.id))) return res.status(409).json({ code: 'LOT_INCOMPLET', error: `Le lot ${lot.numero} a encore des patients à vérifier.` });
    const date = dateDuGeste(req); const par = personne(req);
    // Cochées sur l'appareil, mais leur geste n'est pas encore arrivé (file hors ligne) : c'est la même personne qui enregistre le lot.
    for (const f of manquantes) await lire(supabase.from('fiches_lot').update({ verifiee: true, verifiee_le: date, verifiee_par: par }).eq('id', f.id).select());
    const evenements = [...(Array.isArray(lot.evenements) ? lot.evenements : []), { action: 'enregistre', date, par }];
    const lignes = await lire(supabase.from('lots_fiches').update({ statut: 'verifie', verifie_le: date, verifie_par: par, verifie_par_uid: req.user.id, evenements }).eq('id', lot.id).eq('statut', 'a_verifier').select());
    if (lignes && lignes.length) await enregistrerAuditServeur(req, 'lot_fiches_enregistre', { lot_id: lot.id, lot: lot.numero, fiches: fiches.length });
    res.json({ success: true, lot: ligneLot((lignes && lignes[0]) || await lireLot(lot.id)) });
  }));

  app.patch('/api/dossiers-papier/lots/:id/rouvrir', route(async (req, res) => {
    const lot = await lireLot(req.params.id);
    if (!lot) return res.status(404).json({ error: 'Lot introuvable.' });
    if (lot.statut !== 'verifie') return res.json({ success: true, deja_ouvert: true, lot: ligneLot(lot) });
    const date = dateDuGeste(req);
    const evenements = [...(Array.isArray(lot.evenements) ? lot.evenements : []), { action: 'rouvert', date, par: personne(req) }];
    const lignes = await lire(supabase.from('lots_fiches').update({ statut: 'a_verifier', verifie_le: null, verifie_par: null, verifie_par_uid: null, evenements }).eq('id', lot.id).eq('statut', 'verifie').select());
    if (lignes && lignes.length) await enregistrerAuditServeur(req, 'lot_fiches_rouvert', { lot_id: lot.id, lot: lot.numero, enregistre_le: lot.verifie_le, enregistre_par: lot.verifie_par });
    res.json({ success: true, lot: ligneLot((lignes && lignes[0]) || await lireLot(lot.id)) });
  }));
};
