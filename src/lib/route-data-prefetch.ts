import { queryClient } from "./query-client";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "./paginate";

/**
 * Warms the React Query cache for a list page's primary queries so when the
 * user actually clicks the nav link, the page renders with data already
 * present instead of flashing a loading skeleton.
 *
 * A PREFETCHER MUST NEVER WRITE A KEY WITH A NARROWER READ THAN THE CONSUMER
 * WOULD DO ITSELF. Not fewer rows, not fewer columns. The sidebar fires these
 * on hover, so the prefetch is usually still in flight when the page mounts —
 * React Query then hands the page THIS request's result and never issues the
 * page's own. A page that pages past PostgREST's 1000-row cap correctly still
 * shows 1000 rows, and only on a hard reload does it show all of them. That is
 * a truncation bug that hides from every way you would normally reproduce it.
 *
 * The consumer's queryFn is the specification. If reproducing it is too
 * expensive or too intricate to keep honest (see /leads below), warm nothing:
 * an absent cache entry is correct and merely slower, a truncated one is wrong.
 *
 * Errors are thrown, never swallowed into `data ?? []`. A failed prefetch that
 * returns an empty array is cached as a SUCCESS, so the page shows an empty
 * list with no error and no retry — the observed "0 locations" on this hop.
 */
type Prefetcher = () => Promise<unknown>;

/** Unwrap a PostgREST result, failing loudly. See the note above. */
function rows<T>({ data, error }: { data: T[] | null; error: unknown }): T[] {
  if (error) throw error;
  return data ?? [];
}

const dataPrefetchers: Record<string, Prefetcher[]> = {
  // Customers.tsx reads two keys under this prefix, not one: the client rows
  // and their properties are fetched separately and stitched in a useMemo.
  // Warm BOTH or the page still waits on a request; warm the prefix itself and
  // nothing reads it at all.
  "/customers": [
    () =>
      queryClient.prefetchQuery({
        queryKey: ["customers-with-locations", "records"],
        // Mirrors fetchCustomerRecords in src/pages/Customers.tsx, including
        // its .order("name").order("id") — 292 customers share a name with
        // another, so name alone cannot decide where a page ends.
        queryFn: () =>
          paginateAll<any>((from, to) =>
            supabase
              .from("customers")
              .select(
                "id, name, business_name, customer_type, email, phone, status, notes, last_activity_at, created_at"
              )
              .order("name")
              .order("id")
              .range(from, to)
          ),
      }),
    () =>
      queryClient.prefetchQuery({
        queryKey: ["customers-with-locations", "properties"],
        // Mirrors fetchPropertiesByCustomer, Map and all: the page consumes
        // this key as a Map keyed by customer_id, so warming it with the raw
        // rows would be worse than not warming it.
        queryFn: async () => {
          const rows = await paginateAll<any>((from, to) =>
            supabase
              .from("locations")
              .select("id, name, address, city, state, zip, active, assigned_agent_id, customer_id")
              .order("id")
              .range(from, to)
          );
          const byCustomer = new Map<string, any[]>();
          for (const { customer_id, ...loc } of rows) {
            if (!customer_id) continue;
            const list = byCustomer.get(customer_id);
            if (list) list.push(loc);
            else byCustomer.set(customer_id, [loc]);
          }
          return byCustomer;
        },
      }),
  ],
  "/requests": [
    () =>
      queryClient.prefetchQuery({
        queryKey: ["requests"],
        // Mirrors src/pages/Requests.tsx — every work order, paged the same
        // way, and the customers embed there also carries the address, which
        // the list renders. The page used to stop at 500; a prefetch still
        // stopping there would hand the page that short list again.
        queryFn: async () =>
          await paginateAll<Record<string, unknown>>((from, to) =>
            supabase
              .from("work_orders")
              .select(
                "*, customers(name, email, phone, address, city, state, zip), locations(name, address, city, state, zip)"
              )
              .order("created_at", { ascending: false })
              .order("id", { ascending: false })
              .range(from, to)
          ),
      }),
  ],
  "/tasks": [
    () =>
      queryClient.prefetchQuery({
        queryKey: ["tasks"],
        // Mirrors src/pages/Tasks.tsx, whose TASK_FETCH_LIMIT is 500 and whose
        // select is "*" — the page tells the user when it hits that limit, so
        // the cap is a product decision, not an accident to be paged past.
        queryFn: async () =>
          rows(
            await supabase
              .from("tasks")
              .select("*")
              .order("created_at", { ascending: false })
              .limit(500)
          ),
      }),
  ],
  // /leads is deliberately NOT warmed. Leads.tsx pages the pipeline and then
  // joins two RPCs (last contact, comm stats) onto every row; a prefetch that
  // skipped that enrichment would put leads on the board with a blank last-
  // contact column. Reproducing it here would be a second copy of that page's
  // logic to keep in sync, so the page fetches its own.
  "/jobs": [
    // Most-visited variant: showTrash=false
    () =>
      queryClient.prefetchQuery({
        queryKey: ["jobs", false],
        // Mirrors fetchJobs(false) in src/pages/Jobs.tsx. Ranged rather than
        // limited: 298 live jobs fits in one page today, but "fits today" is
        // how the 1000-row cap gets discovered in production.
        //
        // The id tie-break is DESCENDING to match Jobs.tsx exactly. It read
        // `.order("id")` — ascending — and both orderings are total, so no row
        // was ever lost; but jobs sharing a created_at came back in opposite
        // order depending on whether this prefetch or the page's own mount
        // refetch happened to serve the render, and the list visibly reordered
        // itself on a hard reload. A prefetch must be indistinguishable from
        // the query it stands in for, tie-break direction included.
        queryFn: () =>
          paginateAll<any>(
            (from, to) =>
              supabase
                .from("jobs")
                .select("*, customers(name), locations(name, address)")
                .is("deleted_at", null)
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
                .range(from, to),
            1000,
            50000,
            // Sequential: with one page of results the speculative second
            // request in a concurrent wave is pure waste on a phone.
            1,
          ),
      }),
  ],
  "/routes": [
    // RouteBuilder's location list. The techs list is NOT warmed: its key
    // carries the resolved role (["route-builder","techs",role,scope]) and this
    // module runs outside React with no role to resolve, so anything written
    // here lands on a key nothing reads.
    () =>
      queryClient.prefetchQuery({
        queryKey: ["route-builder", "locations"],
        // Mirrors src/pages/RouteBuilder.tsx exactly, columns included:
        // monthly_service_client feeds the "Unassigned — Monthly Active"
        // filter, and a cache warmed without it counts zero of them.
        // .order("name") alone is not a paging key — pool names repeat.
        queryFn: () =>
          paginateAll<any>((from, to) =>
            supabase
              .from("locations")
              .select(
                "id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, monthly_service_client, created_at, customers(name)"
              )
              .eq("active", true)
              .order("name")
              .order("id")
              .range(from, to)
          ),
      }),
  ],
};

const prefetched = new Set<string>();

/**
 * Warm cached data for a route. Safe to call on every hover — deduplicates,
 * and React Query itself skips re-fetch when data is still fresh.
 */
export function prefetchRouteData(path: string) {
  const key = dataPrefetchers[path]
    ? path
    : Object.keys(dataPrefetchers).find((k) => path.startsWith(k));
  if (!key) return;
  // Dedupe per session so rapid hovers don't pile up requests.
  // (React Query still re-runs when stale; the dedupe is just for unfired hovers.)
  if (prefetched.has(key)) return;
  prefetched.add(key);
  Promise.all(dataPrefetchers[key].map((fn) => fn().catch(() => {}))).finally(() => {
    // Allow another prefetch after staleTime expires so a returning hover refreshes.
    setTimeout(() => prefetched.delete(key), 1000 * 60 * 2);
  });
}

/**
 * Warm every registered route's data in parallel. Intended to be called once
 * after the Dashboard has rendered so subsequent tab clicks are instant.
 * Honors the same per-key dedupe as hover prefetch.
 */
export function warmAllRouteData() {
  for (const key of Object.keys(dataPrefetchers)) {
    prefetchRouteData(key);
  }
}
