import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { isServiceRoleCaller } from "../_shared/service-role.ts";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";
import { publishableKey } from "../_shared/anon-key.ts";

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

  // Auth guard: only admins or service-role (cron) can invoke
  const authHeader = req.headers.get("Authorization");

  // The scheduler calls this with the service-role key. Passing that to
  // auth.getUser() below can never succeed -- it is not a user token -- so the
  // nightly invoice run 401'd every time, silently: pg_net is async, so
  // cron.job_run_details still reported "succeeded".
  if (!authHeader?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  if (!isServiceRoleCaller(authHeader, serviceRoleKey)) {
    const anonKey = publishableKey();
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authErr } = await callerClient.auth.getUser();
    if (authErr || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    // This read IS the admin gate on a money path (it generates invoices and
    // charges against them). A discarded error reads as "not an admin" — the
    // safe direction, but it reports a permission problem for what is really a
    // database problem, and the operator retries against the wrong thing.
    const { data: roleCheck, error: roleCheckErr } = await supabase
      .from("user_roles").select("role").eq("user_id", user.id).eq("role", "admin").maybeSingle();
    if (roleCheckErr) {
      console.error("[RECURRING] admin role lookup failed", { userId: user.id, error: roleCheckErr });
      return new Response(JSON.stringify({ error: "Could not verify permissions" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!roleCheck) {
      return new Response(JSON.stringify({ error: "Admin access required" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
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

    // Get all active configs for today's day
    const { data: configs, error: cfgErr } = await supabase
      .from("recurring_invoice_configs")
      .select("*, customers(name, email), locations(name, address, service_cost)")
      .eq("active", true)
      .eq("day_of_month", todayDay);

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
        if (cfg.last_generated_at && cfg.last_generated_at >= thisMonthStart) {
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

        // Find or create Stripe customer
        let stripeCustomerId: string;
        if (customer.email) {
          const existing = await stripe.customers.list({ email: customer.email, limit: 1 });
          if (existing.data.length > 0) {
            stripeCustomerId = existing.data[0].id;
          } else {
            const sc = await stripe.customers.create({ name: customer.name, email: customer.email });
            stripeCustomerId = sc.id;
          }
        } else {
          // No email - can't send invoice, skip
          console.log(`[RECURRING] Skipping ${cfg.id} - customer has no email`);
          skipped++;
          continue;
        }

        // Calculate due date (30 days from now)
        const dueDate = new Date(now.getTime() + 30 * 86400000);
        const dueDateStr = dueDate.toISOString().split("T")[0];

        // Create Stripe invoice
        const stripeInvoice = await stripe.invoices.create({
          customer: stripeCustomerId,
          collection_method: "send_invoice",
          days_until_due: 30,
          description: cfg.description || "Monthly Pool Service",
          auto_advance: true,
        });

        // Add line item
        await stripe.invoiceItems.create({
          customer: stripeCustomerId,
          invoice: stripeInvoice.id,
          description: cfg.description || "Monthly Pool Service",
          amount,
          currency: "usd",
        });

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
          // The Stripe draft already exists and auto_advance would finalize and
          // email it within the hour, billing a customer for an invoice the CRM
          // never recorded. Take it back out before reporting the failure.
          try {
            await stripe.invoices.del(stripeInvoice.id);
          } catch (delErr) {
            console.error(`[RECURRING] Could not delete Stripe draft ${stripeInvoice.id} after the invoice insert failed: ${describeError(delErr)}`);
          }
          throw insertError;
        }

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
          // about to be sent for it. Both go, and the run reports the config.
          const { error: undoErr } = await supabase
            .from("invoices")
            .delete()
            .eq("id", invoice.id)
            .eq("company_id", cfg.company_id)
            .eq("status", "draft");
          if (undoErr) {
            console.error(`[RECURRING] Could not remove invoice ${invoice.id} after its line item was refused: ${describeError(undoErr)}`);
          }
          try {
            await stripe.invoices.del(stripeInvoice.id);
          } catch (delErr) {
            console.error(`[RECURRING] Could not delete Stripe draft ${stripeInvoice.id} after the line item was refused: ${describeError(delErr)}`);
          }
          throw lineItemError;
        }

        // Finalize and send via Stripe
        try {
          const finalized = await stripe.invoices.finalizeInvoice(stripeInvoice.id);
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
            .eq("id", invoice.id);
          if (sentErr) {
            // Stripe has emailed the customer; the CRM still reads draft.
            console.error(`[RECURRING] Invoice ${invoice.id} finalized at Stripe but not recorded as sent: ${describeError(sentErr)}`);
          }
        } catch (sendErr) {
          console.log(`[RECURRING] Created invoice ${invoice.id} but failed to send: ${sendErr}`);
          // Invoice is still created as draft
        }

        // Mark as generated
        const { error: markGeneratedErr } = await supabase
          .from("recurring_invoice_configs")
          .update({ last_generated_at: new Date().toISOString() })
          .eq("id", cfg.id);
        if (markGeneratedErr) {
          // The invoice exists, but a same-day rerun would not know it. Say so
          // in the run's result rather than only in the log.
          const msg = `invoice ${invoice.id} generated but last_generated_at not saved: ${describeError(markGeneratedErr)}`;
          console.error(`[RECURRING] ${cfg.id}: ${msg}`);
          errors.push(`${cfg.id}: ${msg}`);
        }

        console.log(`[RECURRING] Generated invoice for ${customer.name} - $${(amount / 100).toFixed(2)}`);
        generated++;
      } catch (err) {
        const msg = describeError(err);
        console.error(`[RECURRING] Error processing config ${cfg.id}: ${msg}`);
        errors.push(`${cfg.id}: ${msg}`);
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
