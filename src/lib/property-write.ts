import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import type { PostgrestError } from "@supabase/supabase-js";

/**
 * Writing a property the normalized way.
 *
 * `public.locations` is a read projection of properties + primary body of water
 * + active route assignment + active service agreement. Reads still go through
 * it, but every write has to land on the real table that owns the column, which
 * is what the helpers below do.
 */

export type VisitFrequency = Database["public"]["Enums"]["visit_frequency"];

/**
 * The UI still speaks the flat model's frequency labels ("weekly_maintenance");
 * route_assignments and service_agreements store the visit_frequency enum.
 * Anything without an enum member of its own (tri-weekly, for instance) is
 * recorded as "custom" rather than rejected.
 */
const VISIT_FREQUENCY_MEMBERS: VisitFrequency[] = [
  "weekly", "twice_weekly", "three_times_weekly", "four_times_weekly",
  "biweekly", "monthly", "custom",
];

export function toVisitFrequency(value: string | null | undefined): VisitFrequency | null {
  const v = (value ?? "").toLowerCase().trim();
  if (!v) return null;
  // An exact enum member wins outright: the prefix rules below would otherwise
  // read "three_times_weekly" as unrecognised and store it as "custom".
  if ((VISIT_FREQUENCY_MEMBERS as string[]).includes(v)) return v as VisitFrequency;
  if (v.startsWith("weekly")) return "weekly";
  if (v.startsWith("twice_weekly") || v.startsWith("twice weekly")) return "twice_weekly";
  if (v.startsWith("biweekly") || v.startsWith("bi-weekly") || v.startsWith("bi weekly")) return "biweekly";
  if (v.startsWith("monthly")) return "monthly";
  return "custom";
}

export type PoolFields = {
  pool_type?: string | null;
  pool_size?: string | null;
  surface_type?: string | null;
  chemical_preferences?: string | null;
};

/**
 * The pool if the property has one, else the oldest body of water.
 *
 * Returns the error alongside the id rather than collapsing both to `null`:
 * "this property has no body of water" and "the lookup failed" lead to opposite
 * decisions in every caller, and callers used to see only the first.
 */
export async function primaryBodyOfWaterId(
  propertyId: string,
): Promise<{ id: string | null; error: PostgrestError | null }> {
  const { data, error } = await supabase
    .from("bodies_of_water")
    .select("id, kind, created_at")
    .eq("property_id", propertyId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) return { id: null, error };
  if (!data || data.length === 0) return { id: null, error: null };
  return { id: (data.find((b) => b.kind === "pool") ?? data[0]).id, error: null };
}

/** Gallons follows the digits typed into Pool Size, the way the flat model did. */
function gallonsFromPoolSize(poolSize: string | null | undefined): number | null {
  const digits = (poolSize ?? "").replace(/\D/g, "");
  return digits ? Number(digits) : null;
}

/**
 * Applies the pool description to the property's primary body of water. Creating
 * a property auto-creates one, so this only ever updates.
 */
export async function updatePrimaryBodyOfWater(propertyId: string, fields: PoolFields) {
  const { id: bodyId, error: lookupError } = await primaryBodyOfWaterId(propertyId);
  // A failed lookup used to return `{ error: null }` from here, so the caller
  // toasted "saved" over a write that never happened.
  if (lookupError) return { error: lookupError };
  if (!bodyId) return { error: null };
  const gallons = gallonsFromPoolSize(fields.pool_size);
  const { error } = await supabase
    .from("bodies_of_water")
    .update({ ...fields, ...(gallons != null ? { gallons } : {}) })
    .eq("id", bodyId);
  return { error };
}

/** An attached spa is a second body of water, not a flag on the property. */
export async function setAttachedSpa(propertyId: string, hasSpa: boolean) {
  // Both branches below are decided by `exists`, so a failed read is not a
  // cosmetic problem: unbound, it made `exists` false, which turned "spa on"
  // into a duplicate spa row and "spa off" into a silent no-op that still
  // returned `{ error: null }`. Refuse rather than guess.
  const { data: spas, error: lookupError } = await supabase
    .from("bodies_of_water")
    .select("id")
    .eq("property_id", propertyId)
    .eq("kind", "spa")
    .eq("active", true);
  if (lookupError) return { error: lookupError };
  const exists = (spas ?? []).length > 0;
  if (hasSpa && !exists) {
    const { error } = await supabase
      .from("bodies_of_water")
      .insert({ property_id: propertyId, name: "Spa", kind: "spa", gallons: 500, gallons_source: "estimated_manual" });
    return { error };
  }
  if (!hasSpa && exists) {
    const { error } = await supabase
      .from("bodies_of_water")
      .update({ active: false })
      .eq("property_id", propertyId)
      .eq("kind", "spa")
      .eq("active", true);
    return { error };
  }
  return { error: null };
}

/** The active route assignment is where the technician, day and cadence live. */
export async function upsertRouteAssignment(
  propertyId: string,
  opts: { agentId?: string | null; dayOfWeek?: number | null; visitFrequency?: VisitFrequency | null },
) {
  // This read is the whole difference between UPDATE and INSERT. Unbound, a
  // failure looked exactly like "no assignment yet" and the insert below ran,
  // leaving the property with two active assignments — which route generation
  // reads as two stops.
  const { data: existing, error: lookupError } = await supabase
    .from("route_assignments")
    .select("id")
    .eq("property_id", propertyId)
    .eq("active", true)
    .order("created_at", { ascending: true })
    .limit(1);
  if (lookupError) return { error: lookupError };
  const current = existing?.[0];

  if (current) {
    const { error } = await supabase
      .from("route_assignments")
      .update({
        agent_id: opts.agentId ?? null,
        day_of_week: opts.dayOfWeek ?? 0,
        ...(opts.visitFrequency ? { visit_frequency: opts.visitFrequency } : {}),
      })
      .eq("id", current.id);
    return { error };
  }
  // Nothing to route yet: the flat model only created an assignment once a
  // technician or a service day was chosen.
  if (opts.agentId == null && opts.dayOfWeek == null) return { error: null };
  const { error } = await supabase.from("route_assignments").insert({
    property_id: propertyId,
    agent_id: opts.agentId ?? null,
    day_of_week: opts.dayOfWeek ?? 0,
    visit_frequency: opts.visitFrequency ?? "weekly",
    active: true,
  });
  return { error };
}

/**
 * `locations.service_cost` is `service_agreements.rate_cents / 100`, and the app
 * has always treated that projected value as cents itself. Converting back the
 * same way the compat trigger did keeps a saved price reading back unchanged.
 */
export function serviceCostToRateCents(serviceCost: number): number {
  return Math.round(serviceCost * 100);
}

/**
 * The active service agreement carries the price, and its rate type is what
 * "Monthly Service Client" reads back as. `serviceCost` is the flat
 * `locations.service_cost` value, not a raw rate_cents.
 */
export async function upsertServiceAgreement(
  customerId: string,
  propertyId: string,
  opts: { serviceCost: number; monthly?: boolean; visitFrequency?: VisitFrequency | null },
) {
  // Same shape as upsertRouteAssignment: an unbound failure reads as "no
  // agreement" and inserts a second active one, and two active agreements on a
  // property is two prices on the same pool.
  const { data: existing, error: lookupError } = await supabase
    .from("service_agreements")
    .select("id")
    .eq("property_id", propertyId)
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(1);
  if (lookupError) return { error: lookupError };
  const current = existing?.[0];
  const rate_type = opts.monthly ? "per_month" : "per_stop";
  const rate_cents = serviceCostToRateCents(opts.serviceCost);

  if (current) {
    const { error } = await supabase
      .from("service_agreements")
      .update({
        rate_cents,
        rate_type,
        ...(opts.visitFrequency ? { frequency: opts.visitFrequency } : {}),
      })
      .eq("id", current.id);
    return { error };
  }
  const { error } = await supabase.from("service_agreements").insert({
    customer_id: customerId,
    property_id: propertyId,
    rate_cents,
    rate_type,
    frequency: opts.visitFrequency ?? "weekly",
    status: "active",
  });
  return { error };
}

/**
 * Flips the active agreement between per-stop and per-month billing, which is
 * the only thing "Monthly Service Client" ever meant. Returns false when the
 * property has no active agreement to bill against.
 */
export async function setMonthlyBilling(propertyId: string, monthly: boolean) {
  const { data: existing, error: findError } = await supabase
    .from("service_agreements")
    .select("id")
    .eq("property_id", propertyId)
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(1);
  if (findError) return { error: findError, applied: false };
  const current = existing?.[0];
  if (!current) return { error: null, applied: false };
  const { error } = await supabase
    .from("service_agreements")
    .update({ rate_type: monthly ? "per_month" : "per_stop" })
    .eq("id", current.id);
  return { error, applied: !error };
}
