-- sql/verification_comptable.sql — DOUBLE VÉRIFICATION des transactions par le comptable (16/12, Esdras : « le comptable veut faire une double vérification des transactions »).
-- Trois colonnes en plus sur paiements : qui a vérifié la transaction (nom + identifiant) et quand. Une transaction non vérifiée a ces trois colonnes vides.
-- Rien n'est supprimé ni modifié dans les lignes existantes ; sans suppression de colonne ni retrait de droit ; relançable sans effet (if not exists).
-- Le droit « transactions_verifier » se donne ensuite dans l'application (Paramètres > Permissions) aux rôles voulus (comptable, direction…).
alter table public.paiements add column if not exists verifie_par text;
alter table public.paiements add column if not exists verifie_par_uid text;
alter table public.paiements add column if not exists verifie_le timestamptz;
-- Retrouver vite « ce qui reste à vérifier ».
create index if not exists paiements_a_verifier_idx on public.paiements (date_paiement) where verifie_le is null and annule is not true;
