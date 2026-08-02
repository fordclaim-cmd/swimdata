// Fires a one-time GA4 `book_appointment` conversion for a customer whose first
// invoice just became billable. Invoked by the public.invoices trigger via pg_net.
// Idempotent: atomically claims customers.book_reported_at (NULL -> now()) so only
// the first caller sends the MP event.
//
// DEPLOY IN LOVABLE: Cloud → Edge Functions → new function `ga-book-appointment`,
// paste this body, set Verify JWT = OFF (it does its own x-trigger-secret auth).
// Requires secrets: GA_BOOK_TRIGGER_SECRET, GA4_MEASUREMENT_ID, GA4_MP_API_SECRET
// (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are auto-injected).
import { createClient } from "npm:@supabase/supabase-js@2.57.2";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  // Shared-secret auth (function deployed with verify_jwt = false).
  const triggerSecret = Deno.env.get("GA_BOOK_TRIGGER_SECRET") ?? "";
  if (req.headers.get("x-trigger-secret") !== triggerSecret) {
    return new Response("Unauthorized", { status: 401 });
  }

  let body: { customer_id?: string; invoice_id?: string; amount_due?: number; currency?: string };
  try { body = await req.json(); } catch { return new Response("Bad JSON", { status: 400 }); }
  const { customer_id, invoice_id, amount_due, currency } = body;
  if (!customer_id) return new Response("Missing customer_id", { status: 400 });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Atomic claim: only the first caller flips NULL -> now() and gets the row back.
  const { data: claimed, error: claimErr } = await supabase
    .from("customers")
    .update({ book_reported_at: new Date().toISOString() })
    .eq("id", customer_id)
    .is("book_reported_at", null)
    .select("ga_client_id")
    .maybeSingle();

  if (claimErr) return new Response(`claim error: ${claimErr.message}`, { status: 500 });
  if (!claimed) return new Response("already reported", { status: 200 });
  const gaClientId = claimed.ga_client_id as string | null;
  if (!gaClientId) return new Response("no ga_client_id", { status: 200 });

  const measurementId = Deno.env.get("GA4_MEASUREMENT_ID")!;
  const apiSecret = Deno.env.get("GA4_MP_API_SECRET")!;
  const value = typeof amount_due === "number" ? amount_due / 100 : 0;

  const mpRes = await fetch(
    `https://www.google-analytics.com/mp/collect?measurement_id=${measurementId}&api_secret=${apiSecret}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: gaClientId,
        events: [{
          name: "book_appointment",
          params: {
            value,
            currency: (currency ?? "usd").toUpperCase(),
            transaction_id: invoice_id,
          },
        }],
      }),
    },
  );

  if (!mpRes.ok) {
    // Roll back the claim so a later invoice can retry the report.
    await supabase.from("customers")
      .update({ book_reported_at: null })
      .eq("id", customer_id);
    return new Response(`GA4 MP ${mpRes.status}: ${await mpRes.text()}`, { status: 502 });
  }

  return new Response(JSON.stringify({ ok: true, client_id: gaClientId, value }), {
    status: 200, headers: { "Content-Type": "application/json" },
  });
});
