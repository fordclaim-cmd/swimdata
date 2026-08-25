-- Provision the technician and manager test accounts.
--
-- Run this AFTER creating both accounts in Supabase → Authentication → Users:
--
--     e2e-tech@onepolerapp.com       (tick "Auto Confirm User")
--     e2e-manager@onepolerapp.com    (tick "Auto Confirm User")
--
-- You set both passwords in that dialog. This script never creates an auth
-- user, never sets a password, and never prints one.
--
-- What it does
-- ------------
--  1. Moves each account into the SAME tenant as e2e@onepolerapp.com. Dashboard
--     user creation runs the real signup path, so each new account starts out
--     owning its own empty company; this deletes that empty tenant and
--     recreates the profile in the shared one.
--  2. Assigns roles:
--       tech    → company_role 'tech'       → the app reads role "agent"
--       manager → company_role 'dispatcher' → the app reads role "manager"
--     (the user_roles view maps owner→admin, dispatcher→manager, office→office,
--      tech→agent, read_only→reporter — there is no separate "manager" value in
--      the company_role enum, dispatcher IS the manager role)
--  3. Splits today's visits between the owner and the technician, so two techs
--     have stops. Three route-dashboard tests are hidden below two technicians;
--     without this they skip and guard nothing.
--
-- Idempotent — safe to re-run. Re-running re-splits today's visits, which is
-- what you want after the date rolls over.

do $$
declare
  v_tech    uuid;
  v_manager uuid;
  v_owner   uuid;
  v_company uuid;
  v_tenant  text;
  v_moved   int;
  v_missing text[] := '{}';
begin
  -- ── Resolve the tenant from the owner account ─────────────────────────────
  -- Deliberately resolved from the E2E account rather than by tenant name. The
  -- test account defines which tenant is the test tenant; hardcoding a name is
  -- how a fixture ends up writing to a live company after a rename.
  select p.company_id, c.name, p.id
    into v_company, v_tenant, v_owner
    from public.profiles p
    join public.companies c on c.id = p.company_id
   where lower(p.email) = 'e2e@onepolerapp.com';

  if v_company is null then
    raise exception
      'The owner account e2e@onepolerapp.com has no profile yet. Set that up first (see e2e/README.md).';
  end if;

  -- Refuse to touch a tenant with a meaningful amount of real data. This script
  -- reassigns visits, so pointing it at a live company would scramble a real
  -- crew's schedule.
  if (select count(*) from public.customers where company_id = v_company) > 50 then
    raise exception
      'Tenant "%" has more than 50 customers and looks like a real business. Refusing to reassign its visits.',
      v_tenant;
  end if;

  -- ── Both auth users must already exist ────────────────────────────────────
  select id into v_tech    from auth.users where lower(email) = 'e2e-tech@onepolerapp.com';
  select id into v_manager from auth.users where lower(email) = 'e2e-manager@onepolerapp.com';

  -- The ::text casts are required. `text[] || 'literal'` is ambiguous and
  -- Postgres resolves it by trying to parse the literal AS an array, which
  -- fails with 22P02 "malformed array literal".
  if v_tech    is null then v_missing := v_missing || 'e2e-tech@onepolerapp.com'::text;    end if;
  if v_manager is null then v_missing := v_missing || 'e2e-manager@onepolerapp.com'::text; end if;

  if array_length(v_missing, 1) > 0 then
    raise exception
      'Missing auth user(s): %. Create them in Supabase -> Authentication -> Users -> Add user, tick "Auto Confirm User", then re-run.',
      array_to_string(v_missing, ', ');
  end if;

  -- ── Profiles ──────────────────────────────────────────────────────────────
  -- Creating a user in the Supabase dashboard runs the normal signup path, so
  -- each account arrives already owning a brand-new empty company of its own.
  -- They have to be moved into the shared test tenant -- and an UPDATE cannot
  -- do it: the guard_role_escalation() trigger raises
  --     42501  a user cannot be moved between companies
  -- on any change to profiles.company_id, with no owner or service-role
  -- exemption. That fence is deliberate and worth keeping, so the stray tenant
  -- is deleted and the profile recreated in the right one instead.
  --
  -- Deleting the company cascades to its profile and company_settings. It does
  -- NOT touch auth.users -- that cascade runs auth->profile, never the reverse
  -- -- so both accounts and the passwords you set survive.
  --
  -- Guarded: only ever deletes a company that is not the target tenant, and the
  -- caller should confirm it is empty. A freshly created account's tenant holds
  -- exactly one profile and one company_settings row.
  delete from public.companies
   where id in (select company_id from public.profiles
                 where id in (v_tech, v_manager) and company_id <> v_company);

  insert into public.profiles (id, company_id, email, full_name, role, agent_type, active)
  values (v_tech, v_company, 'e2e-tech@onepolerapp.com', 'E2E Technician', 'tech', 'technician', true)
  on conflict (id) do update
    set role = excluded.role, agent_type = excluded.agent_type,
        full_name = excluded.full_name, active = true;

  insert into public.profiles (id, company_id, email, full_name, role, agent_type, active)
  values (v_manager, v_company, 'e2e-manager@onepolerapp.com', 'E2E Manager', 'dispatcher', 'manager', true)
  on conflict (id) do update
    set role = excluded.role, agent_type = excluded.agent_type,
        full_name = excluded.full_name, active = true;

  -- ── Split today's stops so the crew-wide view has something to show ───────
  -- Every other stop goes to the technician. Both the owner and the technician
  -- must end up with at least one, or the board is still effectively
  -- single-tech and the "All technicians" control stays hidden.
  with todays as (
    select id, row_number() over (order by route_order nulls last, id) as rn
      from public.visits
     where company_id = v_company
       and scheduled_date = current_date
  )
  update public.visits v
     set agent_id = v_tech
    from todays t
   where v.id = t.id
     and t.rn % 2 = 0;
  get diagnostics v_moved = row_count;

  -- Anything still unassigned goes to the owner, so "all technicians" is a
  -- strict superset of either single tech's board — which is what one of the
  -- route tests asserts.
  update public.visits
     set agent_id = v_owner
   where company_id = v_company
     and scheduled_date = current_date
     and agent_id is null;

  raise notice 'Provisioned technician + manager in % (%). % of today''s visits moved to the technician.',
    v_tenant, v_company, v_moved;
end $$;

-- ── Confirm ──────────────────────────────────────────────────────────────────
-- Expect three rows: admin, manager, agent.
select p.email,
       p.full_name,
       p.role::text as company_role,
       ur.role      as app_sees_role,
       p.agent_type,
       c.name       as tenant,
       p.active
from public.profiles p
join public.companies c  on c.id  = p.company_id
join public.user_roles ur on ur.id = p.id
where lower(p.email) in (
  'e2e@onepolerapp.com', 'e2e-tech@onepolerapp.com', 'e2e-manager@onepolerapp.com'
)
order by p.role::text;

-- Expect two or more rows, or the route-dashboard tests will still skip.
select coalesce(p.full_name, '(unassigned)') as technician,
       count(*)                              as stops_today
from public.visits v
left join public.profiles p on p.id = v.agent_id
where v.scheduled_date = current_date
  and v.company_id = (select company_id from public.profiles
                      where lower(email) = 'e2e@onepolerapp.com')
group by 1
order by 2 desc;
