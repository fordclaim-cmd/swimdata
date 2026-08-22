import type { FilterMedia } from "../types";

/** Design filtration rate ceilings, gpm per square foot of media. */
export const MAX_FILTER_RATE_GPM_PER_SQFT: Record<FilterMedia, number> = {
  cartridge: 0.375,
  sand: 15,
  de: 2,
};

/** Florida health-code style ceiling for commercial use, gpm per sq ft. */
export const COMMERCIAL_FILTER_RATE_GPM_PER_SQFT: Record<FilterMedia, number> = {
  cartridge: 0.375,
  sand: 12,
  de: 1.5,
};

/** Below this fraction of the ceiling the filter is oversized-but-safe. */
export const FILTER_RATE_WARN_FRACTION = 0.9;

/** Default residential turnover target, hours. */
export const DEFAULT_TURNOVER_HOURS = 8;

/** Commercial turnover target, hours. */
export const COMMERCIAL_TURNOVER_HOURS = 6;

export const MINUTES_PER_HOUR = 60;