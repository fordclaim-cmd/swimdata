/**
 * send-payment-receipt — the browser's ONLY route to customer receipt mail.
 *
 * WHY THIS EXISTS
 * ---------------
 * CollectDeposit.tsx and CollectPayment.tsx used to call the `enqueue_email`
 * RPC directly from the browser. That RPC is SECURITY DEFINER and had EXECUTE
 * granted to `authenticated`; it validated the QUEUE NAME but passed the
 * PAYLOAD through untouched, and process-email-queue hands payload.to /
 * .from / .subject / .html straight to Resend. Any holder of an authenticated
 * session could therefore send arbitrary HTML to an arbitrary recipient from
 * the platform's verified sending domain. The grant is now revoked; this
 * function is the controlled replacement.
 *
 * TWO MODES
 *   * `invoice_id` + `amount_cents`: Collect Payment and Collect Deposit, right
 *     after the office recorded a payment. When the caller names that payment
 *     with a `receipt_key`, the send is keyed per payment, so a second
 *     instalment of the same amount is not taken for a repeat (IP-36).
 *   * `charge_id`: PaymentDetail's Send Receipt for a Stripe charge (IP-25).
 *     The amount, the invoice reference and the customer come from the payments
 *     rows THIS tenant recorded for that charge; nothing else in the request is
 *     read. Money held off an invoice, or refunded in full, gets no receipt, as
 *     _shared/payment-emails.ts already decides for the automatic one.
 *
 * WHAT IS CONTROLLED HERE
 *   * WHO. Owners and dispatchers only (IP-28): the people who reach Collect
 *     Payment, Collect Deposit and the charge detail page, all three of which
 *     gate on isAdmin || isManager, as manage-invoices and collect-deposit do.
 *   * The RECIPIENT is never taken from the request. It is read from the
 *     customer row attached to the invoice or the payment, and that row is
 *     proven to be in the caller's tenant first. A caller cannot address mail
 *     to anyone who is not already their own customer.
 *   * The BODY is not HTML. The caller's message is passed as plain text into
 *     a fixed React Email template ('payment-receipt' in the registry), which
 *     escapes it on render. There is no path from this endpoint to raw markup.
 *   * The FROM address and the sending domain are set by
 *     send-transactional-email from env, not by anything the caller sends.
 *
 * WHAT IS DELIBERATELY NOT CONTROLLED
 *   * In invoice mode `amount_cents` is taken from the caller. Deriving it here
 *     is not possible for CollectPayment, where one payment is allocated across
 *     several invoices and no single invoice row holds the settled total. Only
 *     owners and dispatchers get this far, and they can already record any
 *     payment amount on Collect Payment, so a caller-supplied figure gives them
 *     nothing new. Charge mode never takes the amount from the request.
 */
import {
  requireTenant,
  assertRowInTenant,
  TenantAuthError,
  corsHeaders,
  type TenantCaller,
} from "../_shared/tenant.ts";
import { invokeFunction } from "../_shared/invoke-function.ts";
import { connectedStripe, ConnectNotReadyError } from "../_shared/stripe-connect.ts";
import { invoiceReceiptIdempotencyKey } from "../_shared/payment-receipt.ts";

/** Subject lines are single-line by contract; caps keep a pathological one out of Resend. */
const MAX_SUBJECT = 200;
const MAX_MESSAGE = 4000;

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/** Collapse newlines and clamp. Not an HTML concern — the template escapes — just hygiene. */
function cleanSubject(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const flat = raw.replace(/[\r\n]+/g, " ").trim();
  return flat ? flat.slice(0, MAX_SUBJECT) : undefined;
}

function cleanMessage(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, MAX_MESSAGE) : undefined;
}

/** What a receipt is built from, whichever mode found it. */
interface ReceiptFacts {
  customerId: string;
  amountCents: number;
  /** "INV-12", or "INV-12, INV-13" for a charge split across invoices. */
  reference: string;
  paymentMethod: string | undefined;
  idempotencyKey: string;
  /** For log lines only. */
  label: string;
}

/** The words Collect Payment uses for the same methods, so both receipts read alike. */
const METHOD_LABELS: Record<string, string> = {
  card: "Credit/Debit Card",
  ach: "Bank Payment (ACH)",
};

/**
 * Charge mode. The charge is this tenant's only if this tenant recorded it:
 * by charge id first, then by the charge's payment intent, because Checkout
 * and batch rows carry only the intent (refund_charge proves ownership the
 * same way). "Not ours" and "no such charge" answer identically.
 */
async function receiptForCharge(caller: TenantCaller, chargeId: string): Promise<ReceiptFacts | Response> {
  type LedgerRow = {
    id: string;
    invoice_id: string | null;
    customer_id: string;
    amount_cents: number;
    refunded_cents: number | null;
    method: string | null;
  };
  const notFound = () => jsonResponse({ error: "Charge not found for this account" }, 404);

  const { data: byCharge, error: byChargeErr } = await caller.supabase
    .from("payments")
    .select("id, invoice_id, customer_id, amount_cents, refunded_cents, method")
    .eq("company_id", caller.companyId)
    .eq("stripe_charge_id", chargeId);
  if (byChargeErr) {
    console.error("payments lookup by charge failed", { companyId: caller.companyId, chargeId, error: byChargeErr });
    return jsonResponse({ error: "Could not load that payment" }, 500);
  }
  let rows = (byCharge ?? []) as LedgerRow[];

  if (rows.length === 0) {
    let intentId: string | null = null;
    try {
      // The tenant's own connected account: a charge id from any other account
      // is not found there.
      const stripe = await connectedStripe(caller.supabase, caller.companyId);
      const charge = await stripe.charges.retrieve(chargeId);
      intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : (charge.payment_intent?.id ?? null);
    } catch (e) {
      if (e instanceof ConnectNotReadyError) {
        return jsonResponse({ error: e.message, code: e.code }, e.status);
      }
      console.warn("receipt charge lookup at Stripe failed", {
        companyId: caller.companyId,
        chargeId,
        error: e instanceof Error ? e.message : String(e),
      });
      return notFound();
    }
    if (!intentId) return notFound();

    const { data: byIntent, error: byIntentErr } = await caller.supabase
      .from("payments")
      .select("id, invoice_id, customer_id, amount_cents, refunded_cents, method")
      .eq("company_id", caller.companyId)
      .eq("stripe_payment_intent_id", intentId);
    if (byIntentErr) {
      console.error("payments lookup by intent failed", { companyId: caller.companyId, chargeId, intentId, error: byIntentErr });
      return jsonResponse({ error: "Could not load that payment" }, 500);
    }
    rows = (byIntent ?? []) as LedgerRow[];
  }
  if (rows.length === 0) return notFound();

  if (new Set(rows.map((r) => r.customer_id)).size > 1) {
    console.error("receipt refused: one charge recorded against several customers", { companyId: caller.companyId, chargeId });
    return jsonResponse({ error: "That charge is recorded against more than one customer; no receipt was sent" }, 409);
  }
  // Held money (IP-01) was not applied to the invoice it was paid against.
  // "This confirms your payment" for money the office may refund would mislead.
  if (rows.some((r) => !r.invoice_id)) {
    return jsonResponse({ error: "That payment is not applied to an invoice; no receipt was sent" }, 409);
  }
  const amountCents = rows.reduce((sum, r) => sum + (Number(r.amount_cents) || 0), 0);
  const refundedCents = rows.reduce((sum, r) => sum + (Number(r.refunded_cents) || 0), 0);
  if (amountCents <= 0 || refundedCents >= amountCents) {
    return jsonResponse({ error: "That payment was refunded in full; no receipt was sent" }, 409);
  }

  const invoiceIds = [...new Set(rows.map((r) => r.invoice_id as string))];
  const { data: invoices, error: invoicesErr } = await caller.supabase
    .from("invoices")
    .select("id, invoice_number, customer_id, voided_at")
    .in("id", invoiceIds)
    .eq("company_id", caller.companyId);
  if (invoicesErr) {
    console.error("invoice lookup for charge receipt failed", { companyId: caller.companyId, chargeId, error: invoicesErr });
    return jsonResponse({ error: "Could not load the invoice" }, 500);
  }
  if (!invoices || invoices.length !== invoiceIds.length) {
    return jsonResponse({ error: "The invoice that payment was applied to could not be found; no receipt was sent" }, 404);
  }
  if (invoices.some((inv) => inv.voided_at)) {
    return jsonResponse({ error: "That invoice is voided; no receipt was sent" }, 409);
  }

  const reference = invoices
    .map((inv) => Number(inv.invoice_number) || 0)
    .filter((n) => n > 0)
    .sort((a, b) => a - b)
    .map((n) => `INV-${n}`)
    .join(", ");
  const methods = new Set(rows.map((r) => r.method ?? ""));
  const onlyMethod = methods.size === 1 ? [...methods][0] : "";

  return {
    customerId: rows[0].customer_id,
    // Gross, what the card or bank account was charged, which is the figure
    // the charge detail page shows.
    amountCents,
    reference,
    paymentMethod: METHOD_LABELS[onlyMethod],
    // One send per charge within the provider's idempotency window, however
    // many times the button is pressed.
    idempotencyKey: `receipt:charge:${chargeId}`,
    label: `charge=${chargeId}`,
  };
}

/** Invoice mode: Collect Payment and Collect Deposit, which name the amount they just recorded. */
async function receiptForInvoice(caller: TenantCaller, payload: Record<string, unknown>): Promise<ReceiptFacts | Response> {
  const invoiceId = typeof payload.invoice_id === "string" ? payload.invoice_id : "";
  if (!invoiceId) {
    return jsonResponse({ error: "invoice_id is required" }, 400);
  }

  const amountCents = Number(payload.amount_cents);
  if (!Number.isInteger(amountCents) || amountCents < 0) {
    return jsonResponse({ error: "amount_cents must be a non-negative integer" }, 400);
  }

  // Tenant proof before anything is read through the service-role client.
  // Another company's invoice id and a nonexistent one both 404 here.
  await assertRowInTenant(caller, "invoices", invoiceId);

  const { data: invoice, error: invoiceError } = await caller.supabase
    .from("invoices")
    .select("id, invoice_number, customer_id, voided_at")
    .eq("id", invoiceId)
    .eq("company_id", caller.companyId)
    .maybeSingle();

  if (invoiceError) {
    console.error("invoice lookup failed", invoiceError);
    return jsonResponse({ error: "Could not load the invoice" }, 500);
  }
  if (!invoice) {
    return jsonResponse({ error: "Not found" }, 404);
  }
  if (invoice.voided_at) {
    return jsonResponse({ error: "That invoice is voided; no receipt was sent" }, 409);
  }
  if (!invoice.customer_id) {
    return jsonResponse({ error: "That invoice has no customer to send a receipt to" }, 400);
  }

  // Resend holds this key for 24 hours. Keyed on the invoice and the amount
  // alone, a second instalment of the same amount was deduplicated away and its
  // receipt never delivered, so the payment the caller names is part of it.
  const idempotencyKey = invoiceReceiptIdempotencyKey(invoice.id, amountCents, payload.receipt_key);
  if (!idempotencyKey) return jsonResponse({ error: "receipt_key must be a UUID" }, 400);

  return {
    customerId: invoice.customer_id,
    amountCents,
    reference: invoice.invoice_number ? `INV-${invoice.invoice_number}` : "",
    paymentMethod: cleanSubject(payload.payment_method),
    idempotencyKey,
    label: `invoice=${invoice.id}`,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    // Owners and dispatchers only (IP-28). This admitted office and tech on the
    // premise that every member role reaches the Collect* screens, and none of
    // them does: Collect Payment, Collect Deposit and the charge detail page all
    // gate on isAdmin || isManager, and manage-invoices and collect-deposit
    // refuse everyone else. A technician must not be able to have the company
    // email a customer a receipt, and in invoice mode for any amount. If office
    // staff are to take payments, add office to those screens and here together.
    const caller = await requireTenant(req, {
      roles: ["owner", "dispatcher"],
    });

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON in request body" }, 400);
    }

    const subject = cleanSubject(payload.subject);
    const message = cleanMessage(payload.message);

    // A charge id decides the mode, and in charge mode invoice_id and
    // amount_cents are ignored rather than cross-checked: the ledger is the
    // only source of those facts.
    const chargeId = typeof payload.charge_id === "string" ? payload.charge_id.trim() : "";
    const receipt = chargeId
      ? await receiptForCharge(caller, chargeId)
      : await receiptForInvoice(caller, payload);
    if (receipt instanceof Response) return receipt;

    // THE RECIPIENT. Read from the tenant's own customer row — never from the
    // request. This is the line that turns an open relay into a receipt sender.
    const { data: customer, error: customerError } = await caller.supabase
      .from("customers")
      .select("id, name, email")
      .eq("id", receipt.customerId)
      .eq("company_id", caller.companyId)
      .maybeSingle();

    if (customerError) {
      console.error("customer lookup failed", customerError);
      return jsonResponse({ error: "Could not load the customer" }, 500);
    }
    if (!customer?.email) {
      return jsonResponse({ error: "That customer has no email address on file" }, 400);
    }

    const { data: settings, error: settingsError } = await caller.supabase
      .from("company_settings")
      .select("company_name, email")
      .eq("company_id", caller.companyId)
      .maybeSingle();

    if (settingsError) {
      console.error("company_settings lookup failed", settingsError);
      return jsonResponse({ error: "Could not load company settings" }, 500);
    }

    const amountFormatted = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(receipt.amountCents / 100);

    const firstName = String(customer.name ?? "").trim().split(" ")[0] || undefined;

    // Hand off to the rendering path. send-transactional-email accepts only
    // registry template names, checks the suppression list, mints the
    // unsubscribe token and writes email_send_log — none of which the direct
    // enqueue_email call from the browser ever did.
    // Through _shared/invoke-function.ts, which IS the raw fetch that used to be
    // written out here. That fetch was the one hop in this codebase that worked
    // while every `functions.invoke` caller was silently 401ing, so it became
    // the model for the shared helper; this call site now uses the helper rather
    // than keeping a second copy of it. Same explicit
    // `Authorization: Bearer <service role key>`, same `x-email-secret` when
    // configured, same insistence on reporting the callee's real status and body
    // instead of one opaque FunctionsHttpError.
    const sendRes = await invokeFunction<{ reason?: string }>(
      "send-transactional-email",
      {
        templateName: "payment-receipt",
        recipientEmail: customer.email,
        // Resolved from `profiles` by requireTenant, never from the request.
        // send-transactional-email needs it to satisfy the set_company_id
        // trigger when it mints the unsubscribe token.
        companyId: caller.companyId,
        idempotencyKey: receipt.idempotencyKey,
        templateData: {
          company_name: settings?.company_name ?? "",
          company_email: settings?.email ?? "",
          customer_first_name: firstName,
          amount_formatted: amountFormatted,
          reference: receipt.reference,
          payment_type: receipt.paymentMethod
            ? `payment (${receipt.paymentMethod.toLowerCase()})`
            : "payment",
          // Plain text. Rendered through React Email, which escapes it.
          message,
          subject_override: subject,
        },
      },
      { label: `send-payment-receipt ${receipt.label}` },
    );

    // The helper has already logged the status and the body. `upstream_status`
    // stays on the response because the office needs to be able to say "it came
    // back 401" without reading function logs.
    if (!sendRes.ok) {
      return jsonResponse(
        { error: "The receipt could not be sent", upstream_status: sendRes.status },
        502,
      );
    }

    // A 200 that says the address is suppressed is not a failure — it is the
    // answer. Reported to the caller rather than dressed up as success.
    const suppressed = sendRes.data?.reason === "email_suppressed";

    return jsonResponse(
      { success: true, suppressed: Boolean(suppressed), recipient: customer.email },
      200,
    );
  } catch (err) {
    if (err instanceof TenantAuthError) {
      return jsonResponse({ error: err.message }, err.status);
    }
    console.error("send-payment-receipt failed", err);
    return jsonResponse({ error: "Internal error" }, 500);
  }
});
