import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * "SAVE CARD FOR FUTURE USE" KEEPS THE CARD, ON THE RIGHT CLIENT (QT-20).
 *
 * checkout-payment-method.test.ts proves the decisions. This proves the two
 * edge functions make them:
 *
 *   - collect-deposit asks Stripe to keep a card only through depositCardSave,
 *     fed with the client row it read INSIDE the tenant, and finds the Stripe
 *     customer by that row's email. body.customer_email decides nothing about
 *     where a kept card goes. A session that keeps nothing gains no params, so
 *     its idempotency fingerprint is what it was.
 *   - stripe-webhook records the card for a deposit Checkout as well as for a
 *     Collect Payment batch, through one routine, and reads the intent and the
 *     payment method on the event's connected account. With the platform key
 *     alone a Connect tenant's intent is "no such payment_intent", which is why
 *     Collect Payment's own checkbox never saved a card for a Connect tenant.
 *
 * No e2e test reaches either: they intercept collect-deposit and never see a
 * webhook.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function between(label: string, src: string, start: string, end: string): string {
  const from = src.indexOf(start);
  if (from < 0) throw new Error(`${label}: anchor not found: ${start}`);
  const to = src.indexOf(end, from + start.length);
  if (to < 0) throw new Error(`${label}: end anchor not found after ${start}: ${end}`);
  return src.slice(from, to);
}

describe("collect-deposit keeps a card only on the client on file (QT-20)", () => {
  const FN = "supabase/functions/collect-deposit/index.ts";
  const src = read(FN);
  const checkout = () => between(FN, src, "// STRIPE CHECKOUT", "return json({ url: session.url }, 200);");

  it("reads the client inside the tenant, checks the read, and does it before any Stripe customer is found", () => {
    const block = checkout();
    const payerRead = block.indexOf('.from("customers")');
    expect(payerRead).toBeGreaterThan(0);
    const read = block.slice(payerRead, block.indexOf("maybeSingle()", payerRead));
    expect(read).toContain('.select("name, email")');
    expect(read).toContain('.eq("id", state.quote.customer_id)');
    expect(read).toContain('.eq("company_id", caller.companyId)');
    expect(block).toMatch(/if \(payerErr\) \{[\s\S]*?throw new Error\("Could not read the client; no checkout was created"\)/);
    expect(payerRead).toBeLessThan(block.indexOf("customers.list("));
    // Only when a card is to be kept; a session that keeps nothing reads nothing.
    const guard = block.lastIndexOf('if (save_payment_method === true && payment_method_type === "card") {', payerRead);
    expect(guard).toBeGreaterThan(0);
    expect(block.slice(guard, payerRead)).not.toMatch(/\n\s*\}/);
  });

  it("decides the save from that row and finds the Stripe customer by its email, not the request's", () => {
    const block = checkout();
    expect(block).toMatch(/depositCardSave\(\{[\s\S]*?payer: payerRow,/);
    expect(block).toContain("customers.list({ email: cardSave.lookupEmail");
    expect(block).not.toContain("customers.list({ email: customer_email");
    expect(block).toContain("customer_email: customerId ? undefined : cardSave.lookupEmail");
    expect(block).toContain("const savePaymentMethod = cardSave.save && !!customerId;");
    expect(src).toMatch(/import \{ depositCardSave \} from "\.\.\/_shared\/checkout-payment-method\.ts";/);
  });

  it("asks Stripe to keep the card, and tells the webhook, only when it is being kept", () => {
    const block = checkout();
    expect(block.split("setup_future_usage:").length - 1).toBe(1);
    expect(block.split("save_pm:").length - 1).toBe(1);
    expect(block).toMatch(/\.\.\.\(savePaymentMethod \? \{ payment_intent_data: \{ setup_future_usage: "off_session" as const \} \} : \{\}\)/);
    expect(block).toMatch(
      /\.\.\.\(savePaymentMethod \? \{ save_pm: "1", customer_id: state\.quote\.customer_id, company_id: caller\.companyId \} : \{\}\)/,
    );
  });
});

describe("stripe-webhook records a kept card for deposits and batches, on the connected account (QT-20)", () => {
  const FN = "supabase/functions/stripe-webhook/index.ts";
  const src = read(FN);
  const routine = () => between(FN, src, "async function retainCheckoutPaymentMethod(", "\n}\n");
  const call = "await retainCheckoutPaymentMethod({ session, metadata, eventCompanyId, stripeAccount: event.account ?? null });";

  it("calls one routine from the deposit branch, after the hold is resolved, and from the batch branch", () => {
    const deposit = between(FN, src, 'if (metadata.type === "quote_deposit" && metadata.quote_id) {', 'if (metadata.type === "invoice_payment" && metadata.invoice_id) {');
    expect(deposit).toContain(call);
    expect(deposit.indexOf(call)).toBeGreaterThan(deposit.lastIndexOf('resolution: "settled"'));
    const batch = between(FN, src, 'if (metadata.type === "invoice_payment_batch") {', "// Lead autopay enrollment completed");
    expect(batch).toContain(call);
    expect(batch).not.toContain("customer_payment_methods");
  });

  it("uses the shared tenant guard and row shape, and re-reads the customer inside that tenant", () => {
    const block = routine();
    expect(block).toContain("retainPaymentMethodTenant(");
    expect(block).toContain("savedPaymentMethodRow(");
    expect(block).toContain('.eq("company_id", pmTenant)');
    expect(block).toContain('from("customer_payment_methods")');
  });

  it("reads the intent and the payment method on the event's connected account", () => {
    const block = routine();
    expect(block).toContain("const requestOptions = opts.stripeAccount ? [{ stripeAccount: opts.stripeAccount }] : [];");
    expect(block).toMatch(/paymentIntents\.retrieve\([^)]*\.\.\.requestOptions\)/);
    expect(block).toMatch(/paymentMethods\.retrieve\([^)]*\.\.\.requestOptions\)/);
    expect(src).not.toContain("paymentIntents.retrieve(session.payment_intent as string)");
    expect(src.split("paymentIntents.retrieve(").length - 1).toBe(1);
    expect(src.split("paymentMethods.retrieve(").length - 1).toBe(1);
  });
});
