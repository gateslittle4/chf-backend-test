-- entree_archive_sexe.sql — Archivage en deux onglets (23/12, Esdras : « l'archiviste entre le numéro de la personne, son nom, son sexe » ; « chaque jour doit être indépendant »).
-- Chaque ENTRÉE garde le sexe tapé ce jour-là, comme elle garde déjà le nom, le numéro, les types et le partenaire (dates_archive_figees.sql).
-- Sans risque : une colonne en plus, vide pour les entrées déjà faites (l'écran montre alors le sexe du dossier). Rien n'est modifié ni effacé.
-- Tant qu'elle n'est pas collée, les entrées sont enregistrées sans elle (le serveur retombe sur l'insert d'avant).
-- Pour revenir en arrière : ALTER TABLE public.mouvements_dossier_papier DROP COLUMN sexe;
ALTER TABLE public.mouvements_dossier_papier ADD COLUMN IF NOT EXISTS sexe text;
ALTER TABLE public.mouvements_dossier_papier DROP CONSTRAINT IF EXISTS mouvements_dossier_papier_sexe_check;
ALTER TABLE public.mouvements_dossier_papier ADD CONSTRAINT mouvements_dossier_papier_sexe_check CHECK (sexe IS NULL OR sexe IN ('M', 'F'));
-- Recherche par période et par partenaire (onglet « Rechercher dans l'archive ») : la liste se lit par date, la plus récente d'abord.
CREATE INDEX IF NOT EXISTS mouvements_dossier_papier_entrees_date_idx ON public.mouvements_dossier_papier (date DESC) WHERE type = 'entree' AND annule = false;
