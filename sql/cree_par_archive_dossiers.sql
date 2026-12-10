-- cree_par_archive_dossiers.sql — onglet « Archivage » (10/12, Esdras) : « je ne veux pas que les dossiers de la caisse viennent dans la partie archivage ; l'archivage gère ses propres dossiers ».
-- cree_par_archive : vrai pour un dossier créé depuis l'onglet Archivage (« + Nouveau patient »). Les dossiers de l'archive = ceux-là + tous ceux qui ont déjà une entrée dans le journal des dossiers papier.
-- Sans risque : une colonne en plus, rien n'est modifié ni effacé. Pour revenir en arrière : ALTER TABLE public.dossiers DROP COLUMN cree_par_archive;
ALTER TABLE public.dossiers ADD COLUMN IF NOT EXISTS cree_par_archive boolean NOT NULL DEFAULT false;
