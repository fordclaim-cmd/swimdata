/**
 * Maps sidebar paths to their lazy-loaded chunk imports.
 * Calling prefetchRoute triggers Vite to fetch + cache the JS chunk and warm
 * any canonical React Query cache entries for that screen.
 */
import { prefetchRouteData } from "./route-data-prefetch";

export const routeChunkMap: Record<string, () => Promise<unknown>> = {
  // Trailing-slash prefixes match dynamic detail routes (e.g. /visit/123)
  "/visit/": () => import("@/pages/VisitDetail"),
  "/jobs/": () => import("@/pages/JobDetail"),
  "/location/": () => import("@/pages/LocationDetail"),
  "/customer/": () => import("@/pages/CustomerDetail"),
  "/route/": () => import("@/pages/TechRouteDetail"),

  // Exact routes
  "/home": () => import("@/pages/HomeDashboard"),
  "/my-routes": () => import("@/pages/MyRoutes"),
  "/map": () => import("@/pages/RouteMap"),
  "/customers": () => import("@/pages/Customers"),
  "/pools": () => import("@/pages/Pools"),
  "/schedule": () => import("@/pages/Schedule"),
  "/invoices": () => import("@/pages/Invoices"),
  "/payments": () => import("@/pages/Payments"),
  "/quotes": () => import("@/pages/Quotes"),
  "/jobs": () => import("@/pages/Jobs"),
  "/tasks": () => import("@/pages/Tasks"),
  "/settings": () => import("@/pages/Settings"),
  "/photos": () => import("@/pages/Photos"),
  "/expenses": () => import("@/pages/Expenses"),
  "/requests": () => import("@/pages/Requests"),
  "/notifications": () => import("@/pages/Notifications"),
  "/leads": () => import("@/pages/Leads"),

  // Routes hub tabs
  "/routes": () => import("@/pages/RouteDashboard"),
  "/routes/dashboard": () => import("@/pages/RouteDashboard"),
  "/routes/builder": () => import("@/pages/RouteBuilder"),
  "/routes/assignments": () => import("@/pages/RouteAssignments"),

  // Reports (exact match per sub-report so sub-pages never load the main Reports bundle)
  "/reports": () => import("@/pages/Reports"),
  "/reports/comms": () => import("@/pages/CommsReports"),
  "/reports/customer-reports": () => import("@/pages/CustomerReports"),
  "/reports/call-intelligence": () => import("@/pages/CallIntelligenceReports"),
};

/** Exact match first (stripping query string), then longest trailing-slash prefix match. */
export function resolveRouteChunkKey(rawPath: string): string | undefined {
  const path = rawPath.split("?")[0];
  if (routeChunkMap[path]) return path;
  let best: string | undefined;
  for (const key of Object.keys(routeChunkMap)) {
    if (key.endsWith("/") && path.startsWith(key)) {
      if (!best || key.length > best.length) best = key;
    }
  }
  return best;
}

const prefetched = new Set<string>();

/**
 * Prefetch the JS chunk (and canonical data) for a given route path.
 * Safe to call multiple times — deduplicates automatically.
 */
export function prefetchRoute(path: string) {
  // Warm the data cache alongside the JS chunk so the page renders with
  // data already present instead of flashing a loading skeleton.
  prefetchRouteData(path);

  const key = resolveRouteChunkKey(path);
  if (!key || prefetched.has(key)) return;
  prefetched.add(key);
  routeChunkMap[key]().catch(() => {
    // Chunk load failed (offline?) — allow retry next time
    prefetched.delete(key);
  });
}
