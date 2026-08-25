import { supabase } from "@/integrations/supabase/client";
import { toDateOnlyString } from "@/lib/date-only";

export const ARCHIVE_REASONS = [
  "Moved / sold property",
  "Price too high",
  "Service quality complaint",
  "Switched to another company",
  "Seasonal / temporary pause",
  "Doing it themselves",
  "Non-payment",
  "Duplicate record",
  "Other",
] as const;

/**
 * Archives one or more clients and always cascades to their properties:
 * an archived client can never keep active pools on live routes, so the
 * cascade is mandatory (the UI asks for confirmation before calling this).
 */
export async function archiveCustomers(
  ids: string[],
  reason: string,
  notes: string,
  archivedBy?: string | null,
): Promise<void> {
  if (ids.length === 0) return;

  const { data: props } = await supabase
    .from("properties")
    .select("id")
    .in("customer_id", ids);
  const propertyIds = (props || []).map((p) => p.id);

  if (propertyIds.length > 0) {
    // Pull pools off routes first so nothing regenerates behind us. Deactivating
    // the route assignment is what clears the assigned agent now that the agent
    // lives on route_assignments rather than on the property row.
    await supabase.from("route_assignments").update({ active: false }).in("property_id", propertyIds);
    // Cancelling the agreement is what stops monthly billing now that the
    // monthly flag is derived from service_agreements.rate_type.
    await supabase
      .from("service_agreements")
      .update({ status: "cancelled" })
      .in("property_id", propertyIds)
      .eq("status", "active");
    await supabase.from("properties").update({ active: false }).in("id", propertyIds);

    const today = toDateOnlyString(new Date());
    await supabase
      .from("visits")
      .delete()
      .in("property_id", propertyIds)
      .gte("scheduled_date", today)
      .in("status", ["scheduled"]);
  }

  // Close out open work orders and jobs for these clients.
  //
  // Almost every status here was invented. work_order_status has no "archived",
  // "assessment_complete", "overdue" or "unscheduled"; job_status has no
  // "pending" or "on_hold". So the work-order update raised 22P02 and changed
  // nothing, and the job update matched only "scheduled" — archiving a customer
  // left their open work behind.
  //
  // The `as never` casts are what let this compile: they silenced precisely the
  // type error that would have caught it. Removed along with the bad values.
  await supabase
    .from("work_orders")
    .update({ status: "closed" })
    .in("customer_id", ids)
    .in("status", ["new", "triaged", "scheduled"]);

  await supabase
    .from("jobs")
    .update({ status: "cancelled" })
    .in("customer_id", ids)
    .in("status", ["unscheduled", "scheduled", "in_progress"]);

  const { error } = await supabase
    .from("customers")
    .update({
      status: "archived",
      archive_reason: reason,
      archive_notes: notes || null,
      archived_at: new Date().toISOString(),
      archived_by: archivedBy || null,
    })
    .in("id", ids);
  if (error) throw error;
}
