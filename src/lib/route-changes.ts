import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";

/**
 * Single source of truth for "routes added" vs "routes lost".
 * The dashboard cards and the Gained vs Lost report must never disagree,
 * so both call this function.
 *
 * Added   = a property that became a monthly service client (or got its first
 *           recurring maintenance visit with a tech) inside the window, where
 *           the client/property itself is new in that window (excludes backfill).
 * Lost    = a client archived with a reason inside the window, one row per property.
 */
export interface RouteChangeItem {
  locationId: string;
  locationName: string;
  address: string;
  customerId?: string | null;
  customerName: string;
  /** monthly service cost in integer cents */
  fee: number;
  at: string;
  reason?: string | null;
  notes?: string | null;
  leadSource?: string | null;
  serviceRequested?: string | null;
}

const LOCATION_SELECT =
  "id, name, address, city, created_at, service_cost, monthly_service_client, monthly_activated_at, monthly_deactivated_at, customers(id, name, business_name, created_at, archive_reason, archive_notes, lead_source, service_requested, status, updated_at)";

export async function fetchRouteChanges(rangeStart: string, rangeEnd: string, lostStart: string) {
  const [addedRows, lostRows, assignedRows] = await Promise.all([
    paginateAll<any>((from, to) =>
      supabase
        .from("locations")
        .select(LOCATION_SELECT)
        .eq("monthly_service_client", true)
        .gte("monthly_activated_at", rangeStart)
        .lte("monthly_activated_at", rangeEnd)
        .order("monthly_activated_at")
        .range(from, to),
    ),
    paginateAll<any>((from, to) =>
      supabase
        .from("customers")
        .select(
          "id, name, business_name, archive_reason, archive_notes, lead_source, service_requested, updated_at, locations(id, name, address, city, service_cost)",
        )
        .eq("status", "archived")
        .not("archive_reason", "is", null)
        .gte("updated_at", lostStart)
        .lte("updated_at", rangeEnd)
        .order("updated_at")
        .range(from, to),
    ),
    paginateAll<any>((from, to) =>
      supabase
        .from("visits")
        .select(`location_id, created_at, locations!inner(${LOCATION_SELECT})`)
        .not("agent_id", "is", null)
        .not("location_id", "is", null)
        .in("visit_type", ["weekly_maintenance", "biweekly_maintenance", "triweekly_maintenance"])
        .gte("created_at", rangeStart)
        .lte("created_at", rangeEnd)
        .order("created_at")
        .range(from, to),
    ),
  ]);

  const toItem = (loc: any, customer: any, at: string): RouteChangeItem => ({
    locationId: loc.id,
    locationName: loc.name || loc.address || "Property",
    address: [loc.address, loc.city].filter(Boolean).join(", "),
    customerId: customer?.id || null,
    customerName: customer?.business_name || customer?.name || "—",
    fee: Number(loc.service_cost) || 0,
    at,
    reason: customer?.archive_reason || null,
    notes: customer?.archive_notes || null,
    leadSource: customer?.lead_source || null,
    serviceRequested: customer?.service_requested || null,
  });

  const isNewBusiness = (l: any) => {
    const created = l.customers?.created_at || l.created_at;
    return !!created && created >= rangeStart;
  };

  const addedMap = new Map<string, RouteChangeItem>();
  (addedRows || [])
    .filter(isNewBusiness)
    .forEach((l) => addedMap.set(l.id, toItem(l, l.customers, l.monthly_activated_at)));

  (assignedRows || []).forEach((v) => {
    const loc = v.locations;
    if (!loc || addedMap.has(loc.id) || !isNewBusiness(loc)) return;
    addedMap.set(loc.id, toItem(loc, loc.customers, v.created_at));
  });
  const added = Array.from(addedMap.values());

  const lost: RouteChangeItem[] = [];
  (lostRows || []).forEach((c) => {
    (c.locations || []).forEach((l: any) => lost.push(toItem(l, c, c.updated_at)));
  });

  const sortByDate = (a: RouteChangeItem, b: RouteChangeItem) => (a.at < b.at ? 1 : -1);
  return { added: added.sort(sortByDate), lost: lost.sort(sortByDate) };
}