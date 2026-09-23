import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { jobNeedsInvoice, jobStatusFilterOptions } from "@/lib/job-status";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.resolve(HERE, "../../..", rel), "utf8");

const CONFIG = {
  unscheduled: { label: "Unscheduled", dot: "a" },
  scheduled: { label: "Scheduled", dot: "b" },
  in_progress: { label: "In Progress", dot: "c" },
  complete: { label: "Completed", dot: "d" },
  invoiced: { label: "Invoiced", dot: "e" },
  cancelled: { label: "Cancelled", dot: "f" },
};

describe("jobStatusFilterOptions (JB-23)", () => {
  it("offers every key once, so there is one Unscheduled row", () => {
    const keys = jobStatusFilterOptions(CONFIG).map((o) => o.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(jobStatusFilterOptions(CONFIG).filter((o) => o.label === "Unscheduled")).toHaveLength(1);
  });

  it("keeps the other plain statuses after the derived ones", () => {
    expect(jobStatusFilterOptions(CONFIG).map((o) => o.key)).toEqual([
      "late", "requires_invoicing", "action_required", "unscheduled",
      "scheduled", "in_progress", "complete", "invoiced", "cancelled",
    ]);
  });

  it("both Jobs.tsx popovers use it, and the Unscheduled count is the derived one", () => {
    const src = read("src/pages/Jobs.tsx");
    expect(src.match(/jobStatusFilterOptions\(statusConfig\)/g)?.length).toBeGreaterThanOrEqual(1);
    expect(src).not.toContain("...Object.entries(statusConfig).map(");
    // The plain status loop runs first; the derived counts overwrite it.
    const loop = src.indexOf("Object.keys(statusConfig).forEach");
    const derived = src.indexOf("counts.unscheduled = jobs.filter(isUnscheduledJob)");
    expect(loop).toBeGreaterThan(-1);
    expect(derived).toBeGreaterThan(loop);
  });
});

describe("jobNeedsInvoice (XC-22)", () => {
  it("a completed job with no invoice needs one", () => {
    expect(jobNeedsInvoice("complete", [])).toBe(true);
  });
  it("a void invoice billed nothing, so the job still needs one", () => {
    expect(jobNeedsInvoice("complete", ["void"])).toBe(true);
  });
  it("any live invoice, even a draft, counts", () => {
    expect(jobNeedsInvoice("complete", ["draft"])).toBe(false);
    expect(jobNeedsInvoice("complete", ["void", "paid"])).toBe(false);
  });
  it("only a completed job is ever flagged", () => {
    expect(jobNeedsInvoice("scheduled", [])).toBe(false);
    expect(jobNeedsInvoice("invoiced", ["void"])).toBe(false);
  });
  it("Jobs.tsx's invoiced-job set leaves void invoices out", () => {
    const src = read("src/pages/Jobs.tsx");
    expect(src).toMatch(/\.select\("job_id"\)\s*\.not\("job_id", "is", null\)\s*(\/\/[^\n]*\n\s*)*\.neq\("status", "void"\)/);
  });
  it("the job page flags by the same rule", () => {
    expect(read("src/pages/JobDetail.tsx")).toMatch(/jobNeedsInvoice\(\s*job\.status,/);
  });
});
