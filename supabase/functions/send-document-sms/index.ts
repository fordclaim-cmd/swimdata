import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { appUrl } from "../_shared/app-url.ts";
import { newPortalToken, portalTokenExpiry, portalTokenIsLive } from "../_shared/portal-token.ts";
import { pickSenderNumber, resolveOpenPhoneKey } from "../_shared/openphone.ts";
import { isRecipientOnFile, loadCustomerRecipientsOnFile } from "../_shared/recipients.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const QUO_BASE = "https://api.openphone.com";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    // Resolves the caller's tenant from public.profiles and enforces the same
    // admin/manager/office gate this function already required. `supabase` is
    // still a service-role client (RLS off), so every query below carries an
    // explicit company_id filter.
    const caller = await requireTenant(req, { roles: ["admin", "manager", "office"] });
    const supabase = caller.supabase;

    const body = await req.json().catch(() => ({}));
    const docType: string = body.doc_type;
    const docId: string | undefined = body.doc_id;
    const message = typeof body.message === "string" ? body.message.slice(0, 1200).trim() : "";
    const phoneOverride = typeof body.phone === "string" ? body.phone.trim() : "";

    if (docType !== "quote" && docType !== "invoice") {
      return json({ error: "doc_type must be 'quote' or 'invoice'" }, 400);
    }
    if (!docId) return json({ error: "doc_id required" }, 400);
    if (!message) return json({ error: "message required" }, 400);

    // The OpenPhone key decides whose workspace this text goes out from, so it
    // is the tenant boundary: a company_id filter means nothing to OpenPhone.
    // This read the platform's one QUO_API_KEY for every company, so each
    // tenant's portal links went out from the shared account's numbers and the
    // replies landed there. Same rule quo-comms already used, now shared.
    // Checked before the document read so an unconfigured company never mints
    // or rotates a portal token.
    const { data: integration, error: integrationErr } = await supabase
      .from("tenant_integrations")
      .select("config")
      .eq("company_id", caller.companyId)
      .eq("provider", "openphone")
      .eq("active", true)
      .limit(1)
      .maybeSingle();
    if (integrationErr) {
      console.error("[send-document-sms] text messaging settings lookup failed", {
        companyId: caller.companyId,
        error: integrationErr,
      });
      return json({ error: "Could not load this company's text messaging settings; nothing was sent" }, 502);
    }
    const credential = resolveOpenPhoneKey({
      companyId: caller.companyId,
      integrationConfig: integration?.config,
      env: Deno.env,
    });
    if (!credential.ok) {
      if (credential.reason === "not_configured") {
        return json({ error: "Text messaging is not set up for this company", code: "sms_not_configured" }, 400);
      }
      console.error("[send-document-sms] shared OpenPhone key is missing for its owner", { companyId: caller.companyId });
      return json({ error: "SMS provider is not configured" }, 500);
    }
    const quoApiKey = credential.apiKey;

    // Load the document + customer
    let customerId: string | null = null;
    let docStatus: string | null = null;
    // `docStatus` decides whether the document is advanced to 'sent' after the
    // text goes out, so a failed read that came back as "not found" was only
    // safe because it returns early. Keep it fail-closed, but stop reporting a
    // broken query as a missing document -- the office chases a 404 by
    // re-creating the quote, and never learns the read is failing.
    if (docType === "quote") {
      const { data, error } = await supabase
        .from("quotes").select("id, customer_id, status").eq("id", docId)
        .eq("company_id", caller.companyId).maybeSingle();
      if (error) {
        console.error("[send-document-sms] quote lookup failed", { docId, companyId: caller.companyId, error });
        return json({ error: "Could not load the quote; nothing was sent" }, 502);
      }
      if (!data) return json({ error: "Quote not found" }, 404);
      customerId = data.customer_id;
      docStatus = data.status;
    } else {
      const { data, error } = await supabase
        .from("invoices").select("id, customer_id, status").eq("id", docId)
        .eq("company_id", caller.companyId).maybeSingle();
      if (error) {
        console.error("[send-document-sms] invoice lookup failed", { docId, companyId: caller.companyId, error });
        return json({ error: "Could not load the invoice; nothing was sent" }, 502);
      }
      if (!data) return json({ error: "Invoice not found" }, 404);
      customerId = data.customer_id;
      docStatus = data.status;
    }
    if (!customerId) return json({ error: "Document has no customer" }, 400);

    const { data: customer, error: customerErr } = await supabase
      .from("customers").select("phone, alt_phone").eq("id", customerId)
      .eq("company_id", caller.companyId).maybeSingle();
    // DANGEROUS. What this function texts is a client_portal_tokens link -- a
    // bearer credential to the customer's whole portal. A discarded error made
    // `customer?.phone` empty, and the line below then falls through to
    // `phoneOverride`, a number typed into the send dialog. So a transient read
    // failure meant the number ON FILE was never consulted and the portal link
    // went to whatever the caller typed, with the record that could have
    // contradicted it unread. A text cannot be recalled: refuse instead.
    if (customerErr) {
      console.error("[send-document-sms] customer phone lookup failed", {
        customerId,
        companyId: caller.companyId,
        error: customerErr,
      });
      return json({ error: "Could not verify the customer's phone number; nothing was sent" }, 502);
    }

    if (phoneOverride) {
      const { onFile, error: recErr } = await loadCustomerRecipientsOnFile(
        supabase,
        caller.companyId,
        customerId,
        customer,
      );
      if (recErr || !onFile) {
        console.error("[send-document-sms] customer contacts lookup failed", {
          customerId,
          companyId: caller.companyId,
          error: recErr,
        });
        return json({ error: "Could not verify the customer's contacts; nothing was sent" }, 502);
      }
      if (!isRecipientOnFile("phone", phoneOverride, onFile)) {
        return json(
          { error: "Recipient phone number must be on file for this customer (add it to customer contacts first)" },
          400,
        );
      }
    }

    const rawPhone = phoneOverride || customer?.phone || "";
    let digits = rawPhone.replace(/[^\d]/g, "");
    if (digits.length === 11 && digits.startsWith("1")) digits = digits.substring(1);
    if (digits.length !== 10) return json({ error: "No valid mobile number on file" }, 400);
    const toNumber = `+1${digits}`;

    // Mint or reuse the customer's portal token
    let token: string;
    const { data: existing, error: existingErr } = await supabase
      .from("client_portal_tokens")
      .select("token, revoked, revoked_at, expires_at")
      .eq("customer_id", customerId)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    // See send-quote-email: (company_id, customer_id) is unique since
    // 20260831192410, so a duplicate token is impossible. Refusing on a read
    // error stays so a transient failure surfaces instead of minting on a guess.
    if (existingErr) {
      console.error("[send-document-sms] portal token lookup failed", {
        companyId: caller.companyId,
        customerId,
        error: existingErr,
      });
      throw new Error("Could not read the client's portal token; message not sent");
    }
    // A null expiry used to read as PERMANENTLY valid here and be handed back
    // unchanged. It now counts as dead, and we mint a fresh, dated token.
    const stillValid = portalTokenIsLive(existing);
    if (stillValid) {
      token = existing!.token;
    } else {
      token = newPortalToken();
      // The write that makes `token` real. Unchecked, a failure here still let
      // the text go out -- carrying a portal link that resolves against a row
      // that was never written -- and the caller was told it succeeded. The
      // customer taps a dead link and only they ever know.
      // Both branches state the expiry. The INSERT omitted it, so the column
      // defaulted to NULL and the texted link never stopped working. The
      // database now defaults and caps it; a mint site should still say how
      // long the credential it is minting lives.
      const { error: mintErr } = existing
        ? await supabase.from("client_portal_tokens")
          .update({ token, revoked: false, revoked_at: null, expires_at: portalTokenExpiry() })
          .eq("customer_id", customerId)
          .eq("company_id", caller.companyId)
        : await supabase.from("client_portal_tokens").insert({
          customer_id: customerId,
          token,
          company_id: caller.companyId,
          expires_at: portalTokenExpiry(),
        });
      if (mintErr) {
        console.error("[send-document-sms] portal token write failed; nothing sent", {
          companyId: caller.companyId, customerId, error: mintErr,
        });
        return json({ error: "Could not issue the customer's portal link; nothing was sent" }, 502);
      }
    }

    // appUrl(), never the request. This was `body.origin || Origin header || ""`,
    // and the link it builds carries the customer's 90-day portal token -- the
    // entire authentication for their invoices and card/ACH payment surface.
    // An office user could post {origin: "https://anything"} and the platform's
    // own branded email delivered that credential to a host we do not control;
    // a caller with no Origin header mailed a relative, dead link and the
    // invoice still flipped to sent. The product has exactly one origin.
    const origin = appUrl();
    const portalUrl = `${origin}/portal/${token}?${docType}=${docId}`;
    const text = `${message}\n\n${portalUrl}`;

    // Resolve the sending OpenPhone number
    const quoHeaders = { Authorization: quoApiKey, "Content-Type": "application/json" };
    const phoneRes = await fetch(`${QUO_BASE}/v1/phone-numbers`, { headers: quoHeaders });
    if (!phoneRes.ok) {
      const errText = await phoneRes.text();
      console.error(`[send-document-sms] phone-numbers failed [${phoneRes.status}]: ${errText}`);
      // 502, not the provider's status. With a company's own key a rejected key
      // is a real provider 401, and passing that through reads in the app as
      // the user's own session failing.
      return json({ error: "Could not reach the SMS provider", details: errText }, 502);
    }
    const phoneData = await phoneRes.json();
    // A requested sender must be a line on this company's own account. This was
    // `body.from || first`, which sent from any number the caller named.
    const sender = pickSenderNumber(phoneData?.data, body.from);
    if (!sender.ok) {
      return sender.reason === "not_on_account"
        ? json({ error: "That sending number is not on this company's SMS account" }, 400)
        : json({ error: "No SMS phone number available to send from" }, 400);
    }

    const sendRes = await fetch(`${QUO_BASE}/v1/messages`, {
      method: "POST",
      headers: quoHeaders,
      body: JSON.stringify({ from: sender.from, to: [toNumber], content: text }),
    });
    if (!sendRes.ok) {
      const errText = await sendRes.text();
      console.error(`[send-document-sms] send failed [${sendRes.status}]: ${errText}`);
      return json({ error: "Text message could not be sent", details: errText }, sendRes.status);
    }

    // Advance the document to "sent". Only quotes were handled, so texting an
    // INVOICE — which is the primary mobile send action — delivered a real,
    // payable portal link to the customer while the invoice stayed 'draft' in
    // the CRM forever: absent from receivables, never ageing, and excluded from
    // the account-balance rollup, which counts only 'sent' and 'partial'. The
    // office had billed someone and the books did not know.
    if (docType === "quote" && (docStatus === "draft" || docStatus === "changes_requested")) {
      const { error: qErr } = await supabase.from("quotes")
        .update({ status: "sent", sent_at: new Date().toISOString() })
        .eq("id", docId)
        .eq("company_id", caller.companyId);
      if (qErr) console.error("[send-document-sms] quote not marked sent:", qErr);
    }

    // Only from 'draft' — never walk a partial or paid invoice backwards.
    // status + issued_at, matching manage-invoices' send_portal_email exactly so
    // both send paths leave the same state; issued_at is the field the invoice
    // screen reads for "sent on", and it renders "Not sent yet" while null.
    if (docType === "invoice" && docStatus === "draft") {
      const { error: iErr } = await supabase.from("invoices")
        .update({ status: "sent", issued_at: new Date().toISOString() })
        .eq("id", docId)
        .eq("company_id", caller.companyId);
      if (iErr) console.error("[send-document-sms] invoice not marked sent:", iErr);
    }

    return json({ success: true, portal_url: portalUrl, to: toNumber });
  } catch (e) {
    if (e instanceof TenantAuthError) {
      // Same statuses and strings this function returned before: 401 for an
      // unusable token, 403 for a caller outside the allowed roles.
      const authMessage = e.status === 401
        ? "Not authenticated"
        : e.status === 403
        ? "Not authorized to send messages"
        : e.message;
      return json({ error: authMessage }, e.status);
    }
    console.error("[send-document-sms] error", e);
    return json({ error: e instanceof Error ? e.message : "Unexpected error" }, 500);
  }
});
