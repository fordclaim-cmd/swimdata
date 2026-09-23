import { describe, it, expect } from "vitest";
import {
  catalogRowFromJobLine,
  jobDescriptionOnSave,
  jobMoneyCentsOnSave,
  jobStatusOnSave,
  summaryLineFromJob,
} from "@/lib/job-form";

describe("catalogRowFromJobLine", () => {
  it("prices the catalog row at the line's PRICE and keeps its cost as the cost", () => {
    const row = catalogRowFromJobLine({ name: "Filter clean", description: "Cartridge", unitCost: 12.5, unitPrice: 30.25 });
    expect(row).toEqual({
      name: "Filter clean",
      description: "Cartridge",
      type: "service",
      unit_cost: 12.5,
      unit_cost_cents: 1250,
      unit_price_cents: 3025,
    });
  });

  it("saves a $0 price as 0, never as the cost", () => {
    const row = catalogRowFromJobLine({ name: "Free check", description: "", unitCost: 12.5, unitPrice: 0 });
    expect(row.unit_price_cents).toBe(0);
    expect(row.unit_cost_cents).toBe(1250);
    expect(row.description).toBeNull();
  });
});

describe("jobDescriptionOnSave", () => {
  it("saves nothing when there is nothing to say", () => {
    expect(jobDescriptionOnSave("", [])).toBeNull();
    expect(jobDescriptionOnSave("   ", [{ description: "" }])).toBeNull();
  });

  it("keeps the Instructions box, trimmed", () => {
    expect(jobDescriptionOnSave("  pump hums  ", [])).toBe("pump hums");
  });

  it("joins the line descriptions exactly as before when Instructions is empty", () => {
    expect(jobDescriptionOnSave("", [{ description: "a" }, { description: "b" }])).toBe("a\nb");
  });

  it("puts Instructions first and skips empty lines", () => {
    expect(jobDescriptionOnSave("problem", [{ description: "" }, { description: "a" }])).toBe("problem\na");
  });
});

describe("jobStatusOnSave", () => {
  it("derives a new job's status from its date", () => {
    expect(jobStatusOnSave(null, "2026-09-20")).toBe("scheduled");
    expect(jobStatusOnSave(null, null)).toBe("unscheduled");
  });

  it("does not write the status on a title-only edit of a job past scheduling", () => {
    expect(jobStatusOnSave({ status: "complete", scheduled_date: "2026-08-01" }, "2026-08-01")).toBeUndefined();
    expect(jobStatusOnSave({ status: "invoiced", scheduled_date: "2026-08-01" }, "2026-08-01")).toBeUndefined();
    expect(jobStatusOnSave({ status: "in_progress", scheduled_date: "2026-09-20" }, "2026-09-20")).toBeUndefined();
    expect(jobStatusOnSave({ status: "cancelled", scheduled_date: "2026-09-20" }, "2026-09-20")).toBeUndefined();
  });

  it("does not move a job past scheduling even when its date is cleared or set", () => {
    expect(jobStatusOnSave({ status: "complete", scheduled_date: "2026-08-01" }, null)).toBeUndefined();
    expect(jobStatusOnSave({ status: "in_progress", scheduled_date: null }, "2026-09-20")).toBeUndefined();
  });

  it("schedules an unscheduled job the office gives a date, and unschedules one whose date is cleared", () => {
    expect(jobStatusOnSave({ status: "unscheduled", scheduled_date: null }, "2026-09-20")).toBe("scheduled");
    expect(jobStatusOnSave({ status: "scheduled", scheduled_date: "2026-09-20" }, null)).toBe("unscheduled");
  });

  it("leaves an undated unscheduled job alone, and a rescheduled job scheduled", () => {
    expect(jobStatusOnSave({ status: "unscheduled", scheduled_date: null }, null)).toBeUndefined();
    expect(jobStatusOnSave({ status: "scheduled", scheduled_date: "2026-09-20" }, "2026-09-27")).toBeUndefined();
  });
});

describe("jobMoneyCentsOnSave", () => {
  const line = (quantity: number, unit_cost: number, unit_price: number) => ({ quantity, unit_cost, unit_price });

  it("saves a $0 price as 0 cents rather than leaving the old price", () => {
    expect(jobMoneyCentsOnSave([line(1, 50, 0)])).toEqual({ estimated_cost_cents: 0, actual_cost_cents: 5000 });
  });

  it("rounds the totals to whole cents", () => {
    expect(jobMoneyCentsOnSave([line(3, 0, 33.33)]).estimated_cost_cents).toBe(9999);
  });

  it("sums every line", () => {
    expect(jobMoneyCentsOnSave([line(1, 40.25, 125.5), line(1, 20.5, 74.25)])).toEqual({
      estimated_cost_cents: 19975,
      actual_cost_cents: 6075,
    });
  });
});

describe("summaryLineFromJob", () => {
  it("shows the job's price and cost on one line, without its description", () => {
    expect(summaryLineFromJob({ title: "Pump", estimated_cost_cents: 15000, actual_cost_cents: 5000 })).toEqual({
      name: "Pump",
      description: "",
      quantity: 1,
      unit_cost: 50,
      unit_price: 150,
    });
  });

  it("keeps a cost on a job with no price, so a save cannot erase it", () => {
    expect(summaryLineFromJob({ title: "Warranty", estimated_cost_cents: 0, actual_cost_cents: 5000 })).toMatchObject({
      unit_cost: 50,
      unit_price: 0,
    });
  });

  it("has no line for a job with no money on it", () => {
    expect(summaryLineFromJob({ title: "Look", estimated_cost_cents: 0, actual_cost_cents: 0 })).toBeNull();
  });
});
