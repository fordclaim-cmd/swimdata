import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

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
    // Admin-only guard + tenant resolution. requireTenant validates the bearer
    // token and reads company_id/role from public.profiles; roles:["admin"] is
    // the same requirement the has_role('admin') call below states, because the
    // user_roles compat view maps profiles.role 'owner' -> 'admin'.
    const caller = await requireTenant(req, { roles: ["admin"] });
    // SERVICE ROLE client — RLS, including tenant_fence, does not apply to it.
    const admin = caller.supabase;

    // The original has_role() gate is deliberately kept rather than replaced.
    // It is an existing check, and this change must not widen who can reach the
    // writes below.
    const { data: isAdmin, error: roleErr } = await admin.rpc("has_role", {
      _user_id: caller.userId, _role: "admin",
    });
    if (roleErr || !isAdmin) {
      return new Response(JSON.stringify({ error: "Forbidden: admin only" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const results: any[] = [];
    // auth.admin.* is NOT tenant-aware: listUsers returns every user on the
    // platform. Collect the caller's tenant first and use it to filter, so an
    // allowlisted email can only ever resolve to a user inside this company.
    const { data: tenantProfiles, error: tenantErr } = await admin
      .from("profiles")
      .select("id")
      .eq("company_id", caller.companyId);
    if (tenantErr) throw tenantErr;
    const tenantUserIds = new Set((tenantProfiles ?? []).map((p) => p.id as string));

    // list existing users once.
    //
    // This map is an EXCLUSION SET: an email missing from it is treated as
    // "no such user yet" and sent to createUser. With the error discarded a
    // failed listUsers produced an EMPTY map, so every allowlisted account
    // looked new and the loop below tried to create users that already exist —
    // reporting each one as a per-entry failure while the real cause (one
    // failed admin call) never appeared anywhere.
    const { data: listData, error: listErr } = await admin.auth.admin.listUsers({ perPage: 1000 });
    if (listErr) {
      console.error("[bootstrap-verified-users] listUsers failed", {
        companyId: caller.companyId, error: listErr,
      });
      return new Response(
        JSON.stringify({ error: "Could not list existing users; nothing was changed" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    const existingByEmail = new Map<string, string>();
    for (const u of listData?.users ?? []) {
      if (u.email && tenantUserIds.has(u.id)) existingByEmail.set(u.email.toLowerCase(), u.id);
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

      // The two writes below go through the service role, and user_roles is a
      // compat view whose INSTEAD OF trigger updates public.profiles keyed on
      // id alone, with no tenant predicate and no use of company_id — so a
      // company_id in the upsert payload would not constrain it. The boundary
      // has to be checked here instead: confirm the target profile is in the
      // caller's tenant, or an admin of company A rewrites company B's user.
      //
      // The error is bound so the gate can say which of the two things
      // happened. It still FAILS CLOSED either way — a failed membership read
      // must never let the writes below through — but the operator was
      // previously told "User is not a member of this company" when the truth
      // was a database error, which is the one message that makes them go and
      // change the user's company.
      const { data: member, error: memberErr } = await admin
        .from("profiles")
        .select("id")
        .eq("id", userId)
        .eq("company_id", caller.companyId)
        .maybeSingle();
      if (memberErr) {
        console.error("[bootstrap-verified-users] membership check failed", {
          companyId: caller.companyId, userId, email: entry.email, error: memberErr,
        });
        results.push({
          email: entry.email,
          ok: false,
          error: "Could not verify company membership; skipped without changes",
        });
        continue;
      }
      if (!member) {
        results.push({
          email: entry.email,
          ok: false,
          error: "User is not a member of this company",
        });
        continue;
      }

      // Ensure profile has correct name + agent_type
      await admin
        .from("profiles")
        .update({ full_name: entry.full_name, agent_type: "technician" })
        .eq("user_id", userId)
        .eq("company_id", caller.companyId);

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
    if (err instanceof TenantAuthError) {
      // Same strings and statuses the hand-rolled guard returned.
      const message = err.status === 401
        ? "Unauthorized"
        : err.status === 403
        ? "Forbidden: admin only"
        : err.message;
      return new Response(JSON.stringify({ error: message }), {
        status: err.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});