-- corrections_archive_visibles.sql — onglet « Archivage » (09/12, Esdras) : une correction d'une date passée S'AJOUTE à l'historique de l'entrée (qui, quand, avant → après, motif) ; l'ancienne valeur reste visible.
-- Sans risque : une colonne en plus (vide pour l'existant). Pour revenir en arrière : ALTER TABLE public.mouvements_dossier_papier DROP COLUMN corrections;
ALTER TABLE public.mouvements_dossier_papier ADD COLUMN IF NOT EXISTS corrections jsonb;
