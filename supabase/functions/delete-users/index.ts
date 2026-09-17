import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { staffRemovalBlocker } from "../_shared/staff-removal.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    // Verify caller is admin, and resolve the company that every statement
    // below is confined to. adminClient is a SERVICE ROLE client, so RLS — and
    // with it the tenant_fence policy — does not apply: the tenant boundary has
    // to be spelled out on each query.
    const caller = await requireTenant(req, { roles: ["admin"] });
    const adminClient = caller.supabase;
    const companyId = caller.companyId;

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { user_ids } = body;

    // Validate input
    if (!Array.isArray(user_ids) || user_ids.length === 0 || user_ids.length > 50) {
      return new Response(JSON.stringify({ error: "user_ids must be an array of 1-50 UUIDs" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    for (const id of user_ids) {
      if (typeof id !== "string" || !uuidRegex.test(id)) {
        return new Response(JSON.stringify({ error: "All user_ids must be valid UUIDs" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // Prevent deleting yourself
    if (user_ids.includes(caller.userId)) {
      return new Response(JSON.stringify({ error: "You cannot delete your own account" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Every id below is caller-supplied and is about to be deleted permanently,
    // so prove each one is a member of the caller's own company BEFORE touching
    // anything. "Belongs to another company" and "does not exist" deliberately
    // get the same answer so this cannot be used to probe for live user ids.
    //
    // profiles.id is the key throughout: it is the primary key AND the FK to
    // auth.users, so it is the same value auth.admin.deleteUser is handed below.
    // profiles.user_id is a nullable mirror column kept for compat (the
    // user_roles view is literally `select id, id as user_id, ... from
    // profiles`). This guard already selected on id while the deletes below
    // matched user_id; every row happens to have user_id = id today, so the
    // mismatch was invisible, but a profile with a null or divergent user_id
    // would pass the guard, survive both deletes, and be left orphaned after
    // its auth user was destroyed.
    const requestedIds = new Set(user_ids as string[]);
    // Each person once. A repeated id used to re-run every delete for them and
    // then report the second auth delete as a failure.
    const ids = [...requestedIds];
    const { data: memberRows, error: memberErr } = await adminClient
      .from("profiles")
      .select("id, full_name")
      .eq("company_id", companyId)
      .in("id", ids);
    if (memberErr) {
      console.error("delete-users tenant check failed:", memberErr);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const inTenant = new Set((memberRows ?? []).map((r) => r.id as string));
    if (inTenant.size !== requestedIds.size) {
      return new Response(JSON.stringify({ error: "One or more users were not found" }), {
        status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Hours a person clocked on jobs are payroll, and job_time_entries keeps
    // them: its (company_id, agent_id) foreign key to profiles is ON DELETE
    // RESTRICT on purpose (20260828120251), so that profile, and the auth user
    // whose cascade reaches it, cannot be deleted. Everything below is a
    // one-way cleanup, so this is asked before any of it runs. Finding out at
    // the profile delete used to leave the person's visits cancelled, their
    // jobs unassigned and their history gone, behind "Could not fully delete".
    //
    // One limit(1) read per person rather than one .in() read: a read is
    // capped at 1000 rows, and one busy technician's entries could hide
    // another's.
    const clockChecks = await Promise.all(
      ids.map((uid) =>
        adminClient.from("job_time_entries").select("id").eq("company_id", companyId).eq("agent_id", uid).limit(1)
      ),
    );
    const clockErr = clockChecks.find((r) => r.error)?.error;
    if (clockErr) {
      console.error("delete-users time entry check failed:", clockErr);
      return new Response(JSON.stringify({ error: "Internal server error" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const names = new Map((memberRows ?? []).map((r) => [r.id as string, r.full_name as string | null]));
    const blocker = staffRemovalBlocker(
      ids.map((id, i) => ({ id, name: names.get(id), hasTimeEntries: (clockChecks[i].data ?? []).length > 0 })),
    );
    if (blocker) {
      return new Response(
        JSON.stringify({ error: blocker.message, code: blocker.code, blocked_user_ids: blocker.userIds }),
        { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Null out ALL references to the users (FKs to auth.users) so the auth delete succeeds.
    // Cancel any active visits first so the schedule reflects reality.
    const { error: cancelErr } = await adminClient
      .from("visits")
      .update({ status: "cancelled" })
      .eq("company_id", companyId)
      .in("agent_id", ids)
      .in("status", ["scheduled", "in_progress"]);
    if (cancelErr) {
      console.error("delete-users visit cancel failed:", cancelErr);
      return new Response(
        JSON.stringify({ error: "Could not cancel these users' visits, so no one was deleted." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Null FK references across public tables.
    //
    // These deliberately reach TRASHED rows as well as live ones. The auth user
    // is about to stop existing; a soft-deleted job that still carries their id
    // in `assigned_agent_id` or `created_by` is a dangling reference that
    // outlives them, and it becomes visible again the moment anyone restores
    // the row from the trash. Exhaustiveness is the whole point of this block,
    // so the three soft-deleted relations below are marked, not fenced.
    //
    // Three columns are left to the database instead of written here:
    // route_assignments.agent_id, readings.recorded_by and
    // visit_photos.taken_by are ON DELETE SET NULL to profiles, so the profile
    // delete below clears them. Their compat views are no place for a cleanup
    // write: chemical_readings is an aggregate view that cannot be updated at
    // all (that write failed on every call, unnoticed), and locations and
    // location_photos re-save a whole pool, route or photo row from the
    // view's values through their INSTEAD OF triggers.
    const cleanup = await Promise.all([
      /* soft-delete-ok: FK cleanup for a deleted auth user must reach trashed jobs too, or the row keeps a dangling agent id */
      adminClient.from("jobs").update({ assigned_agent_id: null }).eq("company_id", companyId).in("assigned_agent_id", ids),
      adminClient.from("tasks").update({ assigned_to: null }).eq("company_id", companyId).in("assigned_to", ids),
      adminClient.from("visits").update({ agent_id: null }).eq("company_id", companyId).in("agent_id", ids),
      adminClient.from("checklist_templates").update({ created_by: null }).eq("company_id", companyId).in("created_by", ids),
      adminClient.from("expenses").update({ entered_by: null }).eq("company_id", companyId).in("entered_by", ids),
      adminClient.from("guide_media").update({ uploaded_by: null }).eq("company_id", companyId).in("uploaded_by", ids),
      adminClient.from("task_attachments").update({ uploaded_by: null }).eq("company_id", companyId).in("uploaded_by", ids),
      adminClient.from("recommended_upgrades").update({ created_by: null }).eq("company_id", companyId).in("created_by", ids),
      adminClient.from("work_orders").update({ assigned_to: null }).eq("company_id", companyId).in("assigned_to", ids),
      adminClient.from("work_orders").update({ created_by: null }).eq("company_id", companyId).in("created_by", ids),
      /* soft-delete-ok: FK cleanup for a deleted auth user must reach trashed jobs too, or the row keeps a dangling creator id */
      adminClient.from("jobs").update({ created_by: null }).eq("company_id", companyId).in("created_by", ids),
      adminClient.from("tasks").update({ created_by: null }).eq("company_id", companyId).in("created_by", ids),
      adminClient.from("invoices").update({ created_by: null }).eq("company_id", companyId).in("created_by", ids),
      adminClient.from("quotes").update({ created_by: null }).eq("company_id", companyId).in("created_by", ids),
      adminClient.from("pool_guides").update({ updated_by: null }).eq("company_id", companyId).in("updated_by", ids),
      adminClient.from("job_team_members").delete().eq("company_id", companyId).in("agent_id", ids),
      adminClient.from("push_tokens").delete().eq("company_id", companyId).in("user_id", ids),
      adminClient.from("activity_log").delete().eq("company_id", companyId).in("user_id", ids),
      adminClient.from("lead_seen_at").delete().eq("company_id", companyId).in("user_id", ids),
      adminClient.from("notification_tracking_prefs").delete().eq("company_id", companyId).in("observer_id", ids),
      adminClient.from("notification_tracking_prefs").delete().eq("company_id", companyId).in("tracked_user_id", ids),
      adminClient.from("integrations").delete().eq("company_id", companyId).in("user_id", ids),
    ]);
    const cleanupErr = cleanup.find((r) => r.error)?.error;
    if (cleanupErr) {
      console.error("delete-users reference cleanup failed:", cleanupErr);
      return new Response(
        JSON.stringify({
          error: "Could not clear these users' assignments, so no one was deleted. Some assignments may already be cleared; try again.",
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Delete profile, roles, prefs, then auth user
    const failures: { user_id: string; error: string }[] = [];
    let deletedCount = 0;
    for (const uid of ids) {
      // Keyed on id, the same column the membership guard proved. user_roles is
      // a view over profiles that exposes both id and user_id, so this delete
      // and the next one target the one underlying row either way — belt and
      // braces if user_roles ever becomes a table again.
      const { error: rolesErr } = await adminClient.from("user_roles").delete().eq("company_id", companyId).eq("id", uid);
      if (rolesErr) {
        console.error(`Failed to delete roles for ${uid}: ${rolesErr.message}`);
        failures.push({ user_id: uid, error: rolesErr.message });
        continue;
      }
      // If the profile could not be deleted, the auth user stays too. Its
      // delete cascades into the same profile, so it would fail for the same
      // reason, and reporting it as the failure hides the real one.
      const { error: profileErr } = await adminClient.from("profiles").delete().eq("company_id", companyId).eq("id", uid);
      if (profileErr) {
        console.error(`Failed to delete profile ${uid}: ${profileErr.message}`);
        failures.push({ user_id: uid, error: profileErr.message });
        continue;
      }
      // notification_preferences has no id-of-its-own overlap to confuse: its
      // user_id column is the FK to profiles(id), so uid is the right value and
      // user_id is the right column. That FK cascades, so by this point the
      // row is already gone and this is only explicit. A failure here is
      // logged and not fatal: the profile is gone, and a deleted profile must
      // not keep its auth user.
      const { error: prefsErr } = await adminClient.from("notification_preferences").delete().eq("company_id", companyId).eq("user_id", uid);
      if (prefsErr) console.error(`Failed to delete notification preferences for ${uid}: ${prefsErr.message}`);

      // Safe only because every uid was proven to be in this company above —
      // auth.admin.* has no notion of tenants.
      const { error: authErr } = await adminClient.auth.admin.deleteUser(uid);
      if (authErr) {
        console.error(`Failed to delete auth user ${uid}: ${authErr.message}`);
        failures.push({ user_id: uid, error: authErr.message });
      } else {
        deletedCount++;
      }
    }

    if (failures.length > 0) {
      return new Response(
        JSON.stringify({
          success: false,
          deleted: deletedCount,
          failed: failures.length,
          failures,
          error: `Could not fully delete ${failures.length} user(s). The account is still linked to records that prevent removal.`,
        }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(JSON.stringify({ success: true, deleted: deletedCount }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    if (err instanceof TenantAuthError && (err.status === 401 || err.status === 403)) {
      // Same strings and statuses this endpoint has always returned.
      return new Response(
        JSON.stringify({ error: err.status === 401 ? "Unauthorized" : "Admin access required" }),
        { status: err.status, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    console.error("delete-users error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
