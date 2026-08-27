/* eslint-disable */
// Fixture: every defect shape the schema audit is required to catch, plus the
// three shapes that HIDE a query from a naive scanner (a select in a constant,
// a select built from a template literal, and filters applied to a builder
// variable after the chain broke).
//
// Every column named here was checked against information_schema: they do not
// exist. This file is never imported by the app -- selftest.mjs audits it and
// asserts the finding for each `EXPECT:` line below actually appears.
//
// EXPECT E_COLUMN visits.location_id
// EXPECT E_FILTER_COLUMN visits.assigned_agent_id
// EXPECT E_WRITE_KEY invoices.location_id
// EXPECT E_COLUMN company_settings.company_email
// EXPECT E_COLUMN email_send_state.batch_size
// EXPECT E_COLUMN email_send_state.send_delay_ms
// EXPECT E_COLUMN email_send_state.auth_email_ttl_minutes
// EXPECT E_COLUMN email_send_state.transactional_email_ttl_minutes
// EXPECT E_FILTER_COLUMN locations.monthly_activated_at
// EXPECT E_COLUMN locations.monthly_deactivated_at
// EXPECT E_COLUMN invoice_locations.location_id
// EXPECT E_COLUMN route_assignments.location_id
// EXPECT E_COLUMN tasks.location_id
// EXPECT E_COLUMN equipment.equipment_type
// EXPECT E_COLUMN equipment.horsepower
// EXPECT E_COLUMN equipment.voltage
// EXPECT E_ENUM_VALUE customers.status=client
// EXPECT E_COLUMN customers.nonexistent_from_const
// EXPECT E_COLUMN locations.bogus_embedded_column
// EXPECT E_EMBED visits->not_a_relation
// EXPECT E_FILTER_COLUMN visits.bogus_order_column
// EXPECT E_FILTER_COLUMN visits.bogus_match_key
// EXPECT E_FILTER_COLUMN customers.bogus_or_column
// EXPECT E_FILTER_COLUMN visits.bogus_builder_column
// EXPECT E_TABLE not_a_real_table
// EXPECT E_RPC rpc:definitely_not_a_function

const supabase: any = null;

// ── the column that does not exist, named in a select ────────────────────────
export async function a() {
  return await supabase.from("visits").select("id, location_id").eq("id", "x");
}

// ── ...and named in a filter. One real bug had both. ─────────────────────────
export async function b(agent: string) {
  return await supabase.from("visits").select("id").eq("assigned_agent_id", agent);
}

// ── write side: a prior audit found 57 divergences AFTER reads came back clean
export async function c(companyId: string) {
  return await supabase.from("invoices").insert({ company_id: companyId, location_id: "x" });
}

export async function d() {
  return await supabase.from("company_settings").select("id, company_email").maybeSingle();
}

export async function e() {
  return await supabase
    .from("email_send_state")
    .select("company_id, batch_size, send_delay_ms, auth_email_ttl_minutes, transactional_email_ttl_minutes");
}

export async function f() {
  return await supabase
    .from("locations")
    .select("id, monthly_deactivated_at")
    .gte("monthly_activated_at", "2026-01-01");
}

export async function g() {
  return await supabase.from("invoice_locations").select("invoice_id, location_id");
}

export async function h() {
  return await supabase.from("route_assignments").select("id, location_id, agent_id");
}

export async function i() {
  return await supabase.from("tasks").select("id, location_id, subject");
}

// ── hidden behind a template literal: visible no other way ───────────────────
const EQUIPMENT_FIELDS = ["equipment_type", "horsepower", "voltage"];
export async function j() {
  return await supabase.from("equipment").select(`id, name, ${EQUIPMENT_FIELDS.join(", ")}`);
}

// ── not a column error at all: the enum has no such value ────────────────────
export async function k() {
  return await supabase.from("customers").select("id, name").eq("status", "client");
}

// ── select string held in a constant ─────────────────────────────────────────
const CUSTOMER_COLS = "id, name, nonexistent_from_const";
export async function l() {
  return await supabase.from("customers").select(CUSTOMER_COLS);
}

// ── embedded resources: bad column inside one, and a bogus relation ──────────
export async function m() {
  return await supabase.from("visits").select("id, locations!inner(id, bogus_embedded_column)");
}

export async function n() {
  return await supabase.from("visits").select("id, not_a_relation(id)");
}

// ── columns named in .order() and .match() ───────────────────────────────────
export async function o() {
  return await supabase.from("visits").select("id").order("bogus_order_column");
}

export async function p() {
  return await supabase.from("visits").select("id").match({ bogus_match_key: 1 });
}

export async function q() {
  return await supabase.from("customers").select("id").or("bogus_or_column.eq.1,name.ilike.%a%");
}

// ── filters applied to a builder variable after the chain broke ──────────────
export async function r(flag: boolean) {
  let qb = supabase.from("visits").select("id");
  if (flag) qb = qb.eq("bogus_builder_column", 1);
  return await qb;
}

// ── the table itself, and an RPC name ────────────────────────────────────────
export async function s() {
  return await supabase.from("not_a_real_table").select("id");
}

export async function t() {
  return await supabase.rpc("definitely_not_a_function", {});
}
