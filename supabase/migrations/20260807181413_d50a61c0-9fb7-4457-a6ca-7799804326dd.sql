ALTER TABLE public.visits
  ADD COLUMN IF NOT EXISTS created_by uuid,
  ADD COLUMN IF NOT EXISTS updated_by uuid;

DROP TRIGGER IF EXISTS visits_stamp_actor ON public.visits;
CREATE TRIGGER visits_stamp_actor
BEFORE INSERT OR UPDATE ON public.visits
FOR EACH ROW EXECUTE FUNCTION public.tg_stamp_actor();