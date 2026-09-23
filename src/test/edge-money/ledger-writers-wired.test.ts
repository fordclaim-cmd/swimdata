import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE LEDGER WRITERS ACTUALLY USE THE SHARED CREDIT AND REFUND DECISIONS.
 *
 * intent-credit.test.ts and refund-ledger.test.ts pin the arithmetic. Both
 * bugs they exist for were WIRING bugs, which no pure-function test sees:
 *
 *   - IP-02: auto_charge credited the invoice and never stamped
 *     stripe_payment_intent_id or wrote a payments row, so the webhook credited
 *     the same PaymentIntent again. Its arithmetic was fine.
 *   - IP-05: charge.refunded recomputed amount_paid with min() from one charge
 *     and erased every other payment. A shared refund plan that nothing calls
 *     would leave that in place and every unit test green.
 *
 * And one rule holds the design together: a payments row for an invoice intent
 * goes in only AFTER that writer's invoice credit landed (see the header of
 * _shared/intent-credit.ts). A ledger insert reachable after a failed credit
 * turns one transient DB error into a payment that is never credited.
 *
 * Each handler is sliced between exact anchors. A missing anchor THROWS, so an
 * edit that moves one turns this red rather than quietly checking an empty
 * string. Re-anchor it; do not delete it. scripts/money-guards-wired.mjs checks
 * that this file runs.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const WEBHOOK = "supabase/functions/stripe-webhook/index.ts";
const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const PORTAL_CREDIT = "supabase/functions/_shared/portal-payment-credit.ts";
const PAYMENT_EMAILS = "supabase/functions/_shared/payment-emails.ts";

/** From the first `start` up to (not including) the first `end` after it. */
function between(src: string, start: string, end: string, where: string): string {
  const from = src.indexOf(start);
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = src.indexOf(end, from + start.length);
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return src.slice(from, to);
}

/** Position of `needle` in `block` at or after `from`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string, from = 0): number {
  const i = block.indexOf(needle, from);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

/**
 * Every `call` in `block` is followed by `then` before the next `call`: each
 * invoice refund write has its deposit un-credit, not just one of them.
 */
function eachFollowedBy(block: string, call: string, then: string, what: string): void {
  const parts = block.split(call);
  expect(parts.length - 1, `${what}: no \`${call}\``).toBeGreaterThan(0);
  parts.slice(1).forEach((after, i) => expect(after, `${what}: \`${call}\` #${i + 1} is not followed by \`${then}\``).toContain(then));
}

/**
 * How many blocks `text` opens and does not close. Measured from an `if (...) {`
 * to a later call, above zero means the call is still inside that block.
 */
function openBraces(text: string): number {
  return (text.match(/\{/g) || []).length - (text.match(/\}/g) || []).length;
}

const count = (block: string, needle: string): number => block.split(needle).length - 1;

/** The five columns every credit UPDATE takes from the shared patch, never rebuilt. */
const PATCH_FIELDS = [
  "status: patch.status",
  "amount_due: patch.amount_due",
  "amount_paid: patch.amount_paid",
  "paid_at: patch.paid_at",
  "stripe_payment_intent_id: patch.stripe_payment_intent_id",
];

const autoCharge = () => between(read(MANAGE_INVOICES), 'if (action === "auto_charge")', 'if (action === "collect_payment")', MANAGE_INVOICES);
const refundCharge = () =>
  between(read(MANAGE_INVOICES), 'if (action === "refund_charge")', 'if (action === "record_manual_refund")', MANAGE_INVOICES);
const manualRefund = () => between(read(MANAGE_INVOICES), 'if (action === "record_manual_refund")', "Unknown action", MANAGE_INVOICES);
const officeApplyRefund = () =>
  between(read(MANAGE_INVOICES), "const applyRefundToInvoice = async (", "// ── REFUND CHARGE ──", MANAGE_INVOICES);
const officeUncredit = () =>
  between(read(MANAGE_INVOICES), "const uncreditRefundedDeposit = async (", "// ── REFUND CHARGE ──", MANAGE_INVOICES);
const webhookInvoiceBranch = () => between(read(WEBHOOK), "} else if (md.invoice_id) {", "// ── Refund processed ──", WEBHOOK);
const webhookRefund = () => between(read(WEBHOOK), 'case "charge.refunded":', 'case "payment_intent.payment_failed":', WEBHOOK);
const webhookRefundHelper = () =>
  between(read(WEBHOOK), "async function applyRefundDeltaToInvoice(", "/**", WEBHOOK);
const webhookUncredit = () => between(read(WEBHOOK), "async function uncreditRefundedDeposit(", "/**", WEBHOOK);
const confirmPayment = () => between(read(CLIENT_PORTAL), 'if (action === "confirm_payment")', "// ── QUOTES ──", CLIENT_PORTAL);

describe("every ledger writer imports the shared decisions", () => {
  it("manage-invoices and stripe-webhook import intent-credit and refund-ledger; the portal goes through portal-payment-credit", () => {
    for (const f of [MANAGE_INVOICES, WEBHOOK]) {
      expect(read(f), f).toContain('from "../_shared/intent-credit.ts"');
      expect(read(f), f).toContain('from "../_shared/refund-ledger.ts"');
    }
    expect(read(CLIENT_PORTAL)).toContain('from "../_shared/portal-payment-credit.ts"');
    expect(read(PORTAL_CREDIT)).toContain('from "./intent-credit.ts"');
  });
});

describe("manage-invoices auto_charge (IP-02)", () => {
  it("tells the webhook the fee is on the invoice, and cannot mint two intents off one click", () => {
    const block = autoCharge();
    const create = block.slice(at(block, "stripe.paymentIntents.create(", "auto_charge"));
    expect(create).toContain('fee_on_invoice: "1"');
    expect(create).toContain('source: "autopay"');
    expect(create).toContain("idempotencyKey");
  });

  it("credits through the shared decision, writes the stamp, and books the ledger only after the credit", () => {
    const block = autoCharge();
    expect(block).not.toContain("amount_paid: newPaid");
    const decide = at(block, "decideIntentCredit(", "auto_charge");
    const patch = at(block, "const patch = decision.invoicePatch", "auto_charge", decide);
    for (const f of PATCH_FIELDS) expect(at(block, f, "auto_charge"), f).toBeGreaterThan(patch);
    const update = at(block, "stripe_payment_intent_id: patch.stripe_payment_intent_id", "auto_charge");
    expect(at(block, 'from("payments").insert(', "auto_charge"), "ledger row before the credit").toBeGreaterThan(update);
    expect(at(block, 'from("invoice_line_items").insert(', "auto_charge"), "fee line before the credit").toBeGreaterThan(update);
    // A compare-and-set, not a blind overwrite.
    expect(block.slice(update)).toContain('.eq("amount_paid", decision.casFrom.amount_paid)');
  });
});

describe("stripe-webhook payment_intent.succeeded, the md.invoice_id branch (IP-02)", () => {
  // Everything after the held-money branch, which writes its own row on purpose.
  const creditPath = () => {
    const branch = webhookInvoiceBranch();
    return branch.slice(at(branch, "held: notice", "webhook hold branch"));
  };

  it("reads the ledger, decides, credits, then books -- in that order", () => {
    const credit = creditPath();
    const ledgerRead = at(credit, '.eq("stripe_payment_intent_id", intent.id)', "webhook");
    const decide = at(credit, "decideIntentCredit(", "webhook");
    const patch = at(credit, "invoicePatch", "webhook");
    const insert = at(credit, 'from("payments").insert(', "webhook");
    expect(ledgerRead).toBeLessThan(decide);
    expect(decide).toBeLessThan(patch);
    expect(patch).toBeLessThan(insert);
    for (const f of PATCH_FIELDS) expect(at(credit, f, "webhook"), f).toBeLessThan(insert);
    expect(credit).toContain('surchargeOnInvoice: md.fee_on_invoice === "1"');
  });

  it("throws on a failed credit, and on one that matched no row, before any ledger insert is reachable", () => {
    const credit = creditPath();
    const failed = at(credit, "if (creditErr)", "webhook");
    const noRows = at(credit, "if (!credited || credited.length === 0)", "webhook", failed);
    const insert = at(credit, 'from("payments").insert(', "webhook", noRows);
    expect(credit.slice(failed, noRows), "a credit UPDATE error must throw").toContain("throw new Error");
    expect(credit.slice(noRows, insert), "a credit that matched no row must throw").toContain("throw new Error");
    expect(webhookInvoiceBranch()).not.toContain("Attempted on EVERY delivery");
  });
});

describe("client-portal confirm_payment (IP-02)", () => {
  it("passes the intent to the shared decision and writes the patch it returns", () => {
    const block = confirmPayment();
    const call = block.slice(at(block, "decidePortalCredit({", "confirm_payment"));
    expect(call.slice(0, call.indexOf("});"))).toContain("intentId: intent.id");
    expect(block).toContain("const patch = decision.invoicePatch");
    for (const f of PATCH_FIELDS) at(block, f, "confirm_payment");
  });

  it("answers 503 on a failed credit, and on one that matched no row, before the payments insert", () => {
    const block = confirmPayment();
    const failed = at(block, "if (creditErr)", "confirm_payment");
    const noRows = at(block, "if (!creditRows || creditRows.length === 0)", "confirm_payment", failed);
    const insert = at(block, 'from("payments").insert(', "confirm_payment", noRows);
    const returns503 = /return json\(.*, 503\);/;
    expect(block.slice(failed, noRows), "a credit UPDATE error must return before the insert").toMatch(returns503);
    expect(block.slice(noRows, insert), "a credit that matched no row must return before the insert").toMatch(returns503);
    expect(block).not.toContain("The payments row below still goes in");
  });
});

/**
 * The receipt and the office notification follow the credit. Before IP-02 the
 * webhook credited every Charge Card a second time, and that double credit was
 * what sent them. Once auto_charge stamped its own credit, the webhook found it
 * already recorded and sent nothing, so card autopay mail stopped while ACH
 * autopay, where the webhook is the only writer, kept it. The portal's own
 * credit has never sent any.
 *
 * Only one writer's compare-and-set can match for an intent, so "the writer
 * whose credit landed sends" is "sent once".
 */
describe("payment emails go out once, from the writer whose credit landed (IP-02 review)", () => {
  it("the shared sender sends the customer receipt and the office notification, and all three writers use it", () => {
    const src = read(PAYMENT_EMAILS);
    expect(src).toContain('templateName: "payment-receipt"');
    expect(src).toContain('templateName: "payment-notification-internal"');
    for (const f of [MANAGE_INVOICES, WEBHOOK, CLIENT_PORTAL]) expect(read(f), f).toContain('from "../_shared/payment-emails.ts"');
    expect(read(WEBHOOK), "the webhook keeps no copy of its own").not.toContain("async function dispatchPaymentEmails(");
  });

  it("Charge Card sends them once its own credit lands, and not when the webhook credited first", () => {
    const block = autoCharge();
    expect(count(block, "sendPaymentEmails("), "auto_charge sends from one place").toBe(1);
    const update = at(block, "stripe_payment_intent_id: patch.stripe_payment_intent_id", "auto_charge");
    const landed = at(block, "if (credited) {", "auto_charge", update);
    const send = at(block, "sendPaymentEmails(", "auto_charge");
    expect(send, "sent before its credit could have landed").toBeGreaterThan(landed);
    expect(openBraces(block.slice(landed, send)), "sent outside `if (credited)`, so also when the webhook credited").toBeGreaterThan(0);
    const already = at(block, 'if (decision.kind === "already_recorded") {', "auto_charge");
    expect(block.slice(already, at(block, "break;", "auto_charge", already))).not.toContain("sendPaymentEmails(");
  });

  it("the webhook sends them only when its own credit UPDATE matched a row", () => {
    const branch = webhookInvoiceBranch();
    const credit = branch.slice(at(branch, "held: notice", "webhook hold branch"));
    expect(count(credit, "dispatchPaymentEmails("), "the credit path sends from one place").toBe(1);
    const gate = at(credit, "if (newlyCredited) {", "webhook");
    expect(openBraces(credit.slice(gate, at(credit, "dispatchPaymentEmails(", "webhook", gate)))).toBeGreaterThan(0);
    expect(count(credit, "newlyCredited = true"), "set in one place").toBe(1);
    // After the no-rows branch, where the other writer's credit is recognised
    // and must stay silent, and not in the already-recorded branch before it.
    const otherWriter = at(credit, "by the other writer while this delivery ran", "webhook");
    expect(at(credit, "newlyCredited = true", "webhook")).toBeGreaterThan(otherWriter);
  });

  it("confirm_payment sends them after its own credit matched a row, and from nowhere else", () => {
    const block = confirmPayment();
    expect(count(block, "sendPaymentEmails("), "confirm_payment sends from one place").toBe(1);
    const noRows = at(block, "if (!creditRows || creditRows.length === 0)", "confirm_payment");
    const send = at(block, "sendPaymentEmails(", "confirm_payment");
    expect(send, "sent before the credit was known to have landed").toBeGreaterThan(noRows);
    // Every path inside the no-rows block returns, so a call after that block
    // closes runs only for a credit that matched.
    expect(openBraces(block.slice(noRows, send)), "sent inside the no-rows block").toBe(0);
    expect(send).toBeLessThan(at(block, "if (payUnrecorded)", "confirm_payment"));
  });
});

describe("stripe-webhook charge.refunded (IP-05)", () => {
  it("plans against the ledger, moves it by compare-and-set, applies only the delta, and un-credits after", () => {
    const handler = webhookRefund();
    const plan = at(handler, "planChargeRefund(", "charge.refunded");
    at(handler, "invoiceShareOfRefund(", "charge.refunded");
    const ledger = at(handler, '.eq("refunded_cents"', "charge.refunded");
    const invoice = at(handler, "applyRefundDeltaToInvoice(", "charge.refunded", ledger);
    expect(at(handler, "uncreditRefundedDeposit(", "charge.refunded")).toBeGreaterThan(plan);
    expect(at(handler, "uncreditRefundedDeposit(", "charge.refunded", invoice)).toBeGreaterThan(invoice);
    eachFollowedBy(handler, "applyRefundDeltaToInvoice(", "uncreditRefundedDeposit(", "charge.refunded");
    expect(handler).not.toMatch(/Math\.min\([^)]*amount_paid/);
  });

  it("its invoice write is a compare-and-set through the shared arithmetic", () => {
    const helper = webhookRefundHelper();
    expect(helper).toContain("invoiceAfterRefund(");
    expect(helper).toContain('.eq("amount_paid"');
    expect(helper).toContain('.eq("company_id"');
  });

  it("the quote un-credit is a compare-and-set too", () => {
    expect(webhookUncredit()).toContain('.eq("deposit_paid_cents"');
  });
});

describe("manage-invoices refund_charge and record_manual_refund (IP-05)", () => {
  it("refund_charge plans against the ledger, applies the delta, and un-credits a deposit after the invoice write", () => {
    const block = refundCharge();
    expect(block).toContain('expand: ["charge"]');
    at(block, "planChargeRefund(", "refund_charge");
    at(block, "invoiceShareOfRefund(", "refund_charge");
    at(block, '.eq("refunded_cents"', "refund_charge");
    const apply = at(block, "applyRefundToInvoice(", "refund_charge");
    expect(at(block, "uncreditRefundedDeposit(", "refund_charge", apply)).toBeGreaterThan(apply);
    eachFollowedBy(block, "applyRefundToInvoice(", "uncreditRefundedDeposit(", "refund_charge");
  });

  it("applyRefundToInvoice and the office un-credit are compare-and-set through the shared decisions", () => {
    const apply = officeApplyRefund();
    expect(apply).toContain("invoiceAfterRefund(");
    expect(apply).toContain('.eq("amount_paid"');
    const uncredit = officeUncredit();
    expect(uncredit).toContain("pickRefundedDepositQuote(");
    expect(uncredit).toContain('.eq("deposit_paid_cents"');
  });

  it("record_manual_refund never spends a Stripe charge's refundable amount", () => {
    const block = manualRefund();
    expect(block).toMatch(/select\("[^"]*stripe_charge_id[^"]*"\)/);
    expect(block).toMatch(/if \(row\.stripe_charge_id \|\| row\.stripe_payment_intent_id\) continue;/);
  });
});

describe("hosted Stripe invoices reach the payments ledger without undoing refunds (XC-06)", () => {
  const HOSTED_LEDGER = "supabase/functions/_shared/hosted-invoice-ledger.ts";
  const hostedPaid = () =>
    between(
      read(WEBHOOK),
      'if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded")',
      "return new Response(JSON.stringify({ received: true })",
      WEBHOOK,
    );
  const sync = () => between(read(MANAGE_INVOICES), 'if (action === "sync")', "// ── VOID INVOICE ──", MANAGE_INVOICES);

  it("both writers import the shared netting and the shared ledger writer", () => {
    for (const f of [MANAGE_INVOICES, WEBHOOK]) {
      expect(read(f), f).toContain('from "../_shared/hosted-invoice-payments.ts"');
      expect(read(f), f).toContain('from "../_shared/hosted-invoice-ledger.ts"');
    }
    expect(read(HOSTED_LEDGER)).toContain('from "./hosted-invoice-payments.ts"');
  });

  it("invoice.paid reads the invoice, then the ledger, then writes by compare-and-set, then books", () => {
    const block = hostedPaid();
    const select = at(block, '"id, company_id, customer_id, invoice_number, notes, amount_due, amount_paid, status"', "invoice.paid");
    const ledger = at(block, "readHostedInvoiceLedger(", "invoice.paid", select);
    const settle = at(block, "hostedInvoiceSettlement(", "invoice.paid", ledger);
    const updateAt = /\.update\(\{\s*status: settlement\.status/.exec(block.slice(settle));
    expect(updateAt, "invoice.paid: no invoice write from the settlement after it is computed").not.toBeNull();
    const update = settle + (updateAt?.index ?? 0);
    const applied = /bookHostedInvoicePayments\(supabase, "stripe-webhook", \{\s*companyId: inv\.company_id,\s*invoiceId: inv\.id,/.exec(block.slice(update));
    expect(applied, "invoice.paid: the ledger is not booked, linked to the invoice, after its compare-and-set").not.toBeNull();
    const book = update + (applied?.index ?? 0);
    const cas = block.slice(update, book);
    expect(cas).toContain('.eq("company_id", inv.company_id)');
    expect(cas).toContain('.eq("amount_paid", inv.amount_paid)');
    expect(cas).toContain('.eq("status", inv.status)');
    expect(block).not.toContain("already paid — skipping");
    expect(block).not.toContain("Math.max(");
    // A connected account's objects are read on that account.
    expect(block).toContain("stripeAccount: event.account");
    // A void invoice holds the money off the invoice, as IP-01 does for intents.
    expect(block).toContain('origin: "Stripe-hosted invoice"');
    // IP-01: held money is never linked to a void invoice. Pinned inside the hold
    // branch itself, which comes before the apply compare-and-set, so an
    // `invoiceId: null` elsewhere in the handler cannot stand in for it.
    const holdAt = at(block, 'if (settlement.kind === "hold")', "invoice.paid", settle);
    expect(holdAt, "invoice.paid: the hold branch is not before the apply compare-and-set").toBeLessThan(update);
    const holdBranch = block.slice(holdAt, update);
    expect(holdBranch).toMatch(/bookHostedInvoicePayments\(supabase, "stripe-webhook", \{\s*companyId: inv\.company_id,\s*invoiceId: null,/);
    // invoice.paid and invoice.payment_succeeded both arrive; only the delivery whose insert landed emails the office.
    expect(holdBranch).toContain("booked > 0");
  });

  it("sync nets recorded refunds before it writes, and never takes Stripe's gross as the floor", () => {
    const block = sync();
    const update = at(block, ".update({", "sync");
    // The invoice is read first, then its ledger (see ORDERING in hosted-invoice-payments.ts).
    const ledgerRead = at(block, "readHostedInvoiceLedger(", "sync", at(block, '.from("invoices")', "sync"));
    const settle = at(block, "hostedInvoiceSettlement(", "sync", ledgerRead);
    // Sync writes only the shared merge's patch (IP-16, pinned by invoice-writes-wired.test.ts),
    // and the merge is handed Stripe's figure NET of the recorded refunds, or nothing for held money.
    const merge = at(block, "mergeStripeInvoiceSync(", "sync", settle);
    expect(merge).toBeLessThan(update);
    const mergeCall = block.slice(merge, block.indexOf("});", merge));
    expect(mergeCall).toContain('amount_paid: settlement.kind === "apply" ? settlement.netStripeCents : 0,');
    expect(mergeCall).toContain("refunds_netted: true");
    expect(mergeCall, "sync hands the merge Stripe's gross").not.toContain("stripeInv.amount_paid");
    expect(block).not.toContain("Math.max(localPaid, stripeInv.amount_paid)");
    // A compare-and-set on the invoice as read: a refund or payment since moves updated_at.
    expect(block.slice(update)).toContain('.eq("updated_at", inv.updated_at)');
    const saved = at(block, "syncUpdateErr", "sync");
    expect(at(block, "bookHostedInvoicePayments(", "sync", saved)).toBeGreaterThan(saved);
    // IP-01: held money is never linked to a void invoice. The hold branch books
    // with invoice_id null and the apply branch links to this invoice.
    const hold = at(block, 'if (settlement.kind === "hold")', "sync", saved);
    const holdBranch = block.slice(hold, at(block, "} else {", "sync", hold));
    expect(holdBranch).toContain('origin: "Stripe-hosted invoice"');
    expect(holdBranch).toMatch(/bookHostedInvoicePayments\(supabase, "manage-invoices", \{\s*companyId,\s*invoiceId: null,/);
    expect(block.slice(hold)).toMatch(/\} else \{\s*await bookHostedInvoicePayments\(supabase, "manage-invoices", \{\s*companyId,\s*invoiceId: invoice_id,/);
  });

  it("the ledger writer lists the invoice's paid payments and guards on a read wider than it writes", () => {
    const src = read(HOSTED_LEDGER);
    for (const needle of ["invoicePayments.list(", 'status: "paid"', '.from("payments")', '.in("stripe_payment_intent_id"', "refunded_cents", '"23505"']) {
      expect(src, needle).toContain(needle);
    }
    const read_ = between(src, "export async function readHostedInvoiceLedger(", "export async function bookHostedInvoicePayments(", HOSTED_LEDGER);
    expect(read_).not.toContain('.eq("company_id"');
  });
});

describe("a refund gives back money the invoice never counted first (XC-06 review)", () => {
  const LEDGER_SELECT = '.select("id, amount_cents, net_cents, refunded_cents, status")';

  /**
   * Inside the compare-and-set loop: the invoice is read, THEN its ledger, and
   * only then is the delta computed. Reading the ledger first could pair a stale
   * ledger with an invoice another refund already moved, and the compare-and-set
   * would not catch it.
   */
  function ordered(helper: string, what: string): void {
    const loop = at(helper, "for (let attempt = 0;", what);
    const invoiceRead = at(helper, '.from("invoices")', what, loop);
    const ledgerRead = at(helper, '.from("payments")', what, invoiceRead);
    const select = at(helper, LEDGER_SELECT, what, ledgerRead);
    const scoped = helper.slice(select, at(helper, "unappliedLedgerCents(", what, select));
    expect(scoped, `${what}: the ledger read is not fenced to the company`).toMatch(/\.eq\("company_id", companyId\)/);
    expect(scoped, `${what}: the ledger read is not this invoice's`).toMatch(/\.eq\("invoice_id", invoiceId\)/);
    const net = at(helper, "refundDeltaNetOfUnapplied(", what, select);
    expect(at(helper, "invoiceAfterRefund(", what, net), `${what}: the invoice delta is computed before the uncounted money is taken out`).toBeGreaterThan(net);
    // Only a refund of a row linked to this invoice reads the ledger.
    expect(helper.slice(loop, ledgerRead)).toMatch(/if \(refunding\)/);
  }

  it("both writers import the shared rule", () => {
    for (const f of [MANAGE_INVOICES, WEBHOOK]) {
      const src = read(f);
      const from = src.indexOf('from "../_shared/refund-ledger.ts"');
      expect(from, f).toBeGreaterThan(0);
      const importBlock = src.slice(src.lastIndexOf("import {", from), from);
      expect(importBlock, f).toContain("unappliedLedgerCents");
      expect(importBlock, f).toContain("refundDeltaNetOfUnapplied");
    }
  });

  it("manage-invoices applyRefundToInvoice reads this invoice's ledger after the invoice, checks the error, and nets it before the write", () => {
    const helper = officeApplyRefund();
    ordered(helper, "applyRefundToInvoice");
    expect(helper).toMatch(/if \(ledgerRowsErr\) throw ledgerRowsErr;/);
  });

  it("refund_charge passes the step of the linked row it moved; an unlinked row touches no invoice, and a manual refund passes none", () => {
    const block = refundCharge();
    expect(block).toMatch(/applyRefundToInvoice\(row\.invoice_id, delta, step\)/);
    // An unlinked row is money held off an invoice: ledger only, and Stripe is
    // never asked which invoice it paid (IP-17 review).
    expect(count(block, "applyRefundToInvoice(")).toBe(1);
    expect(block).not.toContain("matchedInvoiceId");
    expect(manualRefund()).toContain("applyRefundToInvoice(inv.id, { paidDeltaCents: refundCents, dueDeltaCents: 0 })");
  });

  it("stripe-webhook applyRefundDeltaToInvoice does the same, and a failed ledger read applies nothing", () => {
    const helper = webhookRefundHelper();
    ordered(helper, "applyRefundDeltaToInvoice");
    expect(helper).toMatch(/if \(ledgerRowsErr\) \{\s*console\.error\(unapplied, \{ \.\.\.context, error: ledgerRowsErr \}\);\s*return null;/);
  });

  it("charge.refunded passes the step of the row it moved; the no-row branch passes none", () => {
    const handler = webhookRefund();
    expect(count(handler, "applyRefundDeltaToInvoice(")).toBe(2);
    expect(handler).toMatch(/applyRefundDeltaToInvoice\(\{\s*invoiceId: row\.invoice_id,[^}]*refunding: step,/);
    const noRow = handler.slice(at(handler, "── No ledger row for this charge. ──", "charge.refunded"));
    expect(noRow).not.toContain("refunding:");
  });
});
