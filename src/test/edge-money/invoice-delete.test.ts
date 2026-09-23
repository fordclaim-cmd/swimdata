import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  chargeAttemptLeftNoMoneyInFlight,
  invoiceDeleteBlocker,
} from "../../../supabase/functions/_shared/invoice-delete";

/**
 * AN INVOICE THAT HAS TAKEN, OR STARTED TAKING, MONEY CAN'T BE DELETED (IP-04).
 *
 * manage-invoices' delete action refused only an invoice Stripe reported paid.
 * Every cash, check or recorded card payment lives on a local invoice with no
 * stripe_invoice_id, so a sent, part-paid or paid invoice was hard-deleted and
 * its payments row was left with invoice_id null. The edit screen offered
 * Delete on all of them, to a dispatcher as well as the owner.
 *
 * The rule is now _shared/invoice-delete.ts: only an owner's draft with no
 * money on it and no payments row. A draft can have real money in flight with
 * nothing on its row to show it (an open Checkout session, an ACH debit still
 * processing), so every Stripe object that can move an invoice's money is
 * created for an issued invoice, and a definitive decline puts the draft back.
 *
 * The first half of this file pins the two decisions. The second half pins
 * that the handler and the screen actually ask them, sliced between exact
 * anchor lines. A missing anchor THROWS, so an edit that moves one turns this
 * suite red rather than quietly checking an empty string. Re-anchor it; do not
 * delete it. scripts/money-guards-wired.mjs checks the files still exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const EDIT_SCREEN = "src/pages/InvoiceCreate.tsx";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

/** Position of `needle` in `block`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

const action = (name: string, next: string) =>
  slice(read(MANAGE_INVOICES), `if (action === "${name}") {`, `if (action === "${next}") {`, MANAGE_INVOICES);

describe("invoiceDeleteBlocker: only a draft with no money on it can be deleted", () => {
  it("lets a clean draft go, with or without a payments count", () => {
    expect(invoiceDeleteBlocker({ status: "draft", amount_paid: 0 }, 0)).toBeNull();
    // The edit screen cannot count payments rows; the server always does.
    expect(invoiceDeleteBlocker({ status: "draft", amount_paid: 0 })).toBeNull();
    expect(invoiceDeleteBlocker({ status: "draft", amount_paid: null }, 0)).toBeNull();
  });

  it("refuses a sent invoice with money collected (T-invoices-office-10)", () => {
    const b = invoiceDeleteBlocker({ status: "sent", amount_paid: 2000 }, 0);
    expect(b?.code).toBe("has_payments");
    expect(b?.message).toMatch(/payments recorded against it/);
    expect(b?.message).toMatch(/Refund the payments instead/);
  });

  it("refuses a part-paid or paid invoice with a payments row (T-invoices-office-12, -13)", () => {
    expect(invoiceDeleteBlocker({ status: "partial", amount_paid: 3000 }, 1)?.code).toBe("has_payments");
    expect(invoiceDeleteBlocker({ status: "paid", amount_paid: 12000 }, 1)?.code).toBe("has_payments");
  });

  it("counts a payments row of any status, and the money statuses even at zero paid", () => {
    // A failed card attempt or a fully refunded payment still has a ledger row
    // that would be left pointing at nothing.
    expect(invoiceDeleteBlocker({ status: "draft", amount_paid: 0 }, 1)?.code).toBe("has_payments");
    expect(invoiceDeleteBlocker({ status: "refunded", amount_paid: 0 }, 0)?.code).toBe("has_payments");
    expect(invoiceDeleteBlocker({ status: "partially_refunded", amount_paid: 0 }, 0)?.code).toBe("has_payments");
    expect(invoiceDeleteBlocker({ status: "draft", amount_paid: -500 }, 0)?.code).toBe("has_payments");
  });

  it("refuses anything that is not a draft, and says what to do instead", () => {
    const sent = invoiceDeleteBlocker({ status: "sent", amount_paid: 0 }, 0);
    expect(sent?.code).toBe("not_draft");
    expect(sent?.message).toMatch(/Void it instead/);

    const voided = invoiceDeleteBlocker({ status: "void", amount_paid: 0 }, 0);
    expect(voided?.code).toBe("not_draft");
    expect(voided?.message).toMatch(/kept as a record/);

    const badDebt = invoiceDeleteBlocker({ status: "bad_debt", amount_paid: 0 }, 0);
    expect(badDebt?.code).toBe("not_draft");
    expect(badDebt?.message).toMatch(/record is kept/);
  });

  it("fails closed on a status it does not know", () => {
    for (const status of [null, undefined, "open", ""]) {
      const b = invoiceDeleteBlocker({ status, amount_paid: 0 }, 0);
      expect(b?.code, `status ${String(status)}`).toBe("not_draft");
      expect(b?.message).toBe("Only a draft invoice can be deleted.");
    }
  });

  it("ignores a payments count it was not given a real number for", () => {
    expect(invoiceDeleteBlocker({ status: "draft", amount_paid: 0 }, Number.NaN)).toBeNull();
  });
});

describe("chargeAttemptLeftNoMoneyInFlight: may an issued draft go back to draft", () => {
  it("a Checkout session that was never created leaves nothing to pay", () => {
    expect(chargeAttemptLeftNoMoneyInFlight("checkout_session", { error: new Error("boom") })).toBe(true);
    // A session URL is being handed back: it stays payable for up to 24 hours.
    expect(chargeAttemptLeftNoMoneyInFlight("checkout_session", {})).toBe(false);
  });

  it("an off-session charge that threw goes back only on a definitive decline", () => {
    expect(
      chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { error: { type: "StripeCardError" } }),
    ).toBe(true);
    expect(
      chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", {
        error: { rawType: "card_error", code: "authentication_required" },
      }),
    ).toBe(true);
    // Anything else may have gone through.
    for (const error of [{ type: "StripeConnectionError" }, new Error("timeout"), "x", null]) {
      expect(chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { error }), String(error)).toBe(false);
    }
  });

  it("an off-session charge that answered goes back only when no money started moving", () => {
    for (const status of ["requires_payment_method", "requires_action", "requires_confirmation", "canceled"]) {
      expect(chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { status }), status).toBe(true);
    }
    for (const status of ["processing", "succeeded", "requires_capture", null, undefined, "something_new"]) {
      expect(chargeAttemptLeftNoMoneyInFlight("off_session_payment_intent", { status }), String(status)).toBe(false);
    }
  });
});

describe("manage-invoices enforces the delete rule", () => {
  it("imports the shared rule", () => {
    expect(read(MANAGE_INVOICES)).toContain('from "../_shared/invoice-delete.ts"');
  });

  it("delete: owner only, counts payments, refuses before Stripe, deletes conditionally, never voids", () => {
    const block = action("delete", "update");
    const where = "manage-invoices delete";
    const owner = at(block, 'caller.role !== "owner"', where);
    at(block, '.from("payments")', where);
    const rule = at(block, "invoiceDeleteBlocker(", where);
    at(block, "status: 409", where);
    at(block, '.eq("status", "draft")', where);
    at(block, '.eq("amount_paid", 0)', where);

    const firstStripe = at(block, "stripe.invoices", where);
    expect(owner, "the owner check runs after a Stripe call").toBeLessThan(firstStripe);
    expect(rule, "the delete rule runs after a Stripe call").toBeLessThan(firstStripe);

    expect(block, "delete still voids a Stripe invoice").not.toContain("voidInvoice");
    expect(block, "delete still removes line items by hand, unchecked").not.toContain('from("invoice_line_items")');
    expect(block, "delete still removes property links by hand, unchecked").not.toContain('from("invoice_locations")');

    const localDelete = at(block, ".delete()", where);
    const stripeDelete = at(block, "stripe.invoices.del", where);
    expect(stripeDelete, "the Stripe draft is deleted before the local row is").toBeGreaterThan(localDelete);
  });

  it("delete puts the job back to complete when its last billing invoice is gone, and only after the delete landed (XC-07)", () => {
    // create moves a job to invoiced; a job whose only invoice was deleted has
    // to show Requires Invoicing again, which only 'complete' does.
    const block = action("delete", "update");
    const where = "manage-invoices delete";
    at(block, '.select("stripe_invoice_id, status, amount_paid, job_id")', where);
    const count = at(block, '.eq("job_id", inv.job_id)', where);
    at(block, '.neq("status", "void")', where);
    const jobs = at(block, '.from("jobs")', where);
    at(block, 'status: "complete"', where);
    at(block, '.eq("status", "invoiced")', where);
    at(block, '.is("deleted_at", null)', where);

    // Nothing touches the job for a refused delete or one that lost a race.
    expect(count, "the job is looked at before the invoice is deleted").toBeGreaterThan(at(block, ".delete()", where));
    expect(count, "the job is looked at before a raced delete is refused").toBeGreaterThan(at(block, 'code: "changed"', where));
    expect(jobs, "the job is written before its remaining invoices are counted").toBeGreaterThan(count);
  });

  it("the Stripe readiness checks can run before anything is written, and the client still runs them", () => {
    const src = read(MANAGE_INVOICES);
    const ready = slice(src, "const assertStripeReady = () => {", "let _stripe: Stripe | null = null;", MANAGE_INVOICES);
    const key = at(ready, "STRIPE_SECRET_KEY not configured", "assertStripeReady");
    const notConnected = at(ready, '"not_connected"', "assertStripeReady");
    const disabled = at(ready, '"charges_disabled"', "assertStripeReady");
    // money.spec's Connect refusal codes depend on this order.
    expect(key).toBeLessThan(notConnected);
    expect(notConnected).toBeLessThan(disabled);

    const proxy = slice(src, "const stripe = new Proxy(", "const releaseIssuedDrafts = async", MANAGE_INVOICES);
    at(proxy, "assertStripeReady()", "the Stripe proxy");
  });

  it("issuing drafts for a charge: Connect first, conditional on draft, and a release that only undoes its own write", () => {
    const src = read(MANAGE_INVOICES);
    const issue = slice(src, "const issueDraftsForCharge = async", "// ── CREATE INVOICE ──", MANAGE_INVOICES);
    const ready = at(issue, "assertStripeReady()", "issueDraftsForCharge");
    const update = at(issue, ".update(", "issueDraftsForCharge");
    expect(ready, "drafts are issued before a tenant without Connect is refused").toBeLessThan(update);
    at(issue, '.eq("status", "draft")', "issueDraftsForCharge");
    // The amounts ride along so a charge can tell an edit landed after it was
    // priced (invoice-writes-wired.test.ts).
    at(issue, '.select("id, updated_at', "issueDraftsForCharge");

    const release = slice(src, "const releaseIssuedDrafts = async", "const issueDraftsForCharge = async", MANAGE_INVOICES);
    at(release, '.eq("status", "sent")', "releaseIssuedDrafts");
    at(release, '.eq("amount_paid", 0)', "releaseIssuedDrafts");
    at(release, '.eq("updated_at",', "releaseIssuedDrafts");
  });

  it("every Stripe object that can move an invoice's money is created for an issued invoice", () => {
    const auto = action("auto_charge", "collect_payment");
    const autoIssue = at(auto, "issueDraftsForCharge(", "auto_charge");
    const autoCharge = at(auto, "stripe.paymentIntents.create(", "auto_charge");
    expect(autoIssue, "auto_charge charges a draft before issuing it").toBeLessThan(autoCharge);
    at(auto, "chargeAttemptLeftNoMoneyInFlight(", "auto_charge");
    at(auto, "releaseIssuedDrafts(", "auto_charge");

    const collect = action("collect_payment", "create_subscription");
    at(collect, "chargeAttemptLeftNoMoneyInFlight(", "collect_payment");
    const marks = [...collect.matchAll(/issueDraftsForCharge\(|stripe\.\w+(?:\.\w+)?\.create\(/g)];
    const moneyCreates = marks.filter((m) => /paymentIntents\.create|checkout\.sessions\.create/.test(m[0]));
    expect(moneyCreates.length, "collect_payment no longer creates both a PaymentIntent and a Checkout session").toBe(2);
    for (const create of moneyCreates) {
      const before = marks.filter((m) => (m.index ?? 0) < (create.index ?? 0));
      expect(
        before[before.length - 1]?.[0],
        `collect_payment: ${create[0]} is not preceded by issuing its drafts`,
      ).toBe("issueDraftsForCharge(");
    }
  });

  it("sync never demotes an issued invoice back to draft", () => {
    // The rule itself is _shared/invoice-sync.ts (IP-16), pinned by
    // invoice-sync.test.ts: "an issued invoice is never demoted to draft".
    // Here: sync writes nothing but that merge's patch.
    const block = action("sync", "void");
    expect(block).toMatch(/const merge = mergeStripeInvoiceSync\(/);
    const writes = [...block.matchAll(/\.update\(/g)];
    expect(writes.length, "sync writes the invoice in more than one place").toBe(1);
    expect(block).toMatch(/\.update\(\{[^}]*status: merge\.patch\.status,/);
    expect(block).not.toMatch(/status:\s*"draft"/);
  });
});

describe("the edit screen offers Delete only where the rule allows it", () => {
  it("asks the shared rule, for the owner only, at both Delete buttons", () => {
    const src = read(EDIT_SCREEN);
    expect(src).toMatch(/import \{ invoiceDeleteBlocker \} from "(\.\.\/)+supabase\/functions\/_shared\/invoice-delete"/);
    const decl = /const canDeleteInvoice =([^;]*);/.exec(src);
    expect(decl, "canDeleteInvoice is not declared").not.toBeNull();
    expect(decl![1]).toContain("isAdmin");
    expect(decl![1]).toContain("invoiceDeleteBlocker(editData");

    const sites = [...src.matchAll(/if \(deleteConfirm\) \{ handleDelete\(\); \}/g)];
    expect(sites.length, "the screen no longer has two Delete buttons").toBe(2);
    for (const site of sites) {
      const gates = [...src.slice(0, site.index).matchAll(/\{(\w+) && \(/g)];
      expect(gates[gates.length - 1]?.[1], "a Delete button is not gated on canDeleteInvoice").toBe("canDeleteInvoice");
    }
  });
});
