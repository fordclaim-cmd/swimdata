import type { ComponentKind } from "../types";

/**
 * Expected service life in years for South Florida (year-round run time,
 * salt air, high UV). Deliberately shorter than national averages.
 */
export const LIFE_EXPECTANCY_YEARS: Record<ComponentKind, number> = {
  pump: 8,
  filter: 10,
  heater: 8,
  salt_cell: 4,
  automation: 10,
  cleaner: 5,
  plumbing: 25,
  pool: 50,
};

/** Salt cells are rated in chlorine-hours; coastal duty shortens them. */
export const SALT_CELL_COASTAL_DERATE = 0.85;

/** Filter media replacement interval in years (media, not the tank). */
export const MEDIA_LIFE_YEARS = {
  cartridge: 3,
  sand: 6,
  de: 3,
} as const;

/** Remaining-life thresholds, in years, used to color the forecast. */
export const EOL_CRITICAL_YEARS = 0;
export const EOL_WARNING_YEARS = 1.5;

export const DAYS_PER_YEAR = 365.2425;
export const MS_PER_DAY = 86_400_000;