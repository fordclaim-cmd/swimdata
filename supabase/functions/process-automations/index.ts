import { isServiceRoleCaller } from "../_shared/service-role.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { corsHeaders } from "https://esm.sh/@supabase/supabase-js@2.98.0/cors";
import Stripe from "https://esm.sh/stripe@18.5.0";

/*
 * process-automations
 * Called on a schedule (hourly via pg_cron).
 * 1. Auto-cancel enrollments when invoice is paid
 * 2. Auto-enroll based on trigger_type (invoice_overdue, review_request, welcome)
 * 3. Process pending steps for each enrollment
 */

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // Auth guard: admins, or the scheduler using the service-role key.
    //
    // TWO BUGS FIXED HERE, both silent:
    //
    // 1. The comment always claimed cron was allowed, but there was no
    //    service-role branch. A service-role JWT is not a USER token, so
    //    `auth.getUser()` returned no user and the cron invocation 401'd every
    //    single run. pg_cron reported "succeeded" regardless, because pg_net is
    //    async and only records that the request was queued -- so the failure
    //    was invisible from cron.job_run_details.
    //
    // 2. A request with NO Authorization header skipped the whole block and ran
    //    unauthenticated. Only the gateway's verify_jwt stood between this and
    //    an open endpoint; a guard must not depend on a config file elsewhere.
    //    It now fails closed.
    const authHeader = req.headers.get("Authorization");
    const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

    if (!bearer) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!isServiceRoleCaller(authHeader, serviceRoleKey)) {
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
      const callerClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authHeader! } },
      });
      const { data: { user }, error: authErr } = await callerClient.auth.getUser();
      if (authErr || !user) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: roleCheck } = await supabase
        .from("user_roles").select("role").eq("user_id", user.id).eq("role", "admin").maybeSingle();
      if (!roleCheck) {
        return new Response(JSON.stringify({ error: "Admin access required" }), {
          status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];

    // Get company settings once
    const { data: companySettings } = await supabase
      .from("company_settings")
      .select("company_name, website")
      .eq("id", 1)
      .maybeSingle();

    const companyName = companySettings?.company_name || "Our Team";

    // ── 1. Auto-cancel enrollments where invoice is paid ─────
    const { data: activeEnrollments } = await supabase
      .from("automation_enrollments")
      .select("id, invoice_id, invoices(status, amount_paid, amount_due)")
      .eq("status", "active")
      .not("invoice_id", "is", null);

    if (activeEnrollments) {
      for (const enrollment of activeEnrollments) {
        const invoice = (enrollment as any).invoices;
        if (invoice && (invoice.status === "paid" || invoice.amount_paid >= invoice.amount_due)) {
          await supabase
            .from("automation_enrollments")
            .update({ status: "completed", completed_at: now.toISOString() })
            .eq("id", enrollment.id);
        }
      }
    }

    // ── 2. Auto-enroll based on trigger type ─────────────────
    const { data: activeSequences } = await supabase
      .from("automation_sequences")
      .select("id, trigger_type")
      .eq("is_active", true);

    if (activeSequences) {
      for (const seq of activeSequences) {
        if (seq.trigger_type === "invoice_overdue") {
          // Enroll invoices that are overdue (due_date < today, not paid/void/draft)
          const { data: overdueInvoices } = await supabase
            .from("invoices")
            .select("id, customer_id, due_date, status")
            .lt("due_date", todayStr)
            .not("status", "in", '("paid","void","draft")')
            .gt("amount_due", 0);

          if (overdueInvoices) {
            const { data: existing } = await supabase
              .from("automation_enrollments")
              .select("invoice_id")
              .eq("sequence_id", seq.id)
              .in("status", ["active", "completed"]);

            const enrolled = new Set((existing || []).map((e: any) => e.invoice_id));

            for (const inv of overdueInvoices) {
              if (!enrolled.has(inv.id)) {
                await supabase.from("automation_enrollments").insert({
                  sequence_id: seq.id,
                  customer_id: inv.customer_id,
                  invoice_id: inv.id,
                  current_step_order: 0,
                  status: "active",
                });
              }
            }
          }
        } else if (seq.trigger_type === "review_request") {
          // Enroll customers with a recently completed visit (last 24h) who haven't been enrolled
          const yesterday = new Date(now.getTime() - 86400000).toISOString().split("T")[0];
          const { data: recentVisits } = await supabase
            .from("visits")
            .select("id, location_id, locations(customer_id)")
            .eq("status", "completed")
            .gte("completed_at", yesterday + "T00:00:00Z");

          if (recentVisits) {
            const { data: existing } = await supabase
              .from("automation_enrollments")
              .select("customer_id")
              .eq("sequence_id", seq.id)
              .in("status", ["active", "completed"]);

            const enrolled = new Set((existing || []).map((e: any) => e.customer_id));

            for (const visit of recentVisits) {
              const customerId = (visit as any).locations?.customer_id;
              if (customerId && !enrolled.has(customerId)) {
                await supabase.from("automation_enrollments").insert({
                  sequence_id: seq.id,
                  customer_id: customerId,
                  current_step_order: 0,
                  status: "active",
                });
              }
            }
          }
        } else if (seq.trigger_type === "welcome") {
          // Enroll new active customers (created in last 24h) who haven't been enrolled
          const yesterday = new Date(now.getTime() - 86400000).toISOString();
          const { data: newCustomers } = await supabase
            .from("customers")
            .select("id")
            .eq("status", "active")
            .gte("created_at", yesterday);

          if (newCustomers) {
            const { data: existing } = await supabase
              .from("automation_enrollments")
              .select("customer_id")
              .eq("sequence_id", seq.id)
              .in("status", ["active", "completed"]);

            const enrolled = new Set((existing || []).map((e: any) => e.customer_id));

            for (const cust of newCustomers) {
              if (!enrolled.has(cust.id)) {
                await supabase.from("automation_enrollments").insert({
                  sequence_id: seq.id,
                  customer_id: cust.id,
                  current_step_order: 0,
                  status: "active",
                });
              }
            }
          }
        }
      }
    }

    // ── 3. Process pending steps ─────────────────────────────
    const { data: pendingEnrollments } = await supabase
      .from("automation_enrollments")
      .select(`
        id, sequence_id, customer_id, invoice_id, current_step_order, last_step_sent_at, enrolled_at,
        customers(name, email, phone),
        invoices(invoice_number, amount_due, due_date, stripe_invoice_id, id)
      `)
      .eq("status", "active");

    // Lazy-init Stripe
    let stripe: any = null;
    const getStripe = () => {
      if (!stripe) stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") || "", { apiVersion: "2025-08-27.basil" });
      return stripe;
    };

    if (pendingEnrollments) {
      for (const enrollment of pendingEnrollments) {
        const customer = (enrollment as any).customers;
        const invoice = (enrollment as any).invoices;
        if (!customer) continue;

        // Get the current step (skip inactive steps)
        const { data: step } = await supabase
          .from("automation_steps")
          .select("*")
          .eq("sequence_id", enrollment.sequence_id)
          .eq("step_order", enrollment.current_step_order)
          .maybeSingle();

        if (!step) {
          // No more steps — complete the enrollment
          await supabase
            .from("automation_enrollments")
            .update({ status: "completed", completed_at: now.toISOString() })
            .eq("id", enrollment.id);
          continue;
        }

        // If step is inactive, skip to next
        if (!step.is_active) {
          await supabase
            .from("automation_enrollments")
            .update({ current_step_order: enrollment.current_step_order + 1 })
            .eq("id", enrollment.id);
          continue;
        }

        // Calculate fire date based on delay_reference
        let referenceDate: Date;
        if (step.delay_reference === "due_date" && invoice?.due_date) {
          referenceDate = new Date(invoice.due_date + "T00:00:00Z");
        } else if (step.delay_reference === "enrollment") {
          referenceDate = new Date(enrollment.enrolled_at);
        } else if (invoice?.due_date) {
          referenceDate = new Date(invoice.due_date + "T00:00:00Z");
        } else {
          // For non-invoice sequences (review, welcome), use enrollment date
          referenceDate = new Date(enrollment.enrolled_at);
        }

        const fireDate = new Date(referenceDate.getTime() + step.delay_days * 86400000);

        if (now < fireDate) continue; // Not time yet

        // Build template variables
        const amountFormatted = invoice ? `$${(invoice.amount_due / 100).toFixed(2)}` : "";
        const dueDateFormatted = invoice?.due_date
          ? new Date(invoice.due_date).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
          : "";

        // Resolve payment link from Stripe if available
        let paymentLink = "";
        if (invoice) {
          if (invoice.stripe_invoice_id) {
            try {
              const stripeInv = await getStripe().invoices.retrieve(invoice.stripe_invoice_id);
              if (stripeInv.hosted_invoice_url) paymentLink = stripeInv.hosted_invoice_url;
            } catch { /* fall through */ }
          }
          if (!paymentLink) {
            paymentLink = `https://swimdata-crm.vercel.app/invoices/${invoice.id}`;
          }
        }

        // Google review link
        const reviewLink = "https://g.page/r/CcgSyCrtoI7OEBM/review";

        const vars: Record<string, string> = {
          "{{customer_name}}": customer.name || "Customer",
          "{{invoice_number}}": invoice ? String(invoice.invoice_number) : "",
          "{{amount}}": amountFormatted,
          "{{due_date}}": dueDateFormatted,
          "{{payment_link}}": paymentLink,
          "{{review_link}}": reviewLink,
          "{{company_name}}": companyName,
        };

        let body = step.body_template;
        let subject = step.subject || "";
        for (const [key, val] of Object.entries(vars)) {
          body = body.replaceAll(key, val);
          subject = subject.replaceAll(key, val);
        }

        // Send based on channel
        const sent: string[] = [];

        if ((step.channel === "email" || step.channel === "both") && customer.email) {
          try {
            await supabase.rpc("enqueue_email", {
              queue_name: "transactional_emails",
              payload: {
                to: customer.email,
                subject,
                html: `<div style="font-family:sans-serif;white-space:pre-line;">${body}</div>`,
                from_name: companyName,
                purpose: "transactional",
                template_name: "automation_reminder",
              },
            });
            sent.push("email");
          } catch (e) {
            console.error("Email enqueue failed:", e);
          }
        }

        if ((step.channel === "sms" || step.channel === "both") && customer.phone) {
          const quoApiKey = Deno.env.get("QUO_API_KEY");
          if (quoApiKey) {
            try {
              // Build SMS payload with MMS image support
              const smsPayload: any = {
                from: Deno.env.get("OPENPHONE_NUMBER") || undefined,
                to: [customer.phone],
                content: body,
              };

              // Add media (MMS) if step has an image_url
              if (step.image_url) {
                smsPayload.media = [step.image_url];
              }

              const resp = await fetch("https://api.openphone.com/v1/messages", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Authorization": quoApiKey,
                },
                body: JSON.stringify(smsPayload),
              });
              if (resp.ok) sent.push("sms");
              else console.error("SMS send failed:", await resp.text());
            } catch (e) {
              console.error("SMS send error:", e);
            }
          }
        }

        // Advance to next step
        const nextStepOrder = enrollment.current_step_order + 1;
        const { data: nextStep } = await supabase
          .from("automation_steps")
          .select("id")
          .eq("sequence_id", enrollment.sequence_id)
          .gte("step_order", nextStepOrder)
          .order("step_order", { ascending: true })
          .limit(1)
          .maybeSingle();

        await supabase
          .from("automation_enrollments")
          .update({
            current_step_order: nextStep ? nextStep.id ? nextStepOrder : nextStepOrder : nextStepOrder,
            last_step_sent_at: now.toISOString(),
            ...(nextStep ? {} : { status: "completed", completed_at: now.toISOString() }),
          })
          .eq("id", enrollment.id);

        console.log(
          `Sent step ${step.step_order} (${sent.join("+") || "none"}) for enrollment ${enrollment.id} to ${customer.name}`
        );
      }
    }

    return new Response(JSON.stringify({ ok: true, processed_at: now.toISOString() }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("process-automations error:", err);
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
