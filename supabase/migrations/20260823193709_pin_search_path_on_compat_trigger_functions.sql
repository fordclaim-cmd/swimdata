-- Pin search_path on the compat-layer trigger functions.
--
-- All of these are SECURITY INVOKER, so a mutable search_path is NOT a
-- privilege-escalation vector here (the body runs with the caller's rights
-- either way). It is still a hardening gap the Supabase linter flags, and an
-- unqualified reference inside the body would resolve against whatever the
-- caller's search_path happens to be. Pinning costs nothing and clears 12
-- advisor warnings ahead of any buyer-side security review.
--
-- pg_temp is listed last, per the Postgres guidance, so a caller cannot shadow
-- a public object with a temp one.
alter function public.locations_compat_insert()      set search_path = public, pg_temp;
alter function public.locations_compat_update()      set search_path = public, pg_temp;
alter function public.locations_compat_delete()      set search_path = public, pg_temp;
alter function public.profiles_user_id_mirrors_id()  set search_path = public, pg_temp;
alter function public.invoice_locations_ins()        set search_path = public, pg_temp;
alter function public.invoice_locations_del()        set search_path = public, pg_temp;
alter function public.invoice_payments_ins()         set search_path = public, pg_temp;
alter function public.user_roles_write()             set search_path = public, pg_temp;
alter function public.user_roles_del()               set search_path = public, pg_temp;
alter function public.chemical_readings_ins()        set search_path = public, pg_temp;
alter function public.reading_def(text, reading_kind) set search_path = public, pg_temp;;
