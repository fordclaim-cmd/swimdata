import type { DecodedDate, SerialPattern } from "../types";

/**
 * Serial-to-date resolution. All patterns come from the database table
 * `equipment_serial_patterns` — never hardcode brand logic here.
 */

export const MONTH_ALPHA = "ABCDEFGHIJKL";

const NO_MATCH: DecodedDate = {
  date: null,
  year: null,
  month: null,
  patternId: null,
  confidence: "low",
};

function monthFromGroups(g: Record<string, string | undefined>): number | null {
  if (g.month) {
    const m = Number(g.month);
    return m >= 1 && m <= 12 ? m : null;
  }
  if (g.monthAlpha) {
    const idx = MONTH_ALPHA.indexOf(g.monthAlpha.toUpperCase());
    return idx >= 0 ? idx + 1 : null;
  }
  if (g.week) {
    const w = Number(g.week);
    if (w < 1 || w > 53) return null;
    return Math.min(12, Math.ceil((w * 7) / 30.44));
  }
  return null;
}

function yearFromGroups(
  g: Record<string, string | undefined>,
  offset: number | null,
  currentYear: number,
): number | null {
  if (g.year) {
    const y = Number(g.year);
    return y >= 1970 && y <= currentYear + 1 ? y : null;
  }
  if (g.year2) {
    const two = Number(g.year2);
    if (Number.isNaN(two)) return null;
    const base = offset ?? 2000;
    const y = base + two;
    return y > currentYear + 1 ? y - 100 : y;
  }
  return null;
}

/** Patterns are tried in ascending `priority`; the first full match wins. */
export function decodeSerial(
  serial: string | null,
  patterns: SerialPattern[],
  opts: { brand?: string | null; currentYear: number },
): DecodedDate {
  const s = (serial ?? "").trim().toUpperCase();
  if (!s) return NO_MATCH;

  const brand = (opts.brand ?? "").trim().toLowerCase();
  const candidates = [...patterns]
    .filter((p) => !brand || !p.brand || p.brand.toLowerCase() === brand)
    .sort((a, b) => a.priority - b.priority);

  for (const p of candidates) {
    let re: RegExp;
    try {
      re = new RegExp(p.pattern, "i");
    } catch {
      continue;
    }
    const m = re.exec(s);
    if (!m) continue;
    const g = (m.groups ?? {}) as Record<string, string | undefined>;
    const year = yearFromGroups(g, p.yearOffset, opts.currentYear);
    if (year == null) continue;
    const month = monthFromGroups(g);
    const mm = String(month ?? 1).padStart(2, "0");
    return {
      date: `${year}-${mm}-01`,
      year,
      month,
      patternId: p.id,
      confidence: month == null ? "medium" : brand ? "high" : "medium",
    };
  }
  return NO_MATCH;
}