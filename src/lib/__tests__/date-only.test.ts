import { describe, it, expect } from "vitest";
import { parseDateOnly, formatDateOnly, toDateOnlyString } from "@/lib/date-only";

describe("date-only", () => {
  it("keeps the calendar day stable regardless of timezone", () => {
    const d = parseDateOnly("2026-08-03");
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(7);
    expect(d.getDate()).toBe(3);
    expect(d.getHours()).toBe(12);
  });

  it("formats without shifting a day", () => {
    expect(formatDateOnly("2026-01-01")).toBe("Jan 1, 2026");
    expect(formatDateOnly("2026-01-01", "yyyy-MM-dd")).toBe("2026-01-01");
  });

  it("falls back for empty or invalid values", () => {
    expect(formatDateOnly(null)).toBe("—");
    expect(formatDateOnly("not-a-date", "MMM d, yyyy", "n/a")).toBe("n/a");
  });

  it("round-trips through toDateOnlyString", () => {
    expect(toDateOnlyString(parseDateOnly("2026-12-31"))).toBe("2026-12-31");
  });

  it("passes Date objects through untouched", () => {
    const now = new Date(2026, 4, 9, 8, 30);
    expect(parseDateOnly(now)).toBe(now);
  });
});
