/**
 * Reports' "Work Order → Quote … Avg Nd in stage" used updated_at minus
 * created_at, and touch_updated_at moves updated_at on every later write, so
 * editing a converted order stretched its conversion time (XC-29). The
 * conversion is the moment its first quote or job was recorded.
 *
 * Timestamps sit a whole number of days plus two hours apart, so the local
 * time zone cannot move differenceInDays across a day boundary.
 */
import { describe, it, expect } from "vitest";
import {
  averageDaysToConversion,
  workOrderConvertedAt,
  type WorkOrderConversionRow,
} from "@/lib/work-order-conversion";

const converted = (overrides: Partial<WorkOrderConversionRow> & { updated_at?: string }): WorkOrderConversionRow => ({
  status: "converted",
  created_at: "2026-08-01T10:00:00Z",
  quotes: [],
  jobs: [],
  ...overrides,
});

describe("workOrderConvertedAt", () => {
  it("is the earliest quote or job created from the order", () => {
    const row = converted({
      updated_at: "2026-09-10T10:00:00Z",
      quotes: [{ created_at: "2026-08-04T12:00:00Z" }],
      jobs: [{ created_at: "2026-08-03T12:00:00Z" }],
    });
    expect(workOrderConvertedAt(row)).toBe("2026-08-03T12:00:00Z");
  });

  it("takes the minimum over several quotes, by time rather than by string, and skips missing dates", () => {
    const row = converted({
      quotes: [
        { created_at: "2026-08-09T12:00:00Z" },
        { created_at: null },
        // Sorts first as a string, but is 03:00 UTC on the 6th: later in time.
        { created_at: "2026-08-05T23:00:00-04:00" },
        { created_at: "2026-08-06T01:00:00Z" },
      ],
      jobs: null,
    });
    expect(workOrderConvertedAt(row)).toBe("2026-08-06T01:00:00Z");
  });

  it("is null when nothing links to the order", () => {
    expect(workOrderConvertedAt(converted({ quotes: [], jobs: [] }))).toBeNull();
    expect(workOrderConvertedAt(converted({ quotes: null, jobs: undefined }))).toBeNull();
    expect(workOrderConvertedAt(converted({ quotes: [{ created_at: null }], jobs: [] }))).toBeNull();
  });
});

describe("averageDaysToConversion", () => {
  it("times a conversion to its first link, ignoring later edits", () => {
    const row = converted({
      updated_at: "2026-09-10T10:00:00Z",
      quotes: [{ created_at: "2026-08-04T12:00:00Z" }],
      jobs: [{ created_at: "2026-08-03T12:00:00Z" }],
    });
    expect(averageDaysToConversion([row])).toBe(2);
  });

  it("leaves out orders that are not converted or have nothing linked", () => {
    const rows: WorkOrderConversionRow[] = [
      { status: "new", created_at: "2026-08-01T10:00:00Z", quotes: [{ created_at: "2026-08-21T12:00:00Z" }], jobs: [] },
      converted({ quotes: [], jobs: [] }),
      converted({ created_at: null, quotes: [{ created_at: "2026-08-21T12:00:00Z" }] }),
      converted({ quotes: [{ created_at: "2026-08-04T12:00:00Z" }] }),
    ];
    expect(averageDaysToConversion(rows)).toBe(3);
  });

  it("is 0 when nothing can be timed", () => {
    expect(averageDaysToConversion([])).toBe(0);
    expect(averageDaysToConversion([converted({ quotes: [], jobs: [] })])).toBe(0);
  });

  it("counts a linked job older than its order as 0 days, never negative", () => {
    const rows = [
      converted({ jobs: [{ created_at: "2026-07-25T12:00:00Z" }] }),
      converted({ jobs: [{ created_at: "2026-08-05T12:00:00Z" }] }),
    ];
    // 0 and 4, not -6 and 4.
    expect(averageDaysToConversion(rows)).toBe(2);
  });

  it("rounds the mean like the other stage averages", () => {
    const rows = [
      converted({ quotes: [{ created_at: "2026-08-03T12:00:00Z" }] }),
      converted({ quotes: [{ created_at: "2026-08-06T12:00:00Z" }] }),
    ];
    // 2 and 5 days: 3.5 rounds to 4.
    expect(averageDaysToConversion(rows)).toBe(4);
  });
});
