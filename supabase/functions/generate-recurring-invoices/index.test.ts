import "https://deno.land/std@0.224.0/dotenv/load.ts";
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const SUPABASE_URL = Deno.env.get("VITE_SUPABASE_URL")!;
const ANON = Deno.env.get("VITE_SUPABASE_PUBLISHABLE_KEY")!;
const FN_URL = `${SUPABASE_URL}/functions/v1/generate-recurring-invoices`;

Deno.test("generate-recurring-invoices: OPTIONS preflight ok", async () => {
  const res = await fetch(FN_URL, { method: "OPTIONS", headers: { apikey: ANON } });
  await res.text();
  assertEquals(res.status, 200);
});

Deno.test("generate-recurring-invoices: non-admin caller is rejected", async () => {
  // A user-issued Bearer token with no admin role should be blocked by the auth guard.
  // Passing the anon key as a Bearer triggers the auth path; getUser() returns no user => 401.
  const res = await fetch(FN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: ANON,
      Authorization: `Bearer ${ANON}`,
    },
    body: "{}",
  });
  const body = await res.text();
  // Expect 401 (no user) or 403 (no admin role). Anything else means the guard is broken.
  const ok = res.status === 401 || res.status === 403;
  assertEquals(ok, true, `expected 401/403, got ${res.status}: ${body}`);
});