create table public.app_versions (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('ios', 'android', 'web')),
  minimum_version text not null default '0.0.0',
  latest_version text not null default '0.0.0',
  store_url text,
  release_notes text,
  is_blocking boolean not null default false,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (platform)
);

comment on table public.app_versions is
  'Stores per-platform minimum/required and latest app versions for in-app update prompts.';

grant select on public.app_versions to authenticated;
grant all on public.app_versions to service_role;

alter table public.app_versions enable row level security;

create policy "Authenticated users can read app versions"
  on public.app_versions
  for select
  to authenticated
  using (true);

create policy "Admins can manage app versions"
  on public.app_versions
  for all
  to authenticated
  using (public.has_role(auth.uid(), 'admin'))
  with check (public.has_role(auth.uid(), 'admin'));

create trigger tg_app_versions_stamp
  before update on public.app_versions
  for each row
  execute function public.tg_stamp_actor();

insert into public.app_versions (
  platform,
  minimum_version,
  latest_version,
  store_url,
  release_notes,
  is_blocking,
  enabled
)
values
  (
    'ios',
    '1.0.0',
    '1.0.0',
    'https://apps.apple.com/app/idYOUR_APP_ID',
    'Initial release',
    false,
    true
  ),
  (
    'android',
    '1.0.0',
    '1.0.0',
    'https://play.google.com/store/apps/details?id=app.swimdata.crm',
    'Initial release',
    false,
    true
  ),
  (
    'web',
    '1.0.0',
    '1.0.0',
    null,
    'Initial release',
    false,
    true
  )
on conflict (platform) do nothing;
