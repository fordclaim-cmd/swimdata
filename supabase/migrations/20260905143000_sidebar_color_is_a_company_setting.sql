-- The colour of the app's left rail is the company's to choose.
--
-- Joe asked for the rail to go pastel yellow, then for every company to be
-- able to pick its own. The tenant already owns two brand colours on
-- company_settings (brand_main_color, brand_accent_color) that drive its
-- documents; this is the third, for the chrome the office looks at all day.
--
-- Stored as a hex string like the other two. Null means "the product default",
-- so a tenant that never opens the setting follows whatever the default is at
-- the time, rather than freezing today's swatch into every row.

alter table public.company_settings
  add column if not exists sidebar_color text
  check (sidebar_color is null or sidebar_color ~* '^#[0-9a-f]{6}$');

comment on column public.company_settings.sidebar_color is
  'Hex colour of the app sidebar for this tenant, e.g. #FFF5C7. Null = product default.';
