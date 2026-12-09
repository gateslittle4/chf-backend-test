-- dates_archive_figees.sql — onglet « Archivage » (09/12, Esdras : « chaque date est propre et garde ce qui a été écrit pour elle ; la situation de la personne peut évoluer »,
-- puis « pour partenaire, une petite liste de tous les partenaires existants pour choisir »).
-- Chaque ENTRÉE d'un dossier garde la photo du dossier ce jour-là : ses types, son partenaire, son nom et son numéro d'alors. Elle ne change plus quand le dossier évolue ensuite.
-- Le dossier garde en plus le partenaire choisi pour la visite en cours.
-- Sans risque : des colonnes en plus (vides pour l'existant). Pour revenir en arrière :
--   ALTER TABLE public.mouvements_dossier_papier DROP COLUMN types, DROP COLUMN partenaire, DROP COLUMN nom_dossier, DROP COLUMN numero_dossier;
--   ALTER TABLE public.dossiers DROP COLUMN partenaire_archive;
ALTER TABLE public.mouvements_dossier_papier
  ADD COLUMN IF NOT EXISTS types jsonb,
  ADD COLUMN IF NOT EXISTS partenaire text,
  ADD COLUMN IF NOT EXISTS nom_dossier text,
  ADD COLUMN IF NOT EXISTS numero_dossier text;
ALTER TABLE public.dossiers ADD COLUMN IF NOT EXISTS partenaire_archive text;
