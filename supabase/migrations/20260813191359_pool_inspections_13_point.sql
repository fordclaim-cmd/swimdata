-- Pool & Spa 13-Point Inspection

do $$ begin
  create type public.inspection_rating as enum ('ok','watch','repair','na');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.inspection_overall as enum ('good','fair','poor');
exception when duplicate_object then null; end $$;

create table if not exists public.inspections (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references public.companies(id) on delete cascade,
  report_id             text not null unique,
  inspected_at          date not null,
  inspector_name        text not null,
  property_id           uuid references public.properties(id) on delete set null,
  property_address      text not null,
  property_city         text,
  property_state        text default 'FL',
  property_zip          text,
  pool_type             text,
  approx_gallons        integer,
  customer_id           uuid references public.customers(id) on delete set null,
  purchaser_name        text not null,
  purchaser_email       text not null,
  purchaser_phone       text,
  purchaser_company     text,
  purchaser_role        text,
  cc_emails             text[] not null default '{}',
  chem_fc               numeric(5,2),
  chem_tc               numeric(5,2),
  chem_ph               numeric(4,2),
  chem_ta               integer,
  chem_ch               integer,
  chem_cya              integer,
  chem_salt             integer,
  chem_water_temp_f     integer,
  pump_make_model       text,
  filter_make_model     text,
  heater_make_model     text,
  overall_condition     public.inspection_overall not null,
  summary_notes         text,
  follow_up_needed      boolean not null default false,
  pdf_path              text,
  extra_photo_paths     text[] not null default '{}',
  submitted_lat         double precision,
  submitted_lng         double precision,
  submitted_accuracy_m  integer,
  submitted_by          uuid references auth.users(id) on delete set null,
  created_at            timestamptz not null default now()
);

comment on table public.inspections is
  'Paid 13-point pool inspections. The purchaser is deliberately separate from the property: a realtor or buyer usually orders the report on a house they do not own.';

create table if not exists public.inspection_items (
  id             uuid primary key default gen_random_uuid(),
  inspection_id  uuid not null references public.inspections(id) on delete cascade,
  company_id     uuid not null references public.companies(id) on delete cascade,
  item_key       text not null,
  item_label     text not null,
  sort_order     integer not null,
  rating         public.inspection_rating not null,
  note           text,
  photo_paths    text[] not null default '{}',
  created_at     timestamptz not null default now(),
  unique (inspection_id, item_key)
);

comment on table public.inspection_items is
  'One row per inspection point. Normalized rather than JSONB so you can ask "every pool where the heater is REPAIR" the day sales asks for it.';

alter table public.inspection_items drop constraint if exists inspection_items_note_required;
alter table public.inspection_items add constraint inspection_items_note_required
  check ( rating not in ('watch','repair') or coalesce(btrim(note),'') <> '' );

create index if not exists inspections_company_date_idx
  on public.inspections (company_id, inspected_at desc);
create index if not exists inspections_purchaser_email_idx
  on public.inspections (lower(purchaser_email));
create index if not exists inspections_property_idx
  on public.inspections (property_id);
create index if not exists inspection_items_inspection_idx
  on public.inspection_items (inspection_id, sort_order);
create index if not exists inspection_items_repair_idx
  on public.inspection_items (company_id, rating)
  where rating in ('watch','repair');

alter table public.inspections      enable row level security;
alter table public.inspection_items enable row level security;

drop policy if exists "anon can file an inspection"    on public.inspections;
drop policy if exists "anon can file inspection items" on public.inspection_items;

create policy "anon can file an inspection" on public.inspections
  for insert to anon with check (company_id = 'a76a9451-3842-4772-8daa-ce38216ce80b'::uuid);

create policy "anon can file inspection items" on public.inspection_items
  for insert to anon with check (company_id = 'a76a9451-3842-4772-8daa-ce38216ce80b'::uuid);

drop policy if exists "tenant_all" on public.inspections;
drop policy if exists "tenant_all" on public.inspection_items;

create policy "tenant_all" on public.inspections
  for all to authenticated
  using      (company_id = (select public.auth_company_id()))
  with check (company_id = (select public.auth_company_id()));

create policy "tenant_all" on public.inspection_items
  for all to authenticated
  using      (company_id = (select public.auth_company_id()))
  with check (company_id = (select public.auth_company_id()));

insert into storage.buckets (id, name, public)
values ('inspection-photos','inspection-photos', false)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('inspection-pdfs','inspection-pdfs', false)
on conflict (id) do nothing;

drop policy if exists "anon upload inspection photos" on storage.objects;
drop policy if exists "anon upload inspection pdfs"   on storage.objects;
drop policy if exists "members read inspection files" on storage.objects;

create policy "anon upload inspection photos" on storage.objects
  for insert to anon with check (
    bucket_id = 'inspection-photos'
    and (storage.foldername(name))[1] ~ '^FBP-[0-9]{8}-[A-Z0-9]{4}$'
    and name ~* '\.jpg$'
  );

create policy "anon upload inspection pdfs" on storage.objects
  for insert to anon with check (
    bucket_id = 'inspection-pdfs'
    and name ~ '^FBP-[0-9]{8}-[A-Z0-9]{4}\.pdf$'
  );

create policy "members read inspection files" on storage.objects
  for select to authenticated
  using (bucket_id in ('inspection-photos','inspection-pdfs'));

create or replace view public.inspection_summary
with (security_invoker = true) as
select
  i.id, i.company_id, i.report_id, i.inspected_at, i.inspector_name,
  i.property_address, i.purchaser_name, i.purchaser_email, i.purchaser_company,
  i.overall_condition, i.follow_up_needed, i.pdf_path, i.created_at,
  count(*) filter (where it.rating = 'repair') as repair_count,
  count(*) filter (where it.rating = 'watch')  as watch_count,
  array_agg(it.item_label order by it.sort_order)
    filter (where it.rating = 'repair')        as repair_items
from public.inspections i
left join public.inspection_items it on it.inspection_id = i.id
group by i.id;;
