import "https://deno.land/std@0.224.0/dotenv/load.ts";
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const SUPABASE_URL = Deno.env.get("VITE_SUPABASE_URL")!;
const ANON = Deno.env.get("VITE_SUPABASE_PUBLISHABLE_KEY")!;
const FN_URL = `${SUPABASE_URL}/functions/v1/collect-deposit`;

Deno.test("collect-deposit: OPTIONS preflight ok", async () => {
  const res = await fetch(FN_URL, { method: "OPTIONS", headers: { apikey: ANON } });
  await res.text();
  assertEquals(res.status, 200);
});

Deno.test("collect-deposit: unauthenticated caller cannot mint a checkout link", async () => {
  const res = await fetch(FN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: ANON,
      Authorization: `Bearer ${ANON}`,
    },
    body: JSON.stringify({ quote_id: "00000000-0000-0000-0000-000000000000", amount_cents: 1 }),
  });
  const body = await res.text();
  const ok = res.status === 401 || res.status === 403 || res.status === 500;
  assertEquals(ok, true, `expected auth/role rejection, got ${res.status}: ${body}`);
  assertEquals(body.includes("checkout.stripe.com"), false, "must not return a checkout URL");
});

// ── Pure amount-derivation logic mirrored from the edge function ──
function deriveCharge(
  quote: { amount_total: number; deposit_mode: string; deposit_type: string; deposit_value: number },
  requestedCents: unknown,
) {
  const totalCents = Number(quote.amount_total) || 0;
  const depositValue = Number(quote.deposit_value) || 0;
  const expected =
    quote.deposit_mode === "deposit" && depositValue > 0
      ? quote.deposit_type === "percent"
        ? Math.round((totalCents * depositValue) / 100)
        : Math.round(depositValue * 100)
      : totalCents;
  const requested = Number(requestedCents);
  const charge =
    Number.isInteger(requested) && requested > 0 && requested <= totalCents ? requested : expected;
  return { expected, charge };
}

const QUOTE = { amount_total: 500000, deposit_mode: "deposit", deposit_type: "percent", deposit_value: 20 };

Deno.test("deposit amount: derived from quote when client sends nothing", () => {
  assertEquals(deriveCharge(QUOTE, undefined).charge, 100000);
});

Deno.test("deposit amount: over-total request falls back to derived deposit", () => {
  assertEquals(deriveCharge(QUOTE, 900000).charge, 100000);
});

Deno.test("deposit amount: a $0.01 charge never satisfies the expected deposit", () => {
  const { expected, charge } = deriveCharge(QUOTE, 1);
  assertEquals(charge, 1);
  assertEquals(charge >= expected, false, "penny payment must not clear the deposit gate");
});

Deno.test("deposit amount: flat deposit value converts dollars to cents", () => {
  const flat = { amount_total: 500000, deposit_mode: "deposit", deposit_type: "flat", deposit_value: 250 };
  assertEquals(deriveCharge(flat, undefined).charge, 25000);
});

// ── "Has this quote's deposit already been paid?" ─────────────────────────────
//
// Mirrors the description filter in index.ts. Three routes record a deposit and
// each writes its own description:
//   office  (src/pages/CollectDeposit.tsx)  `Deposit for Quote #<first 8 of the id>`
//   portal  (client-portal)                 `Deposit for Quote <first 8 of the id>`
//   webhook (stripe-webhook)                `Deposit for Quote #<quote_number>`
// A description is not a key, and this is what it costs: keep this mirror in
// step with index.ts and with client-portal's depositDescriptionMatcher.
function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesQuote(quote: { id: string; quote_number: number | null }, description: string | null) {
  const idPrefix = String(quote.id).slice(0, 8).toUpperCase();
  const quoteNumberRe = quote.quote_number == null
    ? null
    : new RegExp(`#${escapeForRegExp(String(quote.quote_number))}(?!\\d)`);
  const d = (description || "").toUpperCase();
  return d.includes(idPrefix) || (quoteNumberRe !== null && quoteNumberRe.test(d));
}

const Q30 = { id: "6e9c8c35-c3bc-447b-9f4c-f24edd5a126e", quote_number: 30 };

Deno.test("deposit match: sees the webhook's quote-number format", () => {
  assertEquals(matchesQuote(Q30, "Deposit for Quote #30"), true);
});

Deno.test("deposit match: sees the office's `#<id prefix>` format", () => {
  assertEquals(matchesQuote(Q30, "Deposit for Quote #6E9C8C35"), true);
});

Deno.test("deposit match: sees the portal's bare `<id prefix>` format", () => {
  assertEquals(matchesQuote(Q30, "Deposit for Quote 6E9C8C35"), true);
});

Deno.test("deposit match: #30 does NOT swallow #302", () => {
  // Proven live on the volume tenant: with only quote #302's deposit invoice
  // present, the unanchored `.includes("#30")` this replaces reported 10000
  // cents already paid on quote #30 and refused a deposit that had never been
  // paid. Quote numbers there run 1..302, so `#1` was a prefix of 100 others.
  assertEquals(matchesQuote(Q30, "Deposit for Quote #302"), false);
  assertEquals(matchesQuote({ id: "00000000-0000-0000-0000-000000000000", quote_number: 1 }, "Deposit for Quote #100"), false);
});

Deno.test("deposit match: a quote with no number still matches on the id prefix", () => {
  const q = { id: "6e9c8c35-c3bc-447b-9f4c-f24edd5a126e", quote_number: null };
  assertEquals(matchesQuote(q, "Deposit for Quote 6E9C8C35"), true);
  assertEquals(matchesQuote(q, "Deposit for Quote #302"), false);
});
