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
 * WHAT IS CONTROLLED HERE
 *   * The RECIPIENT is never taken from the request. It is read from the
 *     customer row attached to the invoice, and the invoice is proven to be in
 *     the caller's tenant first. A caller cannot address mail to anyone who is
 *     not already their own customer.
 *   * The BODY is not HTML. The caller's message is passed as plain text into
 *     a fixed React Email template ('payment-receipt' in the registry), which
 *     escapes it on render. There is no path from this endpoint to raw markup.
 *   * The FROM address and the sending domain are set by
 *     send-transactional-email from env, not by anything the caller sends.
 *
 * WHAT IS DELIBERATELY NOT CONTROLLED
 *   * `amount_cents` is taken from the caller. Deriving it here is not possible
 *     for CollectPayment, where one payment is allocated across several
 *     invoices and no single invoice row holds the settled total. The blast
 *     radius of a wrong value is a tenant misstating a number to its own
 *     customer — the same thing they can already do by typing it in the
 *     message box. It is not a cross-tenant or cross-recipient capability.
 */
import {
  requireTenant,
  assertRowInTenant,
  TenantAuthError,
  corsHeaders,
} from "../_shared/tenant.ts";
import { invokeFunction } from "../_shared/invoke-function.ts";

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  try {
    // read_only is excluded: a reporter account has no business sending mail
    // to a customer. Every other member role reaches the Collect* screens.
    const caller = await requireTenant(req, {
      roles: ["owner", "dispatcher", "office", "tech"],
    });

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON in request body" }, 400);
    }

    const invoiceId = typeof payload.invoice_id === "string" ? payload.invoice_id : "";
    if (!invoiceId) {
      return jsonResponse({ error: "invoice_id is required" }, 400);
    }

    const amountCents = Number(payload.amount_cents);
    if (!Number.isInteger(amountCents) || amountCents < 0) {
      return jsonResponse({ error: "amount_cents must be a non-negative integer" }, 400);
    }

    const subject = cleanSubject(payload.subject);
    const message = cleanMessage(payload.message);
    const paymentMethod = cleanSubject(payload.payment_method);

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

    // THE RECIPIENT. Read from the tenant's own customer row — never from the
    // request. This is the line that turns an open relay into a receipt sender.
    const { data: customer, error: customerError } = await caller.supabase
      .from("customers")
      .select("id, name, email")
      .eq("id", invoice.customer_id)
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
    }).format(amountCents / 100);

    const reference = invoice.invoice_number ? `INV-${invoice.invoice_number}` : "";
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
        idempotencyKey: `receipt:${invoice.id}:${amountCents}`,
        templateData: {
          company_name: settings?.company_name ?? "",
          company_email: settings?.email ?? "",
          customer_first_name: firstName,
          amount_formatted: amountFormatted,
          reference,
          payment_type: paymentMethod
            ? `payment (${paymentMethod.toLowerCase()})`
            : "payment",
          // Plain text. Rendered through React Email, which escapes it.
          message,
          subject_override: subject,
        },
      },
      { label: `send-payment-receipt invoice=${invoice.id}` },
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
