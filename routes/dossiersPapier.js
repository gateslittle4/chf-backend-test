// routes/dossiersPapier.js — Onglet « Archiviste » (28/11, Esdras : « je peux savoir quand un dossier entre dans l'archive, avec sa date, mais je ne sais pas quand il en sort »).
// Suivi de l'emplacement du dossier PAPIER d'un patient : « entré à l'archiviste » / « sorti de l'archiviste », chaque coche gardée avec qui et quand (heure du serveur).
//  - Le droit est celui de l'archiviste (dossier_numero_saisir) ou de la direction (direction_voir) : aucun nouveau droit à répartir dans la matrice des rôles.
//  - Un mouvement coché par erreur est ANNULÉ (annule = true, avec qui et quand), jamais effacé.
//  - La sortie « automatique » (un médicament acheté à la caisse) est DÉDUITE des paiements À LA LECTURE (GET /api/dossiers-papier/suivi, voir utils/suiviDossiersPapier.js) : rien n'est écrit dans le chemin
//    de l'argent (POST /api/paiements est inchangé), et l'archiviste — qui n'a pas le droit de lire les paiements — voit quand même l'état et la date de sortie.
//  - 08/12 (Esdras : « dans archiviste, qu'on modifie directement le numéro du dossier et le nom du patient dans le même onglet, avec un petit crayon ») : PATCH /api/dossiers-papier/dossiers/:id,
//    avec le même droit (archiviste ou direction) — l'archiviste n'a ni fiche_patient_modifier ni caisse_travailler, donc ne pouvait pas le faire par les routes de la Fiche Patient.
//  - Tant que sql/mouvements_dossier_papier.sql n'est pas appliqué, la lecture renvoie une liste vide et l'écriture répond 503 avec la consigne.
const { construireSuivi, fenetreJourHaiti } = require('../utils/suiviDossiersPapier');
const { formaterNomPropre } = require('../utils/dossiers');
const { erreurNumeroDossier } = require('../utils/numeroDossier');
const { anciensNomsApresRenommage } = require('../utils/naissance');
const { estRejeu, heureDuPaiement } = require('../utils/heureServeur');
const { typesValides, partenaireValide } = require('../utils/validationsArchivage');

module.exports = function monterDossiersPapier(app, { aPermission, enregistrerAuditServeur, lireParLotsDIds, lireToutesLesPages, supabase }) { // @enveloppe
const tableDossiersPapierAbsente = (e) => /mouvements_dossier_papier/.test(String(e && e.message)) && /does not exist|schema cache|relation/.test(String(e && e.message));
const peutSuivreLesDossiersPapier = async (uid) => (await aPermission(uid, 'dossier_numero_saisir')) || (await aPermission(uid, 'direction_voir'));
// 23/12 (remarque de Codex sur la PR 237) : direction_voir est un droit de LECTURE. Le PDG (et le visiteur) l'ont sans aucun droit d'écriture : ils voient l'onglet, mais n'y changent rien
// (crayon numéro/nom, coches, types, corrections). Écrire demande le droit de l'archiviste (dossier_numero_saisir), ou direction_voir AVEC fiche_patient_modifier (direction, administrateur).
const MESSAGE_LECTURE_SEULE_ARCHIVE = "Ce compte voit l'archivage en lecture seule : il faut le droit 'dossier_numero_saisir', ou 'direction_voir' avec 'fiche_patient_modifier'.";
const peutModifierLArchive = async (uid) => (await aPermission(uid, 'dossier_numero_saisir')) || ((await aPermission(uid, 'direction_voir')) && (await aPermission(uid, 'fiche_patient_modifier')));
// Colonnes lues sur les dossiers, de la plus complète à la plus simple : tant qu'un script SQL n'est pas collé, la colonne manque (42703) et on retombe sur la lecture d'avant.
// Le résultat est gardé 60 s : une fois le script collé, la colonne est prise en compte dans la minute.
const COLONNES_DOSSIERS = ['id, nom, numero_dossier, sexe, mere_dossier_id, types_archive, partenaire_archive', 'id, nom, numero_dossier, sexe, mere_dossier_id, types_archive', 'id, nom, numero_dossier, sexe, mere_dossier_id', 'id, nom, numero_dossier'];
let colonnesGardees = { valeur: null, jusqua: 0 };
async function colonnesDossiersLisibles() {
  if (colonnesGardees.valeur && Date.now() < colonnesGardees.jusqua) return colonnesGardees.valeur;
  let valeur = COLONNES_DOSSIERS[COLONNES_DOSSIERS.length - 1];
  for (const colonnes of COLONNES_DOSSIERS) {
    const r = await supabase.from('dossiers').select(colonnes).limit(1);
    if (!r.error) { valeur = colonnes; break; }
    if (r.error.code !== '42703') break;
  }
  colonnesGardees = { valeur, jusqua: Date.now() + 60000 };
  return valeur;
}
const MESSAGE_SQL_DOSSIERS_PAPIER = "Le suivi des dossiers papier n'est pas encore activé : colle mouvements_dossier_papier.sql dans le SQL Editor de Supabase.";
app.get('/api/dossiers-papier/mouvements', async (req, res) => {
  if (!(await peutSuivreLesDossiersPapier(req.user.id))) return res.status(403).json({ error: "Permission 'dossier_numero_saisir' ou 'direction_voir' requise." });
  try {
    res.json(await lireToutesLesPages(() => supabase.from('mouvements_dossier_papier').select('*').eq('annule', false).order('date', { ascending: false }).order('id')));
  } catch (e) {
    if (tableDossiersPapierAbsente(e)) return res.json([]);
    res.status(500).json({ error: e.message });
  }
});
// Le suivi : les patients qui ont fait une transaction le JOUR demandé (jour d'Haïti, AAAA-MM-JJ), ou — avec q (2 lettres au moins) — les dossiers dont le nom ou le numéro ressemble, quelle que soit la date
// et MÊME sans transaction (un patient tout juste ajouté par l'archiviste doit pouvoir être coché « entré »).
// Chaque ligne porte l'état du dossier papier (pas entré / dans l'archive / sorti), la date d'entrée et la date de sortie (à la main ou automatique : médicament acheté à la caisse).
app.get('/api/dossiers-papier/suivi', async (req, res) => {
  if (!(await peutSuivreLesDossiersPapier(req.user.id))) return res.status(403).json({ error: "Permission 'dossier_numero_saisir' ou 'direction_voir' requise." });
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  const jour = typeof req.query.jour === 'string' ? req.query.jour.trim() : '';
  const recherche = q.length >= 2;
  const fenetre = recherche ? null : fenetreJourHaiti(jour);
  if (!recherche && !fenetre) return res.status(400).json({ error: 'jour (AAAA-MM-JJ) ou q (2 lettres au moins) requis.' });
  try {
    let dossiers;
    const idsForces = new Set(); // 10/12 : TOUS les dossiers de la liste sont ceux de l'archive (entrés ce jour-là, ou créés ce jour-là par l'archive) : aucun n'est écarté pour « pas de transaction »
    // 10/12 (Esdras : « je ne veux pas que les dossiers de la caisse viennent dans la partie archivage ; l'archivage gère ses propres dossiers ») : les dossiers de l'archive = ceux CRÉÉS par l'archive
    // (colonne cree_par_archive, sql/cree_par_archive_dossiers.sql) + ceux qui ont déjà une entrée dans le journal des dossiers papier. Ni les paiements ni les dossiers créés par la caisse n'en font partie.
    const idsArchive = async () => {
      const ids = new Set();
      try {
        for (const m of await lireToutesLesPages(() => supabase.from('mouvements_dossier_papier').select('id, dossier_id').eq('annule', false).order('id'))) if (m.dossier_id) ids.add(m.dossier_id);
      } catch (e) { if (!tableDossiersPapierAbsente(e)) throw e; }
      try {
        for (const d of await lireToutesLesPages(() => supabase.from('dossiers').select('id').eq('cree_par_archive', true).is('fusionne_dans', null).order('id'))) if (d.id) ids.add(d.id);
      } catch (e) { /* colonne pas encore créée : seuls les dossiers déjà entrés comptent */ }
      return [...ids];
    };
    if (recherche) {
      const motif = `%${q.replace(/[%_\\]/g, ' ')}%`;
      const colonnes = await colonnesDossiersLisibles();
      const ids = await idsArchive();
      const [parNom, parNumero] = await Promise.all([
        lireParLotsDIds(ids, lot => supabase.from('dossiers').select(colonnes).in('id', lot).is('fusionne_dans', null).ilike('nom', motif).order('nom').limit(50)),
        lireParLotsDIds(ids, lot => supabase.from('dossiers').select(colonnes).in('id', lot).is('fusionne_dans', null).ilike('numero_dossier', motif).order('nom').limit(50)),
      ]);
      const vus = new Map(); [...parNom, ...parNumero].forEach(d => vus.set(d.id, d));
      dossiers = [...vus.values()].sort((a, b) => String(a.nom || '').localeCompare(String(b.nom || ''), 'fr')).slice(0, 50);
    } else {
      // Jour DÉJÀ PASSÉ : seulement les dossiers entrés ce jour-là. Aujourd'hui (ou à venir) : les entrées du jour + les dossiers que l'archive vient de créer et qui ne sont pas encore entrés.
      const jourPasse = new Date(fenetre.fin).getTime() <= Date.now();
      const idsDossiers = [];
      const ajouter = (id) => { if (id) { idsForces.add(id); if (!idsDossiers.includes(id)) idsDossiers.push(id); } };
      try {
        const entreesDuJour = await lireToutesLesPages(() => supabase.from('mouvements_dossier_papier').select('id, dossier_id').eq('type', 'entree').eq('annule', false).gte('date', fenetre.debut).lt('date', fenetre.fin).order('date').order('id'));
        for (const m of entreesDuJour) ajouter(m.dossier_id);
      } catch (e) { if (!tableDossiersPapierAbsente(e)) throw e; }
      if (!jourPasse) {
        try {
          const crees = await lireToutesLesPages(() => supabase.from('dossiers').select('id').eq('cree_par_archive', true).is('fusionne_dans', null).gte('date_creation', fenetre.debut).lt('date_creation', fenetre.fin).order('date_creation').order('id'));
          for (const d of crees) ajouter(d.id);
        } catch (e) { /* colonne pas encore créée : la liste reste celle des entrées du jour */ }
      }
      const colonnes = await colonnesDossiersLisibles();
      dossiers = await lireParLotsDIds(idsDossiers, lot => supabase.from('dossiers').select(colonnes).in('id', lot).is('fusionne_dans', null).order('id'));
    }
    const idsDossiers = dossiers.map(d => d.id);
    const episodes = await lireParLotsDIds(idsDossiers, lot => supabase.from('episodes').select('id, dossier_id, type_patient, ong_partenaire').in('dossier_id', lot).is('supprime_le', null).order('id'));
    const paiements = await lireParLotsDIds(episodes.map(e => e.id), lot => supabase.from('paiements')
      .select('id, numero_paiement, episode_id, fiche_id, mode, date_paiement, annule, supprime_le').in('episode_id', lot).or('annule.eq.false,annule.is.null').is('supprime_le', null).order('date_paiement').order('id'));
    const fiches = await lireParLotsDIds([...new Set(paiements.map(p => p.fiche_id).filter(Boolean))], lot => supabase.from('fiches').select('id, breakdown').in('id', lot).order('id'));
    let mouvements = [];
    try { mouvements = await lireParLotsDIds(idsDossiers, lot => supabase.from('mouvements_dossier_papier').select('*').in('dossier_id', lot).eq('annule', false).order('date').order('id')); }
    catch (e) { if (!tableDossiersPapierAbsente(e)) throw e; } // SQL pas encore appliqué : aucun mouvement connu, tout est « pas entré »
    res.json({ jour: fenetre ? jour : null, q: recherche ? q : null, lignes: construireSuivi({ dossiers, episodes, paiements, fiches, mouvements, fenetre, inclureSansTransaction: recherche, idsForces }) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
app.post('/api/dossiers-papier/mouvements', async (req, res) => {
  if (!(await peutModifierLArchive(req.user.id))) return res.status(403).json({ error: MESSAGE_LECTURE_SEULE_ARCHIVE });
  const dossierId = typeof req.body.dossier_id === 'string' ? req.body.dossier_id.trim() : '';
  const type = req.body.type;
  if (!dossierId || dossierId.length > 100) return res.status(400).json({ error: 'dossier_id requis.' });
  if (type !== 'entree' && type !== 'sortie') return res.status(400).json({ error: "type doit être 'entree' ou 'sortie'." });
  const local_id = req.body.local_id || req.body.localId || null;
  const note = typeof req.body.note === 'string' && req.body.note.trim() ? req.body.note.trim().slice(0, 300) : null;
  if (local_id) {
    const { data: deja, error: erreurLecture } = await supabase.from('mouvements_dossier_papier').select('*').eq('local_id', local_id).maybeSingle();
    if (erreurLecture && tableDossiersPapierAbsente(erreurLecture)) return res.status(503).json({ error: MESSAGE_SQL_DOSSIERS_PAPIER });
    if (deja) return res.status(200).json({ success: true, mouvement: deja, deja_enregistre: true }); // rejeu : déjà enregistré
  }
  const { data: dossier, error: erreurDossier } = await supabase.from('dossiers').select('*').eq('id', dossierId).maybeSingle();
  if (erreurDossier) return res.status(500).json({ error: erreurDossier.message });
  if (!dossier) return res.status(404).json({ error: 'Dossier introuvable.' });
  // 08/12 (Esdras : « rends-le possible hors ligne ») : une coche faite SANS internet est rejouée plus tard par l'app (en-tête X-CHF-Rejeu) avec l'heure réelle du geste (`date`).
  // On la garde (jamais dans le futur, même règle que pour les paiements) ; en direct, l'heure du serveur fait toujours foi.
  const ligneMouvement = { dossier_id: dossierId, type, note, par: req.user.email || req.user.id, par_uid: req.user.id, local_id };
  if (estRejeu(req) && req.body.date) {
    const h = heureDuPaiement({ dateClient: req.body.date, rejeu: true });
    if (!(h.details && h.details.heure_inconnue)) ligneMouvement.date = h.date;
  }
  // 09/12 (Esdras : « chaque date est propre et garde ce qui a été écrit pour elle : la situation de la personne peut évoluer ») : chaque ENTRÉE garde la photo du dossier à cette date — ses types,
  // son nom et son numéro d'alors. Elle ne bouge plus quand le dossier change ensuite (le nom, le numéro et les types actuels se modifient sur le dossier, jamais sur les dates passées).
  let photoEntree = {};
  if (type === 'entree') {
    const typesRecus = typesValides(req.body.types);
    const partenaireRecu = partenaireValide(req.body.partenaire);
    photoEntree = { types: typesRecus || (Array.isArray(dossier.types_archive) ? dossier.types_archive : null), nom_dossier: dossier.nom || null, numero_dossier: dossier.numero_dossier || null,
      partenaire: partenaireRecu === undefined ? (dossier.partenaire_archive || null) : (partenaireRecu || null) };
  }
  let { data, error } = await supabase.from('mouvements_dossier_papier').insert({ ...ligneMouvement, ...photoEntree }).select().single();
  if (error && error.code === '42703' && type === 'entree') ({ data, error } = await supabase.from('mouvements_dossier_papier').insert(ligneMouvement).select().single()); // script SQL des dates figées pas encore collé : l'entrée est quand même enregistrée
  if (error) {
    if (tableDossiersPapierAbsente(error)) return res.status(503).json({ error: MESSAGE_SQL_DOSSIERS_PAPIER });
    if (error.code === '23505' && local_id) return res.status(200).json({ success: true, deja_enregistre: true });
    return res.status(500).json({ error: error.message });
  }
  await enregistrerAuditServeur(req, type === 'entree' ? 'dossier_papier_entree' : 'dossier_papier_sortie', { dossier_id: dossierId, nom: dossier.nom || null, mouvement_id: data.id });
  res.status(201).json({ success: true, mouvement: data });
});
app.patch('/api/dossiers-papier/mouvements/:id/annuler', async (req, res) => {
  if (!(await peutModifierLArchive(req.user.id))) return res.status(403).json({ error: MESSAGE_LECTURE_SEULE_ARCHIVE });
  // 09/12 : un mouvement d'une date PASSÉE (suivi d'une entrée plus récente) ne s'annule pas par un simple clic : l'archiviste peut le faire, mais APRÈS confirmation (confirme: true) ;
  // le motif est facultatif, et la trace reste dans le journal.
  const motifAnnulation = typeof (req.body && req.body.motif) === 'string' ? req.body.motif.trim() : '';
  const confirmeDatePassee = !!(req.body && req.body.confirme === true);
  {
    const { data: cible, error: erreurCible } = await supabase.from('mouvements_dossier_papier').select('*').eq('id', req.params.id).maybeSingle();
    if (erreurCible) return res.status(tableDossiersPapierAbsente(erreurCible) ? 503 : 500).json({ error: erreurCible.message });
    if (cible && cible.annule !== true) {
      const { data: entrees, error: erreurEntrees } = await supabase.from('mouvements_dossier_papier').select('id, date, type, annule').eq('dossier_id', cible.dossier_id).eq('type', 'entree');
      if (erreurEntrees) return res.status(500).json({ error: erreurEntrees.message });
      const passe = (entrees || []).some(e => e && e.annule !== true && e.id !== cible.id && Date.parse(e.date) > Date.parse(cible.date));
      if (passe && !confirmeDatePassee) return res.status(409).json({ error: "Une entrée plus récente existe : c'est une date passée. Confirme pour la modifier.", code: 'CONFIRMATION_REQUISE' });
    }
  }
  const { data, error } = await supabase.from('mouvements_dossier_papier')
    .update({ annule: true, annule_par: req.user.email || req.user.id, annule_par_uid: req.user.id, annule_le: new Date().toISOString() })
    .eq('id', req.params.id).eq('annule', false).select().maybeSingle();
  if (error) return res.status(tableDossiersPapierAbsente(error) ? 503 : 500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Mouvement introuvable, ou déjà annulé.' });
  await enregistrerAuditServeur(req, 'dossier_papier_annule', { dossier_id: data.dossier_id, type: data.type, mouvement_id: data.id, ...(confirmeDatePassee ? { date_passee_confirmee: true } : {}), ...(motifAnnulation ? { motif: motifAnnulation } : {}) });
  res.json({ success: true, mouvement: data });
});
// 08/12 : corriger le numéro et/ou le nom d'un dossier depuis l'onglet Archiviste. Corps : { numero_dossier?, nom? } (au moins un). Le numéro passe par la même fonction Postgres que
// POST /api/dossiers/:id/numero (unicité, 409 si déjà pris) et est fait EN PREMIER : s'il est refusé, rien n'a changé. Le nom est mis en forme comme partout (majuscules) et l'ancien
// nom est gardé dans anciens_noms. Les deux gestes sont écrits dans le journal d'audit.
app.patch('/api/dossiers-papier/dossiers/:id', async (req, res) => {
  if (!(await peutModifierLArchive(req.user.id))) return res.status(403).json({ error: MESSAGE_LECTURE_SEULE_ARCHIVE });
  const corps = req.body && typeof req.body === 'object' ? req.body : {};
  const veutNumero = corps.numero_dossier !== undefined;
  const veutNom = corps.nom !== undefined;
  if (!veutNumero && !veutNom) return res.status(400).json({ error: 'Indique le numéro de dossier et/ou le nom à changer.' });
  if (veutNom) {
    if (typeof corps.nom !== 'string' || !corps.nom.trim()) return res.status(400).json({ error: 'Le nom est requis.' });
    if (corps.nom.length > 200) return res.status(400).json({ error: 'Le nom est trop long (200 caractères au plus).' });
  }
  if (veutNumero) {
    const erreurNumero = erreurNumeroDossier(corps.numero_dossier);
    if (erreurNumero) return res.status(400).json({ error: erreurNumero });
  }
  const { data: avant, error: erreurLecture } = await supabase.from('dossiers').select('id, nom, numero_dossier, anciens_noms').eq('id', req.params.id).maybeSingle();
  if (erreurLecture && erreurLecture.code !== '42703' && erreurLecture.code !== '22P02') return res.status(500).json({ error: erreurLecture.message });
  let dossierAvant = avant;
  if (erreurLecture && erreurLecture.code === '42703') { // colonne anciens_noms absente (SQL pas collé) : on relit sans elle
    const { data: sans } = await supabase.from('dossiers').select('id, nom, numero_dossier').eq('id', req.params.id).maybeSingle();
    dossierAvant = sans;
  }
  if (!dossierAvant) return res.status(404).json({ error: 'Dossier introuvable.' });
  const resultat = { id: dossierAvant.id, nom: dossierAvant.nom, numero_dossier: dossierAvant.numero_dossier };
  if (veutNumero) {
    const numero = String(corps.numero_dossier).trim();
    if (numero !== String(dossierAvant.numero_dossier || '')) {
      const { data, error } = await supabase.rpc('attribuer_numero_dossier', { p_dossier: req.params.id, p_numero: numero });
      if (error) {
        if (['42883', 'PGRST202'].includes(String(error.code))) return res.status(503).json({ error: "Le script sql/numero_dossier_compteur.sql n'est pas encore collé dans Supabase : le changement de numéro n'est pas disponible." });
        const statut = { CHF30: 400, CHF31: 404, CHF32: 409 }[error.code] || (error.code === '22P02' ? 404 : 500);
        return res.status(statut).json({ error: error.message });
      }
      resultat.numero_dossier = (data && data.numero) || numero;
      if (!data || !data.inchange) await enregistrerAuditServeur(req, 'numero_dossier_donne', { dossier_id: req.params.id, ancien_numero: dossierAvant.numero_dossier, nouveau_numero: resultat.numero_dossier, depuis: 'archiviste' });
    }
  }
  if (veutNom) {
    const nom = formaterNomPropre(corps.nom);
    if (nom !== dossierAvant.nom) {
      const liste = anciensNomsApresRenommage(dossierAvant, nom, (req.user && (req.user.email || req.user.id)) || null, new Date().toISOString());
      const colonnes = liste ? { nom, anciens_noms: liste } : { nom };
      let { data, error } = await supabase.from('dossiers').update(colonnes).eq('id', req.params.id).select();
      if (error && error.code === '42703' && liste) ({ data, error } = await supabase.from('dossiers').update({ nom }).eq('id', req.params.id).select());
      if (error) return res.status(500).json({ error: resultat.numero_dossier !== dossierAvant.numero_dossier ? `Le numéro a été changé, mais pas le nom : ${error.message}` : error.message });
      if (!data || data.length === 0) return res.status(404).json({ error: "Dossier introuvable — le nom n'a pas été modifié." });
      resultat.nom = nom;
      await enregistrerAuditServeur(req, 'nom_patient_modifie', { dossier_id: req.params.id, ancien_nom: dossierAvant.nom, nouveau_nom: nom, depuis: 'archiviste' });
    }
  }
  res.json({ success: true, dossier: resultat });
});
// 09/12 : types d'un dossier (Enceinte, Partenaire, Dossier dans un cartable, Dossier néo, et ceux que la direction ajoute — liste « types_dossier_archive » du catalogue). Corps : { types: [noms] },
// plusieurs types possibles à la fois. Le tableau complet est remplacé (un tableau vide = « aucun type », différent de « jamais choisi » = pré-remplissage automatique à l'écran).
// Tant que sql/types_archive_dossiers.sql n'est pas collé : 503 avec la consigne.
app.patch('/api/dossiers-papier/dossiers/:id/types', async (req, res) => {
  if (!(await peutModifierLArchive(req.user.id))) return res.status(403).json({ error: MESSAGE_LECTURE_SEULE_ARCHIVE });
  const brut = req.body && req.body.types;
  if (!Array.isArray(brut) || brut.length > 30) return res.status(400).json({ error: 'types doit être une liste de 30 noms au plus.' });
  const types = [];
  for (const t of brut) {
    if (typeof t !== 'string' || !t.trim() || t.trim().length > 60) return res.status(400).json({ error: 'Chaque type est un nom de 1 à 60 caractères.' });
    if (!types.includes(t.trim())) types.push(t.trim());
  }
  // 09/12 (Esdras : « pour partenaire, une petite liste de tous les partenaires existants pour choisir ») : le partenaire choisi se garde avec les types (partenaire absent du corps = inchangé ; null = aucun).
  const partenaire = partenaireValide(req.body && req.body.partenaire);
  if (partenaire === false) return res.status(400).json({ error: 'Le partenaire est un nom de 1 à 100 caractères.' });
  const { data: avant, error: erreurLecture } = await supabase.from('dossiers').select('id, nom, types_archive').eq('id', req.params.id).maybeSingle();
  if (erreurLecture) {
    if (erreurLecture.code === '42703') return res.status(503).json({ error: "Les types de dossier ne sont pas encore activés : colle types_archive_dossiers.sql dans le SQL Editor de Supabase." });
    return res.status(erreurLecture.code === '22P02' ? 404 : 500).json({ error: erreurLecture.message });
  }
  if (!avant) return res.status(404).json({ error: 'Dossier introuvable.' });
  let { data, error } = await supabase.from('dossiers').update(partenaire === undefined ? { types_archive: types } : { types_archive: types, partenaire_archive: partenaire }).eq('id', req.params.id).select();
  if (error && error.code === '42703' && partenaire !== undefined) ({ data, error } = await supabase.from('dossiers').update({ types_archive: types }).eq('id', req.params.id).select()); // colonne du partenaire pas encore créée : les types sont quand même gardés
  if (error) return res.status(error.code === '42703' ? 503 : 500).json({ error: error.message });
  if (!data || data.length === 0) return res.status(404).json({ error: "Dossier introuvable — les types n'ont pas été modifiés." });
  // La visite EN COURS (dernière entrée) garde les mêmes types ; les entrées plus anciennes ne bougent jamais (leur photo reste celle du jour).
  try {
    const { data: entrees } = await supabase.from('mouvements_dossier_papier').select('id, date, annule').eq('dossier_id', req.params.id).eq('type', 'entree');
    const derniere = (entrees || []).filter(e => e && e.annule !== true).sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
    if (derniere) await supabase.from('mouvements_dossier_papier').update(partenaire === undefined ? { types } : { types, partenaire }).eq('id', derniere.id).select();
  } catch (_) { /* colonne des dates figées pas encore créée : les types du dossier sont quand même enregistrés */ }
  await enregistrerAuditServeur(req, 'types_dossier_archive_modifies', { dossier_id: req.params.id, nom: avant.nom || null, avant: Array.isArray(avant.types_archive) ? avant.types_archive : null, apres: types, ...(partenaire !== undefined ? { partenaire } : {}) });
  res.json({ success: true, types_archive: types, ...(partenaire !== undefined ? { partenaire_archive: partenaire } : {}) });
});
// 09/12 : corriger les types / le partenaire d'une entrée DÉJÀ PASSÉE — l'archiviste le peut, après confirmation (confirme: true) ; le motif est facultatif ; l'ancienne valeur reste dans le journal d'audit.
app.patch('/api/dossiers-papier/mouvements/:id/corriger', async (req, res) => {
  if (!(await peutModifierLArchive(req.user.id))) return res.status(403).json({ error: MESSAGE_LECTURE_SEULE_ARCHIVE });
  if (!req.body || req.body.confirme !== true) return res.status(409).json({ error: "C'est une date passée : confirme pour la corriger.", code: 'CONFIRMATION_REQUISE' });
  const types = typesValides(req.body && req.body.types);
  if (!types) return res.status(400).json({ error: 'types doit être une liste de 30 noms au plus (1 à 60 caractères chacun).' });
  const partenaireCorrige = partenaireValide(req.body.partenaire);
  if (partenaireCorrige === false) return res.status(400).json({ error: 'Le partenaire est un nom de 1 à 100 caractères.' });
  const motif = typeof req.body.motif === 'string' ? req.body.motif.trim() : '';
  const { data: avant, error: erreurLecture } = await supabase.from('mouvements_dossier_papier').select('*').eq('id', req.params.id).maybeSingle();
  if (erreurLecture) return res.status(tableDossiersPapierAbsente(erreurLecture) ? 503 : 500).json({ error: erreurLecture.message });
  if (!avant || avant.annule === true || avant.type !== 'entree') return res.status(404).json({ error: 'Entrée introuvable, ou annulée.' });
  // 23/12 (remarque de Codex sur la PR 242) : seules les entrées PASSÉES se corrigent ici. La visite EN COURS (dernière entrée non annulée) change avec les boutons de type et la liste
  // des partenaires de la ligne (PATCH /api/dossiers-papier/dossiers/:id/types), qui mettent aussi le dossier à jour.
  {
    const { data: entrees, error: erreurEntrees } = await supabase.from('mouvements_dossier_papier').select('id, date, type, annule').eq('dossier_id', avant.dossier_id).eq('type', 'entree');
    if (erreurEntrees) return res.status(500).json({ error: erreurEntrees.message });
    const plusRecente = (entrees || []).some(e => e && e.annule !== true && e.id !== avant.id && Date.parse(e.date) > Date.parse(avant.date));
    if (!plusRecente) return res.status(409).json({ error: "C'est l'entrée en cours : change ses types et son partenaire directement sur la ligne du dossier.", code: 'ENTREE_EN_COURS' });
  }
  // 09/12 : la correction S'AJOUTE à l'historique de l'entrée (qui, quand, avant → après, motif) ; l'ancienne valeur reste visible. Colonne `corrections` absente (SQL pas collé) : la correction est faite quand même, notée au journal d'audit seulement.
  const colonnesCorrigees = partenaireCorrige === undefined ? { types } : { types, partenaire: partenaireCorrige };
  const correction = { date: new Date().toISOString(), par: req.user.email || req.user.id, avant: { types: Array.isArray(avant.types) ? avant.types : null, partenaire: avant.partenaire || null }, apres: { types, partenaire: partenaireCorrige === undefined ? (avant.partenaire || null) : partenaireCorrige }, motif: motif || null };
  let { data, error } = await supabase.from('mouvements_dossier_papier').update({ ...colonnesCorrigees, corrections: [...(Array.isArray(avant.corrections) ? avant.corrections : []), correction] }).eq('id', req.params.id).select();
  if (error && error.code === '42703') ({ data, error } = await supabase.from('mouvements_dossier_papier').update(colonnesCorrigees).eq('id', req.params.id).select());
  if (error) return res.status(error.code === '42703' ? 503 : 500).json({ error: error.code === '42703' ? "Les dates figées ne sont pas encore activées : colle dates_archive_figees.sql dans le SQL Editor de Supabase." : error.message });
  if (!data || data.length === 0) return res.status(404).json({ error: "Entrée introuvable — rien n'a été modifié." });
  await enregistrerAuditServeur(req, 'entree_archive_corrigee', { dossier_id: avant.dossier_id, mouvement_id: avant.id, date: avant.date, avant: Array.isArray(avant.types) ? avant.types : null, apres: types, ...(partenaireCorrige !== undefined ? { partenaire_avant: avant.partenaire || null, partenaire_apres: partenaireCorrige } : {}), ...(motif ? { motif } : {}), confirme: true });
  res.json({ success: true, types });
});
}; // @enveloppe
