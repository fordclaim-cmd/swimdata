// Public client portal API — token-authenticated, no login required.
// One token per customer (table: client_portal_tokens) grants read access
// to that customer's invoices/quotes/appointments/requests and limited
// write access (submit request, refer friend, pay invoice).
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

// No module-level Stripe client any more. This portal is public and serves
// EVERY tenant's customers, so a single shared client would have charged all of
// them into the platform account. The client is now resolved per request from
// the customer's own company -- see getStripe() inside the handler.

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/**
 * Stripe client for the company that owns this customer.
 *
 * The portal authenticates a HOMEOWNER by link token, not a staff JWT, so the
 * tenant has to come from the customer record. Every charge raised here is the
 * pool company's revenue and must settle into their connected account.
 */
async function getStripe(customerId: string): Promise<Stripe> {
  const { data } = await supabase
    .from("customers")
    .select("company_id")
    .eq("id", customerId)
    .maybeSingle();

  const companyId = data?.company_id as string | undefined;
  if (!companyId) {
    throw new ConnectNotReadyError("not_connected", "This account cannot take payments yet.");
  }
  return await connectedStripe(supabase, companyId);
}

/**
 * Resolve a portal token to the customer AND the tenant it belongs to.
 *
 * The tenant is not incidental. This function runs with verify_jwt=false and a
 * SERVICE-ROLE client, so RLS is off entirely and every query is only as scoped
 * as the filters written on it. Anything reached from here must be constrained
 * by this company_id explicitly.
 */
async function resolveCustomer(
  token: string,
): Promise<{ customerId: string; companyId: string } | null> {
  const { data, error } = await supabase
    .from("client_portal_tokens")
    .select("customer_id, company_id, expires_at, revoked")
    .eq("token", token)
    .maybeSingle();
  if (error || !data) return null;
  if (data.revoked) return null;
  if (data.expires_at && new Date(data.expires_at).getTime() < Date.now()) return null;

  // The customer is the authority on which tenant this is; the token carries a
  // company_id too, and the two disagreeing means the row is malformed. Refuse
  // rather than pick one — under the service role a wrong guess reads across a
  // tenant boundary with nothing left to stop it.
  const { data: cust } = await supabase
    .from("customers")
    .select("company_id")
    .eq("id", data.customer_id)
    .maybeSingle();
  const companyId = cust?.company_id as string | undefined;
  if (!companyId) return null;
  if (data.company_id && data.company_id !== companyId) return null;

  // touch last_used
  supabase
    .from("client_portal_tokens")
    .update({ last_used_at: new Date().toISOString() })
    .eq("token", token)
    .then(() => {});

  return { customerId: data.customer_id as string, companyId };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const { token, action } = body as { token?: string; action?: string };
    if (!token || !action) return json({ error: "token and action required" }, 400);

    const resolved = await resolveCustomer(token);
    if (!resolved) return json({ error: "Invalid or expired link" }, 401);
    const { customerId, companyId: portalCompanyId } = resolved;

    // ── BOOTSTRAP — sidebar + company info ──
    if (action === "bootstrap") {
      const [{ data: customer }, { data: company }] = await Promise.all([
        supabase
          .from("customers")
          .select("id, name, business_name, email, phone, customer_type, address, city, state, zip")
          .eq("id", customerId)
          .single(),
        // Scoped to the token's own tenant. This had NO company filter — just
        // `.limit(1)` — under the service role, so it returned whichever
        // company_settings row came back first. With three companies in the
        // database a homeowner had a two-in-three chance of being shown another
        // pool company's name, phone, email and postal address, and the logo
        // below was then signed out of THAT tenant's storage bucket. An
        // unauthenticated link handing back a working signed URL into someone
        // else's storage is the worst shape this bug could take.
        supabase
          .from("company_settings")
          .select("company_name, phone, email, website, street1, street2, city, state, zip, logo_path")
          .eq("company_id", portalCompanyId)
          .maybeSingle(),
      ]);

      // The portal is unauthenticated, so the browser cannot sign a storage URL
      // itself — the logo has to be signed here, with the service role, or the
      // client sees an unbranded page while their logo sits in the bucket.
      let logoUrl: string | null = null;
      if (company?.logo_path) {
        const stored: string = company.logo_path;
        const slash = stored.indexOf("/");
        if (slash > 0) {
          const { data: signed } = await supabase.storage
            .from(stored.slice(0, slash))
            .createSignedUrl(stored.slice(slash + 1), 3600);
          logoUrl = signed?.signedUrl ?? null;
        }
      }

      // The connected account id goes to the browser too. Every client secret
      // this function mints is created ON the tenant's connected account
      // (bindStripeToAccount), and Stripe.js can only confirm such an intent if
      // it was loaded with the matching { stripeAccount }. Without it the
      // customer-pays leg fails with "No such payment_intent" even after Connect
      // onboarding is complete — a second, independent break behind the first.
      const { data: acct } = await supabase
        .from("companies")
        .select("stripe_connect_account_id")
        .eq("id", portalCompanyId)
        .maybeSingle();

      return json({
        customer,
        company: company ? { ...company, logo_url: logoUrl } : company,
        stripe_publishable_key: Deno.env.get("STRIPE_PUBLISHABLE_KEY") || null,
        stripe_account: acct?.stripe_connect_account_id ?? null,
      });
    }

    // ── INVOICES ──
    if (action === "list_invoices") {
      const { data } = await supabase
        .from("invoices")
        .select("id, status, amount_due, amount_paid, currency, due_date, issued_at, created_at, description")
        .eq("customer_id", customerId)
        // Drafts and voids are not the customer's business. A draft is the
        // office still working on it; a void is one that should never have
        // existed. Both were being listed, so a homeowner could see — and open —
        // an invoice nobody had decided to send them.
        // refunded / partially_refunded included. These were added to
        // invoice_status for the refund paths, and leaving them out dropped the
        // invoice out of the homeowner's portal entirely — including a
        // partially refunded one that still carries a genuine balance they are
        // expected to pay. A customer cannot pay an invoice they cannot see.
        .in("status", ["sent", "partial", "paid", "bad_debt", "refunded", "partially_refunded"])
        .order("created_at", { ascending: false })
        .limit(100);
      return json({ invoices: data || [] });
    }

    if (action === "get_invoice") {
      const { invoice_id } = body as { invoice_id?: string };
      if (!invoice_id) return json({ error: "invoice_id required" }, 400);
      const { data: invoice } = await supabase
        .from("invoices")
        .select("*, invoice_line_items(*)")
        .eq("id", invoice_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      if (!invoice) return json({ error: "Invoice not found" }, 404);

      // Get optional location info if linked. The column is `property_id` —
      // `location_id` does not exist on invoices, so the old lookup was always
      // skipped and the property address never reached the portal.
      let location: any = null;
      if (invoice.property_id) {
        const { data: loc } = await supabase
          .from("locations")
          .select("name, address, city, state, zip")
          .eq("id", invoice.property_id)
          .maybeSingle();
        location = loc;
      }
      const { data: customer } = await supabase
        .from("customers")
        .select("name, business_name, email, phone, address, city, state, zip")
        .eq("id", customerId)
        .maybeSingle();
      const remaining = (invoice.amount_due || 0) - (invoice.amount_paid || 0);
      const isPaid = invoice.status === "paid" || remaining <= 0;
      const isPastDue = !isPaid && invoice.due_date && new Date(invoice.due_date).getTime() < Date.now();
      return json({ invoice, location, customer, computed: { is_paid: isPaid, is_past_due: isPastDue, remaining } });
    }

    // ── CREATE PAYMENT INTENT ──
    if (action === "create_payment_intent") {
      const stripe = await getStripe(customerId);
      const { invoice_id, save_method, payment_method_type } = body as { invoice_id?: string; save_method?: boolean; payment_method_type?: string };
      if (!invoice_id) return json({ error: "invoice_id required" }, 400);
      const { data: invoice } = await supabase
        .from("invoices")
        .select("id, stripe_invoice_id, stripe_customer_id, customer_id, amount_due, amount_paid, currency, status")
        .eq("id", invoice_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      if (!invoice) return json({ error: "Invoice not found" }, 404);
      const remaining = (invoice.amount_due || 0) - (invoice.amount_paid || 0);
      if (remaining <= 0) return json({ error: "Invoice already paid" }, 400);

      // Make sure we have a Stripe customer
      let stripeCustomerId = invoice.stripe_customer_id;
      if (!stripeCustomerId) {
        const { data: cust } = await supabase
          .from("customers")
          .select("name, email")
          .eq("id", customerId)
          .single();
        const sc = await stripe.customers.create({ name: cust?.name, email: cust?.email || undefined });
        stripeCustomerId = sc.id;
        await supabase.from("invoices").update({ stripe_customer_id: stripeCustomerId }).eq("id", invoice_id);
      }

      // Credit-card surcharge (configurable in Admin → Settings; ACH stays fee-free)
      // Scoped by company_id, and the default is 0.
      //
      // This filtered `.eq("id", 1)`. company_settings.id is a uuid generated
      // from company_id, so Postgres answered 22P02 "invalid input syntax for
      // type uuid" — and the error was destructured away and never checked, so
      // `data` came back null and the `?? 3` fallback took over. The result: a
      // 3% card surcharge applied to every customer of every tenant, including
      // tenants who had deliberately configured none. Charging people money
      // because a query silently failed is the worst kind of default, so the
      // fallback is 0 now: no configured surcharge means no surcharge.
      const { data: ccSettings1, error: ccSettings1Err } = await supabase
        .from("company_settings")
        .select("cc_surcharge_pct")
        .eq("company_id", portalCompanyId)
        .maybeSingle();
      if (ccSettings1Err) console.error("[client-portal] surcharge lookup failed:", ccSettings1Err);
      const CC_SURCHARGE_PCT = Number(ccSettings1?.cc_surcharge_pct ?? 0) / 100;
      const method = payment_method_type === "us_bank_account" ? "us_bank_account" : "card";
      const surchargeCents = method === "card" ? Math.round(remaining * CC_SURCHARGE_PCT) : 0;
      const chargeAmount = remaining + surchargeCents;

      const intent = await stripe.paymentIntents.create({
        amount: chargeAmount,
        currency: (invoice.currency || "usd").toLowerCase(),
        customer: stripeCustomerId,
        payment_method_types: [method],
        setup_future_usage: save_method ? "off_session" : undefined,
        metadata: {
          invoice_id: invoice.id,
          source: "client_portal",
          base_amount_cents: String(remaining),
          surcharge_cents: String(surchargeCents),
        },
      });

      return json({
        client_secret: intent.client_secret,
        payment_intent_id: intent.id,
        base_amount_cents: remaining,
        surcharge_cents: surchargeCents,
        surcharge_pct: CC_SURCHARGE_PCT * 100,
        total_amount_cents: chargeAmount,
      });
    }

    // ── MARK PAID after successful Stripe Elements confirm ──
    if (action === "confirm_payment") {
      const stripe = await getStripe(customerId);
      const { payment_intent_id } = body as { payment_intent_id?: string };
      if (!payment_intent_id) return json({ error: "payment_intent_id required" }, 400);
      const intent = await stripe.paymentIntents.retrieve(payment_intent_id);
      const invoiceId = intent.metadata?.invoice_id;
      if (!invoiceId) return json({ error: "Unknown payment" }, 400);
      const { data: invoice } = await supabase
        .from("invoices")
        .select("id, company_id, customer_id, amount_due, amount_paid")
        .eq("id", invoiceId)
        .eq("customer_id", customerId)
        .maybeSingle();
      if (!invoice) return json({ error: "Invoice not found" }, 404);
      if (intent.status === "succeeded") {
        // This action is re-entrant — a refresh or a double submit calls it
        // again with the same intent. The ledger row is the guard: if this
        // intent is already booked, do nothing rather than credit it twice.
        const { data: already } = await supabase
          .from("payments")
          .select("id")
          .eq("stripe_payment_intent_id", intent.id)
          .maybeSingle();
        if (already) return json({ status: intent.status, already_recorded: true });

        // Credit only the base (invoice) amount; the surcharge is a processor
        // fee, not invoice credit.
        const baseAmount = Number(intent.metadata?.base_amount_cents) || invoice.amount_due;
        // ADD to what was already paid. This used to overwrite `amount_paid`,
        // which silently erased any earlier partial payment: a $680 invoice
        // part-paid $200 in the office, then paid off here, ended up recorded
        // as $480 paid and marked "paid" — $200 gone from the books.
        const newPaid = (invoice.amount_paid || 0) + baseAmount;
        const fullyPaid = newPaid >= (invoice.amount_due || 0);

        await supabase
          .from("invoices")
          .update({
            status: fullyPaid ? "paid" : "partial",
            amount_paid: newPaid,
            paid_at: fullyPaid ? new Date().toISOString() : null,
            stripe_payment_intent_id: intent.id,
          })
          .eq("id", invoice.id);

        // Portal payments belong in the same ledger the office screens read,
        // otherwise they never show up under Payments.
        const { error: payErr } = await supabase.from("payments").insert({
          company_id: invoice.company_id,
          invoice_id: invoice.id,
          customer_id: invoice.customer_id,
          amount_cents: intent.amount_received || baseAmount,
          net_cents: baseAmount,
          fee_cents: Number(intent.metadata?.surcharge_cents) || 0,
          method: intent.payment_method_types?.includes("us_bank_account") ? "ach" : "card",
          status: "succeeded",
          notes: "Paid by client in the customer portal",
          stripe_payment_intent_id: intent.id,
        });
        if (payErr) console.error("[client-portal] payment row insert failed", payErr);
      }
      return json({ status: intent.status });
    }

    // ── QUOTES ──
    if (action === "list_quotes") {
      const { data } = await supabase
        .from("quotes")
        .select("id, subject, status, amount_total, created_at, sent_at, location:locations(name, address, city, state, zip)")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .limit(100);
      return json({ quotes: data || [] });
    }

    // Lets a customer say no. `declined` was in the enum with nothing setting
    // it, so the only outcomes were "approved" or silence -- and silence is
    // indistinguishable from not having looked, so the office keeps chasing a
    // job the customer already decided against.
    if (action === "decline_quote") {
      const { quote_id, reason } = body as { quote_id?: string; reason?: string };
      if (!quote_id) return json({ error: "quote_id required" }, 400);

      const { data: quote } = await supabase
        .from("quotes")
        .select("id, status, company_id")
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      if (!quote) return json({ error: "Quote not found" }, 404);

      // Terminal states stay terminal. Declining an already-converted quote
      // would orphan the job that was created from it.
      if (["converted", "approved", "expired"].includes(String(quote.status))) {
        return json(
          { error: "This quote can no longer be declined. Please contact us.", code: "not_declinable" },
          409,
        );
      }
      if (quote.status === "declined") return json({ ok: true, status: "declined" });

      const { error } = await supabase
        .from("quotes")
        .update({
          status: "declined",
          declined_at: new Date().toISOString(),
          decline_reason: reason?.slice(0, 500) || null,
        })
        .eq("id", quote_id)
        .eq("customer_id", customerId);

      if (error) {
        console.error("[client-portal] decline failed", error);
        return json({ error: "Could not record your response." }, 500);
      }
      return json({ ok: true, status: "declined" });
    }

    if (action === "get_quote") {
      const { quote_id } = body as { quote_id?: string };
      if (!quote_id) return json({ error: "quote_id required" }, 400);
      const { data: quote } = await supabase
        .from("quotes")
        .select("*, quote_line_items(*)")
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      if (!quote) return json({ error: "Quote not found" }, 404);

      // Record that the customer opened it. `viewed` existed in the quote_status
      // enum from the start with nothing ever setting it, so the office had no
      // way to tell an ignored quote from an unopened one -- which is exactly
      // the signal that decides whether to follow up.
      //
      // Only advances from `sent`: a quote already approved, declined or
      // converted must not slide backwards because someone re-opened the link.
      if (quote.status === "sent") {
        const viewedAt = new Date().toISOString();
        const { error: viewErr } = await supabase
          .from("quotes")
          .update({ status: "viewed", viewed_at: viewedAt })
          .eq("id", quote_id)
          .eq("customer_id", customerId)
          .eq("status", "sent");
        // Non-fatal: failing to record a view must never stop the customer
        // reading their own quote.
        if (viewErr) console.warn("[client-portal] could not mark quote viewed", viewErr.message);
        else {
          // Patch BOTH fields on the outgoing copy. Setting only `status` made
          // the response self-contradictory -- status "viewed" alongside a null
          // viewed_at -- even though the row itself was correct.
          quote.status = "viewed";
          quote.viewed_at = viewedAt;
        }
      }
      // Compute deposit required + already paid
      let depositRequiredCents = 0;
      if (quote.deposit_mode === "deposit" && quote.deposit_value) {
        depositRequiredCents = quote.deposit_type === "percent"
          ? Math.round((quote.amount_total || 0) * Number(quote.deposit_value) / 100)
          : Math.round(Number(quote.deposit_value) * 100);
      }
      const idPrefix = quote.id.slice(0, 8).toUpperCase();
      const { data: depInv } = await supabase
        .from("invoices")
        .select("id, amount_paid, status")
        .eq("customer_id", customerId)
        .ilike("description", `%Deposit for Quote%${idPrefix}%`);
      const depositPaidCents = (depInv || []).reduce((s: number, i: any) => s + (i.amount_paid || 0), 0);
      const { data: customer } = await supabase
        .from("customers")
        .select("name, business_name, email, phone, address, city, state, zip")
        .eq("id", customerId)
        .maybeSingle();
      return json({
        quote,
        customer,
        deposit: {
          required_cents: depositRequiredCents,
          paid_cents: depositPaidCents,
          remaining_cents: Math.max(0, depositRequiredCents - depositPaidCents),
        },
      });
    }

    // ── CREATE DEPOSIT PAYMENT INTENT (for a quote) ──
    if (action === "create_deposit_payment_intent") {
      const stripe = await getStripe(customerId);
      const { quote_id, save_method, payment_method_type } = body as { quote_id?: string; save_method?: boolean; payment_method_type?: string };
      if (!quote_id) return json({ error: "quote_id required" }, 400);
      const { data: quote } = await supabase
        .from("quotes")
        .select("id, customer_id, amount_total, deposit_mode, deposit_type, deposit_value")
        .eq("id", quote_id)
        .eq("customer_id", customerId)
        .maybeSingle();
      if (!quote) return json({ error: "Quote not found" }, 404);
      if (quote.deposit_mode !== "deposit" || !quote.deposit_value)
        return json({ error: "No deposit required for this quote" }, 400);
      const required = quote.deposit_type === "percent"
        ? Math.round((quote.amount_total || 0) * Number(quote.deposit_value) / 100)
        : Math.round(Number(quote.deposit_value) * 100);
      const idPrefix = quote.id.slice(0, 8).toUpperCase();
      const { data: depInv } = await supabase
        .from("invoices")
        .select("amount_paid")
        .eq("customer_id", customerId)
        .ilike("description", `%Deposit for Quote%${idPrefix}%`);
      const paid = (depInv || []).reduce((s: number, i: any) => s + (i.amount_paid || 0), 0);
      const remaining = Math.max(0, required - paid);
      if (remaining <= 0) return json({ error: "Deposit already paid" }, 400);

      const { data: cust } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", customerId)
        .single();
      const list = cust?.email
        ? await stripe.customers.list({ email: cust.email, limit: 1 })
        : { data: [] as any[] };
      const stripeCustomerId = list.data[0]?.id
        || (await stripe.customers.create({ name: cust?.name, email: cust?.email || undefined })).id;

      // Credit-card surcharge (configurable in Admin → Settings; ACH stays fee-free)
      // Scoped by company_id, and the default is 0.
      //
      // This filtered `.eq("id", 1)`. company_settings.id is a uuid generated
      // from company_id, so Postgres answered 22P02 "invalid input syntax for
      // type uuid" — and the error was destructured away and never checked, so
      // `data` came back null and the `?? 3` fallback took over. The result: a
      // 3% card surcharge applied to every customer of every tenant, including
      // tenants who had deliberately configured none. Charging people money
      // because a query silently failed is the worst kind of default, so the
      // fallback is 0 now: no configured surcharge means no surcharge.
      const { data: ccSettings2, error: ccSettings2Err } = await supabase
        .from("company_settings")
        .select("cc_surcharge_pct")
        .eq("company_id", portalCompanyId)
        .maybeSingle();
      if (ccSettings2Err) console.error("[client-portal] surcharge lookup failed:", ccSettings2Err);
      const CC_SURCHARGE_PCT = Number(ccSettings2?.cc_surcharge_pct ?? 0) / 100;
      const method = payment_method_type === "us_bank_account" ? "us_bank_account" : "card";
      const surchargeCents = method === "card" ? Math.round(remaining * CC_SURCHARGE_PCT) : 0;
      const chargeAmount = remaining + surchargeCents;

      const intent = await stripe.paymentIntents.create({
        amount: chargeAmount,
        currency: "usd",
        customer: stripeCustomerId,
        payment_method_types: [method],
        setup_future_usage: save_method ? "off_session" : undefined,
        metadata: {
          quote_id: quote.id,
          customer_id: customerId,
          source: "client_portal_deposit",
          type: "quote_deposit",
          base_amount_cents: String(remaining),
          surcharge_cents: String(surchargeCents),
        },
        description: `Deposit for Quote #${idPrefix}`,
      });
      return json({
        client_secret: intent.client_secret,
        payment_intent_id: intent.id,
        amount: remaining,
        base_amount_cents: remaining,
        surcharge_cents: surchargeCents,
        surcharge_pct: CC_SURCHARGE_PCT * 100,
        total_amount_cents: chargeAmount,
      });
    }

    // ── CONFIRM DEPOSIT PAYMENT — record as a paid invoice ──
    if (action === "confirm_deposit_payment") {
      const stripe = await getStripe(customerId);
      const { payment_intent_id } = body as { payment_intent_id?: string };
      if (!payment_intent_id) return json({ error: "payment_intent_id required" }, 400);
      const intent = await stripe.paymentIntents.retrieve(payment_intent_id);
      if (intent.metadata?.customer_id !== customerId) return json({ error: "Mismatch" }, 403);
      if (intent.status !== "succeeded") return json({ status: intent.status });
      const quoteId = intent.metadata?.quote_id;
      const idPrefix = (quoteId || "").slice(0, 8).toUpperCase();
      // Record as a paid invoice so existing dashboards pick it up
      const baseAmount = Number(intent.metadata?.base_amount_cents) || intent.amount_received;
      // company_id is explicit and the result is CHECKED. Neither was true:
      // invoices.company_id is NOT NULL and the set_company_id trigger derives
      // it from auth_company_id(), which is null under the service role — so
      // this insert always raised, and because nothing looked at the result the
      // function still answered {status:"succeeded"}. Once Connect is onboarded
      // that means a deposit genuinely charged in Stripe and no invoice in the
      // books: money taken, nothing recorded.
      const { error: depErr } = await supabase.from("invoices").insert({
        company_id: portalCompanyId,
        customer_id: customerId,
        status: "paid",
        amount_due: baseAmount,
        amount_paid: baseAmount,
        currency: "usd",
        description: `Deposit for Quote ${idPrefix}`,
        paid_at: new Date().toISOString(),
        issued_at: new Date().toISOString(),
        stripe_customer_id: typeof intent.customer === "string" ? intent.customer : null,
      });
      if (depErr) {
        // The charge already succeeded at Stripe, so never report failure to the
        // customer — but this MUST be loud, because the money and the books have
        // diverged and only a human can reconcile it.
        console.error("[client-portal] DEPOSIT TAKEN BUT NOT RECORDED", {
          companyId: portalCompanyId, customerId, intent: intent.id, error: depErr,
        });
        return json({ status: "succeeded", recorded: false });
      }
      return json({ status: "succeeded", recorded: true });
    }

    // ── APPOINTMENTS / VISITS ──
    if (action === "list_appointments") {
      // Visits live under locations; resolve via this customer's locations
      const { data: locs } = await supabase
        .from("locations")
        .select("id, name, address, city, state, zip")
        .eq("customer_id", customerId);
      const locIds = (locs || []).map((l: any) => l.id);
      if (!locIds.length) return json({ appointments: [] });
      // visits keys its location as `property_id`; the old `location_id` filter
      // matched no column, so the Appointments tab came back empty for everyone.
      const { data: visits, error: visitsErr } = await supabase
        .from("visits")
        .select("id, scheduled_date, scheduled_time, status, notes, property_id, visit_type")
        .in("property_id", locIds)
        .order("scheduled_date", { ascending: false })
        .limit(100);
      if (visitsErr) return json({ error: visitsErr.message }, 500);
      const byLoc = new Map((locs || []).map((l: any) => [l.id, l]));
      const enriched = (visits || []).map((v: any) => ({
        ...v,
        location_id: v.property_id,
        location: byLoc.get(v.property_id) || null,
      }));
      return json({ appointments: enriched });
    }

    // ── REQUESTS ──
    if (action === "list_requests") {
      const { data } = await supabase
        .from("work_orders")
        .select("id, title, status, created_at, work_order_type, description, location:locations(name, address, city, state, zip)")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .limit(100);
      return json({ requests: data || [] });
    }

    if (action === "create_request") {
      const { title, description, work_order_type } = body as { title?: string; description?: string; work_order_type?: string };
      if (!title) return json({ error: "title required" }, 400);
      const { data, error } = await supabase
        .from("work_orders")
        .insert({
          // Explicit: the set_company_id trigger reads auth_company_id(), which
          // is null under the service role, so this insert failed outright and
          // showed the homeowner the raw trigger error.
          company_id: portalCompanyId,
          customer_id: customerId,
          title,
          description: description || null,
          work_order_type: work_order_type || "service",
          status: "new",
        })
        .select()
        .single();
      if (error) return json({ error: error.message }, 400);
      return json({ request: data });
    }

    // ── WALLET — saved Stripe payment methods ──
    if (action === "wallet") {
      // This referenced a module-level `stripe` binding that was deliberately
      // removed when Connect landed (see the note at the top of this file), so
      // the line threw ReferenceError and the action answered 500
      // "stripe is not defined". The portal's WalletView swallows it with
      // `.catch(() => setItems([]))`, so a customer with saved cards just saw an
      // empty wallet and no explanation. Resolve the tenant's client properly;
      // without Connect it raises ConnectNotReadyError and the outer catch turns
      // that into the honest 409.
      const stripe = await getStripe(customerId);
      const { data: cust } = await supabase
        .from("customers")
        .select("email")
        .eq("id", customerId)
        .single();
      if (!cust?.email) return json({ methods: [] });
      const stripeCustomers = await stripe.customers.list({ email: cust.email, limit: 1 });
      if (!stripeCustomers.data.length) return json({ methods: [] });
      const pms = await stripe.paymentMethods.list({ customer: stripeCustomers.data[0].id, type: "card" });
      const acct = await stripe.paymentMethods.list({ customer: stripeCustomers.data[0].id, type: "us_bank_account" });
      const methods = [
        ...pms.data.map((p) => ({
          id: p.id,
          type: "card",
          brand: p.card?.brand,
          last4: p.card?.last4,
          exp_month: p.card?.exp_month,
          exp_year: p.card?.exp_year,
        })),
        ...acct.data.map((p) => ({
          id: p.id,
          type: "bank",
          bank_name: p.us_bank_account?.bank_name,
          last4: p.us_bank_account?.last4,
        })),
      ];
      return json({ methods });
    }

    // ── WALLET — create SetupIntent so the client can add a payment method ──
    if (action === "create_setup_intent") {
      const stripe = await getStripe(customerId);
      const { data: cust } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", customerId)
        .single();
      if (!cust?.email) return json({ error: "Customer email required to save a payment method" }, 400);
      const list = await stripe.customers.list({ email: cust.email, limit: 1 });
      const stripeCustomerId = list.data[0]?.id
        || (await stripe.customers.create({ name: cust?.name || undefined, email: cust.email })).id;
      const si = await stripe.setupIntents.create({
        customer: stripeCustomerId,
        automatic_payment_methods: { enabled: true },
        usage: "off_session",
        metadata: { customer_id: customerId, source: "client_portal_wallet" },
      });
      return json({ client_secret: si.client_secret, setup_intent_id: si.id });
    }

    // ── WALLET — detach a saved payment method ──
    if (action === "delete_payment_method") {
      const stripe = await getStripe(customerId);
      const { payment_method_id } = body as { payment_method_id?: string };
      if (!payment_method_id) return json({ error: "payment_method_id required" }, 400);
      // Verify the PM belongs to this customer's Stripe customer
      const { data: cust } = await supabase
        .from("customers")
        .select("email")
        .eq("id", customerId)
        .single();
      if (!cust?.email) return json({ error: "Not allowed" }, 403);
      const list = await stripe.customers.list({ email: cust.email, limit: 1 });
      const stripeCustomerId = list.data[0]?.id;
      if (!stripeCustomerId) return json({ error: "Not allowed" }, 403);
      const pm = await stripe.paymentMethods.retrieve(payment_method_id);
      if (pm.customer !== stripeCustomerId) return json({ error: "Not allowed" }, 403);
      await stripe.paymentMethods.detach(payment_method_id);
      return json({ success: true });
    }

    // ── REFER A FRIEND — creates a lead ──
    if (action === "refer_friend") {
      const { friend_name, friend_phone, friend_email, notes } = body as {
        friend_name?: string; friend_phone?: string; friend_email?: string; notes?: string;
      };
      if (!friend_name) return json({ error: "friend_name required" }, 400);
      const { data: refCust } = await supabase
        .from("customers")
        .select("name, business_name")
        .eq("id", customerId)
        .single();
      const refName = refCust?.business_name || refCust?.name || "client portal";
      const { error } = await supabase.from("customers").insert({
        // Explicit company_id — same reason as the two inserts above: under the
        // service role the set_company_id trigger has no auth_company_id() to
        // read, so this failed and returned the trigger's internal text to the
        // homeowner.
        company_id: portalCompanyId,
        name: friend_name,
        phone: friend_phone || null,
        email: friend_email || null,
        notes: `Referral from ${refName}. ${notes || ""}`.trim(),
        lead_source: "referral",
        // A referral is a lead, and `status` is the customer_status enum:
        // lead, active, archived. Nothing sets it here, so the column default
        // applied; naming it keeps a referral out of the active-client list.
        status: "lead",
        lead_pipeline_status: "lead",
      });
      if (error) return json({ error: error.message }, 400);
      return json({ success: true });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[client-portal] error", msg);
    if (e instanceof ConnectNotReadyError) {
      // A homeowner is looking at this page. Say the company cannot take card
      // payments yet without exposing why -- their vendor's onboarding status
      // is not a customer's business, and "try again later" is actionable
      // enough (they can still pay by check).
      return json(
        { error: "This company is not set up to accept online payments yet.", code: e.code },
        e.status,
      );
    }
    return json({ error: msg }, 500);
  }
});