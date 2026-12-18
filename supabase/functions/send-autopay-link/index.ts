import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { appUrl } from "../_shared/app-url.ts";
import { invokeFunction } from "../_shared/invoke-function.ts";
import { pickSenderNumber, resolveOpenPhoneKey } from "../_shared/openphone.ts";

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

const money = (n: number) =>
  `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const isValidStripeCheckoutUrl = (raw: string): boolean => {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && parsed.hostname === "checkout.stripe.com";
  } catch {
    return false;
  }
};

const generateToken = async (supabase: any): Promise<string> => {
  for (let attempt = 0; attempt < 5; attempt++) {
    // 16 CSPRNG bytes -> 22-char URL-safe base64url token (128 bits of entropy).
    const arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    const token = btoa(String.fromCharCode(...arr))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    const { data: existing, error: existingErr } = await supabase
      .from("short_links")
      .select("id")
      .eq("token", token)
      .maybeSingle();
    // A failed probe is not "this token is free". Discarding it made the
    // collision loop theatre: the first candidate always looked unused and the
    // 23505 landed on the insert instead, where the caller reads it as "could
    // not create short link" with no hint that the check never ran.
    if (existingErr) throw new Error(`short_link collision check failed: ${existingErr.message}`);
    if (!existing) return token;
  }
  throw new Error("Could not generate a unique short link");
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    // Resolves the caller's tenant from public.profiles and enforces the same
    // admin/manager gate this function already required. `supabase` is still a
    // service-role client (RLS off), so every query below carries an explicit
    // company_id filter.
    const caller = await requireTenant(req, { roles: ["admin", "manager"] });
    const supabase = caller.supabase;

    const body = await req.json().catch(() => ({}));
    const customerId: string | undefined = body.customer_id;
    const cardUrl: string | null = body.card_checkout_url ?? body.checkout_url ?? null;
    const achUrl: string | null = body.ach_checkout_url ?? null;
    const checkoutUrl: string | undefined = cardUrl || achUrl || undefined;
    const achDiscountPct: number = Number(body.ach_discount_pct ?? 0) || 0;
    const achTotalOverride: number | null =
      body.ach_total === undefined || body.ach_total === null ? null : Number(body.ach_total);
    const channel: string = body.channel || "email";
    const items: { name: string; unit_amount: number }[] = Array.isArray(body.items) ? body.items : [];
    // Always use appUrl(), never caller-supplied body.origin, so a compromised
    // caller cannot redirect short links to an attacker-controlled domain.
    const origin: string = appUrl();

    if (!customerId) return json({ error: "customer_id required" }, 400);
    if (!checkoutUrl) return json({ error: "checkout_url required" }, 400);
    if (cardUrl && !isValidStripeCheckoutUrl(cardUrl)) {
      return json({ error: "card_checkout_url must be a valid https://checkout.stripe.com/ URL" }, 400);
    }
    if (achUrl && !isValidStripeCheckoutUrl(achUrl)) {
      return json({ error: "ach_checkout_url must be a valid https://checkout.stripe.com/ URL" }, 400);
    }


    const { data: customer, error: customerErr } = await supabase
      .from("customers")
      .select("id, name, first_name, email, phone")
      .eq("id", customerId)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    // "Client not found" for a query that never ran sends whoever is debugging
    // to look at the customer record instead of the outage.
    if (customerErr) {
      console.error("[send-autopay-link] customer lookup failed", customerErr);
      return json({ error: "Could not load the client record" }, 500);
    }
    if (!customer) return json({ error: "Client not found" }, 404);

    // The column is `email` — `company_email` has never existed, so this select
    // returned 42703 and the discarded error left `settings` null. Both
    // fallbacks then fired on every send: companyEmail went null, and
    // companyName became a hardcoded literal naming ONE real tenant, so every
    // other company's autopay mail went out branded as that company.
    //
    // The fallback is now the caller's own `companies.name` (NOT NULL), so a
    // tenant with no company_settings row still gets its own name and never
    // somebody else's.
    const [{ data: settings, error: settingsErr }, { data: company, error: companyErr }] =
      await Promise.all([
        supabase
          .from("company_settings")
          .select("company_name, email")
          .eq("company_id", caller.companyId)
          .limit(1)
          .maybeSingle(),
        supabase
          .from("companies")
          .select("name")
          .eq("id", caller.companyId)
          .maybeSingle(),
      ]);
    if (settingsErr || companyErr) {
      console.error("[send-autopay-link] branding lookup failed", settingsErr ?? companyErr);
      return json({ error: "Could not load company settings" }, 500);
    }
    const companyName = settings?.company_name || company?.name;
    if (!companyName) return json({ error: "Company profile is missing a name" }, 500);
    const companyEmail = settings?.email || null;

    const total = items.reduce((s, i) => s + (Number(i.unit_amount) || 0), 0);
    const achTotal =
      achTotalOverride !== null && Number.isFinite(achTotalOverride)
        ? achTotalOverride
        : Number((total * (1 - achDiscountPct / 100)).toFixed(2));
    const firstName =
      customer.first_name || (customer.name || "").split(" ")[0] || "there";

    const results: Record<string, unknown> = {};

    // ---- SMS preflight ----
    // The OpenPhone key decides whose workspace the text goes out from, so it is
    // the tenant boundary. This read the platform's one QUO_API_KEY for every
    // company and texted each tenant's customers from the shared account. Same
    // rule quo-comms uses, now shared. Everything that can refuse the text is
    // settled before the email goes out, so 'both' cannot mail the customer,
    // then refuse the text and skip the activity log.
    let sms: { apiKey: string; from: string; to: string } | null = null;
    if (channel === "sms" || channel === "both") {
      const { data: integration, error: integrationErr } = await supabase
        .from("tenant_integrations")
        .select("config")
        .eq("company_id", caller.companyId)
        .eq("provider", "openphone")
        .eq("active", true)
        .limit(1)
        .maybeSingle();
      if (integrationErr) {
        console.error("[send-autopay-link] text messaging settings lookup failed", integrationErr);
        return json({ error: "Could not load this company's text messaging settings" }, 500);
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
        console.error("[send-autopay-link] shared OpenPhone key is missing for its owner", { companyId: caller.companyId });
        return json({ error: "SMS provider is not configured" }, 500);
      }

      let digits = (customer.phone || "").replace(/[^\d]/g, "");
      if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
      if (digits.length !== 10) return json({ error: "No valid mobile number on file" }, 400);

      const phoneRes = await fetch(`${QUO_BASE}/v1/phone-numbers`, {
        headers: { Authorization: credential.apiKey, "Content-Type": "application/json" },
      });
      if (!phoneRes.ok) {
        const errText = await phoneRes.text();
        return json({ error: "Could not reach the SMS provider", details: errText }, 502);
      }
      const phoneData = await phoneRes.json();
      // A requested sender must be a line on this company's own account; this
      // was `body.from || first`.
      const sender = pickSenderNumber(phoneData?.data, body.from);
      if (!sender.ok) {
        return sender.reason === "not_on_account"
          ? json({ error: "That sending number is not on this company's SMS account" }, 400)
          : json({ error: "No SMS phone number available to send from" }, 400);
      }
      sms = { apiKey: credential.apiKey, from: sender.from, to: `+1${digits}` };
    }

    // ---- Email ----
    if (channel === "email" || channel === "both") {
      if (!customer.email) return json({ error: "Client has no email on file" }, 400);
      // Routed through invokeFunction, not `supabase.functions.invoke`. That
      // client is built with an `sb_secret_` service-role key, and from
      // supabase-js 2.112.x its functions client refuses to use a new-format key
      // as the Bearer — so it sent NO Authorization header, send-transactional-email
      // 401'd before its first email_send_log insert, and invoke reported it as
      // one opaque FunctionsHttpError. No autopay link has ever been mailed.
      // invokeFunction sets the header itself and returns the real status/body.
      const emailRes = await invokeFunction(
        "send-transactional-email",
        {
          templateName: "autopay-link",
          recipientEmail: customer.email,
          // Resolved by requireTenant off `profiles`, never from the request
          // body — the same id the customer row above was fetched under.
          // send-transactional-email refuses a send with no tenant, because
          // it cannot mint the unsubscribe token without one.
          companyId: caller.companyId,
          templateData: {
            customer_first_name: firstName,
            checkout_url: checkoutUrl,
            card_checkout_url: cardUrl,
            ach_checkout_url: achUrl,
            ach_discount_pct: achDiscountPct,
            ach_total_formatted: money(achTotal),
            total_formatted: money(total),
            items: items.map((i) => ({
              name: i.name,
              amount_formatted: money(Number(i.unit_amount)),
            })),
            company_name: companyName,
            company_email: companyEmail,
          },
        },
        { label: `send-autopay-link customer=${customer.id}` },
      );

      if (!emailRes.ok) {
        console.error("[send-autopay-link] email failed", {
          status: emailRes.status,
          error: emailRes.error,
        });
        return json(
          { error: "Email could not be sent", details: emailRes.error, upstream_status: emailRes.status },
          502,
        );
      }
      results.email = emailRes.data ?? true;
    }

    // ---- SMS ----
    if (sms) {
      const quoHeaders = { Authorization: sms.apiKey, "Content-Type": "application/json" };

      // Stripe Payment Links (buy.stripe.com/...) are already short — send them as-is.
      // Only fall back to our own short link for long checkout-session URLs.
      const shorten = async (url: string) => {
        if (url.length <= 90) return url;
        const token = await generateToken(supabase);
        const { error: linkErr } = await supabase.from("short_links").insert({
          token,
          target_url: url,
          company_id: caller.companyId,
          metadata: { customer_id: customerId, type: "autopay", amount: total },
        });
        if (linkErr) throw new Error(String(linkErr.message || linkErr));
        return `${origin.replace(/\/$/, "")}/go/${token}`;
      };

      let smsCardUrl: string | null = null;
      let smsAchUrl: string | null = null;
      try {
        if (cardUrl) smsCardUrl = await shorten(cardUrl);
        if (achUrl) smsAchUrl = await shorten(achUrl);
      } catch (e) {
        console.error("[send-autopay-link] short link failed", e);
        return json({ error: "Could not create short link for text message", details: String(e) }, 500);
      }
      const linkForSms = smsCardUrl || smsAchUrl!;

      // Nacha/Reg E: the bank-debit authorization is collected and emailed by our
      // payment processor on the secure page. Set expectations on verification time.
      const achNote =
        " Most banks verify instantly; otherwise 2 small test deposits arrive in 1-2 business days.";

      let text: string;
      if (smsCardUrl && smsAchUrl) {
        text =
          `Hi ${firstName}, set up autopay with ${companyName}. ` +
          `Bank/ACH${achDiscountPct > 0 ? ` (${achDiscountPct}% off)` : ""} ${money(achTotal)}/mo: ${smsAchUrl} ` +
          `— Credit card ${money(total)}/mo: ${smsCardUrl}.${achNote}`;
      } else if (smsAchUrl) {
        text =
          `Hi ${firstName}, enroll in autopay with ${companyName} by bank/ACH${achDiscountPct > 0 ? ` (${achDiscountPct}% off)` : ""} (${money(achTotal)}/mo). Click here to enroll: ${smsAchUrl}.${achNote}`;
      } else {
        text =
          `Hi ${firstName}, enroll in autopay with ${companyName} (${money(total)}/mo). Click here to enroll: ${linkForSms}`;
      }


      const sendRes = await fetch(`${QUO_BASE}/v1/messages`, {
        method: "POST",
        headers: quoHeaders,
        body: JSON.stringify({ from: sms.from, to: [sms.to], content: text }),
      });
      if (!sendRes.ok) {
        const errText = await sendRes.text();
        console.error("[send-autopay-link] sms failed", errText);
        return json({ error: "Text message could not be sent", details: errText }, 502);
      }
      results.sms = { short_url: linkForSms };
    }

    const sentTo: string[] = [];
    if (results.email) sentTo.push(customer.email as string);
    if (results.sms) sentTo.push(String(customer.phone || "text message"));

    const { error: actLogErr } = await supabase.from("activity_log").insert({
      user_id: caller.userId,
      company_id: caller.companyId,
      action: "autopay_link_sent",
      entity_type: "subscription_link",
      entity_id: customerId,
      entity_label: `Subscription link ${money(total)}/mo delivered to ${sentTo.join(" and ")} — sent successfully`,
      metadata: {
        amount: total,
        channel,
        items,
        checkout_url: checkoutUrl,
        sent_to_email: results.email ? customer.email : null,
        sent_to_phone: results.sms ? customer.phone : null,
        delivery_status: "sent",
      },
    });
    if (actLogErr) console.error("[send-autopay-link] activity_log insert failed", actLogErr);


    return json({ success: true, ...results });
  } catch (e) {
    if (e instanceof TenantAuthError) {
      // Same statuses and strings this function returned before: 401 for an
      // unusable token, 403 for a caller outside the allowed roles.
      const authMessage = e.status === 401
        ? "Not authenticated"
        : e.status === 403
        ? "Not authorized to send autopay links"
        : e.message;
      return json({ error: authMessage }, e.status);
    }
    console.error("[send-autopay-link] error", e);
    return json({ error: e instanceof Error ? e.message : "Unexpected error" }, 500);
  }
});
