import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { isServiceRoleCaller } from "../_shared/service-role.ts";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { billedThisMonth, claimAfterFailure } from "../_shared/recurring-invoice-run.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

/**
 * Turn anything throwable into a sentence worth reading.
 *
 * Supabase rejects with a plain `{ message, code, details, hint }` object, and
 * `throw insertError` sends exactly that here. `String(err)` on it produces the
 * literal text "[object Object]" -- which, in a cron that bills customers on a
 * schedule and reports only to logs, is a failure nobody can diagnose.
 */
function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const e = err as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
    const parts = [
      typeof e.code === "string" && e.code ? e.code : null,
      typeof e.message === "string" && e.message ? e.message : null,
      typeof e.details === "string" && e.details ? e.details : null,
      typeof e.hint === "string" && e.hint ? `hint: ${e.hint}` : null,
    ].filter(Boolean);
    if (parts.length) return parts.join(" - ");
    try { return JSON.stringify(err); } catch { /* unserialisable */ }
  }
  return String(err);
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

  // Auth guard: only a company's owner or service-role (cron) can invoke
  const authHeader = req.headers.get("Authorization");

  // The scheduler calls this with the service-role key. Passing that to
  // auth.getUser() can never succeed -- it is not a user token -- so the
  // nightly invoice run 401'd every time, silently: pg_net is async, so
  // cron.job_run_details still reported "succeeded".
  if (!authHeader?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // scopeCompanyId === null means "every tenant", and only the scheduler can
  // reach it (XC-04). A person is pinned to their own company: this used to
  // admit anyone with the admin role, which every tenant's owner has, with no
  // company at all, then bill every tenant's configs and hand back their
  // errors. Owners only, the same people the old admin check let in.
  let scopeCompanyId: string | null = null;
  if (!isServiceRoleCaller(authHeader, serviceRoleKey)) {
    try {
      scopeCompanyId = (await requireTenant(req, { roles: ["owner"] })).companyId;
    } catch (err) {
      if (err instanceof TenantAuthError) {
        return new Response(
          JSON.stringify({ error: err.status === 401 ? "Unauthorized" : "Admin access required" }),
          { status: err.status === 401 ? 401 : 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      console.error("[RECURRING] caller verification failed", { error: describeError(err) });
      return new Response(JSON.stringify({ error: "Could not verify permissions" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  }

  try {
    // NO platform-account Stripe client here, on purpose. This used to build
    // one from STRIPE_SECRET_KEY and create every tenant's recurring invoice on
    // OnePolerApp's OWN account -- so a pool company's customer paid us, the
    // money sat in our balance, and the tenant's books said "collected"
    // because the invoice.paid webhook found the row by stripe_invoice_id and
    // marked it paid. _shared/stripe-connect.ts says customer money must never
    // touch the platform account, and every other charge path obeys that
    // through connectedStripe(). The client is now built per config, bound to
    // that tenant's connected account, inside the loop below.

    const now = new Date();
    const todayDay = now.getUTCDate();
    const thisMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

    console.log(`[RECURRING] Running for day ${todayDay} of month`);

    // Get all active configs for today's day, in the caller's company unless
    // the scheduler is calling.
    let cfgQuery = supabase
      .from("recurring_invoice_configs")
      .select("*, customers(name, email), locations(name, address, service_cost)")
      .eq("active", true)
      .eq("day_of_month", todayDay);
    if (scopeCompanyId) cfgQuery = cfgQuery.eq("company_id", scopeCompanyId);
    const { data: configs, error: cfgErr } = await cfgQuery;

    if (cfgErr) throw cfgErr;
    if (!configs?.length) {
      console.log("[RECURRING] No configs for today");
      return new Response(JSON.stringify({ generated: 0, skipped: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let generated = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const cfg of configs) {
      // What this pass claimed and made, so a failure knows whether it may give
      // the month back. See _shared/recurring-invoice-run.ts.
      let claimedAt: string | null = null;
      const stage = {
        stripeInvoiceCreated: false,
        stripeInvoiceRemoved: false,
        localInvoiceCreated: false,
        localInvoiceRemoved: false,
      };
      try {
        // Bind to THIS tenant's connected account. A tenant that has not
        // finished Connect onboarding cannot be invoiced through Stripe at all;
        // that is a skip with a reason, not an invoice on the wrong account.
        let stripe: Stripe;
        try {
          stripe = await connectedStripe(supabase, cfg.company_id);
        } catch (e) {
          if (e instanceof ConnectNotReadyError) {
            console.log(`[RECURRING] Skipping ${cfg.id} - company ${cfg.company_id} has no charges-enabled Connect account`);
            skipped++;
            continue;
          }
          throw e;
        }
        // Skip if already generated this month
        if (billedThisMonth(cfg.last_generated_at, thisMonthStart)) {
          console.log(`[RECURRING] Skipping ${cfg.id} - already generated this month`);
          skipped++;
          continue;
        }

        const customer = (cfg as any).customers;
        const location = (cfg as any).locations;
        if (!customer) {
          console.log(`[RECURRING] Skipping ${cfg.id} - no customer found`);
          skipped++;
          continue;
        }

        const amount = cfg.amount; // cents
        if (!amount || amount <= 0) {
          console.log(`[RECURRING] Skipping ${cfg.id} - zero amount`);
          skipped++;
          continue;
        }

        if (!customer.email) {
          // No email - can't send invoice, skip. Checked before anything is
          // claimed or asked of Stripe.
          console.log(`[RECURRING] Skipping ${cfg.id} - customer has no email`);
          skipped++;
          continue;
        }

        // Claim the month before Stripe is asked for anything. The check above
        // read last_generated_at; this writes only if it still holds that value,
        // so of two runs that overlap (the 05:30 cron and a manual call) exactly
        // one bills the customer (XC-04). It used to be stamped after the
        // invoice had gone out, and both runs billed.
        const claimAt = new Date().toISOString();
        let claim = supabase
          .from("recurring_invoice_configs")
          .update({ last_generated_at: claimAt })
          .eq("id", cfg.id)
          .eq("company_id", cfg.company_id)
          .eq("active", true);
        claim = cfg.last_generated_at == null
          ? claim.is("last_generated_at", null)
          : claim.eq("last_generated_at", cfg.last_generated_at);
        const { data: claimed, error: claimErr } = await claim.select("id");
        if (claimErr) throw claimErr;
        if (!claimed || claimed.length === 0) {
          console.log(`[RECURRING] Skipping ${cfg.id} - claimed by another run`);
          skipped++;
          continue;
        }
        claimedAt = claimAt;

        // Find or create Stripe customer
        let stripeCustomerId: string;
        const existing = await stripe.customers.list({ email: customer.email, limit: 1 });
        if (existing.data.length > 0) {
          stripeCustomerId = existing.data[0].id;
        } else {
          const sc = await stripe.customers.create({ name: customer.name, email: customer.email });
          stripeCustomerId = sc.id;
        }

        // Calculate due date (30 days from now)
        const dueDate = new Date(now.getTime() + 30 * 86400000);
        const dueDateStr = dueDate.toISOString().split("T")[0];

        // Create Stripe invoice. auto_advance is off so a draft left behind by
        // any failure below stays a draft: Stripe neither finalizes nor emails
        // it on its own. Automatic collection is switched on at the explicit
        // finalize, once the invoice is recorded here.
        const stripeInvoice = await stripe.invoices.create({
          customer: stripeCustomerId,
          collection_method: "send_invoice",
          days_until_due: 30,
          description: cfg.description || "Monthly Pool Service",
          auto_advance: false,
        });
        stage.stripeInvoiceCreated = true;

        // Add line item. The line may have landed even when the call failed,
        // and a draft with no invoice here is one the office cannot see or
        // send, so it is removed before the failure is reported.
        try {
          await stripe.invoiceItems.create({
            customer: stripeCustomerId,
            invoice: stripeInvoice.id,
            description: cfg.description || "Monthly Pool Service",
            amount,
            currency: "usd",
          });
        } catch (itemErr) {
          try {
            await stripe.invoices.del(stripeInvoice.id);
            stage.stripeInvoiceRemoved = true;
          } catch (delErr) {
            console.error(`[RECURRING] Could not delete Stripe draft ${stripeInvoice.id} after its line item was refused: ${describeError(delErr)}`);
          }
          throw itemErr;
        }

        // Save to our database
        const { data: invoice, error: insertError } = await supabase
          .from("invoices")
          .insert({
            customer_id: cfg.customer_id,
            // `invoices` has no `location_id` -- the column is `property_id`,
            // and `recurring_invoice_configs` spells it `property_id` too, so
            // `cfg.location_id` was always undefined AND the key was rejected:
            // PostgREST answered 400 PGRST204 "Could not find the 'location_id'
            // column of 'invoices' in the schema cache" for every recurring
            // invoice this cron has ever tried to record.
            property_id: cfg.property_id ?? null,
            // company_id is NOT NULL and defaults to auth_company_id(), which
            // is NULL on a service-role client (this runs from cron with no
            // user JWT). A trigger then raises 22004 "company_id is required:
            // no tenant session present and none supplied". The config row
            // already carries the tenant, so carry it across.
            company_id: cfg.company_id,
            stripe_invoice_id: stripeInvoice.id,
            stripe_customer_id: stripeCustomerId,
            status: "draft",
            amount_due: amount,
            // subtotal_cents is derived by nothing (no trigger, not generated); a writer that leaves it 0 understates the first report that sums it.
            subtotal_cents: amount,
            currency: "usd",
            due_date: dueDateStr,
            description: cfg.description || "Monthly Pool Service",
            notes: "Auto-generated recurring invoice",
          })
          .select()
          .single();

        if (insertError) {
          // With auto_advance off the Stripe draft would not bill anyone by
          // itself, but nobody in the office can see or send a draft that has
          // no invoice here. Removing it also lets the run give the month back.
          try {
            await stripe.invoices.del(stripeInvoice.id);
            stage.stripeInvoiceRemoved = true;
          } catch (delErr) {
            console.error(`[RECURRING] Could not delete Stripe draft ${stripeInvoice.id} after the invoice insert failed: ${describeError(delErr)}`);
          }
          throw insertError;
        }
        stage.localInvoiceCreated = true;

        // Save line item. Same tenant rule as the invoice above: company_id is
        // NOT NULL on invoice_line_items and the service-role default is NULL.
        // The error was also thrown away entirely, so a rejected line item left
        // an invoice with no lines and reported the run as generated.
        const { error: lineItemError } = await supabase.from("invoice_line_items").insert({
          invoice_id: invoice.id,
          company_id: cfg.company_id,
          description: cfg.description || "Monthly Pool Service",
          quantity: 1,
          unit_amount: amount,
          amount: amount,
        });
        if (lineItemError) {
          // An invoice with a total and no line under it, and a Stripe draft
          // for it. Both go, and the run reports the config.
          const { data: undone, error: undoErr } = await supabase
            .from("invoices")
            .delete()
            .eq("id", invoice.id)
            .eq("company_id", cfg.company_id)
            .eq("status", "draft")
            .select("id");
          if (undoErr) {
            console.error(`[RECURRING] Could not remove invoice ${invoice.id} after its line item was refused: ${describeError(undoErr)}`);
          } else if (undone && undone.length === 1) {
            stage.localInvoiceRemoved = true;
          }
          try {
            await stripe.invoices.del(stripeInvoice.id);
            stage.stripeInvoiceRemoved = true;
          } catch (delErr) {
            console.error(`[RECURRING] Could not delete Stripe draft ${stripeInvoice.id} after the line item was refused: ${describeError(delErr)}`);
          }
          throw lineItemError;
        }

        // Finalize and send via Stripe
        let stripeFinalized = false;
        try {
          // auto_advance on from here, so a sent invoice keeps Stripe's
          // automatic reminders as it always has.
          const finalized = await stripe.invoices.finalizeInvoice(stripeInvoice.id, { auto_advance: true });
          stripeFinalized = true;
          if (finalized.status === "open") {
            await stripe.invoices.sendInvoice(stripeInvoice.id);
          }
          const { error: sentErr } = await supabase
            .from("invoices")
            .update({
              status: finalized.status === "paid" ? "paid" : "sent",
              issued_at: new Date().toISOString(),
              amount_due: finalized.amount_due,
              amount_paid: finalized.amount_paid,
            })
            .eq("id", invoice.id)
            .eq("company_id", cfg.company_id)
            .eq("status", "draft");
          if (sentErr) {
            // Stripe has emailed the customer; the CRM still reads draft. It is
            // still counted as generated, because it was billed and emailed.
            const msg = `${cfg.id}: Stripe sent invoice ${invoice.id}, but it still reads Draft here (${describeError(sentErr)}); use Mark as: Sent on it, not Send, or the customer is emailed again`;
            console.error(`[RECURRING] ${msg}`);
            errors.push(msg);
          }
        } catch (sendErr) {
          // The invoice exists, so the month stays claimed: billing the customer
          // twice is worse than a draft the office can send. It was not sent,
          // so it is reported and not counted as generated.
          const msg = stripeFinalized
            ? `${cfg.id}: invoice ${invoice.id} was finalized at Stripe, but Stripe's send failed (${describeError(sendErr)}). It is payable at Stripe and still reads Draft here. Stripe may already have emailed it if the account emails finalized invoices, so check Stripe before sending it from the invoice`
            : `${cfg.id}: invoice ${invoice.id} was created but Stripe did not finalize it (${describeError(sendErr)}); it is a draft here and at Stripe and was not emailed. Send it from the invoice`;
          console.error(`[RECURRING] ${msg}`);
          errors.push(msg);
          continue;
        }

        console.log(`[RECURRING] Generated invoice for ${customer.name} - $${(amount / 100).toFixed(2)}`);
        generated++;
      } catch (err) {
        const msg = describeError(err);
        console.error(`[RECURRING] Error processing config ${cfg.id}: ${msg}`);
        errors.push(`${cfg.id}: ${msg}`);
        // Give the month back only when this pass left no invoice here or at
        // Stripe, and only while the claim is still this run's own. A claim that
        // never landed is not released.
        if (claimedAt && claimAfterFailure(stage) === "release") {
          const { data: released, error: releaseErr } = await supabase
            .from("recurring_invoice_configs")
            .update({ last_generated_at: cfg.last_generated_at ?? null })
            .eq("id", cfg.id)
            .eq("company_id", cfg.company_id)
            .eq("last_generated_at", claimedAt)
            .select("id");
          if (releaseErr) {
            const releaseMsg = `${cfg.id}: nothing was billed, but the month stays claimed (${describeError(releaseErr)})`;
            console.error(`[RECURRING] ${releaseMsg}`);
            errors.push(releaseMsg);
          } else if (!released || released.length === 0) {
            console.warn(`[RECURRING] ${cfg.id}: nothing was billed, and the month's claim had already changed, so it was left as it is`);
          }
        }
      }
    }

    console.log(`[RECURRING] Done: ${generated} generated, ${skipped} skipped, ${errors.length} errors`);

    return new Response(
      JSON.stringify({ generated, skipped, errors: errors.length, error_details: errors }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    const msg = describeError(error);
    console.error(`[RECURRING] Fatal error: ${msg}`);
    return new Response(JSON.stringify({ error: msg }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 500,
    });
  }
});
