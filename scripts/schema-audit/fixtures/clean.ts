/* eslint-disable */
// Fixture: correct queries in every shape the audit understands. This file must
// produce ZERO findings -- neither errors nor "could not check".
//
// Half of a guard's proof is that it stays quiet on good code. The other half is
// known-defects.ts. A checker that fires on correct queries gets switched off,
// and a switched-off checker is worse than none because it looks like coverage.

const supabase: any = null;

// Two same-named constants in sibling scopes. Resolving `cols` globally picks
// the wrong one and invents a failure -- an earlier throwaway version did.
export async function techColumns() {
  const cols = "id, name, email, phone, business_name, status, address, city, updated_at";
  return await supabase.from("customers").select(cols).order("id");
}

export async function guideColumns() {
  const cols = "id, property_id, title, content, updated_by";
  return await supabase.from("pool_guides").select(cols);
}

// Same story for write payloads: `payload` is declared once per handler.
export async function saveEquipment(propertyId: string) {
  const payload = { property_id: propertyId, name: "Pump", brand: null, condition: "ok" };
  return await supabase.from("equipment").insert(payload);
}

export async function saveGuide(propertyId: string, userId: string) {
  const payload = { content: "notes", updated_by: userId };
  return await supabase.from("pool_guides").update(payload).eq("property_id", propertyId);
}

// Template literal, string concatenation, and a runtime-chosen select.
const LOCATION_COLS = "id, name, address, city";
const JOB_COLS = "title, job_type, scheduled_date";
export async function embeds() {
  return await supabase
    .from("visits")
    .select(`id, property_id, locations!inner(${LOCATION_COLS}, customers(id, name, status))`)
    .not("agent_id", "is", null)
    .in("visit_type", ["recurring", "one_off"])
    .order("scheduled_date", { ascending: true });
}

export async function concatenated() {
  return await supabase.from("jobs").select("id, status, " + JOB_COLS);
}

export async function eitherSelect(withEmail: boolean) {
  const cols = withEmail ? "user_id, full_name, role" : "user_id, full_name";
  return await supabase.from("profiles").select(cols);
}

// PostgREST's raw in-list syntax, which is not a single enum value.
export async function notInList() {
  return await supabase.from("work_orders").select("id").not("status", "in", "(closed,cancelled)");
}

// Aliases, casts, JSON paths, counts, embedded ordering, dotted embed filters.
export async function decorations() {
  return await supabase
    .from("customers")
    .select("id, display:name, tags, lead_details->>utm_source, locations(id, name)", { count: "exact" })
    .eq("status", "active")
    .order("name", { referencedTable: "locations" })
    .or("name.ilike.%pool%,email.ilike.%pool%");
}

// Builder variable, reassigned.
export async function builder(flag: boolean, agent: string) {
  let q = supabase.from("visits").select("id, status, agent_id");
  if (flag) q = q.eq("agent_id", agent);
  q = q.order("scheduled_date");
  return await q;
}

// `.from` that is not PostgREST at all.
export function notQueries(files: FileList) {
  const list = Array.from(files);
  return supabase.storage.from("visit-photos").download(list.length ? "a" : "b");
}

// A real database function.
export async function callRpc() {
  return await supabase.rpc("auth_company_id");
}
