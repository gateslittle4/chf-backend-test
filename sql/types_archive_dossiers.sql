-- types_archive_dossiers.sql — onglet « Archivage » (09/12, Esdras) : une colonne « type de dossier » (Enceinte, Partenaire, Dossier dans un cartable, Dossier néo, et ceux que la direction ajoute).
-- types_archive : la liste des types choisis pour ce dossier (plusieurs possibles), en texte JSON. NULL = jamais choisi (l'écran pré-remplit alors Partenaire / Néo quand le site le sait déjà).
-- Sans risque : une colonne en plus, rien n'est modifié ni effacé. Pour revenir en arrière : ALTER TABLE public.dossiers DROP COLUMN types_archive;
ALTER TABLE public.dossiers ADD COLUMN IF NOT EXISTS types_archive jsonb;
