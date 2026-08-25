-- Attach the E2E test account to the DEMO tenant.
--
-- Run AFTER creating e2e@onepolerapp.com in Supabase → Authentication → Users.
-- The password is set there and never appears in this repo.
--
-- Scoped to Swimdata Demo Co deliberately. The suite creates and deletes work
-- orders, quotes and invoices; pointed at Florida's Best Pools it would be
-- writing to a live business's records.
--
-- Idempotent — safe to re-run.

do $$
declare
  v_user    uuid;
  v_company uuid;
  v_email   text := 'e2e@onepolerapp.com';
begin
  select id into v_user from auth.users where lower(email) = lower(v_email);
  if v_user is null then
    raise exception
      'No auth user for %. Create it first: Supabase → Authentication → Users → Add user (tick Auto Confirm User).',
      v_email;
  end if;

  select id into v_company from public.companies where name = 'Swimdata Demo Co';
  if v_company is null then
    -- Refuse to fall back to "whatever company exists" -- that is how a test
    -- account ends up pointed at real customer data.
    raise exception
      'Demo tenant "Swimdata Demo Co" not found. Create it before provisioning the test account; do NOT attach it to a live company.';
  end if;

  insert into public.profiles (id, company_id, email, full_name, role, agent_type, active)
  values (v_user, v_company, v_email, 'E2E Test Account', 'owner', 'manager', true)
  on conflict (id) do update
    set company_id = excluded.company_id,
        role       = excluded.role,
        agent_type = excluded.agent_type,
        active     = true,
        full_name  = excluded.full_name;

  raise notice 'E2E account % attached to Swimdata Demo Co (%) as owner', v_email, v_company;
end $$;

-- Confirm what was provisioned.
select p.email,
       p.full_name,
       p.role::text     as company_role,
       c.name           as tenant,
       p.active
from public.profiles p
join public.companies c on c.id = p.company_id
where lower(p.email) = 'e2e@onepolerapp.com';
