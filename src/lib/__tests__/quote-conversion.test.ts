import { describe, it, expect, vi, beforeEach } from "vitest";
import { eqValue, failed, fakeSupabase, ok } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));

import { existingJobForQuote, isSecondJobForQuote, quoteWasConverted } from "@/lib/quote-conversion";

/**
 * XC-02. A quote that had already become a job could be marked Approved or
 * Archived, which overwrote its 'converted' status and turned Convert to Job
 * back on, so one quote made a second job. These are the rules the quote
 * screens share to tell that a quote already became a job.
 */

beforeEach(() => {
  fakeSupabase.reset();
});

describe("quoteWasConverted", () => {
  it("is true for a converted quote, and for any status once converted_at is set", () => {
    expect(quoteWasConverted({ status: "converted", converted_at: null })).toBe(true);
    expect(quoteWasConverted({ status: "approved", converted_at: "2026-09-10T12:00:00Z" })).toBe(true);
    expect(quoteWasConverted({ status: "expired", converted_at: "2026-09-10T12:00:00Z" })).toBe(true);
  });

  it("is false for a quote that never became a job", () => {
    expect(quoteWasConverted({ status: "sent", converted_at: null })).toBe(false);
    expect(quoteWasConverted({ status: "approved", converted_at: null })).toBe(false);
    expect(quoteWasConverted(null)).toBe(false);
  });
});

describe("isSecondJobForQuote", () => {
  it("is true only for a unique violation on jobs_one_job_per_quote", () => {
    expect(
      isSecondJobForQuote({
        code: "23505",
        message: 'duplicate key value violates unique constraint "jobs_one_job_per_quote"',
      }),
    ).toBe(true);
    expect(
      isSecondJobForQuote({
        code: "23505",
        message: 'duplicate key value violates unique constraint "jobs_company_number_uk"',
      }),
    ).toBe(false);
    expect(isSecondJobForQuote({ code: "42501", message: "permission denied for table jobs" })).toBe(false);
    expect(isSecondJobForQuote(null)).toBe(false);
  });
});

describe("existingJobForQuote", () => {
  it("returns the job made from the quote, reading jobs by quote_id, trashed ones included", async () => {
    fakeSupabase.respond(() => ok([{ id: "job-0" }]));
    await expect(existingJobForQuote("q-1")).resolves.toBe("job-0");
    const [read] = fakeSupabase.calls;
    expect(read.table).toBe("jobs");
    expect(eqValue(read, "quote_id")).toBe("q-1");
    expect(read.filters.some((f) => f.method === "is" && f.args[0] === "deleted_at")).toBe(false);
  });

  it("returns null when the read answers no rows, or null data", async () => {
    fakeSupabase.respond(() => ok([]));
    await expect(existingJobForQuote("q-1")).resolves.toBeNull();
    fakeSupabase.respond(() => ok(null));
    await expect(existingJobForQuote("q-1")).resolves.toBeNull();
  });

  it("throws, so no job is made, when the jobs can't be read", async () => {
    fakeSupabase.respond(() => failed("statement timeout"));
    await expect(existingJobForQuote("q-1")).rejects.toThrow(
      "Could not check whether this quote already has a job, so no job was made. Try again.",
    );
  });
});
