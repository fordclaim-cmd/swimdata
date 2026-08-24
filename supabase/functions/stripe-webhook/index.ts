import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "npm:@supabase/supabase-js@2.57.2";

// Constructed lazily. Stripe v18 throws "Neither apiKey nor config.authenticator
// provided" when handed an empty string, and at module scope that crash takes the
// whole worker down with an opaque 500 before any handler runs — which is exactly
// what happened when STRIPE_SECRET_KEY was unset. Built per request instead, so a
// missing secret is a clear error response rather than a dead function.
let _stripe: Stripe | null = null;
function getStripe(): Stripe {
  if (_stripe) return _stripe;
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured");
  _stripe = new Stripe(key, { apiVersion: "2025-08-27.basil" });
  return _stripe;
}

const supabase = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
);

// Best-effort dispatch of payment notification & receipt emails, gated by
// the toggles in company_settings (payment_notification_email + send_payment_receipts).
async function dispatchPaymentEmails(opts: {
  amountPaidCents: number;
  paymentType: "invoice_payment" | "quote_deposit" | "lead_autopay";
  reference?: string | null;
  customerId?: string | null;
  customerEmailFallback?: string | null;
}) {
  try {
    const { data: settings } = await supabase
      .from("company_settings")
      .select("company_name, email, payment_notification_email, send_payment_receipts")
      .eq("id", 1)
      .maybeSingle();
    if (!settings) return;

    const amount_formatted = new Intl.NumberFormat("en-US", {
      style: "currency", currency: "USD",
    }).format(opts.amountPaidCents / 100);

    let customerName: string | null = null;
    let customerEmail: string | null = opts.customerEmailFallback ?? null;
    if (opts.customerId) {
      const { data: cust } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", opts.customerId)
        .maybeSingle();
      if (cust) {
        customerName = cust.name ?? null;
        customerEmail = customerEmail || cust.email || null;
      }
    }

    const readablePaymentType = opts.paymentType === "invoice_payment"
      ? "Invoice payment"
      : opts.paymentType === "quote_deposit"
        ? "Quote deposit"
        : "Autopay enrollment";

    // Internal notification
    if (settings.payment_notification_email && settings.payment_notification_email.includes("@")) {
      try {
        await supabase.functions.invoke("send-transactional-email", {
          body: {
            templateName: "payment-notification-internal",
            recipientEmail: settings.payment_notification_email,
            templateData: {
              company_name: settings.company_name || "",
              customer_name: customerName || "Unknown",
              amount_formatted,
              reference: opts.reference || "",
              payment_type: readablePaymentType,
            },
          },
        });
      } catch (err) {
        console.error("Failed to send internal payment notification:", err);
      }
    }

    // Customer receipt
    if (settings.send_payment_receipts && customerEmail) {
      try {
        const firstName = (customerName || "").split(" ")[0] || undefined;
        await supabase.functions.invoke("send-transactional-email", {
          body: {
            templateName: "payment-receipt",
            recipientEmail: customerEmail,
            templateData: {
              company_name: settings.company_name || "",
              company_email: settings.email || "",
              customer_first_name: firstName,
              amount_formatted,
              reference: opts.reference || "",
              payment_type: readablePaymentType.toLowerCase(),
            },
          },
        });
      } catch (err) {
        console.error("Failed to send customer receipt:", err);
      }
    }
  } catch (err) {
    console.error("dispatchPaymentEmails failed:", err);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  const signature = req.headers.get("stripe-signature");
  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");

  if (!signature || !webhookSecret) {
    console.error("Missing stripe-signature header or STRIPE_WEBHOOK_SECRET");
    return new Response("Webhook secret not configured", { status: 400 });
  }

  const body = await req.text();

  let event: Stripe.Event;
  try {
    event = await getStripe().webhooks.constructEventAsync(body, signature, webhookSecret);
  } catch (err) {
    console.error("Webhook signature verification failed:", err.message);
    return new Response(`Webhook Error: ${err.message}`, { status: 400 });
  }

  console.log(`Processing event: ${event.type} (${event.id})`);

  // ── Which tenant is this event about? ──
  //
  // Under Connect, a customer payment happens on the pool company's OWN Stripe
  // account, and Stripe stamps `event.account` with it. That is the only
  // trustworthy tenant signal here: everything else in the payload is metadata
  // WE wrote at checkout time, so using it alone would mean a connected account
  // could act on another company's rows if that metadata were ever wrong.
  //
  // Kept nullable rather than required, because this endpoint still receives
  // platform-account events (legacy charges taken before Connect). Those are
  // handled exactly as before via metadata.
  let eventCompanyId: string | null = null;
  if (event.account) {
    const { data: acctCompany } = await supabase
      .from("companies")
      .select("id")
      .eq("stripe_connect_account_id", event.account)
      .maybeSingle();

    eventCompanyId = (acctCompany?.id as string) ?? null;

    if (!eventCompanyId) {
      // A signed event from an account we do not recognise. 200, not an error:
      // retrying will not make the account appear, and a non-2xx would have
      // Stripe redeliver it indefinitely.
      console.error(`Event ${event.id} came from unknown connected account ${event.account}`);
      return new Response(
        JSON.stringify({ received: true, ignored: "unknown_account" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    console.log(`Event ${event.id} belongs to company ${eventCompanyId} (${event.account})`);
  }

  // ── Idempotency: record the event first; a duplicate delivery short-circuits ──
  {
    const { error: dedupError } = await supabase
      .from("stripe_webhook_events")
      .insert({ event_id: event.id, event_type: event.type, company_id: eventCompanyId });
    if (dedupError) {
      if (dedupError.code === "23505") {
        console.log(`Duplicate event ${event.id} ignored`);
        return new Response(JSON.stringify({ received: true, duplicate: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      console.error("Failed to record webhook event:", dedupError);
      return new Response(JSON.stringify({ error: "dedup store unavailable" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  try {
    switch (event.type) {
      // ── Checkout completed (deposit or invoice payment) ──
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        let metadata = session.metadata || {};
        // Sessions started from a Payment Link may not carry the link's metadata.
        if (!metadata.type && session.payment_link) {
          try {
            const link = await stripe.paymentLinks.retrieve(session.payment_link as string);
            metadata = { ...(link.metadata || {}), ...metadata };
          } catch (e) {
            console.error("Could not load payment link metadata", e);
          }
        }

        // Everything below is in integer cents; divide only at the render boundary.
        // Credit only the base amount — any card surcharge is a processor fee, not invoice credit.
        const amountPaidCents =
          Number(metadata.base_amount_cents) || (session.amount_total || 0);

        if (metadata.type === "quote_deposit" && metadata.quote_id) {
          const { data: quote } = await supabase
            .from("quotes")
            .select("quote_number, customer_id, amount_total")
            .eq("id", metadata.quote_id)
            .maybeSingle();

          // Only approve when the payment actually covers the expected deposit.
          const expectedCents = Number(metadata.expected_deposit_cents) || 0;
          if (expectedCents > 0 && amountPaidCents >= expectedCents) {
            const { error } = await supabase
              .from("quotes")
              .update({ status: "approved", approved_at: new Date().toISOString() })
              .eq("id", metadata.quote_id)
              .eq("status", "sent"); // only if still in sent status

            if (error) console.error("Error updating quote:", error);
            else console.log(`Quote ${metadata.quote_id} marked approved via deposit payment`);
          } else {
            console.log(
              `Quote ${metadata.quote_id} partial deposit (${amountPaidCents} of ${expectedCents} cents) — not approving`
            );
          }

          await dispatchPaymentEmails({
            amountPaidCents,
            paymentType: "quote_deposit",
            reference: quote?.quote_number ? `Quote #${quote.quote_number}` : null,
            customerId: quote?.customer_id ?? metadata.customer_id ?? null,
            customerEmailFallback: session.customer_details?.email ?? null,
          });

          // Record the deposit as a paid invoice linked to the quote so it shows
          // up in reconciliation (quote detail, job detail, invoice creation).
          const paymentIntentId = (session.payment_intent as string) || null;
          const { data: alreadyRecorded } = paymentIntentId
            ? await supabase
                .from("invoices")
                .select("id")
                .eq("stripe_invoice_id", paymentIntentId)
                .maybeSingle()
            : { data: null };

          if (!alreadyRecorded) {
            const { data: depositInvoice, error: depErr } = await supabase
              .from("invoices")
              .insert({
                customer_id: quote?.customer_id ?? metadata.customer_id ?? null,
                quote_id: metadata.quote_id,
                amount_due: amountPaidCents,
                amount_paid: amountPaidCents,
                status: "paid",
                paid_at: new Date().toISOString(),
                issued_at: new Date().toISOString(),
                stripe_invoice_id: paymentIntentId,
                description: `Deposit for Quote #${quote?.quote_number ?? ""}`.trim(),
                notes: "Stripe deposit payment",
              })
              .select("id")
              .maybeSingle();

            if (depErr) console.error("Error recording deposit invoice:", depErr);
            else if (depositInvoice) {
              await supabase.from("invoice_line_items").insert({
                invoice_id: depositInvoice.id,
                description: `Deposit for Quote #${quote?.quote_number ?? ""}`.trim(),
                quantity: 1,
                unit_amount: amountPaidCents,
                amount: amountPaidCents,
              });
            }
          }
        }

        if (metadata.type === "invoice_payment" && metadata.invoice_id) {
          const { data: existing } = await supabase
            .from("invoices")
            .select("invoice_number, customer_id, amount_due, amount_paid")
            .eq("id", metadata.invoice_id)
            .maybeSingle();

          const newPaidCents = (existing?.amount_paid || 0) + amountPaidCents;
          const dueCents = existing?.amount_due || 0;

          const { error } = await supabase
            .from("invoices")
            .update({
              status: newPaidCents >= dueCents ? "paid" : "partial",
              amount_paid: newPaidCents,
              paid_at: new Date().toISOString(),
              stripe_invoice_id: session.payment_intent as string || null,
            })
            .eq("id", metadata.invoice_id);

          if (error) console.error("Error updating invoice:", error);
          else console.log(`Invoice ${metadata.invoice_id} credited ${amountPaidCents} cents (total ${newPaidCents})`);

          await dispatchPaymentEmails({
            amountPaidCents,
            paymentType: "invoice_payment",
            reference: existing?.invoice_number ? `Invoice #${existing.invoice_number}` : null,
            customerId: existing?.customer_id ?? metadata.customer_id ?? null,
            customerEmailFallback: session.customer_details?.email ?? null,
          });
        }

        // A payment collected on the Collect Payment screen, split across one or
        // more invoices. The allocation list is chunked across alloc_0…alloc_n
        // because a single Stripe metadata value caps at 500 characters.
        if (metadata.type === "invoice_payment_batch") {
          const chunkCount = Number(metadata.alloc_count) || 0;
          const allocations = Array.from({ length: chunkCount }, (_, i) => metadata[`alloc_${i}`] || "")
            .join(",")
            .split(",")
            .filter(Boolean)
            .map((entry) => {
              const [invoiceId, cents] = entry.split(":");
              return { invoiceId, cents: Number(cents) };
            })
            .filter((a) => a.invoiceId && Number.isFinite(a.cents) && a.cents > 0);

          if (allocations.length === 0) {
            console.error(`invoice_payment_batch ${session.id} carried no usable allocations`);
          }

          const surchargeCents = Number(metadata.surcharge_cents) || 0;
          const surchargeInvoiceId = metadata.surcharge_invoice_id || "";

          for (const [index, alloc] of allocations.entries()) {
            const { data: inv } = await supabase
              .from("invoices")
              .select("id, company_id, invoice_number, customer_id, amount_due, amount_paid")
              .eq("id", alloc.invoiceId)
              .maybeSingle();
            if (!inv) {
              console.error(`invoice_payment_batch: invoice ${alloc.invoiceId} not found`);
              continue;
            }

            // The card surcharge rides on one nominated invoice: it raises that
            // invoice's total as well as its paid amount, so the invoice does
            // not end up reading as over-paid by the fee.
            const fee = inv.id === surchargeInvoiceId ? surchargeCents : 0;
            if (fee > 0) {
              const { error: feeErr } = await supabase.from("invoice_line_items").insert({
                company_id: inv.company_id,
                invoice_id: inv.id,
                description: metadata.surcharge_label || "Credit Card Processing Fee",
                quantity: 1,
                unit_amount: fee,
                amount: fee,
              });
              if (feeErr) console.error("Error recording surcharge line item:", feeErr);
            }

            const newDue = (inv.amount_due || 0) + fee;
            const newPaid = (inv.amount_paid || 0) + alloc.cents + fee;
            const fullyPaid = newPaid >= newDue;

            const { error: upErr } = await supabase
              .from("invoices")
              .update({
                amount_due: newDue,
                amount_paid: newPaid,
                status: fullyPaid ? "paid" : "partial",
                paid_at: fullyPaid ? new Date().toISOString() : null,
                stripe_payment_intent_id: (session.payment_intent as string) || null,
              })
              .eq("id", inv.id);
            if (upErr) console.error("Error crediting invoice:", upErr);

            const { error: payErr } = await supabase.from("payments").insert({
              company_id: inv.company_id,
              invoice_id: inv.id,
              customer_id: inv.customer_id,
              amount_cents: alloc.cents + fee,
              net_cents: alloc.cents,
              fee_cents: fee,
              method: session.payment_method_types?.includes("us_bank_account") ? "ach" : "card",
              status: "succeeded",
              notes: "Collected via Stripe Checkout",
              stripe_payment_intent_id: (session.payment_intent as string) || null,
              // payments has a UNIQUE (company_id, stripe_event_id) index, so one
              // event can stamp only one row. Replay safety for the rest of the
              // batch comes from the processed-events guard at the top of this
              // handler, which drops duplicate deliveries before we get here.
              stripe_event_id: index === 0 ? event.id : null,
            });
            if (payErr) console.error("Error recording payment row:", payErr);
          }

          // "Save card for future use" was ticked — retain the method Stripe
          // just kept for us so it shows up on the next Collect Payment screen.
          if (metadata.save_pm === "1" && session.payment_intent && metadata.company_id && metadata.customer_id) {
            try {
              const pi = await stripe.paymentIntents.retrieve(session.payment_intent as string);
              const pmId = typeof pi.payment_method === "string" ? pi.payment_method : pi.payment_method?.id;
              if (pmId) {
                const pm = await stripe.paymentMethods.retrieve(pmId);
                const { error: pmErr } = await supabase.from("customer_payment_methods").insert({
                  company_id: metadata.company_id,
                  customer_id: metadata.customer_id,
                  stripe_customer_id: typeof pi.customer === "string" ? pi.customer : pi.customer?.id,
                  stripe_payment_method_id: pmId,
                  payment_type: pm.type,
                  brand: pm.card?.brand || (pm as unknown as { us_bank_account?: { bank_name?: string } }).us_bank_account?.bank_name || null,
                  last4: pm.card?.last4 || (pm as unknown as { us_bank_account?: { last4?: string } }).us_bank_account?.last4 || null,
                  exp_month: pm.card?.exp_month || null,
                  exp_year: pm.card?.exp_year || null,
                  is_default: false,
                  autopay_enabled: false,
                });
                if (pmErr) console.error("Error saving payment method:", pmErr);
              }
            } catch (e) {
              console.error("Could not save payment method from checkout:", e);
            }
          }

          const { data: firstInvoice } = await supabase
            .from("invoices")
            .select("invoice_number, customer_id")
            .eq("id", metadata.invoice_id || allocations[0]?.invoiceId || "")
            .maybeSingle();

          await dispatchPaymentEmails({
            amountPaidCents,
            paymentType: "invoice_payment",
            reference: allocations.length > 1
              ? `${allocations.length} invoices`
              : firstInvoice?.invoice_number
              ? `Invoice #${firstInvoice.invoice_number}`
              : null,
            customerId: firstInvoice?.customer_id ?? metadata.customer_id ?? null,
            customerEmailFallback: session.customer_details?.email ?? null,
          });
        }

        // Lead autopay enrollment completed — convert lead to active client
        if (metadata.type === "lead_autopay" && metadata.lead_id) {
          const { error } = await supabase
            .from("customers")
            .update({
              status: "active",
              lead_pipeline_status: "closed",
              autopay_enabled: true,
            } as any)
            .eq("id", metadata.lead_id);
          if (error) console.error("Error converting lead via autopay:", error);
          else console.log(`Lead ${metadata.lead_id} converted to active client via autopay`);
        }

        break;
      }

      // ── Refund processed ──
      case "charge.refunded": {
        const charge = event.data.object as Stripe.Charge;
        // Stripe reports the CUMULATIVE refunded total for the charge, in cents.
        const cumulativeRefundedCents = charge.amount_refunded || 0;
        const chargedCents = charge.amount || 0;
        const paymentIntentId = charge.payment_intent as string;

        if (paymentIntentId) {
          // Find the invoice linked to this Stripe payment
          const { data: invoices } = await supabase
            .from("invoices")
            .select("id, amount_due, amount_paid")
            .eq("stripe_invoice_id", paymentIntentId)
            .limit(1);

          if (invoices && invoices.length > 0) {
            const inv = invoices[0];
            // Recompute from the original charge rather than decrementing repeatedly,
            // so multiple partial refunds never double-count.
            const remainingCents = Math.max(0, chargedCents - cumulativeRefundedCents);
            const newAmountPaid = Math.min(inv.amount_paid, remainingCents);
            const newStatus = newAmountPaid <= 0 ? "refunded" : "partial_refund";

            const { error } = await supabase
              .from("invoices")
              .update({
                amount_paid: newAmountPaid,
                status: newStatus,
              })
              .eq("id", inv.id);

            if (error) console.error("Error updating invoice for refund:", error);
            else console.log(`Invoice ${inv.id} refunded ${cumulativeRefundedCents} cents cumulative, new status: ${newStatus}`);
          }
        }
        break;
      }

      // ── Payment failed ──
      case "payment_intent.payment_failed": {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        const failureMessage = paymentIntent.last_payment_error?.message || "Payment failed";

        // Find the invoice linked to this payment intent
        const { data: invoices } = await supabase
          .from("invoices")
          .select("id")
          .eq("stripe_invoice_id", paymentIntent.id)
          .limit(1);

        if (invoices && invoices.length > 0) {
          const { error } = await supabase
            .from("invoices")
            .update({
              status: "failed",
              notes: `Payment failed: ${failureMessage}`,
            })
            .eq("id", invoices[0].id);

          if (error) console.error("Error updating invoice for failure:", error);
          else console.log(`Invoice ${invoices[0].id} marked failed: ${failureMessage}`);
        }
        break;
      }

      // ── Dispute created ──
      case "charge.dispute.created": {
        const dispute = event.data.object as Stripe.Dispute;
        const disputedCharge = dispute.charge as string;

        // Look up the charge to find payment_intent
        const charge = await stripe.charges.retrieve(disputedCharge);
        const paymentIntentId = charge.payment_intent as string;

        if (paymentIntentId) {
          const { data: invoices } = await supabase
            .from("invoices")
            .select("id")
            .eq("stripe_invoice_id", paymentIntentId)
            .limit(1);

          if (invoices && invoices.length > 0) {
            const { error } = await supabase
              .from("invoices")
              .update({
                status: "disputed",
                notes: `Dispute opened: ${dispute.reason || "unknown reason"} (Amount: $${(dispute.amount / 100).toFixed(2)})`,
              })
              .eq("id", invoices[0].id);

            if (error) console.error("Error updating invoice for dispute:", error);
            else console.log(`Invoice ${invoices[0].id} marked disputed`);
          }
        }
        break;
      }

      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    // ── Stripe-hosted invoice payments (emailed invoices) ──
    // `finalize` sends a real Stripe Invoice; its payments emit invoice.paid /
    // invoice.payment_succeeded. Without these handlers the emailed-invoice
    // path never auto-marked paid — someone had to press Sync.
    if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded") {
      const stripeInv = event.data.object as Stripe.Invoice;
      // Our rows store the Stripe Invoice id in stripe_invoice_id (the
      // checkout/PaymentIntent paths store a payment_intent id there, so
      // matching on this column is unambiguous for hosted invoices).
      const { data: inv } = await supabase
        .from("invoices")
        .select("id, amount_due, amount_paid, status")
        .eq("stripe_invoice_id", stripeInv.id)
        .maybeSingle();

      if (!inv) {
        console.log(`invoice.paid for unknown Stripe invoice ${stripeInv.id} — skipping`);
      } else if (inv.status === "paid") {
        console.log(`Invoice ${inv.id} already paid — skipping`);
      } else {
        const paidCents = stripeInv.amount_paid || 0;
        const newPaid = Math.max(inv.amount_paid || 0, paidCents);
        const newStatus = paidCents >= (stripeInv.amount_due || inv.amount_due || 0) ? "paid" : "partial";
        const { error } = await supabase
          .from("invoices")
          .update({
            status: newStatus,
            amount_paid: newPaid,
            paid_at: new Date().toISOString(),
          })
          .eq("id", inv.id);
        if (error) console.error(`Error marking invoice ${inv.id} paid from webhook:`, error);
        else console.log(`Invoice ${inv.id} marked ${newStatus} via Stripe hosted invoice (${paidCents} cents)`);
      }
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error processing webhook:", error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
