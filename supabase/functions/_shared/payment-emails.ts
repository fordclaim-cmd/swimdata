/**
 * THE CUSTOMER'S PAYMENT RECEIPT AND THE OFFICE'S PAYMENT NOTIFICATION.
 *
 * This lived in stripe-webhook, the only sender, which worked only because the
 * webhook credited every payment it heard about. IP-02 made an invoice-bound
 * PaymentIntent credit once, by whichever of three writers gets there first
 * (_shared/intent-credit.ts), and the webhook sends only for a credit it made.
 * Charge Card's own credit lands as soon as Stripe answers, nearly always
 * before the Connect webhook arrives, so card autopay receipts quietly stopped
 * while ACH autopay, credited only by the webhook, kept them. A portal payment
 * credited by confirm_payment never got either email.
 *
 * THE RULE for an invoice-bound intent: the writer whose credit UPDATE matched
 * a row sends these, and nobody else does. Only one writer's compare-and-set
 * can match, so the customer and the office hear once:
 *
 *   - stripe-webhook payment_intent.succeeded (md.invoice_id), when newlyCredited;
 *   - manage-invoices auto_charge, inside `if (credited)`;
 *   - client-portal confirm_payment, after its credit matched a row.
 *
 * A writer that finds the intent already recorded, or sees another writer's
 * stamp land while it ran, sends nothing. ledger-writers-wired.test.ts holds
 * the three to that. The webhook's other callers (checkout sessions, deposits,
 * held money) are claimed once per event id and are unchanged.
 *
 * Best effort, and it never throws: the money is already on the books when
 * this runs, and a mail failure must not surface as a failed payment.
 *
 * The client is typed from the specifier all three callers already import, so
 * this adds nothing new to any function's module graph.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.2";
import { invokeFunction } from "./invoke-function.ts";
import { officeNotificationAddress } from "./invoice-payable.ts";

export interface PaymentEmails {
  companyId: string | null;
  amountPaidCents: number;
  paymentType: "invoice_payment" | "quote_deposit" | "lead_autopay";
  reference?: string | null;
  customerId?: string | null;
  customerEmailFallback?: string | null;
  /** Set for a payment that settled against an invoice it was NOT applied to
   *  (IP-01). The office is told what happened, and the customer gets no
   *  receipt: "this confirms your payment" for money the office may refund
   *  would mislead, and the invoice's notes already tell them. */
  held?: { officeReference: string; paymentTypeLabel: string };
}

/**
 * Sends both, each gated by its toggle in company_settings
 * (payment_notification_email and send_payment_receipts).
 *
 * @param supabase A SERVICE-ROLE client. Every read here carries company_id itself.
 * @param sender   Who is sending, for log lines only, e.g. "stripe-webhook".
 */
export async function sendPaymentEmails(supabase: SupabaseClient, sender: string, opts: PaymentEmails): Promise<void> {
  try {
    // company_settings is keyed by company_id (uuid) and always has been —
    // there is no integer `id`. `.eq("id", 1)` therefore returned
    // 22P02 invalid input syntax for type uuid: "1" on EVERY call, the error
    // was discarded, `settings` came back null, and the `if (!settings) return`
    // below read that as "this tenant has notifications switched off". No
    // payment receipt and no internal payment notification ever left the
    // webhook. Nothing logged, because the only symptom was an early return.
    //
    // Scoping it to the payment's own tenant also stops one company's branding
    // and notification address being used for another's payment.
    if (!opts.companyId) {
      console.error(`[${sender}] payment emails: no company for this payment; skipping receipt/notification`, {
        paymentType: opts.paymentType,
        reference: opts.reference,
      });
      return;
    }

    const { data: settings, error: settingsError } = await supabase
      .from("company_settings")
      .select("company_name, email, payment_notification_email, send_payment_receipts")
      .eq("company_id", opts.companyId)
      .maybeSingle();
    if (settingsError) {
      console.error(`[${sender}] payment emails: company_settings lookup failed`, {
        companyId: opts.companyId,
        error: settingsError,
      });
      return;
    }
    if (!settings) {
      if (opts.held) {
        console.error(`[${sender}] HELD PAYMENT with no company_settings row; nobody is notified`, {
          companyId: opts.companyId,
          reference: opts.held.officeReference,
        });
      }
      return;
    }

    const amount_formatted = new Intl.NumberFormat("en-US", {
      style: "currency", currency: "USD",
    }).format(opts.amountPaidCents / 100);

    let customerName: string | null = null;
    let customerEmail: string | null = opts.customerEmailFallback ?? null;
    if (opts.customerId) {
      const { data: cust, error: custError } = await supabase
        .from("customers")
        .select("name, email")
        .eq("id", opts.customerId)
        .eq("company_id", opts.companyId)
        .maybeSingle();
      if (custError) {
        console.error(`[${sender}] payment emails: customer lookup failed`, {
          companyId: opts.companyId,
          customerId: opts.customerId,
          error: custError,
        });
      }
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

    // Internal notification.
    //
    // Through invokeFunction, not `supabase.functions.invoke`. The callers
    // import supabase-js pinned at 2.57.2, which still falls back to the API key
    // as the Bearer, so these two hops happened to keep working while every
    // caller on the unpinned `@2` specifier (resolving to 2.112.4, which does
    // not) sent no Authorization header and 401'd invisibly. Payment mail should
    // not depend on which supabase-js version a caller happens to name — and a
    // FunctionsHttpError swallowed by the catch below would have hidden the
    // failure exactly as it did everywhere else.
    //
    // Held money needs a human, and when this was written no tenant had
    // payment_notification_email set, so for held money only this falls back to
    // the company's own address.
    // The template's subject still reads "Payment received"; changing it would
    // need send-transactional-email redeployed, so NOT APPLIED rides in the
    // payment type and the reference instead.
    const officeAddress = officeNotificationAddress({
      paymentNotificationEmail: settings.payment_notification_email,
      companyEmail: settings.email,
      held: Boolean(opts.held),
    });
    if (opts.held && !officeAddress) {
      console.error(`[${sender}] HELD PAYMENT with no notification address; only the invoice note and the ledger row record it`, {
        companyId: opts.companyId,
        reference: opts.held.officeReference,
      });
    }
    if (officeAddress) {
      try {
        await invokeFunction(
          "send-transactional-email",
          {
            templateName: "payment-notification-internal",
            recipientEmail: officeAddress,
            // Never from a request body. Each caller passes the tenant it has
            // already proven: the webhook's company resolved from
            // `event.account` -> companies.stripe_connect_account_id, the
            // invoice auto_charge read under requireTenant's company, or the
            // invoice confirm_payment read under the portal token's customer.
            // A payment with no company never reaches this line: the guard at
            // the top of this function logs it and returns, so no email is ever
            // sent under a guessed or absent tenant.
            companyId: opts.companyId,
            templateData: {
              company_name: settings.company_name || "",
              customer_name: customerName || "Unknown",
              amount_formatted,
              reference: opts.held ? opts.held.officeReference : opts.reference || "",
              payment_type: opts.held ? opts.held.paymentTypeLabel : readablePaymentType,
            },
          },
          { label: `${sender} payment-notification company=${opts.companyId}` },
        );
      } catch (err) {
        console.error(`[${sender}] Failed to send internal payment notification:`, err);
      }
    }

    // Customer receipt. Never for held money; see `held` above.
    if (!opts.held && settings.send_payment_receipts && customerEmail) {
      try {
        const firstName = (customerName || "").split(" ")[0] || undefined;
        // See the note on the internal notification above for why this does
        // not go through `supabase.functions.invoke`.
        await invokeFunction(
          "send-transactional-email",
          {
            templateName: "payment-receipt",
            recipientEmail: customerEmail,
            // Same tenant the settings and customer above were read under; see
            // the note on the internal notification just above for where it
            // comes from and why a payment without one never gets here.
            companyId: opts.companyId,
            templateData: {
              company_name: settings.company_name || "",
              company_email: settings.email || "",
              customer_first_name: firstName,
              amount_formatted,
              reference: opts.reference || "",
              payment_type: readablePaymentType.toLowerCase(),
            },
          },
          { label: `${sender} payment-receipt company=${opts.companyId}` },
        );
      } catch (err) {
        console.error(`[${sender}] Failed to send customer receipt:`, err);
      }
    }
  } catch (err) {
    console.error(`[${sender}] payment emails failed:`, err);
  }
}
