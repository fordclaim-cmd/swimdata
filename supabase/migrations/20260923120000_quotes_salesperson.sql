-- HELD -- NOT YET APPLIED to nehptsmfefgekpbjflqg as of 2026-09-23.
-- Apply with `supabase db push`, or paste into the SQL editor. Re-runnable.
-- A nullable column with no default: no rewrite, no backfill.
--
-- ============================================================================
-- quotes.salesperson_id — the quote page's "Sales person" gets its own column.
--
-- WHAT WAS WRONG (QT-29)
--   The quote page's Sales person picker showed and saved quotes.created_by.
--   created_by means who saved the quote: the Quotes list filters "Created by"
--   on it and the record's provenance shows it as the creator. So picking a
--   sales person rewrote the creator and moved the quote in that filter. quotes
--   had no column for the sales person (jobs got one in 20260828163107).
--
-- THE FIX
--   This column, mirroring jobs.salesperson_id. The page writes the picker here
--   and never into created_by. Until this is applied the page reads the row
--   with select("*"), finds no salesperson_id key, and does not offer the
--   Sales person row at all. Nothing may name the column in a select or a
--   filter before this is applied: PostgREST would answer 42703.
--
--   NOT backfilled from created_by, which would re-assert the conflation this
--   removes. MEASURED 2026-09-23: 250 quotes, 0 with created_by set, so no
--   creator was ever overwritten and there is nothing to carry over.
--
-- WHY THIS FOREIGN KEY
--   Tenant-composite, as every other FK on quotes (customer, property,
--   work_order) and jobs_salesperson_same_tenant: a quote in one tenant cannot
--   name a sales person in another. profiles_tenant_uk UNIQUE (company_id, id)
--   backs it (checked live). profiles.id is the auth uid, which is what the
--   page's picker (fetchRouteTechs, user_id) hands back.
--
--   `on delete set null (salesperson_id)`, not a bare `set null`: a bare one on
--   a composite key nulls company_id too, which is NOT NULL on quotes, so a
--   profile delete would abort instead of clearing the sales person.
--
-- RLS AND GRANTS
--   quotes has zero column-level ACLs (pg_attribute.attacl is null on every
--   column, checked live), so the table-level grants cover the new column. Its
--   policies are row-level and name no columns. No index: nothing filters on it.
-- ============================================================================

alter table public.quotes
  add column if not exists salesperson_id uuid;

alter table public.quotes
  drop constraint if exists quotes_salesperson_same_tenant;
alter table public.quotes
  add constraint quotes_salesperson_same_tenant
  foreign key (company_id, salesperson_id) references public.profiles(company_id, id)
  on delete set null (salesperson_id);

comment on column public.quotes.salesperson_id is
  'Who SOLD this quote. profiles.id (= auth uid). Distinct from created_by; never write the picker into created_by.';

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'quotes'
      and column_name = 'salesperson_id' and data_type = 'uuid' and is_nullable = 'YES'
  ) then
    raise exception 'quotes.salesperson_id is missing or not a nullable uuid';
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'quotes_salesperson_same_tenant'
      and conrelid = 'public.quotes'::regclass
      and confrelid = 'public.profiles'::regclass
      and contype = 'f'
      and array_length(conkey, 1) = 2
  ) then
    raise exception 'quotes_salesperson_same_tenant is missing or not composite';
  end if;
  if exists (
    select 1 from pg_attribute
    where attrelid = 'public.quotes'::regclass and attnum > 0 and attacl is not null
  ) then
    raise exception 'quotes has column-level ACLs; the new column may not be covered by the table grants';
  end if;
end
$$;

notify pgrst, 'reload schema';
