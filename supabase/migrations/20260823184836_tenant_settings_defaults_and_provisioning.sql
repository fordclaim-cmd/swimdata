-- ============================================================================
-- Every tenant needs its settings rows, and signup was not creating them.
--
-- Florida's Best Pools had a company_settings row but NO document_settings row
-- and no expense categories. That is not cosmetic: DocumentCompanyHeader bails
-- out with `if (!company || !styleSettings) return null`, so a missing
-- document_settings row silently removes the company header from every quote,
-- invoice and job document.
--
-- handle_new_user created company + profile + grants but none of this, so every
-- future signup would have landed in the same state.
--
-- DEFAULTS ARE CHOSEN TO PRESERVE CURRENT BEHAVIOUR. The app reads these
-- booleans as `x !== false`, so a NULL already meant "show". Writing explicit
-- `true` records the same outcome without changing how anything renders today.
-- ============================================================================

-- ------------------------------------------------------------------ backfill
insert into public.company_settings (company_id)
select c.id from public.companies c
where not exists (select 1 from public.company_settings s where s.company_id = c.id);

insert into public.document_settings (
  company_id,
  style_show_company_name, style_show_company_phone, style_show_company_email,
  style_show_company_website, style_show_client_phone,
  style_header_layout, style_header_style, style_logo_size, style_footer_font_size,
  invoice_show_qty, invoice_show_unit_price, invoice_show_total_cost,
  invoice_show_paid_date, invoice_show_account_balance,
  invoice_late_stamp, invoice_return_stub,
  quote_show_qty, quote_show_unit_price, quote_show_total_cost,
  quote_show_totals_footer, quote_show_signature_line, quote_refer_as_estimate,
  job_show_signature_line
)
select c.id,
       true, true, true, true, true,
       'left', 'standard', 'medium', 'small',
       true, true, true, true, true,
       false, false,          -- late stamp / return stub stay OFF: both add
                              -- visible marks to a customer-facing document
       true, true, true, true, true, false,
       true
from public.companies c
where not exists (select 1 from public.document_settings d where d.company_id = c.id);

insert into public.expense_categories (company_id, name, sort_order)
select c.id, x.name, x.ord
from public.companies c
cross join (values
  ('Chemicals',1),('Fuel',2),('Parts',3),('Equipment',4),
  ('Vehicle',5),('Overhead',6),('Subcontractor',7),('Other',8)
) as x(name, ord)
where not exists (select 1 from public.expense_categories e where e.company_id = c.id);

-- ------------------------------------------------------- brand colour default
-- The Branding tab defaulted to #4CD2E4 / #FACC28 -- the palette the app used
-- BEFORE the 2026-08-23 retheme. Anyone opening that tab and pressing Save
-- would have written stale colours over their brand. Seed the live theme
-- instead: sofi blue #0066FF and sunshine #FFD400, i.e. exactly what the CRM
-- already looks like, so saving changes nothing.
update public.company_settings
   set brand_main_color   = coalesce(brand_main_color,   '#0066FF'),
       brand_accent_color = coalesce(brand_accent_color, '#FFD400');

-- ------------------------------------------------- provisioning for new signups
create or replace function public.provision_tenant_defaults(_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.company_settings (company_id, brand_main_color, brand_accent_color)
  values (_company_id, '#0066FF', '#FFD400')
  on conflict do nothing;

  insert into public.document_settings (
    company_id,
    style_show_company_name, style_show_company_phone, style_show_company_email,
    style_show_company_website, style_show_client_phone,
    style_header_layout, style_header_style, style_logo_size, style_footer_font_size,
    invoice_show_qty, invoice_show_unit_price, invoice_show_total_cost,
    invoice_show_paid_date, invoice_show_account_balance,
    invoice_late_stamp, invoice_return_stub,
    quote_show_qty, quote_show_unit_price, quote_show_total_cost,
    quote_show_totals_footer, quote_show_signature_line, quote_refer_as_estimate,
    job_show_signature_line
  ) values (
    _company_id, true, true, true, true, true,
    'left','standard','medium','small',
    true, true, true, true, true, false, false,
    true, true, true, true, true, false, true
  ) on conflict do nothing;

  insert into public.expense_categories (company_id, name, sort_order)
  select _company_id, x.name, x.ord
  from (values ('Chemicals',1),('Fuel',2),('Parts',3),('Equipment',4),
               ('Vehicle',5),('Overhead',6),('Subcontractor',7),('Other',8)) as x(name, ord)
  on conflict do nothing;
end;
$$;

revoke all on function public.provision_tenant_defaults(uuid) from public, anon, authenticated;
grant execute on function public.provision_tenant_defaults(uuid) to service_role;

select 'seeded' as status,
       (select count(*) from public.company_settings)  as company_settings,
       (select count(*) from public.document_settings) as document_settings,
       (select count(*) from public.expense_categories) as expense_categories;;
