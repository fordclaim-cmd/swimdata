import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { completedAtOnStatusChange } from "@/lib/job-status";

const NOW = "2026-09-23T15:00:00.000Z";
const CLOSED_ON = "2026-09-01T12:00:00.000Z";

describe("completedAtOnStatusChange", () => {
  it.each(["scheduled", "in_progress", "unscheduled", "cancelled"] as const)(
    "clears the closed date when an invoiced job moves to %s",
    (next) => {
      expect(completedAtOnStatusChange({ status: "invoiced", completed_at: CLOSED_ON }, next, NOW)).toBeNull();
    },
  );

  it.each(["scheduled", "in_progress", "unscheduled", "cancelled"] as const)(
    "clears the closed date when a complete job moves to %s",
    (next) => {
      expect(completedAtOnStatusChange({ status: "complete", completed_at: CLOSED_ON }, next, NOW)).toBeNull();
    },
  );

  it("keeps the day the work was closed when a complete job is marked invoiced", () => {
    expect(completedAtOnStatusChange({ status: "complete", completed_at: CLOSED_ON }, "invoiced", NOW)).toBe(CLOSED_ON);
  });

  it("keeps the day the work was closed when an invoiced job is set back to complete", () => {
    expect(completedAtOnStatusChange({ status: "invoiced", completed_at: CLOSED_ON }, "complete", NOW)).toBe(CLOSED_ON);
  });

  it("stamps now when an open job is completed", () => {
    expect(completedAtOnStatusChange({ status: "scheduled", completed_at: null }, "complete", NOW)).toBe(NOW);
  });

  it("stamps now when a closed job has lost its date and is completed again", () => {
    expect(completedAtOnStatusChange({ status: "invoiced", completed_at: null }, "complete", NOW)).toBe(NOW);
  });

  it("leaves an open job's empty date alone when Invoiced is picked by hand", () => {
    expect(completedAtOnStatusChange({ status: "scheduled", completed_at: null }, "invoiced", NOW)).toBeNull();
  });

  it("is what the job page's status select writes", () => {
    const src = readFileSync(resolve(__dirname, "../../pages/JobDetail.tsx"), "utf8");
    expect(src).toMatch(/completedAtOnStatusChange\(job, next,/);
  });
});
