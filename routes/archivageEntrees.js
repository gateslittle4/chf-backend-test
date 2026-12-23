// routes/archivageEntrees.js — Archivage en deux onglets (23/12, Esdras : « un onglet où ajouter les dossiers d'aujourd'hui, et un autre où chercher des dossiers déjà existants, classés par date d'entrée »).
// Une entrée = ce que l'archiviste tape ce jour-là (numéro, nom, sexe, partenaire, enceinte, autres types), enregistrée avec l'heure du serveur. Règles : voir utils/entreesArchive.js.
//  - POST  /api/dossiers-papier/entrees      : nouvelle entrée. Le dossier est retrouvé par son NUMÉRO seulement (jamais par le nom) ; numéro inconnu = nouveau dossier de l'archive ;
//                                              numéro vide = l'entrée reste SANS numéro (rien n'est inventé ; le dossier interne porte un EN-ATTENTE- jamais affiché). Rejouable hors ligne (local_id, en-tête X-CHF-Rejeu avec l'heure réelle du geste).
//  - GET   /api/dossiers-papier/entrees      : les entrées, la plus récente d'abord ; du / au (jours d'Haïti), q (nom ou numéro), partenaire ('aucun' ou un nom), type, sans_numero ('1' = entrées sans numéro, pour « À rechercher »), limite, decalage.
//  - POST  /api/dossiers-papier/types-archive : ajouter ou retirer UN type de la liste (catalogue_gerer) ; rejouable hors ligne, s'applique à la liste du moment.
//  - PATCH /api/dossiers-papier/entrees/:id  : corriger le nom, le sexe, le partenaire, les types ou la remarque d'une entrée (n'importe quelle date), après confirmation ; la correction s'ajoute à l'historique.
// L'annulation d'une entrée reste PATCH /api/dossiers-papier/mouvements/:id/annuler (routes/dossiersPapier.js). Les dossiers de la caisse n'apparaissent jamais : seules les entrées comptent.
// Droits : les mêmes que l'onglet (routes/dossiersPapier.js) — lecture avec dossier_numero_saisir ou direction_voir ; écriture avec dossier_numero_saisir, ou direction_voir AVEC fiche_patient_modifier.
// Colonne `sexe` de l'entrée : sql/entree_archive_sexe.sql. Tant qu'elle manque, l'entrée est enregistrée sans elle (le sexe du dossier sert alors à l'écran).
const { validerNouvelleEntree, validerCorrection, fenetrePeriode, rechercheNettoyee, ligneEntree, cleIdentite, appliquerGesteType } = require('../utils/entreesArchive');
const { fenetreJourHaiti } = require('../utils/suiviDossiersPapier');
const { jourHaiti } = require('../utils/presence');
const { numeroProvisoire } = require('../utils/numeroDossier');
const { estRejeu, heureDuPaiement } = require('../utils/heureServeur');

const MESSAGE_LECTURE_SEULE = "Ce compte voit l'archivage en lecture seule : il faut le droit 'dossier_numero_saisir', ou 'direction_voir' avec 'fiche_patient_modifier'.";
const MESSAGE_SQL = "Le suivi des dossiers papier n'est pas encore activé : colle mouvements_dossier_papier.sql dans le SQL Editor de Supabase.";
const tableAbsente = (e) => /mouvements_dossier_papier/.test(String(e && e.message)) && /does not exist|schema cache|relation/.test(String(e && e.message));
const echapperLike = (t) => String(t).replace(/[\\%_]/g, (c) => `\\${c}`);
const LIMITE_MAX = 500;

module.exports = function monterArchivageEntrees(app, { aPermission, enregistrerAuditServeur, lireParLotsDIds, supabase }) {
  const peutLire = async (uid) => (await aPermission(uid, 'dossier_numero_saisir')) || (await aPermission(uid, 'direction_voir'));
  const peutEcrire = async (uid) => (await aPermission(uid, 'dossier_numero_saisir')) || ((await aPermission(uid, 'direction_voir')) && (await aPermission(uid, 'fiche_patient_modifier')));

  // Le dossier qui porte CE numéro (majuscules et minuscules confondues), hors dossiers fusionnés. null s'il n'existe pas.
  async function dossierParNumero(numero) {
    const { data, error } = await supabase.from('dossiers').select('id, nom, numero_dossier, sexe').ilike('numero_dossier', echapperLike(numero)).is('fusionne_dans', null).limit(2);
    if (error) throw error;
    return (data || [])[0] || null;
  }

  // Nouveau dossier de l'archive. Les colonnes facultatives manquantes (script SQL pas collé : 42703) sont retirées une à une.
  async function creerDossier({ numero, nom, sexe, localId }) {
    let ligne = { cree_par_archive: true, numero_dossier: numero || numeroProvisoire(), nom, nom_origine: nom, sexe, ...(localId ? { local_id: localId } : {}) };
    for (const colonne of [null, 'cree_par_archive', 'nom_origine', 'sexe']) {
      if (colonne) { const { [colonne]: _retiree, ...reste } = ligne; ligne = reste; }
      const r = await supabase.from('dossiers').insert(ligne).select('id, nom, numero_dossier, sexe').single();
      if (!r.error || r.error.code !== '42703') return r;
    }
    return { data: null, error: { code: '42703', message: 'Colonnes des dossiers absentes.' } };
  }

  // Doublon du jour (Esdras, 23/12) : même nom + même numéro + même partenaire, le même jour d'Haïti, entrée non annulée.
  // Avec un numéro : parmi les entrées de ce dossier. Sans numéro : parmi les entrées du jour restées sans numéro.
  async function doublonDuJour({ dossier, numero, nom, partenaire, dateIso }) {
    const jour = fenetreJourHaiti(jourHaiti(Date.parse(dateIso || new Date().toISOString())));
    if (!jour) return null;
    let q = supabase.from('mouvements_dossier_papier').select('*').eq('type', 'entree').eq('annule', false).gte('date', jour.debut).lt('date', jour.fin);
    q = dossier ? q.eq('dossier_id', dossier.id) : q.is('numero_dossier', null);
    const { data, error } = await q;
    if (error) return null; // colonnes de la photo absentes, etc. : on ne bloque pas
    const cle = cleIdentite({ nom, numero, partenaire });
    return (data || []).find(m => cleIdentite({ nom: m.nom_dossier || (dossier && dossier.nom), numero: dossier ? (m.numero_dossier || dossier.numero_dossier) : '', partenaire: m.partenaire }) === cle) || null;
  }
  const reponseDoublon = (res, deja, dossier, { nom, numero, partenaire }) => res.status(409).json({ code: 'DOUBLON_DU_JOUR', error: `Déjà entré ce jour-là : ${nom}, ${numero ? `N° ${numero}` : 'sans numéro'}, ${partenaire || 'privé'}.`, entree: ligneEntree(deja, dossier) });

  app.post('/api/dossiers-papier/entrees', async (req, res) => {
    if (!(await peutEcrire(req.user.id))) return res.status(403).json({ error: MESSAGE_LECTURE_SEULE });
    const v = validerNouvelleEntree(req.body);
    if (v.erreur) return res.status(400).json({ error: v.erreur });
    const { numero, nom, sexe, types, partenaire, remarque } = v.valeurs;
    const localId = typeof req.body.local_id === 'string' && req.body.local_id.trim() ? req.body.local_id.trim().slice(0, 100) : null;
    try {
      if (localId) { // rejeu d'une entrée déjà enregistrée (hors ligne, double envoi) : rien de nouveau
        const { data: deja, error } = await supabase.from('mouvements_dossier_papier').select('*').eq('local_id', localId).maybeSingle();
        if (error && tableAbsente(error)) return res.status(503).json({ error: MESSAGE_SQL });
        if (deja) return res.status(200).json({ success: true, deja_enregistre: true, entree: ligneEntree(deja, null) });
      }
      let dateRejeu = null;
      if (estRejeu(req) && req.body.date) { // geste fait hors ligne : son heure réelle, jamais dans le futur (même règle que les paiements)
        const h = heureDuPaiement({ dateClient: req.body.date, rejeu: true });
        if (!(h.details && h.details.heure_inconnue)) dateRejeu = h.date;
      }
      if (!numero) { // pas de numéro tapé : l'entrée reste SANS numéro (Esdras, 23/12), l'archive n'en invente pas
        const deja = await doublonDuJour({ dossier: null, numero: '', nom, partenaire, dateIso: dateRejeu });
        if (deja) return reponseDoublon(res, deja, null, { nom, numero: '', partenaire });
      }
      let dossier = numero ? await dossierParNumero(numero) : null;
      let dossierCree = false;
      if (!dossier && localId) { // dossier créé par un premier envoi de CETTE entrée, qui n'est pas allé jusqu'au bout
        const { data } = await supabase.from('dossiers').select('id, nom, numero_dossier, sexe').eq('local_id', `${localId}:dossier`).maybeSingle();
        if (data) dossier = data;
      }
      if (!dossier) {
        const r = await creerDossier({ numero, nom, sexe, localId: localId ? `${localId}:dossier` : null });
        if (r.error) {
          if (r.error.code === '23505' && numero) dossier = await dossierParNumero(numero); // une autre personne vient de créer ce numéro : on s'y rattache
          if (!dossier) return res.status(r.error.code === '23505' ? 409 : 500).json({ error: r.error.code === '23505' ? `Le numéro ${numero || ''} est déjà pris.` : r.error.message });
        } else {
          dossier = r.data; dossierCree = true;
        }
      } else if (!dossier.sexe) {
        try { await supabase.from('dossiers').update({ sexe }).eq('id', dossier.id).select('id'); } catch (_) { /* best-effort : le sexe reste de toute façon sur l'entrée */ }
      }
      const ligne = { dossier_id: dossier.id, type: 'entree', note: remarque, par: req.user.email || req.user.id, par_uid: req.user.id, local_id: localId };
      if (dateRejeu) ligne.date = dateRejeu;
      const photo = { types, partenaire, nom_dossier: nom, numero_dossier: numero ? (dossier.numero_dossier || numero) : null }; // sans numéro tapé : rien (le dossier porte un EN-ATTENTE- interne, jamais affiché)
      if (numero && !dossierCree) {
        const deja = await doublonDuJour({ dossier, numero: photo.numero_dossier, nom, partenaire, dateIso: dateRejeu });
        if (deja) return reponseDoublon(res, deja, dossier, { nom, numero: photo.numero_dossier, partenaire });
      }
      let r = await supabase.from('mouvements_dossier_papier').insert({ ...ligne, ...photo, sexe }).select().single();
      if (r.error && r.error.code === '42703') r = await supabase.from('mouvements_dossier_papier').insert({ ...ligne, ...photo }).select().single(); // colonne sexe pas encore créée
      if (r.error && r.error.code === '42703') r = await supabase.from('mouvements_dossier_papier').insert(ligne).select().single(); // colonnes de la photo pas encore créées
      if (r.error) {
        if (tableAbsente(r.error)) return res.status(503).json({ error: MESSAGE_SQL });
        if (r.error.code === '23505' && localId) {
          const { data: deja } = await supabase.from('mouvements_dossier_papier').select('*').eq('local_id', localId).maybeSingle();
          return res.status(200).json({ success: true, deja_enregistre: true, ...(deja ? { entree: ligneEntree(deja, dossier) } : {}) });
        }
        return res.status(500).json({ error: r.error.message });
      }
      await enregistrerAuditServeur(req, 'dossier_papier_entree', { dossier_id: dossier.id, nom, numero_dossier: dossier.numero_dossier || null, mouvement_id: r.data.id, ...(dossierCree ? { dossier_cree: true } : {}) });
      res.status(201).json({ success: true, entree: ligneEntree({ sexe, ...r.data }, dossier), dossier: { id: dossier.id, nom: dossier.nom, numero_dossier: dossier.numero_dossier || null }, dossier_cree: dossierCree });
    } catch (e) {
      if (tableAbsente(e)) return res.status(503).json({ error: MESSAGE_SQL });
      res.status(500).json({ error: (e && e.message) || 'Erreur.' });
    }
  });

  app.get('/api/dossiers-papier/entrees', async (req, res) => {
    if (!(await peutLire(req.user.id))) return res.status(403).json({ error: "Permission 'dossier_numero_saisir' ou 'direction_voir' requise." });
    const periode = fenetrePeriode(typeof req.query.du === 'string' ? req.query.du.trim() : '', typeof req.query.au === 'string' ? req.query.au.trim() : '');
    if (periode.erreur) return res.status(400).json({ error: periode.erreur });
    const q = rechercheNettoyee(req.query.q);
    const partenaire = typeof req.query.partenaire === 'string' ? req.query.partenaire.trim().slice(0, 100) : '';
    const type = typeof req.query.type === 'string' ? req.query.type.trim().slice(0, 60) : '';
    const limite = Math.min(Math.max(parseInt(req.query.limite, 10) || 100, 1), LIMITE_MAX);
    const decalage = Math.max(parseInt(req.query.decalage, 10) || 0, 0);
    try {
      let idsDossiers = [];
      if (q) { // le nom ou le numéro tapé ce jour-là, ou le nom / numéro actuel du dossier
        const motif = `%${echapperLike(q)}%`;
        const [parNom, parNumero] = await Promise.all([
          supabase.from('dossiers').select('id').ilike('nom', motif).is('fusionne_dans', null).limit(200),
          supabase.from('dossiers').select('id').ilike('numero_dossier', motif).is('fusionne_dans', null).limit(200),
        ]);
        idsDossiers = [...new Set([...(parNom.data || []), ...(parNumero.data || [])].map(d => d.id))].slice(0, 200);
      }
      let requete = supabase.from('mouvements_dossier_papier').select('*').eq('type', 'entree').eq('annule', false);
      if (periode.debut) requete = requete.gte('date', periode.debut);
      if (periode.fin) requete = requete.lt('date', periode.fin);
      if (req.query.sans_numero === '1') requete = requete.is('numero_dossier', null); // « À rechercher » : entrées écrites sans numéro (l'app retire les bébés)
      if (partenaire === 'aucun') requete = requete.is('partenaire', null);
      else if (partenaire) requete = requete.eq('partenaire', partenaire);
      if (type) requete = requete.contains('types', [type]);
      if (q) {
        const motif = `%${q}%`;
        const conditions = [`nom_dossier.ilike.${motif}`, `numero_dossier.ilike.${motif}`];
        if (idsDossiers.length) conditions.push(`dossier_id.in.(${idsDossiers.join(',')})`);
        requete = requete.or(conditions.join(','));
      }
      const { data, error } = await requete.order('date', { ascending: false }).order('id').range(decalage, decalage + limite); // une ligne de plus : savoir s'il en reste
      if (error) {
        if (tableAbsente(error)) return res.json({ entrees: [], plus: false });
        if (error.code === '42703') return res.status(503).json({ error: "Les dates figées ne sont pas encore activées : colle dates_archive_figees.sql dans le SQL Editor de Supabase." });
        throw error;
      }
      const lignes = (data || []).slice(0, limite);
      const dossiers = await lireParLotsDIds([...new Set(lignes.map(m => m.dossier_id).filter(Boolean))], lot => supabase.from('dossiers').select('id, nom, numero_dossier, sexe').in('id', lot).order('id'));
      const parId = new Map((dossiers || []).map(d => [d.id, d]));
      res.json({ entrees: lignes.map(m => ligneEntree(m, parId.get(m.dossier_id))), plus: (data || []).length > limite });
    } catch (e) {
      res.status(500).json({ error: (e && e.message) || 'Erreur.' });
    }
  });

  app.patch('/api/dossiers-papier/entrees/:id', async (req, res) => {
    if (!(await peutEcrire(req.user.id))) return res.status(403).json({ error: MESSAGE_LECTURE_SEULE });
    if (!req.body || req.body.confirme !== true) return res.status(409).json({ error: 'Confirme pour corriger cette entrée.', code: 'CONFIRMATION_REQUISE' });
    const { data: avant, error: erreurLecture } = await supabase.from('mouvements_dossier_papier').select('*').eq('id', req.params.id).maybeSingle();
    if (erreurLecture) return res.status(tableAbsente(erreurLecture) ? 503 : (erreurLecture.code === '22P02' ? 404 : 500)).json({ error: erreurLecture.message });
    if (!avant || avant.annule === true || avant.type !== 'entree') return res.status(404).json({ error: 'Entrée introuvable, ou annulée.' });
    const v = validerCorrection(req.body, avant);
    if (v.erreur) return res.status(400).json({ error: v.erreur });
    const correction = { date: new Date().toISOString(), par: req.user.email || req.user.id, avant: v.avantPhoto, apres: v.apresPhoto, motif: v.motif };
    let r = await supabase.from('mouvements_dossier_papier').update({ ...v.colonnes, corrections: [...(Array.isArray(avant.corrections) ? avant.corrections : []), correction] }).eq('id', req.params.id).select();
    if (r.error && r.error.code === '42703') { // colonne `corrections` ou `sexe` absente : on garde ce qui peut l'être, le journal d'audit garde tout
      const { sexe: _sexe, ...sansSexe } = v.colonnes;
      r = await supabase.from('mouvements_dossier_papier').update(sansSexe).eq('id', req.params.id).select();
    }
    if (r.error) return res.status(r.error.code === '42703' ? 503 : 500).json({ error: r.error.code === '42703' ? "Les dates figées ne sont pas encore activées : colle dates_archive_figees.sql dans le SQL Editor de Supabase." : r.error.message });
    if (!r.data || r.data.length === 0) return res.status(404).json({ error: "Entrée introuvable — rien n'a été modifié." });
    await enregistrerAuditServeur(req, 'entree_archive_corrigee', { dossier_id: avant.dossier_id, mouvement_id: avant.id, date: avant.date, avant: v.avantPhoto, apres: v.apresPhoto, ...(v.motif ? { motif: v.motif } : {}), confirme: true });
    res.json({ success: true, entree: ligneEntree(r.data[0], null) });
  });

  app.post('/api/dossiers-papier/types-archive', async (req, res) => {
    if (!(await aPermission(req.user.id, 'catalogue_gerer'))) return res.status(403).json({ error: "Permission 'catalogue_gerer' requise pour changer la liste des types." });
    const corps = req.body || {};
    const { data, error } = await supabase.from('catalog').select('items').eq('type', 'types_dossier_archive').maybeSingle();
    if (error && error.code !== 'PGRST116') return res.status(500).json({ error: error.message });
    const r = appliquerGesteType(data && data.items, { action: corps.action, nom: corps.nom });
    if (r.erreur) return res.status(r.code === 'DERNIER_TYPE' ? 409 : 400).json({ error: r.erreur, ...(r.code ? { code: r.code } : {}) });
    if (r.change) {
      const ecrit = await supabase.from('catalog').upsert({ type: 'types_dossier_archive', items: r.liste, updated_at: new Date().toISOString() }, { onConflict: 'type' }).select();
      if (ecrit.error) return res.status(500).json({ error: ecrit.error.message });
      await enregistrerAuditServeur(req, 'types_dossier_archive_liste', { action: corps.action, nom: String(corps.nom).trim(), apres: r.liste });
    }
    res.json({ success: true, types: r.liste, change: r.change });
  });
};
