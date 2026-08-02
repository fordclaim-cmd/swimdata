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