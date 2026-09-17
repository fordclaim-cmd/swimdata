import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A METHOD SAVED IN THE PORTAL IS RECORDED WHERE THE OFFICE READS IT (IP-26, IP-37).
 *
 * portal-saved-method.test.ts pins the decisions. This pins that client-portal
 * still makes them, in order, where a method is saved or removed:
 *
 *   - record_saved_method judges the SetupIntent before recording anything;
 *   - the recorder reads for an existing row first, applies the type and
 *     attachment rule, and only then inserts, with an explicit company_id and
 *     autopay off;
 *   - the wallet's SetupIntent names card and US bank account instead of every
 *     method the connected account enables;
 *   - confirm_payment and confirm_deposit_payment record a method the homeowner
 *     asked to save, once the intent is known to be theirs;
 *   - removing a method in the wallet removes the office's row too;
 *   - the page reports the saved SetupIntent.
 *
 * Each file is read by path and sliced between exact anchor lines. A missing
 * anchor THROWS. Re-anchor it; do not delete it. scripts/money-guards-wired.mjs
 * checks the files still exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const PORTAL_PAGE = "src/pages/portal/ClientPortal.tsx";
// client-portal's rate-limit rules moved here in the IP-07 review.
const PORTAL_RATE_LIMITS = "supabase/functions/_shared/portal-rate-limits.ts";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

const portalAction = (action: string): string =>
  slice(read(CLIENT_PORTAL), `if (action === "${action}") {`, `if (action === "`, CLIENT_PORTAL);

/** Position of `needle` in `block`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

/** Line comments out, so prose explaining a removed call does not read as the call. */
const codeOnly = (src: string): string =>
  src
    .split("\n")
    .map((line) => {
      const i = line.indexOf("//");
      return i >= 0 && line[i - 1] !== ":" ? line.slice(0, i) : line;
    })
    .join("\n");

describe("client-portal imports the decisions", () => {
  it("from _shared/portal-saved-method.ts", () => {
    expect(read(CLIENT_PORTAL)).toContain('from "../_shared/portal-saved-method.ts"');
  });
});

describe("recordPortalSavedMethod", () => {
  const helper = () => slice(read(CLIENT_PORTAL), "async function recordPortalSavedMethod(", "/**", CLIENT_PORTAL);

  it("reads for an existing row, applies the type and attachment rule, then inserts", () => {
    const h = helper();
    const table = at(h, '.from("customer_payment_methods")', "recordPortalSavedMethod");
    const existing = at(h, '.select("id")', "recordPortalSavedMethod");
    const rule = at(h, "savedMethodRecordable(", "recordPortalSavedMethod");
    const insert = at(h, ".insert(", "recordPortalSavedMethod");
    expect(table).toBeLessThan(existing);
    expect(existing).toBeLessThan(rule);
    expect(rule).toBeLessThan(insert);
    expect(h.slice(table, existing)).not.toContain(".insert(");
  });

  it("inserts inside the tenant with autopay off and not the default", () => {
    const h = helper();
    const insert = h.slice(at(h, ".insert(", "recordPortalSavedMethod"));
    const payload = insert.slice(0, insert.indexOf("})"));
    expect(payload).toContain("company_id: args.companyId");
    expect(payload).toContain("customer_id: args.customerId");
    expect(payload).toContain("autopay_enabled: false");
    expect(payload).toContain("is_default: false");
  });
});

describe("record_saved_method", () => {
  it("judges the SetupIntent before recording", () => {
    const b = portalAction("record_saved_method");
    expect(at(b, "walletSetupIntentDecision(", "record_saved_method")).toBeLessThan(
      at(b, "recordPortalSavedMethod(", "record_saved_method"),
    );
  });

  it("is rate limited as a Stripe action", () => {
    const set = slice(read(PORTAL_RATE_LIMITS), "const STRIPE_MINTING_ACTIONS = new Set([", "]);", PORTAL_RATE_LIMITS);
    expect(set).toContain('"record_saved_method"');
  });
});

describe("create_setup_intent", () => {
  it("names the method types the wallet can list and the office can book", () => {
    const b = codeOnly(portalAction("create_setup_intent"));
    expect(b).not.toContain("automatic_payment_methods");
    expect(b).toContain("payment_method_types: [...PORTAL_SAVABLE_METHOD_TYPES]");
  });

  // A bank account saved by microdeposits ended in requires_action, which the
  // page did not report and no webhook records, so it never reached the office.
  it("offers only instantly verified bank accounts, and the card-only retry carries no bank options", () => {
    const b = codeOnly(portalAction("create_setup_intent"));
    const base = at(b, "const baseSetupParams = {", "create_setup_intent");
    const first = at(b, "const setupParams = {", "create_setup_intent");
    expect(base).toBeLessThan(first);
    expect(b.slice(base, first), "the shared params must not carry the bank options").not.toContain("payment_method_options");
    const firstParams = b.slice(first, b.indexOf("};", first));
    expect(firstParams).toContain("...baseSetupParams");
    expect(firstParams).toContain("payment_method_types: [...PORTAL_SAVABLE_METHOD_TYPES]");
    expect(firstParams).toContain('payment_method_options: portalBankPaymentOptions("us_bank_account")');
    expect(b).toContain("stripeRefusedPaymentMethodType(e)");
    expect(b).not.toContain('param.startsWith("payment_method_types")');
    const retry = at(b, 'stripe.setupIntents.create({ ...baseSetupParams, payment_method_types: ["card"] })', "create_setup_intent");
    expect(b.slice(retry, b.indexOf(";", retry))).not.toContain("payment_method_options");
  });
});

describe("the two payment confirmations", () => {
  it("confirm_payment records a method to save once the invoice is known to be this customer's", () => {
    const b = portalAction("confirm_payment");
    const decision = at(b, "paymentIntentSaveDecision(", "confirm_payment");
    expect(at(b, "if (!invoice)", "confirm_payment")).toBeLessThan(decision);
    expect(decision).toBeLessThan(at(b, 'if (intent.status === "succeeded")', "confirm_payment"));
    expect(b.slice(decision)).toContain("recordPortalSavedMethod(");
  });

  it("confirm_deposit_payment records it once the intent is known to be this customer's", () => {
    const b = portalAction("confirm_deposit_payment");
    const decision = at(b, "paymentIntentSaveDecision(", "confirm_deposit_payment");
    expect(at(b, '"Mismatch"', "confirm_deposit_payment")).toBeLessThan(decision);
    expect(b.slice(decision)).toContain("recordPortalSavedMethod(");
  });
});

describe("delete_payment_method", () => {
  it("removes the office's row after the detach, fenced to this customer in this tenant", () => {
    const b = portalAction("delete_payment_method");
    const detach = at(b, ".detach(", "delete_payment_method");
    const rows = b.slice(detach);
    const del = at(rows, '.from("customer_payment_methods")', "delete_payment_method");
    const chain = rows.slice(del, rows.indexOf(";", del));
    expect(chain).toContain(".delete()");
    expect(chain).toContain('.eq("company_id", portalCompanyId)');
    expect(chain).toContain('.eq("customer_id", customerId)');
    expect(chain).toContain('.eq("stripe_payment_method_id", payment_method_id)');
  });
});

describe("the portal wallet page", () => {
  it("reports the saved SetupIntent", () => {
    const form = slice(read(PORTAL_PAGE), "function AddPaymentMethodForm(", "function Contact(", PORTAL_PAGE);
    expect(form).toContain('"record_saved_method"');
    expect(form).toContain("setup_intent_id: setupIntent.id");
  });
});
