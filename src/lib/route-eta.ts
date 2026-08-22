import { haversineDistance } from "@/lib/geo-utils";

/**
 * Route time/distance estimation.
 *
 * Placeholder model until we have enough real check-in/out + GPS data:
 *  - every pool takes SERVICE_MINUTES on site
 *  - drive time is straight-line distance x ROAD_FACTOR at AVG_SPEED_MPH
 *  - the day starts at DAY_START_MINUTES (8:00 am)
 */
export const SERVICE_MINUTES = 25;
export const AVG_SPEED_MPH = 30;
export const ROAD_FACTOR = 1.3; // straight-line -> real road distance
export const DAY_START_MINUTES = 8 * 60; // 8:00 am

const METERS_PER_MILE = 1609.34;

export interface EtaStop {
  lat: number | null;
  lng: number | null;
}

export interface StopEstimate {
  /** Minutes from midnight when the tech is expected to arrive */
  arrivalMinutes: number;
  /** Formatted arrival, e.g. "8:00 am" */
  arrival: string;
  /** Road-adjusted miles from the previous stop (null for the first stop) */
  driveMiles: number | null;
  /** Drive minutes from the previous stop (0 for the first stop) */
  driveMinutes: number;
}

export interface RouteEstimate {
  stops: StopEstimate[];
  totalMinutes: number;
  totalMiles: number;
  /** e.g. "6h 52m" */
  totalDuration: string;
}

export function formatClock(minutesFromMidnight: number): string {
  const total = Math.round(minutesFromMidnight);
  const h24 = Math.floor(total / 60) % 24;
  const m = total % 60;
  const suffix = h24 >= 12 ? "pm" : "am";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function formatDuration(minutes: number): string {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function estimateRoute(
  stops: EtaStop[],
  startMinutes: number = DAY_START_MINUTES
): RouteEstimate {
  const result: StopEstimate[] = [];
  let clock = startMinutes;
  let totalMiles = 0;
  let prev: EtaStop | null = null;

  for (const stop of stops) {
    let driveMiles: number | null = null;
    let driveMinutes = 0;

    if (prev && prev.lat != null && prev.lng != null && stop.lat != null && stop.lng != null) {
      const meters = haversineDistance(prev.lat, prev.lng, stop.lat, stop.lng);
      driveMiles = (meters / METERS_PER_MILE) * ROAD_FACTOR;
      driveMinutes = (driveMiles / AVG_SPEED_MPH) * 60;
      totalMiles += driveMiles;
    }

    clock += driveMinutes;
    result.push({
      arrivalMinutes: clock,
      arrival: formatClock(clock),
      driveMiles,
      driveMinutes,
    });
    clock += SERVICE_MINUTES;
    prev = stop;
  }

  const totalMinutes = stops.length ? clock - startMinutes : 0;
  return {
    stops: result,
    totalMinutes,
    totalMiles,
    totalDuration: formatDuration(totalMinutes),
  };
}
