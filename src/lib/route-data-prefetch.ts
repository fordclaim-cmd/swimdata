import { queryClient } from "./query-client";
import { supabase } from "@/integrations/supabase/client";

/**
 * Warms the React Query cache for a list page's primary queries so when the
 * user actually clicks the nav link, the page renders with data already
 * present instead of flashing a loading skeleton.
 *
 * Only queries whose queryKey is stable (no user/role/filter dependency) are
 * prefetched here — page-specific keys with user context still rely on the
 * 5-min staleTime defined in src/lib/query-client.ts for instant re-nav.
 *
 * All fetchers mirror the page's own queryFn 1:1 so the prefetched data is
 * reused verbatim by useQuery. Keep them in sync if you change a page.
 */
type Prefetcher = () => Promise<unknown>;

const dataPrefetchers: Record<string, Prefetcher[]> = {
  "/customers": [
    () =>
      queryClient.prefetchQuery({
        queryKey: ["customers-with-locations"],
        queryFn: async () => {
          const { data } = await supabase
            .from("customers")
            .select("*, locations(*)")
            .order("created_at", { ascending: false })
            .limit(1000);
          return data || [];
        },
      }),
  ],
  "/requests": [
    () =>
      queryClient.prefetchQuery({
        queryKey: ["requests"],
        queryFn: async () => {
          const { data } = await supabase
            .from("requests")
            .select(
              "*, customers(name, email, phone), locations(name, address, city, state, zip)"
            )
            .order("created_at", { ascending: false })
            .limit(500);
          return data || [];
        },
      }),
  ],
  "/tasks": [
    () =>
      queryClient.prefetchQuery({
        queryKey: ["tasks"],
        queryFn: async () => {
          const { data } = await supabase
            .from("tasks")
            .select("id, subject, instructions, due_date, reminder_date, status, priority, customer_id, location_id, assigned_to, created_by, completed_at, created_at, updated_at")
            .order("created_at", { ascending: false })
            .limit(500);
          return data || [];
        },
      }),
  ],
  "/leads": [
    () =>
      queryClient.prefetchQuery({
        queryKey: ["leads-pipeline"],
        queryFn: async () => {
          const { data } = await supabase
            .from("customers")
            .select(
              "id, name, phone, notes, lead_source, lead_pipeline_status, address, created_at"
            )
            .eq("status", "lead")
            .order("created_at", { ascending: false })
            .limit(500);
          return data || [];
        },
      }),
  ],
  "/jobs": [
    // Most-visited variant: showTrash=false
    () =>
      queryClient.prefetchQuery({
        queryKey: ["jobs", false],
        queryFn: async () => {
          const { data } = await supabase
            .from("jobs")
            .select("*, customers(name), locations(name, address, city, state, zip)")
            .is("deleted_at", null)
            .order("created_at", { ascending: false })
            .limit(500);
          return data || [];
        },
      }),
  ],
  "/training": [
    async () => {
      const { data: { user } } = await supabase.auth.getUser();
      const userId = user?.id ?? null;
      const { fetchTrainingOverview } = await import("@/pages/training/Training");
      return queryClient.prefetchQuery({
        queryKey: ["training-overview", userId],
        queryFn: () => fetchTrainingOverview(userId),
      });
    },
  ],
  "/routes": [
    // RouteBuilder's two stable queries — Dashboard/Assignments share the
    // same underlying locations + profiles tables, so warming these primes
    // Supabase's connection + row cache for all three tabs.
    async () => {
      const { data: { user } } = await supabase.auth.getUser();
      const techKey = user?.id ?? "all";
      await Promise.all([
        queryClient.prefetchQuery({
          queryKey: ["route-builder", "techs", techKey],
          queryFn: async () => {
            const { data } = await supabase
              .from("profiles")
              .select("user_id, full_name")
              .order("full_name");
            return data ?? [];
          },
        }),
        queryClient.prefetchQuery({
          queryKey: ["route-builder", "locations"],
          queryFn: async () => {
            const { data } = await supabase
              .from("locations")
              .select("id, name, address, city, state, zip, lat, lng, day_of_week, visit_frequency, assigned_agent_id, customers(name)")
              .eq("active", true)
              .order("name");
            return data ?? [];
          },
        }),
      ]);
    },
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