import "https://deno.land/std@0.224.0/dotenv/load.ts";
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const SUPABASE_URL = Deno.env.get("VITE_SUPABASE_URL")!;
const ANON = Deno.env.get("VITE_SUPABASE_PUBLISHABLE_KEY")!;
const FN_URL = `${SUPABASE_URL}/functions/v1/lead-intake`;

Deno.test("lead-intake: rejects GET requests", async () => {
  const res = await fetch(FN_URL, { method: "GET", headers: { apikey: ANON } });
  await res.text();
  assertEquals(res.status, 405);
});

Deno.test("lead-intake: rejects POST without webhook secret", async () => {
  const res = await fetch(FN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON },
    body: JSON.stringify({ name: "Test", email: "t@t.com" }),
  });
  const body = await res.text();
  assertEquals(res.status, 401, `expected 401, got ${res.status}: ${body}`);
});

Deno.test("lead-intake: rejects POST with wrong webhook secret", async () => {
  const res = await fetch(FN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: ANON,
      "x-webhook-secret": "totally-wrong-secret-value",
    },
    body: JSON.stringify({ name: "Test", email: "t@t.com" }),
  });
  await res.text();
  assertEquals(res.status, 401);
});

Deno.test("lead-intake: OPTIONS preflight ok", async () => {
  const res = await fetch(FN_URL, { method: "OPTIONS", headers: { apikey: ANON } });
  await res.text();
  assertEquals(res.status, 200);
});