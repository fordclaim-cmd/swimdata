import { parseDateOnly } from "@/lib/date-only";

export type RouteTab = "dashboard" | "builder" | "assignments";

const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Parse a YYYY-MM-DD query param into a local Date, or null if absent/invalid. */
export function parseRouteDateParam(raw: string | null): Date | null {
  if (!raw || !VALID_DATE.test(raw)) return null;
  const d = parseDateOnly(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Parse a weekday query param ("0".."6") into a string, or null if absent/invalid. */
export function parseRouteDayParam(raw: string | null): string | null {
  if (raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 6 ? String(n) : null;
}

/** Parse a RouteBuilder week param ("this" | "next"). */
export function parseRouteWeekParam(raw: string | null): "this" | "next" | null {
  return raw === "this" || raw === "next" ? raw : null;
}

/**
 * Build the target URL when switching tabs inside `/routes/*`, preserving the
 * user's tech, weekday/date, and week context cleanly across Dashboard,
 * Builder, and Assignments.
 */
export function buildRoutesTabUrl(target: RouteTab, currentParams: URLSearchParams): string {
  const next = new URLSearchParams();
  const tech = currentParams.get("tech");
  const dateRaw = currentParams.get("date");
  const parsedDate = parseRouteDateParam(dateRaw);
  const day =
    parseRouteDayParam(currentParams.get("day")) ??
    (parsedDate ? String(parsedDate.getDay()) : null);
  const week = parseRouteWeekParam(currentParams.get("week"));

  if (target === "dashboard") {
    if (dateRaw && parsedDate) next.set("date", dateRaw);
    if (tech && tech !== "all" && tech !== "unassigned") next.set("tech", tech);
  } else if (target === "builder") {
    if (tech && tech !== "all") next.set("tech", tech);
    if (day !== null) next.set("day", day);
    if (week) next.set("week", week);
  } else if (target === "assignments") {
    if (tech) next.set("tech", tech);
    if (day !== null) next.set("day", day);
  }

  const qs = next.toString();
  return `/routes/${target}${qs ? `?${qs}` : ""}`;
}
