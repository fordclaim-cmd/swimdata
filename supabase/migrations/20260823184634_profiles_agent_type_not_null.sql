-- profiles.agent_type was nullable with no default, and 7 of 8 rows were NULL.
-- list-users dereferenced it (p.agent_type.charAt(0)) for any profile without an
-- admin/manager/office role, so a single null row raised a TypeError that the
-- handler's catch turned into a blanket HTTP 400 -- taking down the entire
-- Manage Team screen for that tenant. The function is now null-safe; this makes
-- the column unable to reach that state again.
--
-- Vocabulary comes from AGENT_TYPE_LABELS in src/lib/pool-data.ts:
--   technician | repairman | sales | contractor | manager
update public.profiles
   set agent_type = case role
                      when 'owner'      then 'manager'
                      when 'dispatcher' then 'manager'
                      when 'office'     then 'sales'
                      when 'tech'       then 'technician'
                      when 'read_only'  then 'technician'
                      else 'technician'
                    end
 where agent_type is null or btrim(agent_type) = '';

alter table public.profiles alter column agent_type set default 'technician';
alter table public.profiles alter column agent_type set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_agent_type_check') then
    alter table public.profiles
      add constraint profiles_agent_type_check
      check (agent_type in ('technician','repairman','sales','contractor','manager'));
  end if;
end $$;

comment on column public.profiles.agent_type is
  'Display speciality shown in Manage Team. Distinct from `role`, which is the permission level.';;
