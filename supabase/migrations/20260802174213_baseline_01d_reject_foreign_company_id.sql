-- Stamping policy, refined after live testing:
--   * company_id absent            -> stamp it from the session (the common path;
--                                     this is what lets existing call sites work unchanged)
--   * company_id == session tenant -> fine, pass through
--   * company_id != session tenant -> RAISE. Silently redirecting hides application
--                                     bugs and masks attacks. Neither should be quiet.
--   * no session at all            -> caller must supply it explicitly (service role)
create or replace function public.set_company_id()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.auth_company_id();
begin
  if v_company is not null then
    if new.company_id is null then
      new.company_id := v_company;
    elsif new.company_id <> v_company then
      raise exception
        'cross-tenant write rejected on %: session tenant is %, row specified %',
        tg_table_name, v_company, new.company_id
        using errcode = 'insufficient_privilege';
    end if;
  elsif new.company_id is null then
    raise exception
      'company_id is required: no tenant session present and none supplied (table %)',
      tg_table_name
      using errcode = 'null_value_not_allowed';
  end if;
  return new;
end
$$;
;
