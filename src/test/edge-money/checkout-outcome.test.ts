import { describe, expect, it } from "vitest";
import {
  checkoutOutcome,
  failedPaymentNote,
  inFlightPaymentNote,
  type CheckoutOutcome,
} from "../../../supabase/functions/stripe-webhook/checkout-outcome";

/**
 * THE CHECKOUT MONEY JUDGEMENT — the one that decides whether a payment is
 * booked at all.
 *
 * ── Why this file exists, and why it is here and not next to the module ──────
 *
 * checkout-outcome.ts opens by saying it exists as its own import-free module
 * because it "can be executed and asserted on directly". Until this file, NOTHING
 * imported it in any test — `grep -rn "checkout-outcome" ` found exactly one
 * consumer, supabase/functions/stripe-webhook/index.ts:4. The judgement had been
 * hand-executed across every event-type x payment_status combination and found
 * correct, and that result was never committed, so nothing re-checked it.
 *
 * It sits under src/test/ because that is where the runner looks.
 * vitest.config.ts pins `include` to src/**, and `npm run verify` runs
 * `npm run test`, and .github/workflows/ci.yml runs both. The two Deno test
 * files under supabase/functions/ are executed by nothing at all: no `deno test`
 * appears in package.json or in any workflow, and Deno is not installed on the
 * development machine. Putting this suite anywhere under supabase/functions/
 * would have reproduced exactly the defect it is here to close.
 *
 * The import reaches ACROSS the Vite/Deno boundary, and that is deliberate and
 * safe for this module specifically: checkout-outcome.ts has zero imports and
 * touches no Deno global, so Vite bundles it and `tsc -b` typechecks it like any
 * other module. This is NOT a mirror of the logic — it is the very module the
 * deployed webhook imports at index.ts:4. Assertions here are assertions about
 * production. (Contrast supabase/functions/stripe-webhook/index.test.ts and
 * collect-deposit/index.test.ts, whose money assertions run against private
 * COPIES of the logic declared inside the test files; those prove nothing about
 * the handlers even when a Deno runner does execute them.)
 */

/** Every event type routed into this judgement (stripe-webhook/index.ts:461-463). */
const EVENT_TYPES = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
] as const;

/**
 * Every payment_status Stripe puts on a Checkout Session, plus the two absent
 * forms. `null` is what a PostgREST/JSON round trip produces; `undefined` is
 * what property access on an older event payload produces. They are different
 * values in JavaScript and only a test proves they are treated the same.
 */
const PAYMENT_STATUSES: Array<string | null | undefined> = [
  "paid",
  "unpaid",
  "no_payment_required",
  null,
  undefined,
];

const label = (s: string | null | undefined) => (s === undefined ? "undefined" : s === null ? "null" : s);

/**
 * The full cross product, written out rather than computed, so that changing the
 * rule means editing an expectation and not watching a formula re-derive itself.
 * 3 event types x 5 payment statuses = 15 rows, which strictly contains the 9
 * hand-verified combinations.
 */
const TABLE: Array<{ event: string; status: string | null | undefined; expected: CheckoutOutcome }> = [
  // checkout.session.completed — the ONLY event whose meaning depends on the status.
  { event: "checkout.session.completed", status: "paid", expected: "settle" },
  { event: "checkout.session.completed", status: "unpaid", expected: "in_flight" },
  { event: "checkout.session.completed", status: "no_payment_required", expected: "settle" },
  { event: "checkout.session.completed", status: null, expected: "settle" },
  { event: "checkout.session.completed", status: undefined, expected: "settle" },

  // Settlement of a delayed-notification method. The money has moved; the status
  // on the session is not consulted and must not be.
  { event: "checkout.session.async_payment_succeeded", status: "paid", expected: "settle" },
  { event: "checkout.session.async_payment_succeeded", status: "unpaid", expected: "settle" },
  { event: "checkout.session.async_payment_succeeded", status: "no_payment_required", expected: "settle" },
  { event: "checkout.session.async_payment_succeeded", status: null, expected: "settle" },
  { event: "checkout.session.async_payment_succeeded", status: undefined, expected: "settle" },

  // The bank returned it.
  { event: "checkout.session.async_payment_failed", status: "paid", expected: "failed" },
  { event: "checkout.session.async_payment_failed", status: "unpaid", expected: "failed" },
  { event: "checkout.session.async_payment_failed", status: "no_payment_required", expected: "failed" },
  { event: "checkout.session.async_payment_failed", status: null, expected: "failed" },
  { event: "checkout.session.async_payment_failed", status: undefined, expected: "failed" },
];

describe("checkoutOutcome: every event type x payment_status", () => {
  it("covers the whole cross product with no gaps and no duplicates", () => {
    // If someone adds a status to PAYMENT_STATUSES and forgets a row, the table
    // silently stops covering it. Assert the shape of the table itself.
    expect(TABLE).toHaveLength(EVENT_TYPES.length * PAYMENT_STATUSES.length);
    const keys = TABLE.map((r) => `${r.event}|${label(r.status)}`);
    expect(new Set(keys).size).toBe(TABLE.length);
    for (const event of EVENT_TYPES) {
      for (const status of PAYMENT_STATUSES) {
        expect(keys).toContain(`${event}|${label(status)}`);
      }
    }
  });

  for (const row of TABLE) {
    it(`${row.event} + payment_status=${label(row.status)} -> ${row.expected}`, () => {
      expect(checkoutOutcome(row.event, row.status)).toBe(row.expected);
    });
  }
});

describe("checkoutOutcome: the ACH double-book this module was added to stop", () => {
  it("an ACH deposit is IN FLIGHT on completed, and only settles on the async event", () => {
    // The live sequence for us_bank_account, which collect-deposit asks for by
    // name (index.ts:226-230) behind the office screen's "ACH bank payment"
    // button. `completed` arrives immediately with payment_status "unpaid" and
    // NOTHING has left the customer's bank.
    expect(checkoutOutcome("checkout.session.completed", "unpaid")).toBe("in_flight");
    // Days later, one of these two.
    expect(checkoutOutcome("checkout.session.async_payment_succeeded", "paid")).toBe("settle");
    expect(checkoutOutcome("checkout.session.async_payment_failed", "unpaid")).toBe("failed");
  });

  it("a card deposit settles on completed, in one event", () => {
    expect(checkoutOutcome("checkout.session.completed", "paid")).toBe("settle");
  });

  it("never returns in_flight for either async event, whatever the status says", () => {
    // A returned ACH debit that somehow carried payment_status "unpaid" must be
    // `failed`, not `in_flight`: `in_flight` writes a "received and clearing"
    // line to the customer, which would be a false statement about money the
    // bank has already sent back.
    for (const status of PAYMENT_STATUSES) {
      expect(checkoutOutcome("checkout.session.async_payment_failed", status)).toBe("failed");
      expect(checkoutOutcome("checkout.session.async_payment_succeeded", status)).not.toBe("in_flight");
    }
  });
});

describe("checkoutOutcome: conservative on the unknown", () => {
  it("only a positively-observed 'unpaid' withholds credit", () => {
    // The module says so in as many words: "we could not tell" must not become
    // "we lost a card payment". Any unrecognised status settles.
    for (const status of ["", "open", "processing", "PAID", "Unpaid", "requires_action"]) {
      expect(checkoutOutcome("checkout.session.completed", status)).toBe("settle");
    }
  });

  it("is case-sensitive on 'unpaid', which is what Stripe sends", () => {
    expect(checkoutOutcome("checkout.session.completed", "unpaid")).toBe("in_flight");
    expect(checkoutOutcome("checkout.session.completed", "UNPAID")).toBe("settle");
  });

  it("an unrecognised event type falls through to the payment_status rule", () => {
    // index.ts routes exactly three types here, but the function is total and
    // its behaviour on a fourth must be pinned rather than discovered.
    expect(checkoutOutcome("checkout.session.expired", "unpaid")).toBe("in_flight");
    expect(checkoutOutcome("checkout.session.expired", "paid")).toBe("settle");
    expect(checkoutOutcome("", null)).toBe("settle");
  });
});

describe("in-flight and failed customer-visible notes", () => {
  // These two strings are the ONLY record an in-flight payment leaves anywhere.
  // O1 is that neither quotes.deposit_paid_cents nor invoices.amount_paid is
  // written while ACH money is clearing, so the note on quotes.notes is the
  // whole trail. Their exact text is load-bearing twice over: the customer reads
  // it, and both handlers ask "have we already said this?" with a SUBSTRING test
  // against it (index.ts:1214-1216 and index.ts:186-187), so two spellings would
  // append the same fact twice.
  it("formats cents as dollars with two decimal places", () => {
    expect(inFlightPaymentNote(10000, false)).toBe("Payment of $100.00 received and clearing.");
    expect(inFlightPaymentNote(1, false)).toBe("Payment of $0.01 received and clearing.");
    expect(inFlightPaymentNote(2500000, false)).toBe("Payment of $25000.00 received and clearing.");
    expect(inFlightPaymentNote(0, false)).toBe("Payment of $0.00 received and clearing.");
  });

  it("names the bank transfer and its timescale only for ACH", () => {
    expect(inFlightPaymentNote(10000, true)).toBe(
      "Payment of $100.00 received and clearing by bank transfer (typically 3-5 business days).",
    );
    expect(inFlightPaymentNote(10000, false)).not.toContain("bank transfer");
  });

  it("the failed note says nothing was applied, because nothing ever was", () => {
    // Not "reversed" and not "refunded": an in-flight payment is never credited,
    // so the balance the customer is looking at was correct all along. A note
    // describing a reversal would be a false statement about their account.
    expect(failedPaymentNote(10000, true)).toBe(
      "Payment of $100.00 did not complete — the bank returned the transfer. Nothing has been applied to this balance.",
    );
    expect(failedPaymentNote(10000, false)).toBe(
      "Payment of $100.00 did not complete. Nothing has been applied to this balance.",
    );
    expect(failedPaymentNote(10000, true)).toContain("Nothing has been applied");
  });

  it("the two notes are never substrings of each other", () => {
    // Both handlers dedupe by asking whether the note is already present in
    // quotes.notes. If one line contained the other, appending the second would
    // be skipped and the customer would be left reading the wrong story about
    // their money.
    const inFlight = inFlightPaymentNote(10000, true);
    const failed = failedPaymentNote(10000, true);
    expect(inFlight).not.toContain(failed);
    expect(failed).not.toContain(inFlight);
    expect(inFlight).not.toBe(failed);
  });

  it("a re-run of the same event produces a byte-identical line, so the dedupe holds", () => {
    expect(inFlightPaymentNote(10000, true)).toBe(inFlightPaymentNote(10000, true));
    expect(failedPaymentNote(10000, false)).toBe(failedPaymentNote(10000, false));
    // ...and a DIFFERENT amount produces a different line, so a second, real
    // payment is not swallowed by the first one's note.
    expect(inFlightPaymentNote(10000, true)).not.toBe(inFlightPaymentNote(10001, true));
  });
});
