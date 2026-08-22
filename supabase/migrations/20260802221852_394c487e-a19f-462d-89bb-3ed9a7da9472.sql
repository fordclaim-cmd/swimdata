-- Managers: full operational management of visits (scheduling/assigning to techs & admins)
CREATE POLICY "Managers can insert visits" ON public.visits FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));
CREATE POLICY "Managers can update visits" ON public.visits FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));
CREATE POLICY "Managers can delete visits" ON public.visits FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'manager'::app_role));

-- Managers: manage pools/locations (needed to set assigned tech + service day)
CREATE POLICY "Managers can insert locations" ON public.locations FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));
CREATE POLICY "Managers can update locations" ON public.locations FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));

-- Managers: update clients
CREATE POLICY "Managers can update customers" ON public.customers FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));

-- Managers: delete tasks they oversee
CREATE POLICY "Managers can delete tasks" ON public.tasks FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'manager'::app_role));

-- Managers: work order attachments / photos / readings
CREATE POLICY "Managers can manage task attachments" ON public.task_attachments FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));
CREATE POLICY "Managers can manage photos" ON public.location_photos FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));
CREATE POLICY "Managers can manage readings" ON public.chemical_readings FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'manager'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'manager'::app_role));