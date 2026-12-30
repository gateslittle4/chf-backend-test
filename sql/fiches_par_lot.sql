-- 30/12 (Esdras) : onglet « Fiches par lot » de l'Archivage — vérifier les patients d'un lot, puis enregistrer le lot (« il passe dans la liste des lots déjà vérifiés »), et pouvoir le rouvrir.
-- ÉTAT : PRÉPARÉ, PAS ENCORE APPLIQUÉ (décision d'Esdras). Additif : DEUX nouvelles tables VIDES, aucun patient ajouté, rien supprimé. Seul ajout à l'existant : la case « Fiches par lot » cochée pour l'archiviste (à la fin).
-- L'accès passe par le serveur (RLS activée, aucune politique, droits retirés au public) : même schéma que mouvements_dossier_papier.
CREATE TABLE IF NOT EXISTS public.lots_fiches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  numero text NOT NULL UNIQUE,
  statut text NOT NULL DEFAULT 'a_verifier' CONSTRAINT lots_fiches_statut_check CHECK (statut IN ('a_verifier', 'verifie')),
  verifie_le timestamptz,
  verifie_par text,
  verifie_par_uid text,
  evenements jsonb NOT NULL DEFAULT '[]'::jsonb,   -- chaque « enregistre » et « rouvert » : qui et quand
  cree_le timestamptz NOT NULL DEFAULT now(),
  maj_le timestamptz NOT NULL DEFAULT clock_timestamp()  -- change dès que le lot OU une de ses fiches change : l'app ne recharge que ces lots
);
-- Les dates sont en TEXTE : une date incomplète sur la fiche papier (« 22/?/? ») est gardée comme elle a été lue. Une immatriculation répétée ou absente est normale.
CREATE TABLE IF NOT EXISTS public.fiches_lot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id uuid NOT NULL REFERENCES public.lots_fiches(id),
  date_admission text, nom text, prenom text, immatriculation text, age text, sexe text, residence text, date_naissance text, telephone text, remarque text,
  verifiee boolean NOT NULL DEFAULT false,
  verifiee_le timestamptz,
  verifiee_par text,
  corrections jsonb NOT NULL DEFAULT '[]'::jsonb   -- chaque correction : qui, quand, avant, après
);
CREATE INDEX IF NOT EXISTS fiches_lot_lot_idx ON public.fiches_lot (lot_id);

CREATE OR REPLACE FUNCTION public.lots_fiches_marquer_maj() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'lots_fiches' THEN
    NEW.maj_le := clock_timestamp();
    RETURN NEW;
  END IF;
  IF TG_OP <> 'INSERT' THEN UPDATE public.lots_fiches SET maj_le = clock_timestamp() WHERE id = OLD.lot_id; END IF;
  IF TG_OP <> 'DELETE' THEN UPDATE public.lots_fiches SET maj_le = clock_timestamp() WHERE id = NEW.lot_id; END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.lots_fiches_marquer_maj() FROM PUBLIC;
DROP TRIGGER IF EXISTS lots_fiches_maj ON public.lots_fiches;
CREATE TRIGGER lots_fiches_maj BEFORE UPDATE ON public.lots_fiches FOR EACH ROW EXECUTE FUNCTION public.lots_fiches_marquer_maj();
DROP TRIGGER IF EXISTS fiches_lot_maj ON public.fiches_lot;
CREATE TRIGGER fiches_lot_maj AFTER INSERT OR UPDATE OR DELETE ON public.fiches_lot FOR EACH ROW EXECUTE FUNCTION public.lots_fiches_marquer_maj();

ALTER TABLE public.lots_fiches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiches_lot ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON public.lots_fiches, public.fiches_lot FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON public.lots_fiches, public.fiches_lot FROM authenticated; END IF;
END $$;

-- Droit « fiches_lot_gerer » : la table des permissions enregistrée fait foi, l'archiviste ne l'aurait donc pas sans cette ligne (l'administrateur a toujours tout).
-- Rejouable : ajouté une seule fois. Aucun autre rôle ne change ; la case reste modifiable dans « Rôles & permissions ».
UPDATE public.catalog SET items = (
  SELECT jsonb_agg(CASE WHEN r->>'role' = 'archiviste' AND NOT COALESCE(r->'permissions', '[]'::jsonb) ? 'fiches_lot_gerer'
    THEN jsonb_set(r, '{permissions}', COALESCE(r->'permissions', '[]'::jsonb) || '["fiches_lot_gerer"]'::jsonb) ELSE r END ORDER BY n)
  FROM jsonb_array_elements(items) WITH ORDINALITY AS t(r, n)
) WHERE type = 'permissions' AND jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0;
