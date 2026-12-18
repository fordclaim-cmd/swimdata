import { createClient } from "https://esm.sh/@supabase/supabase-js@2.112.4";
import { clientIp, enforceRateLimits, rateLimitedResponse } from "../_shared/rate-limit.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  try {
    const body = await req.json().catch(() => ({}));
    const username = typeof body?.username === "string" ? body.username.trim() : "";

    // DB-backed rate limit BEFORE resolving the username/email so we never
    // expose an existence oracle through 429 timing or per-isolate drift.
    const rl = await enforceRateLimits(supabase, [
      { scope: "resolve-username:ip", identity: clientIp(req), limit: 5, windowSeconds: 60 },
      { scope: "resolve-username:ip:hour", identity: clientIp(req), limit: 30, windowSeconds: 3600 },
      {
        scope: "resolve-username:account",
        identity: username ? username.toLowerCase() : null,
        limit: 5,
        windowSeconds: 900,
      },
    ]);
    if (!rl.allowed) {
      console.warn("resolve-username: rate limited", { rule: rl.rejectedBy });
      return rateLimitedResponse(rl, corsHeaders);
    }

    // Legacy contract: callers used to pass an email directly to trigger a
    // reset. Keep that working — but only when the address is syntactically an
    // email, so usernames never fall through to Supabase's user-enumerable
    // reset endpoint.
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username)) {
      const { error: emailResetErr } = await supabase.auth.resetPasswordForEmail(username, {
        redirectTo: Deno.env.get("PASSWORD_RESET_REDIRECT_URL") ?? undefined,
      });
      if (emailResetErr) {
        console.error("resolve-username: resetPasswordForEmail failed", emailResetErr.message);
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!/^[A-Za-z0-9_]{3,30}$/.test(username)) {
      return new Response(JSON.stringify({ error: "Invalid username" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Query up to 2 rows instead of `.maybeSingle()` so a cross-tenant username
    // collision does not raise PGRST116. When ambiguous (>1 match), log loudly
    // and return the same uniform 200 without sending to the wrong tenant's user.
    const { data: profiles, error: profileErr } = await supabase
      .from("profiles")
      .select("user_id")
      .eq("username", username)
      .limit(2);
    if (profileErr) {
      console.error("resolve-username: profile lookup failed; NO recovery email was sent", {
        code: (profileErr as { code?: string }).code,
        message: profileErr.message,
      });
    } else if (profiles && profiles.length > 1) {
      console.warn("resolve-username: ambiguous username across multiple tenants; NO recovery email was sent");
    }

    const profile = profiles && profiles.length === 1 ? profiles[0] : null;

    // Identical response whether or not the username exists — no enumeration
    // oracle, and the caller never receives anyone's email.
    if (profile?.user_id) {
      const { data: userRes, error: userErr } = await supabase.auth.admin.getUserById(profile.user_id);
      if (userErr) {
        console.error("resolve-username: getUserById failed; NO recovery email was sent", {
          userId: profile.user_id,
          message: userErr.message,
        });
      }
      const email = userRes?.user?.email;
      if (email) {
        const redirectTo = Deno.env.get("PASSWORD_RESET_REDIRECT_URL") ?? undefined;
        const { error: resetErr } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo,
        });
        if (resetErr) console.error("recovery email failed:", resetErr.message);
      }
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (_e) {
    return new Response(JSON.stringify({ error: "Bad request" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
