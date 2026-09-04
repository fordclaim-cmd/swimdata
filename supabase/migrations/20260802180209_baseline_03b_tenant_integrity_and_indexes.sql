-- ============================================================================
-- Baseline 03b — COMPOSITE FKs, PER-TENANT UNIQUES, HOT-PATH INDEXES
--
-- RLS controls what you can READ. It does nothing to stop a service-role write
-- from stapling tenant A's property onto tenant B's invoice. Composite foreign
-- keys close that, and on an empty database they are one line each.
-- ============================================================================

-- Replace single-column FKs with (company_id, id) composites where a
-- cross-tenant mix-up would be catastrophic and silent.
alter table public.properties          drop constraint properties_customer_id_fkey;
alter table public.properties          add constraint properties_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete restrict;

alter table public.customer_contacts   drop constraint customer_contacts_customer_id_fkey;
alter table public.customer_contacts   add constraint contacts_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete cascade;

alter table public.bodies_of_water     drop constraint bodies_of_water_property_id_fkey;
alter table public.bodies_of_water     add constraint bow_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete cascade;

alter table public.service_agreements  drop constraint service_agreements_customer_id_fkey;
alter table public.service_agreements  add constraint agreement_customer_same_tenant
  foreign key (company_id, customer_id) references public.customers(company_id, id) on delete restrict;
alter table public.service_agreements  drop constraint service_agreements_property_id_fkey;
alter table public.service_agreements  add constraint agreement_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete restrict;

alter table public.route_assignments   drop constraint route_assignments_property_id_fkey;
alter table public.route_assignments   add constraint assignment_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete cascade;

alter table public.visits              drop constraint visits_property_id_fkey;
alter table public.visits              add constraint visits_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete cascade;

alter table public.readings            drop constraint readings_body_of_water_id_fkey;
alter table public.readings            add constraint readings_body_same_tenant
  foreign key (company_id, body_of_water_id) references public.bodies_of_water(company_id, id) on delete cascade;
alter table public.readings            drop constraint readings_visit_id_fkey;
alter table public.readings            add constraint readings_visit_same_tenant
  foreign key (company_id, visit_id) references public.visits(company_id, id) on delete cascade;

alter table public.dosages             drop constraint dosages_body_of_water_id_fkey;
alter table public.dosages             add constraint dosages_body_same_tenant
  foreign key (company_id, body_of_water_id) references public.bodies_of_water(company_id, id) on delete cascade;
alter table public.dosages             drop constraint dosages_visit_id_fkey;
alter table public.dosages             add constraint dosages_visit_same_tenant
  foreign key (company_id, visit_id) references public.visits(company_id, id) on delete cascade;

alter table public.equipment           drop constraint equipment_property_id_fkey;
alter table public.equipment           add constraint equipment_property_same_tenant
  foreign key (company_id, property_id) references public.properties(company_id, id) on delete cascade;

-- ---------------------------------------------------------------------------
-- PER-TENANT uniqueness. Never global: a global unique index means tenant A
-- creating "John Smith" permanently blocks tenant B from ever having one.
-- ---------------------------------------------------------------------------
create unique index customers_company_email_uk on public.customers (company_id, email)
  where email is not null;
create unique index customers_company_code_uk on public.customers (company_id, customer_code)
  where customer_code is not null;
create index customers_company_status_idx on public.customers (company_id, status);
create index customers_company_name_idx on public.customers (company_id, lower(btrim(name)));

create unique index properties_company_code_uk on public.properties (company_id, property_code)
  where property_code is not null;
create index properties_company_active_idx on public.properties (company_id, active);
create index properties_customer_idx on public.properties (company_id, customer_id);

create index bow_property_idx on public.bodies_of_water (company_id, property_id) where active;

create index agreements_property_idx on public.service_agreements (company_id, property_id)
  where status = 'active';
create index agreements_customer_idx on public.service_agreements (company_id, customer_id);

-- One active assignment per property per weekday. This is what stops a Tue+Thu
-- property silently becoming Tue+Tue.
create unique index assignments_unique_active_day
  on public.route_assignments (company_id, property_id, day_of_week)
  where active;
create index assignments_day_agent_idx
  on public.route_assignments (company_id, day_of_week, agent_id) where active;

-- The route board query: "this tech, this date".
create index visits_agent_date_idx on public.visits (company_id, agent_id, scheduled_date);
create index visits_date_status_idx on public.visits (company_id, scheduled_date, status);
create index visits_property_idx on public.visits (company_id, property_id, scheduled_date desc);
-- Offline replay looks up by the client-generated key.
create unique index visits_client_uuid_uk on public.visits (company_id, client_uuid)
  where client_uuid is not null;
-- The nightly materializer must not create the same stop twice.
create unique index visits_assignment_date_uk
  on public.visits (company_id, route_assignment_id, scheduled_date)
  where route_assignment_id is not null;

create unique index reading_defs_company_code_uk on public.reading_definitions (company_id, code);
create unique index dosage_defs_company_code_uk  on public.dosage_definitions (company_id, code);
create index readings_body_time_idx on public.readings (company_id, body_of_water_id, recorded_at desc);
create index dosages_uninvoiced_idx on public.dosages (company_id, invoiced_at)
  where billable and invoiced_at is null;
create index equipment_serial_idx on public.equipment (company_id, serial_number)
  where serial_number is not null;

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------
create trigger touch_updated_at before update on public.customers          for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.properties         for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.bodies_of_water    for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.service_agreements for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.route_assignments  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.visits             for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.equipment          for each row execute function public.touch_updated_at();
;
