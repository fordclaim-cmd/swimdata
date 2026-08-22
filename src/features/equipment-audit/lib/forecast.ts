import {
  DAYS_PER_YEAR,
  EOL_CRITICAL_YEARS,
  EOL_WARNING_YEARS,
  LIFE_EXPECTANCY_YEARS,
  MS_PER_DAY,
  SALT_CELL_COASTAL_DERATE,
} from "../constants/lifeExpectancy";
import type { ComponentKind, ForecastItem } from "../types";

export function expectedLifeYears(component: ComponentKind, coastal = false): number {
  const base = LIFE_EXPECTANCY_YEARS[component];
  if (component === "salt_cell" && coastal) return round1(base * SALT_CELL_COASTAL_DERATE);
  return base;
}

/** Calendar-accurate: whole years shift the year, fractions shift by days. */
export function addYears(isoDate: string, years: number): string {
  const base = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  const whole = Math.trunc(years);
  const day = base.getUTCDate();
  const shifted = new Date(base.getTime());
  shifted.setUTCDate(1);
  shifted.setUTCFullYear(base.getUTCFullYear() + whole);
  const lastDay = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0),
  ).getUTCDate();
  shifted.setUTCDate(Math.min(day, lastDay));
  const rest = years - whole;
  const ms = shifted.getTime() + rest * DAYS_PER_YEAR * MS_PER_DAY;
  return new Date(ms).toISOString().slice(0, 10);
}

export function yearsBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return round1((b - a) / MS_PER_DAY / DAYS_PER_YEAR);
}

export function forecastComponent(args: {
  component: ComponentKind;
  label: string;
  installedOn: string | null;
  todayIso: string;
  coastal?: boolean;
}): ForecastItem {
  const life = expectedLifeYears(args.component, args.coastal ?? false);
  if (!args.installedOn) {
    return {
      component: args.component,
      label: args.label,
      installedOn: null,
      expectedLifeYears: life,
      eolDate: null,
      remainingYears: null,
      lifeUsed: null,
    };
  }
  const eolDate = addYears(args.installedOn, life);
  const remainingYears = yearsBetween(args.todayIso, eolDate);
  const age = yearsBetween(args.installedOn, args.todayIso);
  return {
    component: args.component,
    label: args.label,
    installedOn: args.installedOn.slice(0, 10),
    expectedLifeYears: life,
    eolDate,
    remainingYears,
    lifeUsed: clamp01(round2(age / life)),
  };
}

export type ForecastStatus = "overdue" | "due_soon" | "ok" | "unknown";

export function forecastStatus(item: ForecastItem): ForecastStatus {
  if (item.remainingYears == null) return "unknown";
  if (item.remainingYears <= EOL_CRITICAL_YEARS) return "overdue";
  if (item.remainingYears <= EOL_WARNING_YEARS) return "due_soon";
  return "ok";
}

export function sortForecast(items: ForecastItem[]): ForecastItem[] {
  return [...items].sort((a, b) => {
    if (a.remainingYears == null) return 1;
    if (b.remainingYears == null) return -1;
    return a.remainingYears - b.remainingYears;
  });
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}
function round2(n: number) {
  return Math.round(n * 100) / 100;
}
function clamp01(n: number) {
  return Math.min(1, Math.max(0, n));
}