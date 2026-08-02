
CREATE POLICY "HR can view customers" ON public.customers FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'hr'::app_role));
CREATE POLICY "HR can view locations" ON public.locations FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'hr'::app_role));
CREATE POLICY "HR can view jobs" ON public.jobs FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'hr'::app_role));
CREATE POLICY "HR can view visits" ON public.visits FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'hr'::app_role));
CREATE POLICY "HR can view profiles" ON public.profiles FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'hr'::app_role));
