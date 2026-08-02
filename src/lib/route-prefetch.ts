/**
 * Maps sidebar paths to their lazy-loaded chunk imports.
 * Calling the function triggers Vite to fetch + cache the JS chunk.
 */
import { prefetchRouteData } from "./route-data-prefetch";

const routeChunkMap: Record<string, () => Promise<unknown>> = {
  "/visit/": () => import("@/pages/VisitDetail"),
  "/jobs/": () => import("@/pages/JobDetail"),
  "/location/": () => import("@/pages/LocationDetail"),
  "/my-routes": () => import("@/pages/MyRoutes"),
  "/route/": () => import("@/pages/TechRouteDetail"),
  "/customers": () => import("@/pages/Customers"),
  "/pools": () => import("@/pages/Pools"),
  "/schedule": () => import("@/pages/Schedule"),
  "/invoices": () => import("@/pages/Invoices"),
  "/payments": () => import("@/pages/Payments"),
  "/quotes": () => import("@/pages/Quotes"),
  "/jobs": () => import("@/pages/Jobs"),
  "/tasks": () => import("@/pages/Tasks"),
  "/settings": () => import("@/pages/Settings"),
  "/reports": () => import("@/pages/Reports"),
  "/photos": () => import("@/pages/Photos"),
  "/expenses": () => import("@/pages/Expenses"),
  "/requests": () => import("@/pages/Requests"),
  "/notifications": () => import("@/pages/Notifications"),
  "/route": () => import("@/pages/RouteDashboard"),
  "/route/builder": () => import("@/pages/RouteBuilder"),
  "/route/assignments": () => import("@/pages/RouteAssignments"),
  "/leads": () => import("@/pages/Leads"),
  "/training": () => import("@/pages/training/Training"),
};

const prefetched = new Set<string>();

/**
 * Prefetch the JS chunk for a given route path.
 * Safe to call multiple times — deduplicates automatically.
 */
export function prefetchRoute(path: string) {
  // Warm the data cache alongside the JS chunk so the page renders with
  // data already present instead of flashing a loading skeleton.
  prefetchRouteData(path);

  // Try exact match first, then prefix match
  const key = routeChunkMap[path] ? path : Object.keys(routeChunkMap).find((k) => path.startsWith(k));
  if (!key || prefetched.has(key)) return;
  prefetched.add(key);
  routeChunkMap[key]().catch(() => {
    // Chunk load failed (offline?) — allow retry next time
    prefetched.delete(key);
  });
}
