-- handle_new_user now seeds the tenant's settings rows too. Without them a brand
-- new company lands in a half-configured Settings screen and, worse, its quotes
-- and invoices render with no company header at all (DocumentCompanyHeader
-- returns null when document_settings is missing).
--
-- Wrapped like the other steps: provisioning problems must never block signup.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_company_name text;
  v_owner_name   text;
  v_base_slug    text;
  v_slug         text;
  v_company_id   uuid;
  v_attempt      int;
begin
  v_company_name := coalesce(
    nullif(btrim(new.raw_user_meta_data->>'company_name'), ''),
    nullif(btrim(new.raw_user_meta_data->>'full_name'), ''),
    'My Pool Company'
  );
  v_owner_name := coalesce(nullif(btrim(new.raw_user_meta_data->>'full_name'), ''), '');

  v_base_slug := btrim(regexp_replace(lower(v_company_name), '[^a-z0-9]+', '-', 'gi'), '-');
  if v_base_slug is null or length(v_base_slug) = 0 then
    v_base_slug := 'company';
  end if;
  v_base_slug := left(v_base_slug, 40);

  for v_attempt in 1..26 loop
    if v_attempt = 1 then
      v_slug := v_base_slug;
    elsif v_attempt <= 25 then
      v_slug := v_base_slug || '-' || v_attempt::text;
    else
      v_slug := left(v_base_slug, 30) || '-' || substr(gen_random_uuid()::text, 1, 8);
    end if;
    begin
      insert into public.companies (name, slug, status, trial_ends_at)
      values (v_company_name, v_slug, 'trialing', now() + interval '14 days')
      returning id into v_company_id;
      exit;
    exception when unique_violation then
      v_company_id := null;
    end;
  end loop;

  if v_company_id is null then
    insert into public.companies (name, slug, status, trial_ends_at)
    values (v_company_name,
            left(v_base_slug, 24) || '-' || substr(gen_random_uuid()::text, 1, 12),
            'trialing', now() + interval '14 days')
    returning id into v_company_id;
  end if;

  begin
    insert into public.profiles (id, company_id, full_name, email, role, record_scope, agent_type)
    values (new.id, v_company_id, v_owner_name, new.email, 'owner', 'all', 'manager')
    on conflict (id) do update
      set company_id   = excluded.company_id,
          role         = excluded.role,
          record_scope = excluded.record_scope;
  exception when others then
    raise warning 'handle_new_user: profile insert failed for %: %', new.id, sqlerrm;
  end;

  begin
    insert into public.user_grants (company_id, profile_id, grant_key)
    select v_company_id, new.id, k.key::public.grant_key
    from (values ('customers.create'),('quotes.create'),('jobs.create'),
                 ('invoices.create'),('expenses.create'),('reports.view')) as k(key)
    on conflict (profile_id, grant_key) do nothing;
  exception when others then
    raise warning 'handle_new_user: grant seed skipped for %: %', new.id, sqlerrm;
  end;

  begin
    perform public.provision_tenant_defaults(v_company_id);
  exception when others then
    raise warning 'handle_new_user: settings defaults skipped for %: %', v_company_id, sqlerrm;
  end;

  return new;
end
$fn$;

comment on function public.handle_new_user() is
  'SaaS signup provisioning: company (14d trial) + owner profile + grants + settings defaults. Never blocks auth.';;
