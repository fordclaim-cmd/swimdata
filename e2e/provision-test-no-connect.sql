-- Provision the fail-closed money tenant: an owner in a company that has NOT
-- completed Stripe Connect onboarding.
--
-- WHY THIS EXISTS
-- ---------------
-- Customer money must settle into the pool company's OWN Stripe account, so
-- _shared/stripe-connect.ts refuses to build a Stripe client at all for a
-- tenant with no connected account. That fail-closed gate is the single most
-- important money assertion in this project, and e2e/money.spec.ts is the only
-- thing that exercises it.
--
-- It stopped being exercised on 2026-08-27, when somebody completed Connect
-- onboarding for the shared test tenant (e2e@onepolerapp.com). The gate moved
-- into its third state -- charges enabled, money moves -- six tests skipped
-- themselves rather than open real Checkout sessions against a live connected
-- account, and CI went on reporting green while nothing proved that a tenant
-- without Connect cannot charge a homeowner's card.
--
-- The lesson is that a precondition the suite depends on cannot be a checkbox
-- somebody can tick in the Stripe dashboard. So the fail-closed half of
-- money.spec.ts runs against its own tenant, provisioned here, whose entire
-- job is to never have a connected account.
--
-- BEFORE RUNNING
-- --------------
-- Create the account in Supabase -> Authentication -> Users -> Add user:
--
--     e2e-noconnect@onepolerapp.com    (tick "Auto Confirm User")
--
-- You set the password in that dialog and put it in .env.local as
-- E2E_NOCONNECT_PASSWORD. This script never creates an auth user, never sets a
-- password, and never prints one.
--
-- Dashboard user creation runs the real signup path (handle_new_user), so the
-- account arrives already owning a brand-new company of its own with
-- stripe_connect_account_id null -- which is exactly the tenant we want. This
-- script does not create that company; it adopts it, renames it so its purpose
-- is legible in the companies list, refuses if it is not actually un-onboarded,
-- and seeds the one customer and one open invoice the money tests need
-- something to refuse against.
--
-- WHAT IT WILL NOT DO
-- -------------------
-- It never clears stripe_connect_account_id or connect_charges_enabled on any
-- company. Blanking those columns would leave a real Stripe account orphaned
-- while the tests pretended it did not exist -- green for the wrong reason,
-- which is the failure mode this whole exercise is about. If the target tenant
-- has an account, the script raises and stops.
--
-- Idempotent -- safe to re-run.

do $$
declare
  v_email     text := 'e2e-noconnect@onepolerapp.com';
  v_user      uuid;
  v_company   uuid;
  v_name      text;
  v_acct      text;
  v_charges   boolean;
  v_shared    uuid;
  v_customers int;
  v_customer  uuid;
  v_invoice   uuid;
begin
  -- 1. The auth user must already exist.
  select id into v_user from auth.users where lower(email) = v_email;
  if v_user is null then
    raise exception
      'No auth user for %. Create it first: Supabase -> Authentication -> Users -> Add user (tick "Auto Confirm User").',
      v_email;
  end if;

  -- 2. Its own company, as signup provisioned it.
  select p.company_id, c.name, c.stripe_connect_account_id, c.connect_charges_enabled
    into v_company, v_name, v_acct, v_charges
    from public.profiles p
    join public.companies c on c.id = p.company_id
   where p.id = v_user;

  if v_company is null then
    raise exception
      'The account % has no profile. handle_new_user should have created one at signup; check the Supabase logs for a "handle_new_user: profile insert failed" warning.',
      v_email;
  end if;

  -- 3. It must not be the shared test tenant. The whole point is a SECOND
  --    company: sharing one would mean the fail-closed tests and the rest of
  --    the suite fight over the same Connect columns, and onboarding the shared
  --    tenant would take this coverage out again.
  select company_id into v_shared
    from public.profiles where lower(email) = 'e2e@onepolerapp.com';

  if v_shared is not null and v_shared = v_company then
    raise exception
      'The account % is in the SAME tenant as e2e@onepolerapp.com (%). It needs its own company, or the fail-closed tests are pointed at the tenant that has already been onboarded.',
      v_email, v_company;
  end if;

  -- 4. It must actually be un-onboarded. Refuse rather than clear -- see the
  --    header. An account id here means either the wrong company or somebody
  --    ran Connect onboarding against the tenant reserved for refusing it.
  if v_acct is not null then
    raise exception
      'Tenant "%" (%) already has Stripe Connect account %. This tenant exists in order to have none. Either the credentials point at the wrong company, or somebody onboarded it -- do NOT null the column, that would orphan a real Stripe account. Provision a fresh account instead.',
      v_name, v_company, v_acct;
  end if;
  if v_charges then
    raise exception
      'Tenant "%" (%) has connect_charges_enabled = true with no account id. That combination should be impossible; investigate before pointing the money tests at it.',
      v_name, v_company;
  end if;

  -- 5. Refuse anything that looks like a real business, for the same reason
  --    provision-test-staff.sql does: this script writes rows.
  select count(*) into v_customers from public.customers where company_id = v_company;
  if v_customers > 50 then
    raise exception
      'Tenant "%" has % customers and looks like a real business. Refusing to seed fixtures into it.',
      v_name, v_customers;
  end if;

  -- 6. Name it for what it is, so nobody onboards it by accident from the
  --    companies list. Left alone if it already says so.
  if v_name is distinct from 'E2E No Connect Co' then
    update public.companies set name = 'E2E No Connect Co' where id = v_company;
  end if;

  -- 7. Owner, active. connect-onboarding pins roles:['owner'], so a lesser role
  --    would be refused by authorization before it ever reached the Connect
  --    gate these tests are about. handle_new_user already sets owner/all; this
  --    is belt and braces and a no-op on a fresh account.
  update public.profiles
     set role         = 'owner',
         record_scope = 'all',
         agent_type   = 'manager',
         full_name    = 'E2E No Connect Owner',
         active       = true
   where id = v_user;

  -- 8. One customer and one invoice with an outstanding balance.
  --
  --    Not decoration: five of the money tests skip themselves without them.
  --    collect_payment and auto_charge need an invoice that can still take a
  --    payment; collect-deposit and the client-portal test need a customer to
  --    hang a quote and a portal token on; and the UI test drives
  --    /invoices/:id/collect-payment and reads the toast. A tenant with nothing
  --    in it would report green while asserting nothing -- the same vacuum this
  --    file was written to close.
  --
  --    Matched on the marker rather than on name, so a re-run adopts the same
  --    rows instead of stacking up a new pair each time.
  select id into v_customer
    from public.customers
   where company_id = v_company and notes = 'e2e:no-connect fixture'
   limit 1;

  if v_customer is null then
    -- `name` is derived, not stored as given: sync_customer_display_name()
    -- overwrites it from first_name/last_name on insert. Passing the two parts
    -- is the only way to control what the screens actually show.
    insert into public.customers (company_id, first_name, last_name, email, status, notes)
    values (v_company, 'E2E Fail-Closed', 'Homeowner',
            'e2e-homeowner@example.invalid', 'active', 'e2e:no-connect fixture')
    returning id into v_customer;
  end if;

  select id into v_invoice
    from public.invoices
   where company_id = v_company and notes = 'e2e:no-connect fixture'
   limit 1;

  if v_invoice is null then
    insert into public.invoices (
      company_id, customer_id, status, subtotal_cents, tax_cents,
      amount_due, amount_paid, description, notes
    )
    values (
      v_company, v_customer, 'sent', 25000, 0, 25000, 0,
      'E2E: an invoice the fail-closed gate must refuse to charge',
      'e2e:no-connect fixture'
    )
    returning id into v_invoice;
  else
    -- money.spec's manual-refund and collect_payment('check') tests can settle
    -- an invoice for real. Put the balance back so a re-run restores the
    -- precondition rather than leaving every charge test skipping on
    -- "No invoice on this account has an outstanding balance".
    update public.invoices
       set status = 'sent', amount_due = 25000, amount_paid = 0
     where id = v_invoice
       and (amount_due - amount_paid) <= 0;
  end if;

  raise notice 'Fail-closed tenant ready: "%" (%), owner %, customer %, invoice %.',
    'E2E No Connect Co', v_company, v_email, v_customer, v_invoice;
end $$;

-- Confirm. Expect one row: no account id, charges disabled, one open invoice.
select c.name                            as tenant,
       p.email,
       p.role::text                      as company_role,
       ur.role                           as app_sees_role,
       c.stripe_connect_account_id,
       c.connect_charges_enabled,
       (select count(*) from public.customers cu where cu.company_id = c.id) as customers,
       (select count(*) from public.invoices i
         where i.company_id = c.id
           and i.status not in ('paid', 'void', 'bad_debt')
           and (i.amount_due - i.amount_paid) > 0)                          as invoices_with_a_balance
from public.profiles p
join public.companies c   on c.id  = p.company_id
join public.user_roles ur on ur.id = p.id
where lower(p.email) = 'e2e-noconnect@onepolerapp.com';
