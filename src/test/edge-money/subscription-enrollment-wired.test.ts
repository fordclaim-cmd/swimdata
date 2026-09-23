import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE ENROLLMENT INVITE IS RECORDED BY THE WEBHOOK, FOR THE TENANT THAT OWNS IT (IP-06).
 *
 * subscription-enrollment.test.ts pins the decisions. The bug was wiring:
 *
 *   - create_subscription_link sent the homeowner a Checkout session that
 *     returned to the office-only /payments page, carried its metadata on the
 *     session only, and created a new Product and Price every time;
 *   - only save_subscription_result recorded an enrollment, and only a
 *     signed-in office user landing on that page ever called it;
 *   - stripe-webhook's checkout case had no subscription branch.
 *
 * And a cross-tenant trap sits under the fix: customer_subscriptions.customer_id
 * has a plain foreign key to customers(id), not the composite tenant key, so a
 * row naming another tenant's customer would be accepted, and list_subscriptions
 * would show that customer's name and email. The recorder must read the customer
 * and property inside the event's tenant and write nothing when either is not
 * there.
 *
 * Each block is sliced between exact anchors. A missing anchor THROWS; re-anchor
 * it, do not delete it. scripts/money-guards-wired.mjs checks the files exist.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const MANAGE_INVOICES = "supabase/functions/manage-invoices/index.ts";
const WEBHOOK = "supabase/functions/stripe-webhook/index.ts";
const PAYMENTS = "src/pages/Payments.tsx";
const APP = "src/App.tsx";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

/** Position of `needle` in `block` at or after `from`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string, from = 0): number {
  const i = block.indexOf(needle, from);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

const action = (name: string, next: string) =>
  slice(read(MANAGE_INVOICES), `if (action === "${name}") {`, `if (action === "${next}") {`, MANAGE_INVOICES);

describe("the two actions that start an enrollment", () => {
  const blocks = () => ({
    create_subscription: action("create_subscription", "create_subscription_link"),
    create_subscription_link: action("create_subscription_link", "create_lead_autopay_link"),
  });

  it("tag the subscription itself, not only the session, with the invite and its tenant", () => {
    for (const [name, b] of Object.entries(blocks())) {
      const data = at(b, "subscription_data:", name);
      at(b, "SUBSCRIPTION_INVITE_TYPE", name, 0);
      at(b, "company_id: companyId", name, 0);
      expect(b.slice(data, data + 200), `${name}: subscription_data carries no metadata`).toMatch(/metadata/);
    }
  });

  it("build return URLs from the app's own origin and reuse one Price per property and amount", () => {
    for (const [name, b] of Object.entries(blocks())) {
      expect(b, name).not.toContain('req.headers.get("origin")');
      expect(b, name).not.toContain("stripe.products.create(");
      expect(b, name).not.toContain("stripe.prices.create(");
      at(b, "monthlyServicePriceId(", name);
    }
  });

  it("refuse a property that belongs to a different client, and check the price write", () => {
    for (const [name, b] of Object.entries(blocks())) {
      expect(b, name).toMatch(/\.from\("locations"\)\s*\.select\("service_cost, name, address, customer_id"\)/);
      at(b, "location.customer_id !== customer_id", name);
      expect(b, `${name}: the service_cost update does not bind its error`).toMatch(
        /const \{ error: \w+ \} = await supabase\s*\.from\("locations"\)\s*\.update\(\{ service_cost/,
      );
    }
  });

  it("send the homeowner to a page they can open, and the office back without ids in the URL", () => {
    const { create_subscription, create_subscription_link } = blocks();
    const linkSuccess = /success_url: `([^`]*)`/.exec(create_subscription_link);
    expect(linkSuccess?.[1]).toContain("/enrollment-complete");
    const officeSuccess = /success_url: `([^`]*)`/.exec(create_subscription);
    expect(officeSuccess?.[1]).toContain("sub_checkout=complete");
    expect(officeSuccess?.[1]).not.toContain("customer_id=");
    expect(officeSuccess?.[1]).not.toContain("location_id=");
  });

  it("the saved-method path tags its subscription too, since no Checkout event will", () => {
    const b = blocks().create_subscription;
    const create = at(b, "stripe.subscriptions.create(", "create_subscription");
    expect(b.slice(create, b.indexOf("});", create))).toContain("metadata: inviteMetadata");
    expect(b).toMatch(/const inviteMetadata = \{\s*type: SUBSCRIPTION_INVITE_TYPE,\s*company_id: companyId,/);
    at(b, "enrollmentFields(", "create_subscription");
  });
});

describe("the shared monthly Price helper", () => {
  it("reuses only a price whose product is active, and moves the lookup key atomically otherwise", () => {
    const src = read(MANAGE_INVOICES);
    const helper = slice(src, "const monthlyServicePriceId = async", "// ── CREATE INVOICE ──", MANAGE_INVOICES);
    at(helper, 'expand: ["data.product"]', "monthlyServicePriceId");
    at(helper, "reusableMonthlyPrice(", "monthlyServicePriceId");
    at(helper, "transfer_lookup_key: true", "monthlyServicePriceId");
    at(helper, "lookup_key:", "monthlyServicePriceId");
  });

  it("no subscription writer multiplies an undefined period any more", () => {
    const src = read(MANAGE_INVOICES);
    expect(src).not.toContain("current_period_start * 1000");
    expect(src).not.toContain("current_period_end * 1000");
  });
});

describe("stripe-webhook records the enrollment", () => {
  const recorder = () => {
    const src = read(WEBHOOK);
    const from = at(src, "async function recordSubscriptionEnrollment(", WEBHOOK);
    const to = src.indexOf("\n}\n", from);
    expect(to).toBeGreaterThan(from);
    return src.slice(from, to);
  };

  it("before the checkout case decides whether money settled", () => {
    const src = read(WEBHOOK);
    const checkout = slice(src, 'case "checkout.session.completed":', 'case "payment_intent.processing":', WEBHOOK);
    const record = at(checkout, "recordSubscriptionEnrollment(", "checkout case");
    expect(record).toBeLessThan(at(checkout, "checkoutOutcome(", "checkout case"));
    expect(checkout.slice(record - 200, record)).toContain("metadata.type === SUBSCRIPTION_INVITE_TYPE");
  });

  it("reads the customer and property inside the event's tenant and writes nothing when either is not there", () => {
    const r = recorder();
    at(r, "enrollmentFromCheckout(", "recordSubscriptionEnrollment");
    expect(r).toMatch(/\.from\("customers"\)\s*\.select\("id"\)[\s\S]*?\.eq\("company_id", companyId\)/);
    expect(r).toMatch(/\.from\("locations"\)\s*\.select\("id, customer_id"\)[\s\S]*?\.eq\("company_id", companyId\)/);
    const firstWriteTable = at(r, '.from("customer_subscriptions")', "recordSubscriptionEnrollment");
    const guard = /if \(!customer \|\| !location \|\| location\.customer_id !== customerId\) \{[\s\S]*?return;/.exec(r);
    expect(guard, "no return on a missing or mismatched customer and property").not.toBeNull();
    expect(guard!.index).toBeLessThan(firstWriteTable);
  });

  it("checks every read and write, and never saves a payment method or turns on autopay", () => {
    const r = recorder();
    const writes = [...r.matchAll(/\.(insert|update)\(/g)];
    expect(writes.length).toBeGreaterThanOrEqual(2);
    for (const w of writes) {
      const start = r.lastIndexOf("await supabase", w.index);
      const lineStart = r.lastIndexOf("\n", start);
      expect(r.slice(lineStart, start), `unchecked ${w[0]}`).toMatch(/\berror\b/);
    }
    expect(r.split("\n").filter((l) => /^\s*await supabase\b/.test(l))).toEqual([]);
    expect(r).not.toContain("customer_payment_methods");
    expect(r).not.toContain("autopay");
  });
});

describe("the pages the Checkout sessions return to", () => {
  it("Payments confirms an office enrollment and refreshes the list the webhook writes", () => {
    const src = read(PAYMENTS);
    const effect = src.slice(at(src, 'searchParams.get("sub_checkout")', PAYMENTS));
    const body = effect.slice(0, effect.indexOf("}, [searchParams"));
    at(body, '"complete"', "the sub_checkout effect");
    at(body, 'invalidateQueries({ queryKey: ["customer-subscriptions"] })', "the sub_checkout effect");
    at(body, "setTimeout(", "the sub_checkout effect");
  });

  it("App serves /enrollment-complete to anyone, outside every signed-in wrapper", () => {
    const src = read(APP);
    const route = src.split("\n").find((l) => l.includes('path="/enrollment-complete"'));
    expect(route, "no /enrollment-complete route").toBeTruthy();
    expect(route).toContain("<EnrollmentComplete />");
    expect(route).not.toMatch(/ProtectedRoute|AdminOnlyRoute|AdminManagerRoute|AppLayout/);
  });
});
