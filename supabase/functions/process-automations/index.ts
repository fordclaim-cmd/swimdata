import { isServiceRoleCaller } from "../_shared/service-role.ts";
import { appUrl } from "../_shared/app-url.ts";
import { fillAutomationEmailHtml, fillAutomationText } from "../_shared/automation-message.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { corsHeaders } from "https://esm.sh/@supabase/supabase-js@2.98.0/cors";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";
import { publishableKey } from "../_shared/anon-key.ts";
import { pickSenderNumber, resolveOpenPhoneKey, sharedAccountDefaultSender } from "../_shared/openphone.ts";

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
      const anonKey = publishableKey();
      const callerClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authHeader! } },
      });
      const { data: { user }, error: authErr } = await callerClient.auth.getUser();
      if (authErr || !user) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      // This read IS the admin gate. A discarded error reads as "not an admin"
      // — the safe direction, but it blames the caller's permissions for a
      // database fault, which is the wrong thing to go and fix.
      const { data: roleCheck, error: roleCheckErr } = await supabase
        .from("user_roles").select("role").eq("user_id", user.id).eq("role", "admin").maybeSingle();
      if (roleCheckErr) {
        console.error("process-automations: admin role lookup failed", { userId: user.id, error: roleCheckErr });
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

    const now = new Date();
    const todayStr = now.toISOString().split("T")[0];

    // One Stripe client PER TENANT, bound to that tenant's connected account.
    // Tenant invoices live on the connected account (direct charges), so the
    // old platform-key retrieve with no Stripe-Account header answered "No
    // such invoice" on every run: the hosted invoice URL never reached a
    // reminder and the app link quietly took over. It also built the client
    // from `STRIPE_SECRET_KEY || ""`, which hid a missing key behind an opaque
    // "Neither apiKey nor config.authenticator provided". null = this tenant
    // cannot be bound (not connected, charges not enabled, no key); remembered
    // so a tenant is resolved once per sweep, not once per enrollment.
    const tenantStripe = new Map<string, Stripe | null>();
    const stripeFor = async (tenantId: string): Promise<Stripe | null> => {
      if (tenantStripe.has(tenantId)) return tenantStripe.get(tenantId)!;
      let client: Stripe | null = null;
      try {
        client = await connectedStripe(supabase, tenantId);
      } catch (err) {
        if (!(err instanceof ConnectNotReadyError)) {
          console.error("process-automations: could not resolve the tenant's Stripe account", { tenantId, error: String(err) });
        }
      }
      tenantStripe.set(tenantId, client);
      return client;
    };

    // One OpenPhone sender PER TENANT, for the same reason. The key decides
    // whose workspace a text goes out from, and this sweep used the platform's
    // one QUO_API_KEY for every company, sending from OPENPHONE_NUMBER (or from
    // nothing, which OpenPhone rejects). A company now texts only through its
    // own key, or the shared key if it owns that account. null = this tenant
    // cannot text this sweep; resolved lazily, only when an SMS step fires.
    type SmsSender = { apiKey: string; from: string };
    const resolveSmsSender = async (tenantId: string): Promise<SmsSender | null> => {
      const { data: integration, error: integrationErr } = await supabase
        .from("tenant_integrations")
        .select("config")
        .eq("company_id", tenantId)
        .eq("provider", "openphone")
        .eq("active", true)
        .limit(1)
        .maybeSingle();
      if (integrationErr) {
        console.error("process-automations: text messaging settings lookup failed", { tenantId, error: integrationErr });
        return null;
      }
      const credential = resolveOpenPhoneKey({
        companyId: tenantId,
        integrationConfig: integration?.config,
        env: Deno.env,
      });
      if (!credential.ok) {
        console.error("process-automations: SMS steps skipped, no OpenPhone key for this tenant", {
          tenantId,
          reason: credential.reason,
        });
        return null;
      }
      const res = await fetch("https://api.openphone.com/v1/phone-numbers", {
        headers: { Authorization: credential.apiKey, "Content-Type": "application/json" },
      });
      if (!res.ok) {
        console.error("process-automations: OpenPhone phone-numbers failed", {
          tenantId,
          status: res.status,
          body: await res.text(),
        });
        return null;
      }
      const numbers = await res.json();
      const preferred = sharedAccountDefaultSender(credential.source, Deno.env);
      const pick = pickSenderNumber(numbers?.data, preferred);
      if (!pick.ok) {
        if (pick.reason === "not_on_account") {
          // Named, so a bad secret reads as misconfiguration rather than as
          // automations that quietly stopped texting.
          console.error(
            "process-automations: the configured default SMS sender is not a number on the shared OpenPhone account",
            { tenantId, configuredSender: preferred },
          );
        } else {
          console.error("process-automations: the tenant's OpenPhone account has no numbers", { tenantId });
        }
        return null;
      }
      return { apiKey: credential.apiKey, from: pick.from };
    };
    const tenantSms = new Map<string, SmsSender | null>();
    const smsSenderFor = async (tenantId: string): Promise<SmsSender | null> => {
      if (tenantSms.has(tenantId)) return tenantSms.get(tenantId)!;
      let sender: SmsSender | null = null;
      try {
        sender = await resolveSmsSender(tenantId);
      } catch (err) {
        console.error("process-automations: could not resolve the tenant's SMS sender", { tenantId, error: String(err) });
      }
      tenantSms.set(tenantId, sender);
      return sender;
    };

    // This is a platform-wide cron on a SERVICE-ROLE client, so RLS is off and
    // nothing scopes a query except the query itself. Sweeping every tenant is
    // the right shape for this job; issuing ONE query across all of them was
    // not. It mixed every company's enrollments, invoices, visits and customers
    // into a single pass — and PostgREST's 1000-row cap then made *which*
    // tenants got processed a function of row order.
    //
    // So: loop per company, fence every read with .eq("company_id", ...), and
    // pass company_id explicitly on every insert. That last part is not
    // optional — these columns are NOT NULL and default to auth_company_id(),
    // which is NULL under the service role, so an insert that omits it fails.
    const { data: companies, error: companiesError } = await supabase
      .from("companies")
      .select("id, name");
    if (companiesError) throw companiesError;

    for (const company of companies ?? []) {
      const companyId = company.id as string;

      // Per-tenant branding. This used to filter `.eq("id", 1)` against a uuid
      // column, so it failed 22P02 on every run; the discarded error left
      // companySettings undefined and every tenant's mail went out signed
      // "Our Team". The fallback is now the company's own name.
      const { data: companySettings, error: settingsError } = await supabase
        .from("company_settings")
        .select("company_name, website, social_google")
        .eq("company_id", companyId)
        .maybeSingle();
      if (settingsError) {
        console.error("company_settings lookup failed", { companyId, error: settingsError });
        continue;
      }

      const companyName = companySettings?.company_name || company.name;
      // Was a hardcoded g.page link belonging to ONE real tenant, mailed to
      // every other tenant's customers. Each company's review link is its own.
      const reviewLink = companySettings?.social_google || "";

      // ── 1. Auto-cancel enrollments where invoice is paid ─────
      const { data: activeEnrollments, error: activeEnrollmentsError } = await supabase
        .from("automation_enrollments")
        .select("id, invoice_id, invoices(status, amount_paid, amount_due)")
        .eq("company_id", companyId)
        .eq("status", "active")
        .not("invoice_id", "is", null);
      if (activeEnrollmentsError) {
        console.error("active enrollment lookup failed", { companyId, error: activeEnrollmentsError });
        continue;
      }

      for (const enrollment of activeEnrollments ?? []) {
        const invoice = (enrollment as any).invoices;
        if (invoice && (invoice.status === "paid" || invoice.amount_paid >= invoice.amount_due)) {
          await supabase
            .from("automation_enrollments")
            .update({ status: "completed", completed_at: now.toISOString() })
            .eq("id", enrollment.id)
            .eq("company_id", companyId);
        }
      }

      // ── 2. Auto-enroll based on trigger type ─────────────────
      const { data: activeSequences, error: activeSequencesError } = await supabase
        .from("automation_sequences")
        .select("id, trigger_type")
        .eq("company_id", companyId)
        .eq("is_active", true);
      if (activeSequencesError) {
        console.error("sequence lookup failed", { companyId, error: activeSequencesError });
        continue;
      }

      for (const seq of activeSequences ?? []) {
        if (seq.trigger_type === "invoice_overdue") {
          // Enroll invoices that are overdue (due_date < today, not paid/void/draft)
          const { data: overdueInvoices, error: overdueError } = await supabase
            .from("invoices")
            .select("id, customer_id, due_date, status")
            .eq("company_id", companyId)
            .lt("due_date", todayStr)
            .not("status", "in", '("paid","void","draft")')
            .gt("amount_due", 0);
          if (overdueError) {
            console.error("overdue invoice lookup failed", { companyId, error: overdueError });
            continue;
          }

          const { data: existing, error: existingError } = await supabase
            .from("automation_enrollments")
            .select("invoice_id")
            .eq("company_id", companyId)
            .eq("sequence_id", seq.id)
            .in("status", ["active", "completed"]);
          // Discarding this error reads as "nobody is enrolled yet", which
          // would re-enroll every overdue invoice on the tenant, every hour.
          if (existingError) {
            console.error("enrollment dedupe lookup failed", { companyId, error: existingError });
            continue;
          }

          const enrolled = new Set((existing ?? []).map((e: any) => e.invoice_id));

          for (const inv of overdueInvoices ?? []) {
            if (!enrolled.has(inv.id)) {
              await supabase.from("automation_enrollments").insert({
                company_id: companyId,
                sequence_id: seq.id,
                customer_id: inv.customer_id,
                invoice_id: inv.id,
                current_step_order: 0,
                status: "active",
              });
            }
          }
        } else if (seq.trigger_type === "review_request") {
          // Enroll customers with a recently completed visit (last 24h) who haven't been enrolled
          const yesterday = new Date(now.getTime() - 86400000).toISOString().split("T")[0];
          // visits.location_id has never existed — the column is property_id —
          // so this 42703'd, and the discarded error left recentVisits
          // undefined, which reads exactly like "no completed visits
          // yesterday". This automation has enrolled NOBODY, ever.
          const { data: recentVisits, error: recentVisitsError } = await supabase
            .from("visits")
            .select("id, property_id, properties(customer_id)")
            .eq("company_id", companyId)
            .eq("status", "completed")
            .gte("completed_at", yesterday + "T00:00:00Z");
          if (recentVisitsError) {
            console.error("recent visit lookup failed", { companyId, error: recentVisitsError });
            continue;
          }

          const { data: existing, error: existingError } = await supabase
            .from("automation_enrollments")
            .select("customer_id")
            .eq("company_id", companyId)
            .eq("sequence_id", seq.id)
            .in("status", ["active", "completed"]);
          if (existingError) {
            console.error("enrollment dedupe lookup failed", { companyId, error: existingError });
            continue;
          }

          const enrolled = new Set((existing ?? []).map((e: any) => e.customer_id));

          for (const visit of recentVisits ?? []) {
            const customerId = (visit as any).properties?.customer_id;
            if (customerId && !enrolled.has(customerId)) {
              // Two completed visits for one customer in the window must not
              // become two enrollments — the dedupe set has to grow as we go.
              enrolled.add(customerId);
              await supabase.from("automation_enrollments").insert({
                company_id: companyId,
                sequence_id: seq.id,
                customer_id: customerId,
                current_step_order: 0,
                status: "active",
              });
            }
          }
        } else if (seq.trigger_type === "welcome") {
          // Enroll new active customers (created in last 24h) who haven't been enrolled
          const yesterday = new Date(now.getTime() - 86400000).toISOString();
          const { data: newCustomers, error: newCustomersError } = await supabase
            .from("customers")
            .select("id")
            .eq("company_id", companyId)
            .eq("status", "active")
            .gte("created_at", yesterday);
          if (newCustomersError) {
            console.error("new customer lookup failed", { companyId, error: newCustomersError });
            continue;
          }

          const { data: existing, error: existingError } = await supabase
            .from("automation_enrollments")
            .select("customer_id")
            .eq("company_id", companyId)
            .eq("sequence_id", seq.id)
            .in("status", ["active", "completed"]);
          if (existingError) {
            console.error("enrollment dedupe lookup failed", { companyId, error: existingError });
            continue;
          }

          const enrolled = new Set((existing ?? []).map((e: any) => e.customer_id));

          for (const cust of newCustomers ?? []) {
            if (!enrolled.has(cust.id)) {
              await supabase.from("automation_enrollments").insert({
                company_id: companyId,
                sequence_id: seq.id,
                customer_id: cust.id,
                current_step_order: 0,
                status: "active",
              });
            }
          }
        }
      }

      // ── 3. Process pending steps ─────────────────────────────
      const { data: pendingEnrollments, error: pendingError } = await supabase
        .from("automation_enrollments")
        .select(`
          id, sequence_id, customer_id, invoice_id, current_step_order, last_step_sent_at, enrolled_at,
          customers(name, email, phone),
          invoices(invoice_number, amount_due, due_date, stripe_invoice_id, id)
        `)
        .eq("company_id", companyId)
        .eq("status", "active");
      if (pendingError) {
        console.error("pending enrollment lookup failed", { companyId, error: pendingError });
        continue;
      }

      for (const enrollment of pendingEnrollments ?? []) {
        const customer = (enrollment as any).customers;
        const invoice = (enrollment as any).invoices;
        if (!customer) continue;

        // Get the current step (skip inactive steps)
        const { data: step, error: stepError } = await supabase
          .from("automation_steps")
          .select("*")
          .eq("company_id", companyId)
          .eq("sequence_id", enrollment.sequence_id)
          .eq("step_order", enrollment.current_step_order)
          .maybeSingle();
        // A failed lookup is NOT "the sequence ran out of steps". Discarding it
        // would complete the enrollment below and silently drop the remaining
        // messages.
        if (stepError) {
          console.error("step lookup failed", { companyId, enrollmentId: enrollment.id, error: stepError });
          continue;
        }

        if (!step) {
          // No more steps — complete the enrollment
          await supabase
            .from("automation_enrollments")
            .update({ status: "completed", completed_at: now.toISOString() })
            .eq("id", enrollment.id)
            .eq("company_id", companyId);
          continue;
        }

        // If step is inactive, skip to next
        if (!step.is_active) {
          await supabase
            .from("automation_enrollments")
            .update({ current_step_order: enrollment.current_step_order + 1 })
            .eq("id", enrollment.id)
            .eq("company_id", companyId);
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
              const tenant = await stripeFor(companyId);
              if (tenant) {
                const stripeInv = await tenant.invoices.retrieve(invoice.stripe_invoice_id);
                if (stripeInv.hosted_invoice_url) paymentLink = stripeInv.hosted_invoice_url;
              }
            } catch (err) {
              console.error("hosted invoice URL lookup failed; using the app link instead", {
                companyId, invoiceId: invoice.id, error: String(err),
              });
            }
          }
          if (!paymentLink) {
            // Legacy host, hard-coded. This runs when Stripe has no hosted
            // invoice URL, and the link is substituted into automation mail
            // sent to the customer -- an unattended path, so nobody clicking
            // through the app would ever have noticed the wrong domain.
            paymentLink = `${appUrl()}/invoices/${invoice.id}`;
          }
        }

        // A review step with no configured link would mail a dangling
        // "leave us a review at ". Hold the enrollment where it is rather than
        // sending that or silently dropping the step — it delivers on the next
        // tick once the tenant fills in its review URL.
        const needsReviewLink =
          String(step.body_template ?? "").includes("{{review_link}}") ||
          String(step.subject ?? "").includes("{{review_link}}");
        if (needsReviewLink && !reviewLink) {
          console.error("review step held: company has no social_google review link configured", {
            companyId,
            enrollmentId: enrollment.id,
          });
          continue;
        }

        const vars: Record<string, string> = {
          "{{customer_name}}": customer.name || "Customer",
          "{{invoice_number}}": invoice ? String(invoice.invoice_number) : "",
          "{{amount}}": amountFormatted,
          "{{due_date}}": dueDateFormatted,
          "{{payment_link}}": paymentLink,
          "{{review_link}}": reviewLink,
          "{{company_name}}": companyName,
        };

        // The email body is escaped (automation-message.ts): the customer's
        // name can come from the public lead form. SMS and the subject are
        // plain text and take the values as they are.
        const template = String(step.body_template ?? "");
        const body = fillAutomationText(template, vars);
        const subject = fillAutomationText(step.subject || "", vars);

        // Send based on channel
        const sent: string[] = [];

        if ((step.channel === "email" || step.channel === "both") && customer.email) {
          try {
            // supabase-js resolves an RPC failure as { error }, it does not
            // throw. This was a bare `await`, so a rejected enqueue -- unknown
            // queue, a grant that drifted, pgmq down, a statement timeout --
            // fell straight through to `sent.push("email")`, the enrollment
            // advanced a step, the log said "Sent step N (email)", and the
            // customer received nothing, ever, because nothing retries a step
            // it believes it sent. Bind the error and throw it into the catch
            // that was already here waiting for a throw that never came.
            const { error: enqueueError } = await supabase.rpc("enqueue_email", {
              queue_name: "transactional_emails",
              payload: {
                to: customer.email,
                subject,
                html: fillAutomationEmailHtml(template, vars),
                from_name: companyName,
                purpose: "transactional",
                template_name: "automation_reminder",
              },
            });
            if (enqueueError) throw enqueueError;
            sent.push("email");
          } catch (e) {
            console.error("Email enqueue failed:", e);
          }
        }

        if ((step.channel === "sms" || step.channel === "both") && customer.phone) {
          const sender = await smsSenderFor(companyId);
          if (sender) {
            try {
              // Build SMS payload with MMS image support
              const smsPayload: { from: string; to: string[]; content: string; media?: string[] } = {
                from: sender.from,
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
                  "Authorization": sender.apiKey,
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
        const { data: nextStep, error: nextStepError } = await supabase
          .from("automation_steps")
          .select("id")
          .eq("company_id", companyId)
          .eq("sequence_id", enrollment.sequence_id)
          .gte("step_order", nextStepOrder)
          .order("step_order", { ascending: true })
          .limit(1)
          .maybeSingle();
        // "No next step" completes the enrollment, so a swallowed error here
        // ends a sequence early and drops every message after this one.
        if (nextStepError) {
          console.error("next step lookup failed", { companyId, enrollmentId: enrollment.id, error: nextStepError });
          continue;
        }

        // BOUND AND ROW-COUNTED. This was a bare await: if the advance failed
        // -- or matched zero rows, which Postgres reports as success -- the
        // message above had already gone out and the enrollment stayed on the
        // same step, so the next cron run sent it again, and the one after
        // that. Nothing can un-send; what this can do is say so loudly, with
        // the enrollment id, so the double-send is found on the first repeat
        // rather than the tenth.
        const { data: advanced, error: advanceError } = await supabase
          .from("automation_enrollments")
          .update({
            current_step_order: nextStepOrder,
            last_step_sent_at: now.toISOString(),
            ...(nextStep ? {} : { status: "completed", completed_at: now.toISOString() }),
          })
          .eq("id", enrollment.id)
          .eq("company_id", companyId)
          .select("id");
        if (advanceError || !advanced || advanced.length === 0) {
          console.error(
            `enrollment ${enrollment.id} SENT step ${step.step_order} but did NOT advance; it will re-send on the next run until this is fixed`,
            { companyId, error: advanceError ?? "zero rows matched" },
          );
        }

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
