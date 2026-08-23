import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization") || "";

    // Resolves the caller's tenant from public.profiles and enforces the same
    // admin/manager/office gate this function already required. `supabase` is
    // still a service-role client (RLS off), so every query below carries an
    // explicit company_id filter.
    const caller = await requireTenant(req, { roles: ["admin", "manager", "office"] });
    const supabase = caller.supabase;

    const body = await req.json().catch(() => ({}));
    const quoteId: string | undefined = body.quote_id;
    if (!quoteId) return json({ error: "quote_id required" }, 400);

    const subject = typeof body.subject === "string" ? body.subject.slice(0, 300) : null;
    const message = typeof body.message === "string" ? body.message.slice(0, 5000) : null;
    const sendCopy = body.send_copy === true;
    const recipientOverride =
      typeof body.recipient_email === "string" ? body.recipient_email.trim() : null;

    const { data: quote } = await supabase
      .from("quotes")
      .select("id, quote_number, customer_id, amount_total, deposit_mode, deposit_type, deposit_value, status")
      .eq("id", quoteId)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    if (!quote) return json({ error: "Quote not found" }, 404);

    const { data: customer } = await supabase
      .from("customers")
      .select("name, business_name, email")
      .eq("id", quote.customer_id)
      .eq("company_id", caller.companyId)
      .maybeSingle();

    const recipient = recipientOverride || customer?.email || null;
    if (!recipient) return json({ error: "Customer has no email on file" }, 400);

    const { data: company } = await supabase
      .from("company_settings")
      .select("company_name, email")
      .eq("company_id", caller.companyId)
      .limit(1)
      .maybeSingle();

    // Mint or reuse this customer's portal token
    let token: string;
    const { data: existing } = await supabase
      .from("client_portal_tokens")
      .select("token, revoked, expires_at")
      .eq("customer_id", quote.customer_id)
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
        await supabase
          .from("client_portal_tokens")
          .update({ token, revoked: false, expires_at: new Date(Date.now() + 365 * 86400000).toISOString() })
          .eq("customer_id", quote.customer_id)
          .eq("company_id", caller.companyId);
      } else {
        await supabase.from("client_portal_tokens").insert({
          customer_id: quote.customer_id,
          token,
          company_id: caller.companyId,
        });
      }
    }

    const origin = body.origin || req.headers.get("origin") || "";
    const portalUrl = `${origin}/portal/${token}?quote=${quote.id}`;

    const totalCents = Number(quote.amount_total) || 0;
    const depositValue = Number(quote.deposit_value) || 0;
    const depositCents =
      quote.deposit_mode === "deposit" && depositValue > 0
        ? quote.deposit_type === "percent"
          ? Math.round((totalCents * depositValue) / 100)
          : Math.round(depositValue * 100)
        : 0;
    const fmt = (cents: number) =>
      `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const displayName = customer?.business_name || customer?.name || "";
    const firstName = displayName.split(" ")[0] || "there";
    const quoteNumber = quote.quote_number || quote.id.slice(0, 8).toUpperCase();

    const templateData = {
      customer_first_name: firstName,
      quote_number: quoteNumber,
      amount_total_formatted: fmt(totalCents),
      deposit_formatted: depositCents > 0 ? fmt(depositCents) : null,
      portal_url: portalUrl,
      company_name: company?.company_name || "",
      company_email: company?.email || "",
      message,
      custom_subject: subject,
    };

    // A hardcoded anon-JWT fallback used to sit here. It belonged to a
    // DIFFERENT company's Supabase project -- a leftover from the app this
    // one was copied from -- so if every env lookup missed, this function
    // would silently authenticate against someone else's backend. Missing
    // config is an error now: failing loudly beats failing into a foreign
    // project, and this codebase ships to customers.
    const functionInvokeKey = [
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
      Deno.env.get("SUPABASE_PUBLISHABLE_KEY"),
      Deno.env.get("SUPABASE_ANON_KEY"),
    ].find((key) => key && key.split(".").length === 3);
    if (!functionInvokeKey) {
      console.error("[send-quote-email] Missing function invoke key");
      throw new Error("Could not send quote email");
    }

    const sendTo = async (email: string, keySuffix: string) => {
      const { error } = await supabase.functions.invoke("send-transactional-email", {
        headers: { Authorization: authHeader, apikey: functionInvokeKey },
        body: {
          templateName: "quote-portal-link",
          recipientEmail: email,
          idempotencyKey: `quote-${quote.id}-${keySuffix}-${Date.now()}`,
          templateData,
        },
      });
      return error;
    };

    const sendErr = await sendTo(recipient, "client");
    if (sendErr) {
      console.error("[send-quote-email] send failed", sendErr);
      return json({ error: "Could not send email" }, 500);
    }

    if (sendCopy) {
      // The copy goes to the caller's own auth address; look it up by the id
      // requireTenant verified rather than trusting anything in the body.
      const { data: callerUser } = await supabase.auth.admin.getUserById(caller.userId);
      const callerEmail = callerUser?.user?.email;
      if (callerEmail) {
        const copyErr = await sendTo(callerEmail, "copy");
        if (copyErr) console.error("[send-quote-email] copy failed", copyErr);
      }
    }

    if (quote.status === "draft" || quote.status === "changes_requested") {
      await supabase
        .from("quotes")
        .update({ status: "sent", sent_at: new Date().toISOString() })
        .eq("id", quote.id)
        .eq("company_id", caller.companyId);
    }

    return json({ success: true, portal_url: portalUrl, recipient });
  } catch (e) {
    if (e instanceof TenantAuthError) {
      // Same statuses and strings this function returned before: 401 for an
      // unusable token, 403 for a caller outside the allowed roles.
      const authMessage = e.status === 401
        ? "Not authenticated"
        : e.status === 403
        ? "Not authorized to send quotes"
        : e.message;
      return json({ error: authMessage }, e.status);
    }
    console.error("[send-quote-email] error", e);
    return json({ error: e instanceof Error ? e.message : "Unexpected error" }, 500);
  }
});