import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";

/**
 * Single source of truth for "routes added" vs "routes lost".
 * The dashboard cards and the Gained vs Lost report must never disagree,
 * so both call this function.
 *
 * Added   = a property whose monthly service agreement starts inside the window
 *           (or that got its first recurring maintenance visit with a tech), where
 *           the client/property itself is new in that window (excludes backfill).
 * Lost    = a client archived with a reason inside the window, one row per property.
 *
 * The two halves are deliberately asymmetric. Added reads service_agreements;
 * lost cannot, because nothing has ever been recorded as ending -- end_date is
 * NULL and status is 'active' on all 1434 agreements across every tenant. An
 * agreement-sourced churn number would be a permanent zero, so churn stays on
 * the customer archive, which is the event the office actually records.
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
  "id, name, address, city, created_at, service_cost, monthly_service_client, customers(id, name, business_name, created_at, archive_reason, archive_notes, lead_source, service_requested, status, updated_at)";

/**
 * The rate types that make a property a monthly client. public.locations derives
 * monthly_service_client from exactly this list against the property's active
 * agreement, so filtering service_agreements on it gives the same population --
 * and, unlike the boolean, it comes with the date the arrangement started.
 */
const MONTHLY_RATE_TYPES = ["per_month", "per_month_plus_chems", "chems_included"];

/**
 * service_agreements.start_date is a DATE; the callers hand us instants. Postgres
 * takes the UTC day out of an ISO string either way, so slice it here where that
 * is visible rather than leaving it to a silent cast.
 */
const utcDay = (iso: string) => iso.slice(0, 10);

/**
 * ...and back: `new Date("2026-08-31")` is UTC midnight, which formats as the 30th
 * anywhere west of Greenwich. Both callers pass `at` straight to `new Date()`, so
 * hand them a local-midnight timestamp instead of a bare date.
 */
const asLocalTimestamp = (day: string) => `${day}T00:00:00`;

export async function fetchRouteChanges(rangeStart: string, rangeEnd: string, lostStart: string) {
  const [addedRows, lostRows, assignedRows] = await Promise.all([
    // "Became a monthly client in this window" used to be a stored timestamp on
    // locations. The normalized rebuild made monthly status a derived value, so
    // the question is now answered where the answer actually lives: the start of
    // a monthly service agreement.
    paginateAll<any>((from, to) =>
      supabase
        .from("service_agreements")
        .select(`id, start_date, locations(${LOCATION_SELECT})`)
        .in("rate_type", MONTHLY_RATE_TYPES as any)
        .gte("start_date", utcDay(rangeStart))
        .lte("start_date", utcDay(rangeEnd))
        .order("id")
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
        .order("id")
        .range(from, to),
    ),
    paginateAll<any>((from, to) =>
      supabase
        .from("visits")
        .select(`property_id, created_at, locations!inner(${LOCATION_SELECT})`)
        .not("agent_id", "is", null)
        .not("property_id", "is", null)
        .in("visit_type", ["recurring"])
        .gte("created_at", rangeStart)
        .lte("created_at", rangeEnd)
        // Not created_at: the import stamped 6556 visits with 34 distinct values, so
        // the biggest tie group is 327 rows and every page boundary lands inside one.
        // Ties resolve per-request under offset paging, which duplicates and drops rows.
        .order("id")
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
  (addedRows || []).forEach((sa) => {
    const loc = sa.locations;
    if (!loc || !isNewBusiness(loc)) return;
    const at = asLocalTimestamp(sa.start_date);
    // Paging is ordered by agreement id, not by date, so a property carrying more
    // than one monthly agreement in the window must not depend on arrival order:
    // it became a monthly client on the earliest of them.
    const seen = addedMap.get(loc.id);
    if (seen && seen.at <= at) return;
    addedMap.set(loc.id, toItem(loc, loc.customers, at));
  });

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