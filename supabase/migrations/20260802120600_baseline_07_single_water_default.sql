-- ============================================================================
-- Swimdata baseline 07 — ONE BODY OF WATER BY DEFAULT
--
-- Most properties have exactly one pool. The schema stays fully multi-vessel
-- (that is what makes chemistry correct when there IS a pool and a spa), but
-- the DEFAULT experience is single-vessel: creating a property automatically
-- creates one body of water, so nobody has to learn the concept until they
-- hit a property that actually needs a second one.
--
-- Progressive disclosure, enforced in the data layer rather than only the UI.
-- ============================================================================

alter table public.company_settings
  add column if not exists default_pool_gallons integer not null default 15000
    check (default_pool_gallons > 0);

comment on column public.company_settings.default_pool_gallons is
  'Seed volume for the auto-created body of water. A starting point the office corrects, not a guess we hide — the row is marked estimated_manual so it appears in the confirm-volumes punch list.';

create or replace function public.create_default_body_of_water()
returns trigger language plpgsql security definer set search_path = '' as $fn$
declare
  v_gallons integer;
begin
  select coalesce(default_pool_gallons, 15000) into v_gallons
    from public.company_settings where company_id = new.company_id;

  insert into public.bodies_of_water
    (company_id, property_id, name, kind, gallons, gallons_source)
  values
    (new.company_id, new.id, 'Pool', 'pool', coalesce(v_gallons, 15000), 'estimated_manual');

  return new;
end $fn$;

revoke all on function public.create_default_body_of_water() from public, anon, authenticated;

create trigger create_default_body_of_water
  after insert on public.properties
  for each row execute function public.create_default_body_of_water();

-- A property must never end up with zero vessels: chemistry, dosing, the
-- checklist and the service report all hang off one. Deleting the last one is
-- blocked rather than silently leaving an unserviceable property.
create or replace function public.prevent_last_body_of_water_delete()
returns trigger language plpgsql security definer set search_path = '' as $fn$
declare
  remaining integer;
begin
  select count(*) into remaining
    from public.bodies_of_water
   where property_id = old.property_id and id <> old.id;

  if remaining = 0 and exists (select 1 from public.properties where id = old.property_id) then
    raise exception 'a property must have at least one body of water'
      using errcode = 'restrict_violation';
  end if;
  return old;
end $fn$;

revoke all on function public.prevent_last_body_of_water_delete() from public, anon, authenticated;

create trigger prevent_last_body_of_water_delete
  before delete on public.bodies_of_water
  for each row execute function public.prevent_last_body_of_water_delete();

-- Convenience for the common case: the app treats a property as having "the
-- pool" with no special-casing, and renders vessel tabs only when
-- water_count > 1.
create or replace view public.v_property_water as
select
  p.id            as property_id,
  p.company_id,
  count(b.id)                                          as water_count,
  (array_agg(b.id  order by b.created_at))[1]          as primary_body_of_water_id,
  (array_agg(b.name order by b.created_at))[1]         as primary_name,
  (array_agg(b.gallons order by b.created_at))[1]      as primary_gallons,
  bool_or(b.gallons_source <> 'measured')              as needs_volume_confirmation
from public.properties p
left join public.bodies_of_water b
  on b.property_id = p.id and b.company_id = p.company_id and b.active
group by p.id, p.company_id;

comment on view public.v_property_water is
  'Single-vessel convenience. Render chemistry tabs only when water_count > 1.';

-- Views run as their owner by default; without this the view would bypass the
-- caller's RLS and read across tenants.
alter view public.v_property_water set (security_invoker = on);
