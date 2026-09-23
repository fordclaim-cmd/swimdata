import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * EVERY WRITER THAT SETTLES AN ONLINE DEPOSIT ASKS WHETHER IT APPROVES THE QUOTE (QT-09).
 *
 * deposit-approval.test.ts pins the rule. The bug was wiring: the checkout
 * webhook approved only a quote still `sent` and compared one payment with the
 * whole deposit, while the PaymentIntent branch and the portal's
 * confirm_deposit_payment never approved at all. Each writer must call the
 * shared approval AFTER its ledger credit (so the ledger it reads includes this
 * payment) and before releasing the in-flight hold, on the already-recorded
 * path too, because the writer that got there first may have been one that
 * never approved.
 *
 * Each handler is sliced between exact anchors. A missing anchor THROWS, so an
 * edit that moves one turns this red rather than quietly checking an empty
 * string. scripts/money-guards-wired.mjs checks that this file runs.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const WEBHOOK = "supabase/functions/stripe-webhook/index.ts";
const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const WRITER = "supabase/functions/_shared/quote-deposit-approval.ts";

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

const count = (block: string, needle: string): number => block.split(needle).length - 1;

const APPROVE = "approveQuoteForPaidDeposit(";

const checkoutBlock = () =>
  between(read(WEBHOOK), 'case "checkout.session.completed":', 'if (metadata.type === "invoice_payment" && metadata.invoice_id)', WEBHOOK);
const intentBlock = () =>
  between(read(WEBHOOK), 'if (md.type === "quote_deposit" && md.quote_id) {', "} else if (md.invoice_id) {", WEBHOOK);
const confirmDeposit = () =>
  between(read(CLIENT_PORTAL), 'if (action === "confirm_deposit_payment")', "// ── APPOINTMENTS / VISITS ──", CLIENT_PORTAL);

describe("the deposit writers approve through the shared rule (QT-09)", () => {
  it("both functions import the shared writer", () => {
    for (const f of [WEBHOOK, CLIENT_PORTAL]) {
      expect(read(f), f).toContain('from "../_shared/quote-deposit-approval.ts"');
    }
    expect(read(WRITER)).toContain('from "./deposit-approval.ts"');
  });

  it("stripe-webhook no longer approves only a quote still in `sent`", () => {
    expect(read(WEBHOOK)).not.toContain('.eq("status", "sent")');
    // Nor from metadata: what this one payment covered is not whether the deposit is paid.
    expect(checkoutBlock()).not.toContain("Number(metadata.expected_deposit_cents)");
  });

  it("checkout.session.completed approves after the ledger credit and before the hold is released", () => {
    const block = checkoutBlock();
    const credit = at(block, "deposit_paid_cents:", "checkout");
    const approve = at(block, APPROVE, "checkout", credit);
    expect(at(block, "resolveDepositHold(", "checkout", approve)).toBeGreaterThan(approve);
    expect(count(block, APPROVE)).toBe(1);
    // Fenced to the quote row's own tenant, not to metadata.
    expect(block.slice(approve, approve + 200)).toContain("companyId: quote.company_id");
  });

  it("payment_intent.succeeded approves after the ledger credit and before the hold is released", () => {
    const block = intentBlock();
    const credit = at(block, "deposit_paid_cents:", "payment_intent");
    const approve = at(block, APPROVE, "payment_intent", credit);
    expect(at(block, "resolveDepositHold(", "payment_intent", approve)).toBeGreaterThan(approve);
    expect(count(block, APPROVE)).toBe(1);
    expect(block.slice(approve, approve + 200)).toContain("companyId: quote.company_id");
  });

  it("client-portal confirm_deposit_payment approves on the already-recorded path and after its own credit", () => {
    const block = confirmDeposit();
    expect(count(block, APPROVE)).toBe(2);
    const first = at(block, APPROVE, "confirm_deposit_payment");
    const alreadyRecorded = at(block, "already_recorded: true", "confirm_deposit_payment");
    expect(first).toBeLessThan(alreadyRecorded);
    const credit = at(block, "deposit_paid_cents: ledgerBase + baseAmount", "confirm_deposit_payment");
    const second = at(block, APPROVE, "confirm_deposit_payment", alreadyRecorded);
    expect(second).toBeGreaterThan(credit);
    expect(at(block, 'rpc("resolve_quote_deposit_hold"', "confirm_deposit_payment")).toBeGreaterThan(second);
    // A deposit that was NOT recorded approves nothing.
    const notRecorded = between(block, "if (depErr) {", "return json({ status: \"succeeded\", recorded: false });", CLIENT_PORTAL);
    expect(notRecorded).not.toContain(APPROVE);
    for (const i of [first, second]) {
      expect(block.slice(i, i + 200)).toContain("companyId: portalCompanyId");
      expect(block.slice(i, i + 200)).toContain("customerId");
    }
  });

  it("the shared writer only moves a quote still awaiting an answer, inside its own tenant", () => {
    const src = read(WRITER);
    expect(src).toContain("depositApprovesQuote(");
    const update = at(src, '.update({ status: "approved"', "writer");
    const tail = src.slice(update);
    expect(tail).toContain('.eq("company_id", ');
    expect(tail).toContain('.in("status", [...DEPOSIT_APPROVES_FROM])');
    expect(src.slice(0, update)).toContain('.eq("company_id", ');
  });
});
