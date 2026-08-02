
CREATE TABLE public.recommended_upgrades (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  location_id UUID NOT NULL REFERENCES public.locations(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  description TEXT DEFAULT '',
  created_by UUID,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

ALTER TABLE public.recommended_upgrades ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can view recommended upgrades"
ON public.recommended_upgrades FOR SELECT TO authenticated
USING (true);

CREATE POLICY "Authenticated users can insert recommended upgrades"
ON public.recommended_upgrades FOR INSERT TO authenticated
WITH CHECK (true);

CREATE POLICY "Authenticated users can update recommended upgrades"
ON public.recommended_upgrades FOR UPDATE TO authenticated
USING (true);

CREATE POLICY "Authenticated users can delete recommended upgrades"
ON public.recommended_upgrades FOR DELETE TO authenticated
USING (true);

CREATE TRIGGER update_recommended_upgrades_updated_at
BEFORE UPDATE ON public.recommended_upgrades
FOR EACH ROW
EXECUTE FUNCTION public.update_updated_at_column();
