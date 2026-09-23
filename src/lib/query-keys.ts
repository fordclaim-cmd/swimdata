import { QueryClient } from "@tanstack/react-query";

// Centralized query keys for the work-order / route / map surface.
// Using one source of truth prevents the "forgot to invalidate a key"
// stale-cache bug that caused completed work orders to stay blue on the map.
export const workOrderKeys = {
  lists: () => ["requests"] as const,
  detail: (id: string | null | undefined) => ["request", id] as const,
  // Under the detail key on purpose: invalidating or removing a work order's
  // detail (as both conversion forms and delete do) refreshes what it became.
  conversions: (id: string | null | undefined) => ["request", id, "conversions"] as const,
  myRouteVisits: () => ["my-routes-today-visits"] as const,
  myRouteExtras: () => ["my-routes-today-extras"] as const,
  myRouteLocations: () => ["my-routes-locations"] as const,
  mapStops: () => ["route-map-today-stops"] as const,
  mapTechs: () => ["route-map-techs"] as const,
  visits: () => ["visits"] as const,
  jobs: () => ["jobs"] as const,
};

/**
 * Invalidate every cache that can show a work order or route stop.
 * Call this from any mutation that creates, updates, or deletes a request/job/visit.
 *
 * @param id - optional specific request id to invalidate the detail page for
 */
export function invalidateWorkOrderRelated(queryClient: QueryClient, id?: string | null) {
  if (id) {
    queryClient.invalidateQueries({ queryKey: workOrderKeys.detail(id) });
  }
  queryClient.invalidateQueries({ queryKey: workOrderKeys.lists() });
  queryClient.invalidateQueries({ queryKey: workOrderKeys.myRouteVisits() });
  queryClient.invalidateQueries({ queryKey: workOrderKeys.myRouteExtras() });
  queryClient.invalidateQueries({ queryKey: workOrderKeys.myRouteLocations() });
  queryClient.invalidateQueries({ queryKey: workOrderKeys.mapStops() });
  queryClient.invalidateQueries({ queryKey: workOrderKeys.visits() });
  queryClient.invalidateQueries({ queryKey: workOrderKeys.jobs() });
}

export function invalidateRouteMapStops(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: workOrderKeys.mapStops() });
}
