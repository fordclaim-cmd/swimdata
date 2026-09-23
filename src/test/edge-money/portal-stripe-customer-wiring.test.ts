import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * CLIENT-PORTAL RESOLVES THE HOMEOWNER'S STRIPE CUSTOMERS BY OWNERSHIP, NOT BY EMAIL (IP-46).
 *
 * portal-stripe-customer.test.ts pins the rules. This pins that client-portal
 * uses them wherever it picks a Stripe customer:
 *
 *   - the wallet, create_setup_intent, delete_payment_method and
 *     create_deposit_payment_intent call resolvePortalStripeCustomers, and none
 *     of them takes the first customer for the email any more;
 *   - delete_payment_method detaches only a method on a resolved customer;
 *   - a deposit is minted with portalDepositStripeCustomer, on a customer that
 *     decline_quote's listing (by email) reads, so a declined quote's open
 *     deposit form is always found and cancelled (QT-02);
 *   - create_payment_intent reuses a resolved customer before it creates one,
 *     and reads what is clearing on a reused one;
 *   - every Stripe customer the portal creates carries the CRM customer's id;
 *   - the resolver reads invoices newest first and answers null only on a
 *     failed read, never because there were many references.
 *
 * Each block is read by path and sliced between exact anchor lines. A missing
 * anchor THROWS. Re-anchor it; do not delete it.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const CLIENT_PORTAL = "supabase/functions/client-portal/index.ts";
const src = (): string => readFileSync(path.join(ROOT, CLIENT_PORTAL), "utf8").replace(/\r\n/g, "\n");

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(text: string, start: string, end: string, where: string): string {
  const lines = text.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

/** Line comments out, so prose explaining a removed call does not read as the call. */
const codeOnly = (text: string): string =>
  text
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
    .join("\n");

const portalAction = (action: string): string => codeOnly(slice(src(), `if (action === "${action}") {`, `if (action === "`, CLIENT_PORTAL));

function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

describe("the wallet, its setup and delete, and the deposit resolve by ownership", () => {
  for (const action of ["wallet", "create_setup_intent", "delete_payment_method", "create_deposit_payment_intent"]) {
    it(`${action} calls resolvePortalStripeCustomers and never takes the first customer for the email`, () => {
      const block = portalAction(action);
      expect(block).toContain("resolvePortalStripeCustomers(");
      expect(block).not.toContain("customers.list({ email: cust.email, limit: 1 })");
      expect(block).not.toMatch(/customers\.list\(\s*\{\s*email/);
    });
  }

  it("delete_payment_method detaches only a method on a resolved customer", () => {
    const block = portalAction("delete_payment_method");
    const check = at(block, "typeof pm.customer === \"string\"", "delete_payment_method");
    expect(block).toMatch(/owned\.some\(\(c\) => c\.id === pm\.customer\)/);
    expect(check).toBeLessThan(at(block, "stripe.paymentMethods.detach(", "delete_payment_method"));
  });

  it("the deposit is minted on a customer decline_quote's listing reads", () => {
    const block = portalAction("create_deposit_payment_intent");
    const pick = at(block, "portalDepositStripeCustomer(", "create_deposit_payment_intent");
    expect(pick).toBeLessThan(at(block, "stripe.paymentIntents.create(", "create_deposit_payment_intent"));
    const helper = slice(src(), "async function listPortalQuoteDepositIntents(", "/**", CLIENT_PORTAL);
    expect(helper, "decline's listing must still read every customer with the email").toContain("stripe.customers.list({ email");
  });
});

describe("create_payment_intent reuses the homeowner's customer", () => {
  it("resolves before it creates, and reads the intents on a reused customer", () => {
    const block = portalAction("create_payment_intent");
    const resolve = at(block, "resolvePortalStripeCustomers(", "create_payment_intent");
    expect(resolve).toBeLessThan(at(block, "stripe.customers.create(", "create_payment_intent"));
    expect(block).toMatch(/listed = reused \? await listPortalInvoiceIntents\(stripe, stripeCustomerId, invoice\) : undefined;/);
  });
});

describe("every Stripe customer the portal creates names its CRM customer", () => {
  it("passes metadata: { customer_id: customerId } on each customers.create", () => {
    const code = codeOnly(src());
    const creates = code.split("stripe.customers.create(").slice(1);
    expect(creates.length).toBeGreaterThanOrEqual(3);
    for (const rest of creates) {
      const call = rest.slice(0, rest.indexOf(")"));
      expect(call).toContain("metadata: { customer_id: customerId }");
    }
  });
});

describe("resolvePortalStripeCustomers", () => {
  const resolver = (): string => codeOnly(slice(src(), "async function resolvePortalStripeCustomers(", "/**", CLIENT_PORTAL));

  it("reads the invoices newest first and caps what it retrieves without failing", () => {
    const body = resolver();
    expect(body).toContain('.order("created_at", { ascending: false })');
    expect(body).toContain("portalReferencedIdsToRetrieve(");
    expect(body).toContain("PORTAL_STRIPE_CUSTOMER_RETRIEVE_CAP");
    expect(body).toContain("portalOwnedStripeCustomerIds(");
  });

  it("answers null only from an error branch", () => {
    const lines = resolver().split("\n");
    const nulls = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.includes("return null"));
    expect(nulls.length).toBeGreaterThan(0);
    for (const { i } of nulls) {
      // The three lines before each null: an error check, a catch, or the log
      // inside one.
      const before = lines.slice(Math.max(0, i - 3), i + 1).join("\n");
      expect(before, `a null at resolver line ${i} is not in an error branch`).toMatch(/Err\b|catch|\berror\b/);
      expect(before).not.toMatch(/\.length\s*>/);
      expect(before).not.toMatch(/dropped/);
    }
  });

  it("a Stripe customer that no longer exists is dropped rather than failing the resolution", () => {
    expect(resolver()).toContain('"resource_missing"');
  });
});
