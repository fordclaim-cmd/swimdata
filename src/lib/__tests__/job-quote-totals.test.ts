import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { jobQuoteTotals } from "../job-quote-totals";

/**
 * QT-18. The job page read quotes.subtotal_cents and deposit_required_cents,
 * and no app writer sets either column, so a job made from an app-created
 * quote showed Subtotal $0.00 and never showed its deposit. The page now
 * derives both: the subtotal from the quote's non-optional lines, the deposit
 * from the shared deposit rule. A line read that failed or has not finished
 * must never look like a number.
 */

const quote = (over: Partial<Parameters<typeof jobQuoteTotals>[0]> = {}) => ({
  amount_total: 40000,
  deposit_paid_cents: 0,
  deposit_mode: null,
  deposit_type: null,
  deposit_value: null,
  ...over,
});

const loaded = (count: number, nonOptionalSubtotalCents: number) => ({
  status: "loaded" as const,
  count,
  nonOptionalSubtotalCents,
});

describe("jobQuoteTotals subtotal", () => {
  it("is the non-optional lines once they have loaded", () => {
    // 40000 of required work beside a 5000 optional line.
    expect(jobQuoteTotals(quote({ amount_total: 42800 }), loaded(2, 40000)).subtotalCents).toBe(40000);
  });

  it("falls back to the quote total only for a quote whose lines loaded empty", () => {
    expect(jobQuoteTotals(quote({ amount_total: 15000 }), loaded(0, 0)).subtotalCents).toBe(15000);
  });

  it("is unknown when the line read failed, not the quote total", () => {
    const failed = { status: "failed" as const, count: 0, nonOptionalSubtotalCents: 0 };
    expect(jobQuoteTotals(quote({ amount_total: 98440 }), failed).subtotalCents).toBeNull();
  });

  it("is unknown while the lines are loading", () => {
    const loading = { status: "loading" as const, count: 0, nonOptionalSubtotalCents: 0 };
    expect(jobQuoteTotals(quote(), loading).subtotalCents).toBeNull();
  });
});

describe("jobQuoteTotals deposit", () => {
  it("applies a percent deposit to the quote total, without waiting on the lines", () => {
    const failed = { status: "failed" as const, count: 0, nonOptionalSubtotalCents: 0 };
    const t = jobQuoteTotals(quote({ deposit_mode: "deposit", deposit_type: "percent", deposit_value: 25 }), failed);
    expect(t.requiredDepositCents).toBe(10000);
    expect(t.depositLabel).toBe("Required deposit (25%)");
    expect(t.outstandingDepositCents).toBe(10000);
  });

  it("caps a flat deposit at the quote total", () => {
    const t = jobQuoteTotals(
      quote({ amount_total: 15000, deposit_mode: "deposit", deposit_type: "flat", deposit_value: 500 }),
      loaded(1, 15000),
    );
    expect(t.requiredDepositCents).toBe(15000);
    expect(t.depositLabel).toBe("Required deposit");
  });

  it.each([["schedule"], ["none"], [null]])("shows no deposit for mode %s", (mode) => {
    const t = jobQuoteTotals(quote({ deposit_mode: mode, deposit_type: "percent", deposit_value: 25 }), loaded(1, 40000));
    expect(t.requiredDepositCents).toBeNull();
    expect(t.depositLabel).toBeNull();
    expect(t.outstandingDepositCents).toBeNull();
  });

  it("shows no deposit on a $0 quote", () => {
    const t = jobQuoteTotals(quote({ amount_total: 0, deposit_mode: "deposit", deposit_type: "percent", deposit_value: 25 }), loaded(0, 0));
    expect(t.requiredDepositCents).toBeNull();
  });

  it("subtracts what was paid, never below zero", () => {
    const terms = { deposit_mode: "deposit", deposit_type: "percent", deposit_value: 25 };
    expect(jobQuoteTotals(quote({ ...terms, deposit_paid_cents: 4000 }), loaded(1, 40000)).outstandingDepositCents).toBe(6000);
    expect(jobQuoteTotals(quote({ ...terms, deposit_paid_cents: 12000 }), loaded(1, 40000)).outstandingDepositCents).toBe(0);
  });
});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.resolve(HERE, "../../..", rel), "utf8");

describe("job page wiring", () => {
  it("JobDetail derives the quote totals instead of reading the unwritten columns", () => {
    const src = read("src/pages/JobDetail.tsx");
    expect(src).not.toContain("subtotal_cents");
    expect(src).not.toContain("deposit_required_cents");
    expect(src).toMatch(/from "@\/lib\/job-quote-totals"/);
    expect(src).toMatch(/status: lineItemsFailed \?/);
  });

  it("the Subtotal row shows a dash, not a figure, when the subtotal is unknown", () => {
    const src = read("src/components/job/JobProductService.tsx");
    expect(src).toContain("formatMoneyOrDash(totals.subtotalCents)");
  });
});
