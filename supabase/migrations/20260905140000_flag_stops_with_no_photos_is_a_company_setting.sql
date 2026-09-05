-- A company can ask the operations panel to flag finished stops that have no
-- photo on them.
--
-- WHY A SETTING AND NOT JUST A FEATURE
-- ------------------------------------
-- Proof-of-service photos are policy, not product: some companies require one
-- at every stop and want the office to see who skipped it, others run routes
-- where a photo is the exception. A flag that is always on would nag the
-- second group on every stop of every day, and a flag that is always off is
-- useless to the first. So it is the company's call, off by default, and the
-- panel counts nothing until it is turned on.
--
-- Lives on company_settings with the rest of the tenant's operating
-- preferences (business hours, tax, deposits), not on companies, which holds
-- the billing row.

alter table public.company_settings
  add column if not exists flag_missing_photos boolean not null default false;

comment on column public.company_settings.flag_missing_photos is
  'When true, the operations panel counts and flags completed stops that have no photo attached. Off by default.';
