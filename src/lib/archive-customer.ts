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

  const { data: locs } = await supabase
    .from("locations")
    .select("id")
    .in("customer_id", ids);
  const locIds = (locs || []).map((l) => l.id);

  if (locIds.length > 0) {
    // Pull pools off routes first so nothing regenerates behind us.
    await supabase.from("route_assignments").update({ active: false }).in("location_id", locIds);
    await supabase
      .from("locations")
      .update({ active: false, monthly_service_client: false, assigned_agent_id: null })
      .in("id", locIds);

    const today = toDateOnlyString(new Date());
    await supabase
      .from("visits")
      .delete()
      .in("location_id", locIds)
      .gte("scheduled_date", today)
      .in("status", ["scheduled"]);
  }

  // Close out open work orders and jobs for these clients.
  await supabase
    .from("requests")
    .update({ status: "archived" as never })
    .in("customer_id", ids)
    .in("status", ["new", "assessment_complete", "overdue", "unscheduled"] as never[]);

  await supabase
    .from("jobs")
    .update({ status: "cancelled" as never })
    .in("customer_id", ids)
    .in("status", ["pending", "scheduled", "on_hold"] as never[]);

  const { error } = await supabase
    .from("customers")
    .update({
      status: "archived",
      archive_reason: reason,
      archive_notes: notes || null,
      archived_at: new Date().toISOString(),
      archived_by: archivedBy || null,
    } as never)
    .in("id", ids);
  if (error) throw error;
}
