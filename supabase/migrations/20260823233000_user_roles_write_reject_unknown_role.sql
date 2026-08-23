-- ============================================================================
-- user_roles_write: reject an unknown role instead of silently demoting
--
-- The trigger mapped ANY unrecognised legacy role to 'tech' through a bare
-- `else` branch. Manage Team offered an "HR" preset described as "Full access
-- to HR", update-user listed "hr" in validRoles, and this trigger quietly
-- turned it into 'tech' — the LOWEST operational role. No error was raised at
-- any layer, so an admin granting HR access actually stripped it.
--
-- 'hr' has been removed from the UI and from update-user's validRoles. This is
-- the backstop: a role this function does not recognise is a caller bug, and
-- silently downgrading someone's access is the worst way to surface it.
-- ============================================================================

create or replace function public.user_roles_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  mapped public.company_role;
begin
  mapped := case new.role
              when 'admin'    then 'owner'
              when 'manager'  then 'dispatcher'
              when 'office'   then 'office'
              when 'agent'    then 'tech'
              when 'reporter' then 'read_only'
              else null
            end::public.company_role;

  if mapped is null then
    raise exception
      'Unknown role %. Valid roles are: admin, manager, office, agent, reporter.',
      new.role
      using errcode = '22023';
  end if;

  update public.profiles set role = mapped where id = new.user_id;
  return new;
end
$$;
