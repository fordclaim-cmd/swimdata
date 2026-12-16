import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { appUrl } from "../_shared/app-url.ts";
import { newPortalToken, portalTokenExpiry, portalTokenIsLive } from "../_shared/portal-token.ts";
import { invokeFunction } from "../_shared/invoke-function.ts";
// What a quote's deposit asks for, never more than the quote total. The one
// rule every deposit reader uses (QT-06); do not reintroduce a local copy.
import { requiredDepositCents } from "../_shared/quote-deposit.ts";
import { isRecipientOnFile, loadCustomerRecipientsOnFile } from "../_shared/recipients.ts";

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

    const { data: quote, error: quoteErr } = await supabase
      .from("quotes")
      .select("id, quote_number, customer_id, amount_total, deposit_mode, deposit_type, deposit_value, status")
      .eq("id", quoteId)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    // Every figure in the email -- total, deposit, quote number -- comes from
    // this row. A discarded failure reported it as a missing quote, which is a
    // lie the office acts on; nothing was sent either way, so keep it closed
    // and name the real cause.
    if (quoteErr) {
      console.error("[send-quote-email] quote lookup failed", { quoteId, companyId: caller.companyId, error: quoteErr });
      return json({ error: "Could not load the quote; nothing was sent" }, 502);
    }
    if (!quote) return json({ error: "Quote not found" }, 404);

    const { data: customer, error: customerErr } = await supabase
      .from("customers")
      .select("name, business_name, email")
      .eq("id", quote.customer_id)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    // DANGEROUS. The email carries a client_portal_tokens link, which is a
    // bearer credential for this customer's portal. A discarded error emptied
    // `customer?.email`, and the next line falls through to the address typed
    // into the send dialog -- so a broken read meant the address ON FILE was
    // never consulted and the portal link went wherever the caller pointed it,
    // with the record that could have contradicted it unread.
    if (customerErr) {
      console.error("[send-quote-email] customer lookup failed", {
        customerId: quote.customer_id,
        companyId: caller.companyId,
        error: customerErr,
      });
      return json({ error: "Could not verify the customer's email; nothing was sent" }, 502);
    }

    if (recipientOverride) {
      const { onFile, error: recErr } = await loadCustomerRecipientsOnFile(
        supabase,
        caller.companyId,
        quote.customer_id,
        customer,
      );
      if (recErr || !onFile) {
        console.error("[send-quote-email] customer contacts lookup failed", {
          customerId: quote.customer_id,
          companyId: caller.companyId,
          error: recErr,
        });
        return json({ error: "Could not verify the customer's contacts; nothing was sent" }, 502);
      }
      if (!isRecipientOnFile("email", recipientOverride, onFile)) {
        return json(
          { error: "Recipient email must be on file for this customer (add it to customer contacts first)" },
          400,
        );
      }
    }

    const recipient = recipientOverride || customer?.email || null;
    if (!recipient) return json({ error: "Customer has no email on file" }, 400);

    const { data: company, error: companyErr } = await supabase
      .from("company_settings")
      .select("company_name, email")
      .eq("company_id", caller.companyId)
      .limit(1)
      .maybeSingle();
    // DANGEROUS, and the exact shape that branded every tenant's autopay email
    // with another company's name. These two values ARE the sender identity:
    // `company_name` is who the quote appears to come from and `company_email`
    // is where the customer's reply goes. A discarded error turned both into
    // "" further down, mailing a request for money from nobody, with no way to
    // reply. An email cannot be recalled -- refuse and let the office retry.
    if (companyErr) {
      console.error("[send-quote-email] company branding lookup failed", { companyId: caller.companyId, error: companyErr });
      return json({ error: "Could not load your company details; nothing was sent" }, 502);
    }
    if (!company) {
      // Not an error: the row genuinely does not exist yet. Still worth saying
      // out loud, because the quote goes out unbranded.
      console.warn("[send-quote-email] no company_settings row; quote will be sent unbranded", { companyId: caller.companyId });
    }

    // Mint or reuse this customer's portal token
    let token: string;
    const { data: existing, error: existingErr } = await supabase
      .from("client_portal_tokens")
      .select("token, revoked, revoked_at, expires_at")
      .eq("customer_id", quote.customer_id)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    // client_portal_tokens_customer_uk (migration 20260831192410) makes
    // (company_id, customer_id) unique, so a duplicate live token is now
    // structurally impossible: a second INSERT raises 23505 instead of wedging
    // this customer's sends with PGRST116 for good. Refusing to mint on a read
    // error stays anyway -- a transient failure should surface as a retryable
    // error, never as a token minted on a guess.
    if (existingErr) {
      console.error("[send-quote-email] portal token lookup failed", {
        companyId: caller.companyId,
        customerId: quote.customer_id,
        error: existingErr,
      });
      throw new Error("Could not read the client's portal token; quote not sent");
    }
    // `!existing.expires_at ||` used to be part of this condition, so a row with
    // no expiry was read as PERMANENTLY valid and handed straight back — the
    // reuse half of the immortal-token finding. A null expiry now counts as
    // dead and we mint a fresh, dated token instead.
    const stillValid = portalTokenIsLive(existing);
    if (stillValid) {
      token = existing!.token;
    } else {
      token = newPortalToken();
      // The write that makes `token` real. Unchecked, a failure here still let
      // the quote go out -- carrying a portal link that resolves against a row
      // that was never written -- and the caller was told it succeeded. The
      // customer clicks through to a dead page and only they ever know.
      // Both branches state the expiry. The INSERT omitted it, which is how a
      // link mailed to a homeowner worked forever: the column defaulted to NULL
      // and the portal's expiry check skipped a null. The database now defaults
      // and caps it, so this is belt to that braces — but a mint site should
      // say how long the credential it is minting lives.
      const { error: mintErr } = existing
        ? await supabase
          .from("client_portal_tokens")
          .update({ token, revoked: false, revoked_at: null, expires_at: portalTokenExpiry() })
          .eq("customer_id", quote.customer_id)
          .eq("company_id", caller.companyId)
        : await supabase.from("client_portal_tokens").insert({
          customer_id: quote.customer_id,
          token,
          company_id: caller.companyId,
          expires_at: portalTokenExpiry(),
        });
      if (mintErr) {
        console.error("[send-quote-email] portal token write failed; nothing sent", {
          companyId: caller.companyId, customerId: quote.customer_id, error: mintErr,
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
    const portalUrl = `${origin}/portal/${token}?quote=${quote.id}`;

    const totalCents = Number(quote.amount_total) || 0;
    const depositCents = requiredDepositCents(quote) ?? 0;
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

    // THE BEARER. This used to forward the END USER's Authorization header with
    // an anon/publishable key as `apikey`. send-transactional-email accepts only a
    // service-role bearer or the shared secret, so a user JWT (role
    // `authenticated`) 401s there. Handing the header job to the service-role
    // client instead was the next failure: from supabase-js 2.112.x
    // `functions.invoke` refuses to use a new-format (`sb_secret_`) key as the
    // Bearer and sends NO Authorization header at all, so this hop 401'd on
    // every quote and `functions.invoke` reported it as one opaque
    // FunctionsHttpError with no status and no body. No quote email has ever
    // arrived and nothing in the logs said why.
    //
    // invokeFunction sets `Authorization: Bearer <service role key>` itself,
    // with a raw fetch, and returns the callee's status AND body. No library
    // version can take that header back off again. See _shared/invoke-function.ts.
    //
    // A hardcoded anon-JWT fallback used to sit here. It belonged to a
    // DIFFERENT company's Supabase project -- a leftover from the app this
    // one was copied from -- so if every env lookup missed, this function
    // would silently authenticate against someone else's backend. Missing
    // config is an error now: failing loudly beats failing into a foreign
    // project, and this codebase ships to customers.
    const sendTo = async (email: string, keySuffix: string) => {
      const res = await invokeFunction("send-transactional-email", {
        templateName: "quote-portal-link",
        recipientEmail: email,
        // Resolved by requireTenant off `profiles`, never from the request
        // body — the same id the quote and customer rows were fetched under.
        companyId: caller.companyId,
        idempotencyKey: `quote-${quote.id}-${keySuffix}-${Date.now()}`,
        templateData,
      }, { label: `send-quote-email quote=${quote.id} ${keySuffix}` });
      return res.ok ? null : res.error;
    };

    const sendErr = await sendTo(recipient, "client");
    if (sendErr) {
      console.error("[send-quote-email] send failed", sendErr);
      return json({ error: "Could not send email" }, 500);
    }

    // The client's copy is now away and cannot be recalled, so a failure past
    // this point must not fail the request -- the office would resend and mail
    // the customer a second quote. Report the truth instead of swallowing it.
    let copySent: boolean | undefined;
    if (sendCopy) {
      copySent = false;
      // The copy goes to the caller's own auth address; look it up by the id
      // requireTenant verified rather than trusting anything in the body.
      const { data: callerUser, error: callerUserErr } = await supabase.auth.admin.getUserById(caller.userId);
      // A failed lookup left `callerEmail` undefined and skipped the copy in
      // silence, while the response still said success -- the caller ticked
      // "send me a copy", got a green tick, and no copy ever arrived.
      if (callerUserErr) {
        console.error("[send-quote-email] could not resolve the caller's address; no copy sent", {
          userId: caller.userId,
          error: callerUserErr,
        });
      }
      const callerEmail = callerUser?.user?.email;
      if (callerEmail) {
        const copyErr = await sendTo(callerEmail, "copy");
        if (copyErr) console.error("[send-quote-email] copy failed", copyErr);
        else copySent = true;
      } else if (!callerUserErr) {
        console.error("[send-quote-email] caller has no email address; no copy sent", { userId: caller.userId });
      }
    }

    if (quote.status === "draft" || quote.status === "changes_requested") {
      await supabase
        .from("quotes")
        .update({ status: "sent", sent_at: new Date().toISOString() })
        .eq("id", quote.id)
        .eq("company_id", caller.companyId);
    }

    return json({ success: true, portal_url: portalUrl, recipient, copy_sent: copySent });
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