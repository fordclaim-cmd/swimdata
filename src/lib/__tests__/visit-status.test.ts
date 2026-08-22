import { describe, it, expect } from "vitest";
import { isMissedStop, isMissedVisit, displayStatus } from "@/lib/visit-status";
import { toDateOnlyString } from "@/lib/date-only";

const today = toDateOnlyString(new Date());
const yesterday = toDateOnlyString(new Date(Date.now() - 86_400_000));
const tomorrow = toDateOnlyString(new Date(Date.now() + 86_400_000));

describe("visit-status", () => {
  it("marks past scheduled stops as missed", () => {
    expect(isMissedStop("scheduled", yesterday)).toBe(true);
    expect(isMissedStop("in_progress", yesterday)).toBe(true);
  });

  it("never marks today, future, or finished stops as missed", () => {
    expect(isMissedStop("scheduled", today)).toBe(false);
    expect(isMissedStop("scheduled", tomorrow)).toBe(false);
    expect(isMissedStop("completed", yesterday)).toBe(false);
    expect(isMissedStop("skipped", yesterday)).toBe(false);
    expect(isMissedStop("cancelled", yesterday)).toBe(false);
  });

  it("handles missing data safely", () => {
    expect(isMissedStop(null, yesterday)).toBe(false);
    expect(isMissedStop("scheduled", null)).toBe(false);
    expect(isMissedVisit({})).toBe(false);
  });

  it("derives a display status without mutating stored status", () => {
    expect(displayStatus({ status: "scheduled", scheduled_date: yesterday })).toBe("missed");
    expect(displayStatus({ status: "scheduled", scheduled_date: tomorrow })).toBe("scheduled");
    expect(displayStatus({})).toBe("");
  });
});
