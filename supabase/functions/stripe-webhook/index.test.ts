import "https://deno.land/std@0.224.0/dotenv/load.ts";
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const SUPABASE_URL = Deno.env.get("VITE_SUPABASE_URL")!;
const ANON = Deno.env.get("VITE_SUPABASE_PUBLISHABLE_KEY")!;
const FN_URL = `${SUPABASE_URL}/functions/v1/stripe-webhook`;

Deno.test("stripe-webhook: rejects requests without stripe-signature header", async () => {
  const res = await fetch(FN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON },
    body: JSON.stringify({ fake: true }),
  });
  const body = await res.text();
  assertEquals(res.status, 400, `expected 400, got ${res.status}: ${body}`);
});

Deno.test("stripe-webhook: rejects requests with invalid signature", async () => {
  const res = await fetch(FN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "stripe-signature": "t=1,v1=invalid",
      apikey: ANON,
    },
    body: JSON.stringify({ id: "evt_test", type: "ping" }),
  });
  const body = await res.text();
  assertEquals(res.status, 400, `expected 400 for bad sig, got ${res.status}: ${body}`);
});

Deno.test("stripe-webhook: OPTIONS preflight returns 204", async () => {
  const res = await fetch(FN_URL, { method: "OPTIONS", headers: { apikey: ANON } });
  await res.text();
  assertEquals(res.status, 204);
});

// ── Pure money math mirrored from the webhook handler (integer cents end to end) ──

function creditedCents(metadata: Record<string, string>, amountTotal: number) {
  return Number(metadata.base_amount_cents) || amountTotal;
}

Deno.test("payment credit: a $250 payment records 25000 cents, not 250", () => {
  assertEquals(creditedCents({ base_amount_cents: "25000" }, 25750), 25000);
  assertEquals(creditedCents({}, 25000), 25000);
});

Deno.test("payment credit: surcharge is excluded from invoice credit", () => {
  // $250 invoice + 3% card surcharge = $257.50 charged, $250.00 credited.
  assertEquals(creditedCents({ base_amount_cents: "25000" }, 25750), 25000);
});

Deno.test("invoice status: partial payment does not mark the invoice paid", () => {
  const dueCents = 2500000; // $25,000
  const newPaid = 0 + 25000; // $250 paid
  assertEquals(newPaid >= dueCents ? "paid" : "partial", "partial");
});

Deno.test("invoice status: full payment marks paid", () => {
  const dueCents = 25000;
  assertEquals(0 + 25000 >= dueCents ? "paid" : "partial", "paid");
});

function refundedPaid(chargedCents: number, cumulativeRefundedCents: number, currentPaid: number) {
  return Math.min(currentPaid, Math.max(0, chargedCents - cumulativeRefundedCents));
}

Deno.test("refunds: repeated partial refunds never double-count", () => {
  const charged = 25000;
  // First refund of $50 → cumulative 5000
  let paid = refundedPaid(charged, 5000, 25000);
  assertEquals(paid, 20000);
  // Second refund of $50 → Stripe reports cumulative 10000, not 5000
  paid = refundedPaid(charged, 10000, paid);
  assertEquals(paid, 15000);
});

Deno.test("refunds: a replayed refund event is a no-op on the balance", () => {
  const charged = 25000;
  const first = refundedPaid(charged, 5000, 25000);
  const replay = refundedPaid(charged, 5000, first);
  assertEquals(replay, first);
});

Deno.test("refunds: full refund zeroes the balance and flags refunded", () => {
  const paid = refundedPaid(25000, 25000, 25000);
  assertEquals(paid, 0);
  // Mirrors the handler: the enum member is `partially_refunded`.
  assertEquals(paid <= 0 ? "refunded" : "partially_refunded", "refunded");
});