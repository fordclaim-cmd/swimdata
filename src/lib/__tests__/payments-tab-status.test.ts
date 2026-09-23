import { describe, expect, it } from "vitest";
import { Constants } from "@/integrations/supabase/types";
import {
  matchesPaymentsTabFilter,
  paymentsTabFilterLabel,
  PAYMENTS_TAB_STATUS_FILTERS,
} from "@/lib/payments-tab-status";

/**
 * IP-48. The Payments tab's Status filter compared invoice status to names the
 * invoice_status enum does not have: "open", "partial_refund", "disputed" and
 * "failed". Partially refunded was always empty, In dispute and Failed could
 * never match, and a part-paid invoice matched no filter but All. The filters
 * are now built from real enum values, and every status the tab lists has one.
 */

const ENUM = new Set<string>(Constants.public.Enums.invoice_status);
/** What the tab lists in production today: paid, partial, refunded, partially_refunded and a sent invoice with money on it. */
const LISTED = ["paid", "partial", "partially_refunded", "refunded", "sent"];

describe("Payments tab status filters", () => {
  it("names only real invoice statuses", () => {
    for (const filter of PAYMENTS_TAB_STATUS_FILTERS) {
      for (const status of filter.statuses ?? []) {
        expect(ENUM.has(status), `${filter.label} names "${status}"`).toBe(true);
      }
    }
  });

  it("gives every status the tab lists exactly one filter besides All", () => {
    for (const status of LISTED) {
      const matching = PAYMENTS_TAB_STATUS_FILTERS.filter(
        (f) => f.value !== "all" && matchesPaymentsTabFilter(f.value, status),
      );
      expect(matching.map((f) => f.label), status).toHaveLength(1);
    }
  });

  it("finds a partially refunded invoice under Partially refunded and a part-paid one under Partial payment", () => {
    expect(matchesPaymentsTabFilter("partially_refunded", "partially_refunded")).toBe(true);
    expect(paymentsTabFilterLabel("partially_refunded")).toBe("Partially refunded");
    expect(matchesPaymentsTabFilter("partial", "partial")).toBe(true);
    expect(paymentsTabFilterLabel("partial")).toBe("Partial payment");
    expect(matchesPaymentsTabFilter("partially_refunded", "partial")).toBe(false);
  });

  it("offers no In dispute or Failed filter", () => {
    const labels = PAYMENTS_TAB_STATUS_FILTERS.map((f) => f.label);
    expect(labels).not.toContain("In dispute");
    expect(labels).not.toContain("Failed");
  });

  it("matches everything under All", () => {
    for (const status of [...ENUM, "anything"]) {
      expect(matchesPaymentsTabFilter("all", status)).toBe(true);
    }
    expect(paymentsTabFilterLabel("all")).toBe("All");
  });
});
