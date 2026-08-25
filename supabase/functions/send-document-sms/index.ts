import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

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

    const quoApiKey = Deno.env.get("QUO_API_KEY");
    if (!quoApiKey) return json({ error: "SMS provider is not configured" }, 500);

    // Load the document + customer
    let customerId: string | null = null;
    let docStatus: string | null = null;
    if (docType === "quote") {
      const { data } = await supabase
        .from("quotes").select("id, customer_id, status").eq("id", docId)
        .eq("company_id", caller.companyId).maybeSingle();
      if (!data) return json({ error: "Quote not found" }, 404);
      customerId = data.customer_id;
      docStatus = data.status;
    } else {
      const { data } = await supabase
        .from("invoices").select("id, customer_id, status").eq("id", docId)
        .eq("company_id", caller.companyId).maybeSingle();
      if (!data) return json({ error: "Invoice not found" }, 404);
      customerId = data.customer_id;
      docStatus = data.status;
    }
    if (!customerId) return json({ error: "Document has no customer" }, 400);

    const { data: customer } = await supabase
      .from("customers").select("phone").eq("id", customerId)
      .eq("company_id", caller.companyId).maybeSingle();

    const rawPhone = phoneOverride || customer?.phone || "";
    let digits = rawPhone.replace(/[^\d]/g, "");
    if (digits.length === 11 && digits.startsWith("1")) digits = digits.substring(1);
    if (digits.length !== 10) return json({ error: "No valid mobile number on file" }, 400);
    const toNumber = `+1${digits}`;

    // Mint or reuse the customer's portal token
    let token: string;
    const { data: existing } = await supabase
      .from("client_portal_tokens")
      .select("token, revoked, expires_at")
      .eq("customer_id", customerId)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    const stillValid = existing && !existing.revoked &&
      (!existing.expires_at || new Date(existing.expires_at).getTime() > Date.now());
    if (stillValid) {
      token = existing!.token;
    } else {
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      token = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
      if (existing) {
        await supabase.from("client_portal_tokens")
          .update({ token, revoked: false, expires_at: new Date(Date.now() + 365 * 86400000).toISOString() })
          .eq("customer_id", customerId)
          .eq("company_id", caller.companyId);
      } else {
        await supabase.from("client_portal_tokens").insert({ customer_id: customerId, token, company_id: caller.companyId });
      }
    }

    const origin = body.origin || req.headers.get("origin") || "";
    const portalUrl = `${origin}/portal/${token}?${docType}=${docId}`;
    const text = `${message}\n\n${portalUrl}`;

    // Resolve the sending OpenPhone number
    const quoHeaders = { Authorization: quoApiKey, "Content-Type": "application/json" };
    const phoneRes = await fetch(`${QUO_BASE}/v1/phone-numbers`, { headers: quoHeaders });
    if (!phoneRes.ok) {
      const errText = await phoneRes.text();
      console.error(`[send-document-sms] phone-numbers failed [${phoneRes.status}]: ${errText}`);
      return json({ error: "Could not reach the SMS provider", details: errText }, phoneRes.status);
    }
    const phoneData = await phoneRes.json();
    const fromId = body.from || phoneData.data?.[0]?.id;
    if (!fromId) return json({ error: "No SMS phone number available to send from" }, 400);

    const sendRes = await fetch(`${QUO_BASE}/v1/messages`, {
      method: "POST",
      headers: quoHeaders,
      body: JSON.stringify({ from: fromId, to: [toNumber], content: text }),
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
