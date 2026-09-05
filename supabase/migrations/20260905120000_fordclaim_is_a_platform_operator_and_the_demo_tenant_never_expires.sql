-- fordclaim@gmail.com joins the platform operator allow-list, and the demo
-- tenant it owns stops being a trial.
--
-- WHY
-- ---
-- Joe signed in on 2026-09-05 as fordclaim@gmail.com and hit "Your free trial
-- has ended". That account is the owner of Swimdata Demo Co, the seeded demo
-- tenant (15 members: the qa-* accounts and the demo tech), whose 30-day trial
-- from the 2026-08-02 baseline ran out on 2026-09-01. PlanGate did exactly
-- what it was built to do; it was pointed at the wrong company.
--
-- Two things are true about this account and were not recorded anywhere:
--   1. it is the owner's second identity, alongside joe@floridasbestpools.com,
--      which the 2026-08-27 seed made the ONLY platform operator; and
--   2. the tenant it owns is the demo, which must never lock anyone out, since
--      every demo, walkthrough and QA login lands in it.
--
-- WHAT
-- ----
-- 1. Grant platform_admins to fordclaim@gmail.com, attributed to the existing
--    operator. Resolved by email and failing loudly if either account is
--    absent, for the same reason the original seed did: a hard-coded uuid
--    would silently seed nothing on a rebuilt database.
--
-- 2. Comp the demo tenant: status 'active', plan 'growth', no trial end.
--    Matched on id AND name, and refused if the row ever acquires a Stripe
--    subscription, so this can never overwrite a paying customer's billing
--    state. Nothing server-side rewrites these columns for a company with no
--    Stripe customer, so the comp holds.
--
-- Neither step is a bypass in code. PlanGate still gates every tenant by its
-- own billing row, and platform operators are still gated by theirs; the
-- allow-list buys the console, not free access. Idempotent, safe to re-run.

begin;

do $$
declare
  v_ford  uuid;
  v_joe   uuid;
begin
  select id into v_ford from auth.users where lower(email) = 'fordclaim@gmail.com';
  select id into v_joe  from auth.users where lower(email) = 'joe@floridasbestpools.com';

  if v_ford is null then
    raise exception
      'platform operator grant: no auth.users row for fordclaim@gmail.com. Refusing to seed a grant for an account that does not exist.';
  end if;
  if v_joe is null then
    raise exception
      'platform operator grant: no auth.users row for joe@floridasbestpools.com to attribute the grant to.';
  end if;

  insert into public.platform_admins (user_id, granted_by)
  values (v_ford, v_joe)
  on conflict (user_id) do nothing;
end $$;

-- The demo tenant. Both predicates must hold, and a subscription id blocks it.
update public.companies
   set status        = 'active',
       plan          = 'growth',
       trial_ends_at = null
 where id   = 'a76a9451-3842-4772-8daa-ce38216ce80b'
   and name = 'Swimdata Demo Co'
   and stripe_subscription_id is null
   and (status <> 'active' or plan <> 'growth' or trial_ends_at is not null);

do $$
declare
  v_status text;
  v_plan   text;
begin
  select status, plan into v_status, v_plan
    from public.companies
   where id = 'a76a9451-3842-4772-8daa-ce38216ce80b';

  if v_status is distinct from 'active' or v_plan is distinct from 'growth' then
    raise exception
      'demo tenant comp did not land: status=%, plan=%. Either the id/name no longer match or the row has a Stripe subscription, which this migration will not touch.',
      v_status, v_plan;
  end if;
end $$;

commit;
