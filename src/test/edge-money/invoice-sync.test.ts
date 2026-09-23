import { describe, expect, it } from "vitest";
import { mergeStripeInvoiceSync, toInvoiceStatus } from "../../../supabase/functions/_shared/invoice-sync";

/**
 * WHAT SYNC STATUS MAY TAKE FROM A STRIPE INVOICE (IP-16).
 *
 * manage-invoices sync wrote Stripe's amount_due over the invoice's and mapped
 * the status from Stripe alone. The invoice here knows things its Stripe twin
 * never sees: a card fee added to amount_due by Collect Payment, autopay or the
 * webhook, cash and checks taken at the counter, a write-off, a refund. So Sync
 * dropped fees and left the invoice over-paid, put a part-paid invoice back to
 * sent, turned bad_debt into void and refunded into paid.
 *
 * mergeStripeInvoiceSync decides the patch now. Each case says what the old
 * code wrote, so the difference is on the page.
 */

const local = (status: string, amount_due: number, amount_paid: number) => ({ status, amount_due, amount_paid });
const stripe = (status: string | null, amount_due: number, amount_paid: number, paid_at_unix: number | null = null) => ({
  status,
  amount_due,
  amount_paid,
  paid_at_unix,
});

describe("toInvoiceStatus", () => {
  it("maps Stripe's five invoice statuses and nothing else", () => {
    expect(toInvoiceStatus("draft")).toBe("draft");
    expect(toInvoiceStatus("open")).toBe("sent");
    expect(toInvoiceStatus("paid")).toBe("paid");
    expect(toInvoiceStatus("uncollectible")).toBe("bad_debt");
    expect(toInvoiceStatus("void")).toBe("void");
    expect(toInvoiceStatus("deleted")).toBeNull();
    expect(toInvoiceStatus(null)).toBeNull();
    expect(toInvoiceStatus(undefined)).toBeNull();
  });
});

describe("mergeStripeInvoiceSync: amounts", () => {
  it("keeps a card fee Stripe never saw (old code: due 10000, status sent)", () => {
    const merge = mergeStripeInvoiceSync(local("paid", 10_300, 10_300), stripe("open", 10_000, 0));
    expect(merge.patch).toEqual({ amount_due: 10_300, amount_paid: 10_300, status: "paid" });
    expect(merge.resultStatus).toBe("paid");
  });

  it("never raises a sent invoice's total from a stale Stripe draft (old code: 12000)", () => {
    const merge = mergeStripeInvoiceSync(local("sent", 10_000, 0), stripe("draft", 12_000, 0));
    expect(merge.patch.amount_due).toBe(10_000);
    expect(merge.patch.amount_paid).toBe(0);
    expect(merge.patch.status).toBeUndefined();
    expect(merge.statusSynced).toBe(false);
    expect(merge.message).toMatch(/draft/);
  });

  it("a local draft's lines are its total even when Stripe says open (old code: 10000)", () => {
    const merge = mergeStripeInvoiceSync(local("draft", 8_000, 0), stripe("open", 10_000, 0));
    expect(merge.patch).toEqual({ amount_due: 8_000, amount_paid: 0, status: "sent" });
  });

  it("a local draft whose Stripe twin was paid takes the money Stripe collected (review: was sent, $0 paid)", () => {
    // finalize, generate-recurring-invoices and the webhook can each leave the
    // twin finalized or paid at Stripe while the write here failed. Sync is how
    // that is recovered, so it must not record a paid invoice as still owed.
    const merge = mergeStripeInvoiceSync(local("draft", 10_000, 0), stripe("paid", 10_000, 10_000, 1_790_000_000));
    expect(merge.patch).toEqual({
      amount_due: 10_000,
      amount_paid: 10_000,
      status: "paid",
      paid_at: new Date(1_790_000_000 * 1000).toISOString(),
    });
    expect(merge.resultStatus).toBe("paid");
  });

  it("a local draft whose open Stripe twin has collected part of it is partial", () => {
    const merge = mergeStripeInvoiceSync(local("draft", 10_000, 0), stripe("open", 10_000, 4_000));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 4_000, status: "partial" });
  });

  it("a local draft whose open Stripe twin has collected nothing is sent", () => {
    const merge = mergeStripeInvoiceSync(local("draft", 10_000, 0), stripe("open", 10_000, 0));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 0, status: "sent" });
  });

  it("a refund recorded here is not undone by Stripe's amount_paid (old code: paid, 10000)", () => {
    const merge = mergeStripeInvoiceSync(local("refunded", 10_000, 0), stripe("paid", 10_000, 10_000, 1_790_000_000));
    expect(merge.patch.amount_paid).toBe(0);
    expect(merge.patch.status).toBeUndefined();
    expect(merge.patch.paid_at).toBeUndefined();
    expect(merge.resultStatus).toBe("refunded");
    expect(merge.statusSynced).toBe(false);

    const partly = mergeStripeInvoiceSync(local("partially_refunded", 10_000, 4_000), stripe("paid", 10_000, 10_000));
    expect(partly.patch.amount_paid).toBe(4_000);
    expect(partly.resultStatus).toBe("partially_refunded");
  });

  it("money taken at the counter and money Stripe collected are both kept: the larger of the two", () => {
    const merge = mergeStripeInvoiceSync(local("partial", 10_000, 4_000), stripe("open", 10_000, 6_000));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 6_000, status: "partial" });
  });

  it("both drafts: a Stripe draft of 50000 never replaces a local draft of 30000", () => {
    const merge = mergeStripeInvoiceSync(local("draft", 30_000, 0), stripe("draft", 50_000, 0));
    expect(merge.patch).toEqual({ amount_due: 30_000, amount_paid: 0, status: "draft" });
  });
});

describe("mergeStripeInvoiceSync: what finalize marks a draft once Stripe has issued its twin", () => {
  // finalize passes the draft here and the twin as Stripe returned it after
  // finalizing, and writes the resulting status. It used to write paid
  // whenever Stripe said paid.

  it("a twin Stripe marked paid with nothing collected (credit balance) is sent, not paid", () => {
    const merge = mergeStripeInvoiceSync(local("draft", 10_000, 0), stripe("paid", 10_000, 0, 1_790_000_000));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 0, status: "sent" });
    expect(merge.patch.paid_at).toBeUndefined();
  });

  it("a $0 draft whose twin auto-paid is paid", () => {
    const merge = mergeStripeInvoiceSync(local("draft", 0, 0), stripe("paid", 0, 0, 1_790_000_000));
    expect(merge.patch).toEqual({
      amount_due: 0,
      amount_paid: 0,
      status: "paid",
      paid_at: new Date(1_790_000_000 * 1000).toISOString(),
    });
  });

  it("a freshly finalized twin that has collected nothing is sent", () => {
    expect(mergeStripeInvoiceSync(local("draft", 10_000, 0), stripe("open", 10_000, 0)).patch.status).toBe("sent");
  });
});

describe("mergeStripeInvoiceSync: status", () => {
  it("a part-paid invoice stays partial when Stripe says open (old code: sent)", () => {
    const merge = mergeStripeInvoiceSync(local("partial", 10_000, 4_000), stripe("open", 10_000, 0));
    expect(merge.patch.status).toBe("partial");
    expect(merge.statusSynced).toBe(true);
  });

  it("bad debt stays bad debt when Stripe voided the twin (old code: void)", () => {
    const merge = mergeStripeInvoiceSync(local("bad_debt", 10_000, 0), stripe("void", 10_000, 0));
    expect(merge.patch.status).toBeUndefined();
    expect(merge.resultStatus).toBe("bad_debt");
    expect(merge.message).toBeTruthy();
  });

  it("a void invoice here stays void", () => {
    const merge = mergeStripeInvoiceSync(local("void", 10_000, 0), stripe("open", 10_000, 0));
    expect(merge.patch.status).toBeUndefined();
    expect(merge.resultStatus).toBe("void");
  });

  it("a sent invoice Stripe reports paid becomes paid, with Stripe's paid time", () => {
    const merge = mergeStripeInvoiceSync(local("sent", 10_000, 0), stripe("paid", 10_000, 10_000, 1_790_000_000));
    expect(merge.patch).toEqual({
      amount_due: 10_000,
      amount_paid: 10_000,
      status: "paid",
      paid_at: new Date(1_790_000_000 * 1000).toISOString(),
    });
  });

  it("a paid Stripe invoice with no paid time does not invent one", () => {
    const merge = mergeStripeInvoiceSync(local("sent", 10_000, 0), stripe("paid", 10_000, 10_000, null));
    expect(merge.patch.status).toBe("paid");
    expect(merge.patch.paid_at).toBeUndefined();
  });

  it("an issued invoice is never demoted to draft (IP-04)", () => {
    for (const status of ["sent", "partial", "paid"]) {
      const merge = mergeStripeInvoiceSync(local(status, 10_000, status === "sent" ? 0 : 5_000), stripe("draft", 10_000, 0));
      expect(merge.patch.status, status).toBeUndefined();
      expect(merge.resultStatus, status).toBe(status);
    }
  });

  it("an unmapped Stripe status leaves the status alone and says so", () => {
    const merge = mergeStripeInvoiceSync(local("sent", 10_000, 0), stripe("deleted", 10_000, 0));
    expect(merge.patch.status).toBeUndefined();
    expect(merge.statusSynced).toBe(false);
    expect(merge.message).toContain('"deleted"');
  });

  it("Stripe void with money recorded here is not applied; without money it is", () => {
    const withMoney = mergeStripeInvoiceSync(local("partial", 10_000, 2_000), stripe("void", 10_000, 0));
    expect(withMoney.patch.status).toBeUndefined();
    expect(withMoney.resultStatus).toBe("partial");
    expect(withMoney.message).toMatch(/voided/);

    const clean = mergeStripeInvoiceSync(local("sent", 10_000, 0), stripe("void", 10_000, 0));
    expect(clean.patch.status).toBe("void");
    expect(clean.statusSynced).toBe(true);
  });

  it("Stripe uncollectible is bad debt, unless the invoice is fully paid here", () => {
    expect(mergeStripeInvoiceSync(local("sent", 10_000, 0), stripe("uncollectible", 10_000, 0)).patch.status).toBe(
      "bad_debt",
    );
    expect(mergeStripeInvoiceSync(local("paid", 10_000, 10_000), stripe("uncollectible", 10_000, 0)).patch.status).toBe(
      "paid",
    );
  });

  it("nothing collected and Stripe open is sent", () => {
    expect(mergeStripeInvoiceSync(local("sent", 10_000, 0), stripe("open", 10_000, 0)).patch.status).toBe("sent");
  });
});

describe("mergeStripeInvoiceSync: a Stripe-hosted figure netted of the refunds recorded here (XC-06)", () => {
  // Sync hands the merge Stripe's amount_paid LESS the refunds recorded on the
  // hosted invoice's own payments rows (hostedInvoiceSettlement.netStripeCents),
  // and 0 for money held off a void invoice. These are the cases the XC-06
  // sync status rule pinned before the two lanes were merged.
  const netted = (status: string | null, amount_due: number, net_paid: number, paid_at_unix: number | null = null) => ({
    ...stripe(status, amount_due, net_paid, paid_at_unix),
    refunds_netted: true,
  });

  it("a $100 hosted payment refunded $40 stays partially refunded at $60", () => {
    const merge = mergeStripeInvoiceSync(local("partially_refunded", 10_000, 6_000), netted("paid", 10_000, 6_000));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 6_000 });
    expect(merge.resultStatus).toBe("partially_refunded");
    expect(merge.statusSynced).toBe(false);
  });

  it("a full refund stays refunded", () => {
    const merge = mergeStripeInvoiceSync(local("refunded", 10_000, 0), netted("paid", 10_000, 0, 1_790_000_000));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 0 });
    expect(merge.resultStatus).toBe("refunded");
  });

  it("cash taken after a refund is not raised back to Stripe's gross", () => {
    const merge = mergeStripeInvoiceSync(local("partial", 10_000, 8_000), netted("paid", 10_000, 6_000));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 8_000, status: "partial" });
  });

  it("a new Stripe payment after a refund lands net of that refund", () => {
    const merge = mergeStripeInvoiceSync(local("refunded", 10_000, 0), netted("paid", 10_000, 4_000));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 4_000, status: "partial" });
    expect(merge.statusSynced).toBe(true);
  });

  it("a written-off invoice Stripe then collected in full is a recovery, marked paid", () => {
    const merge = mergeStripeInvoiceSync(local("bad_debt", 10_000, 0), netted("paid", 10_000, 10_000, 1_790_000_000));
    expect(merge.patch).toEqual({
      amount_due: 10_000,
      amount_paid: 10_000,
      status: "paid",
      paid_at: new Date(1_790_000_000 * 1000).toISOString(),
    });
  });

  it("a written-off invoice whose twin was voided, with no new money, stays bad debt", () => {
    const merge = mergeStripeInvoiceSync(local("bad_debt", 10_000, 0), netted("void", 10_000, 0));
    expect(merge.patch.status).toBeUndefined();
    expect(merge.resultStatus).toBe("bad_debt");
  });

  it("money held off a void invoice (handed in as 0) moves nothing", () => {
    const merge = mergeStripeInvoiceSync(local("void", 10_000, 0), netted("paid", 10_000, 0));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 0 });
    expect(merge.resultStatus).toBe("void");
    // Even a figure above the one here never revives a void invoice.
    expect(mergeStripeInvoiceSync(local("void", 10_000, 0), netted("paid", 10_000, 10_000)).patch.status).toBeUndefined();
  });

  it("an invoice paid at the counter is not demoted by a Stripe invoice that saw nothing", () => {
    const merge = mergeStripeInvoiceSync(local("paid", 10_000, 10_000), netted("open", 10_000, 0));
    expect(merge.patch).toEqual({ amount_due: 10_000, amount_paid: 10_000, status: "paid" });
  });

  it("an issued invoice is still never demoted to draft", () => {
    const merge = mergeStripeInvoiceSync(local("sent", 10_000, 0), netted("draft", 10_000, 0));
    expect(merge.patch.status).toBeUndefined();
    expect(merge.resultStatus).toBe("sent");
  });
});
