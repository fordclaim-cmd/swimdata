import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Simple in-memory fixed-window rate limit per IP. Edge functions are
// stateless across instances/deploys, so this is best-effort abuse damping
// rather than a hard guarantee — but it defeats trivial enumeration scripts.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 5;
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  arr.push(now);
  hits.set(ip, arr);
  // Opportunistic cleanup so the map cannot grow unbounded.
  if (hits.size > 1000) {
    for (const [k, v] of hits) {
      if (v.every((t) => now - t >= RATE_LIMIT_WINDOW_MS)) hits.delete(k);
    }
  }
  return arr.length > RATE_LIMIT_MAX;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown";
  if (rateLimited(ip)) {
    return new Response(JSON.stringify({ error: "Too many requests" }), {
      status: 429,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const username = typeof body?.username === "string" ? body.username.trim() : "";

    // Legacy contract: callers used to pass an email directly to trigger a
    // reset. Keep that working — but only when the address is syntactically an
    // email, so usernames never fall through to Supabase's user-enumerable
    // reset endpoint.
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username)) {
      const admin = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );
      // Same class as the lookups below: the result was discarded entirely, so
      // a rejected send was reported to the user as a successful one. Log it;
      // the response stays uniform for the same anti-enumeration reason.
      const { error: emailResetErr } = await admin.auth.resetPasswordForEmail(username, {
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

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // AUTH-ADJACENT LOOKUP. Three outcomes have to stay distinguishable to US
    // and indistinguishable to the CALLER:
    //   no such username        -> send nothing
    //   username exists         -> send the recovery mail
    //   lookup could not run    -> send nothing, but it is OUR fault
    // Discarding the error collapsed the third into the first: a broken
    // profiles read looked exactly like "that name isn't registered", so every
    // password reset on the platform silently stopped working and nothing
    // anywhere said so — no user can report a 200 that means "ok".
    //
    // The error is bound and logged, but it deliberately does NOT change the
    // status code. maybeSingle() raises PGRST116 when MORE THAN ONE row
    // matches, which is a username-dependent failure; surfacing it as a
    // distinct 4xx/5xx would rebuild the enumeration oracle this endpoint
    // exists to remove — it would answer "this username is duplicated" to an
    // unauthenticated stranger. Uniform 200, loud log, alert on the log.
    const { data: profile, error: profileErr } = await supabase
      .from("profiles")
      .select("user_id")
      .eq("username", username)
      .maybeSingle();
    if (profileErr) {
      console.error("resolve-username: profile lookup failed; NO recovery email was sent", {
        code: (profileErr as { code?: string }).code,
        message: profileErr.message,
      });
    }

    // Identical response whether or not the username exists — no more
    // enumeration oracle, and the caller never receives anyone's email.
    // The recovery email is triggered entirely server-side.
    if (profile?.user_id) {
      // Same reasoning: a failure here means the account exists but we could
      // not read its address, which is not "no email on file". Log it so the
      // silent non-delivery is visible; the response stays uniform.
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
