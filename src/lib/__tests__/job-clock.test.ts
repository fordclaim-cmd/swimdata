import { describe, it, expect } from "vitest";
import { clockInRefusal, jobTakesNewTime } from "@/lib/job-clock";

describe("jobTakesNewTime", () => {
  it("closes the clock only for complete and cancelled jobs", () => {
    expect(jobTakesNewTime("complete")).toBe(false);
    expect(jobTakesNewTime("cancelled")).toBe(false);
    expect(jobTakesNewTime("unscheduled")).toBe(true);
    expect(jobTakesNewTime("scheduled")).toBe(true);
    expect(jobTakesNewTime("in_progress")).toBe(true);
  });

  it("keeps an invoiced job open, because a draft invoice already marks the job invoiced", () => {
    expect(jobTakesNewTime("invoiced")).toBe(true);
  });
});

describe("clockInRefusal", () => {
  it("refuses a job it cannot see", () => {
    expect(clockInRefusal(null)?.reason).toBe("missing");
  });

  it("refuses a trashed job with the trash sentence, whatever its status", () => {
    const live = clockInRefusal({ deleted_at: "2026-09-16T12:00:00Z", status: "scheduled" });
    expect(live?.reason).toBe("trashed");
    expect(live?.message).toBe("This job is in the trash. It has to be restored before time can be logged against it.");
    expect(clockInRefusal({ deleted_at: "2026-09-16T12:00:00Z", status: "complete" })?.reason).toBe("trashed");
  });

  it("refuses complete and cancelled jobs, each with its own sentence", () => {
    const complete = clockInRefusal({ deleted_at: null, status: "complete" });
    expect(complete?.reason).toBe("closed");
    expect(complete?.message).toMatch(/marked Complete/);
    const cancelled = clockInRefusal({ deleted_at: null, status: "cancelled" });
    expect(cancelled?.reason).toBe("closed");
    expect(cancelled?.message).toMatch(/cancelled/);
    expect(cancelled?.message).not.toBe(complete?.message);
  });

  it("lets a live, open job take time", () => {
    for (const status of ["unscheduled", "scheduled", "in_progress"] as const) {
      expect(clockInRefusal({ deleted_at: null, status })).toBeNull();
    }
  });

  it("does not stop the clock on an invoiced job: a draft invoice must not end a technician's time", () => {
    expect(clockInRefusal({ deleted_at: null, status: "invoiced" })).toBeNull();
  });
});
