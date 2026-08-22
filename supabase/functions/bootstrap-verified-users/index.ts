import { createClient } from "npm:@supabase/supabase-js@2.57.2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// One-shot bootstrap for a fixed allowlist of technicians.
// Creates auth users with email_confirm=true (no invite email sent).
const ALLOWLIST: Array<{ email: string; full_name: string }> = [
  { email: "staff-member-1@example.com", full_name: "AJ Sherman" },
  { email: "staff-member-2@example.com", full_name: "Kevin Melo" },
];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } },
    );

    // Admin-only guard
    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "");
    if (!jwt) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const { data: isAdmin, error: roleErr } = await admin.rpc("has_role", {
      _user_id: userData.user.id, _role: "admin",
    });
    if (roleErr || !isAdmin) {
      return new Response(JSON.stringify({ error: "Forbidden: admin only" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const results: any[] = [];
    // list existing users once
    const { data: listData } = await admin.auth.admin.listUsers({ perPage: 1000 });
    const existingByEmail = new Map<string, string>();
    for (const u of listData?.users ?? []) {
      if (u.email) existingByEmail.set(u.email.toLowerCase(), u.id);
    }

    for (const entry of ALLOWLIST) {
      const emailLower = entry.email.toLowerCase();
      let userId = existingByEmail.get(emailLower);
      let created = false;
      if (!userId) {
        const tempPass = crypto.randomUUID() + "Aa1!";
        const { data, error } = await admin.auth.admin.createUser({
          email: entry.email,
          password: tempPass,
          email_confirm: true,
          user_metadata: { full_name: entry.full_name, agent_type: "technician" },
        });
        if (error || !data.user) {
          results.push({ email: entry.email, ok: false, error: error?.message });
          continue;
        }
        userId = data.user.id;
        created = true;
      } else {
        // Ensure the existing user is confirmed
        await admin.auth.admin.updateUserById(userId, { email_confirm: true });
      }

      // Ensure profile has correct name + agent_type
      await admin
        .from("profiles")
        .update({ full_name: entry.full_name, agent_type: "technician" })
        .eq("user_id", userId);

      // Ensure agent role exists (trigger creates it on new users; upsert for safety)
      await admin.from("user_roles").upsert(
        { user_id: userId, role: "agent" },
        { onConflict: "user_id,role" },
      );

      results.push({ email: entry.email, ok: true, user_id: userId, created });
    }

    return new Response(JSON.stringify({ ok: true, results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});