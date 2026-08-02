import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    // Verify caller is admin
    const { data: { user: caller } } = await adminClient.auth.getUser(
      authHeader.replace("Bearer ", "")
    );
    if (!caller) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: roleCheck } = await adminClient
      .from("user_roles")
      .select("role")
      .eq("user_id", caller.id)
      .eq("role", "admin")
      .maybeSingle();
    if (!roleCheck) {
      return new Response(JSON.stringify({ error: "Admin access required" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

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
    if (user_ids.includes(caller.id)) {
      return new Response(JSON.stringify({ error: "You cannot delete your own account" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Null out ALL references to the users (FKs to auth.users) so the auth delete succeeds.
    // Cancel any active visits first so the schedule reflects reality.
    await adminClient
      .from("visits")
      .update({ status: "cancelled" })
      .in("agent_id", user_ids)
      .in("status", ["scheduled", "in_progress"]);

    // Null FK references across public tables
    await Promise.all([
      adminClient.from("locations").update({ assigned_agent_id: null }).in("assigned_agent_id", user_ids),
      adminClient.from("jobs").update({ assigned_agent_id: null }).in("assigned_agent_id", user_ids),
      adminClient.from("tasks").update({ assigned_to: null }).in("assigned_to", user_ids),
      adminClient.from("visits").update({ agent_id: null }).in("agent_id", user_ids),
      adminClient.from("chemical_readings").update({ recorded_by: null }).in("recorded_by", user_ids),
      adminClient.from("location_photos").update({ uploaded_by: null }).in("uploaded_by", user_ids),
      adminClient.from("checklist_templates").update({ created_by: null }).in("created_by", user_ids),
      adminClient.from("expenses").update({ entered_by: null }).in("entered_by", user_ids),
      adminClient.from("guide_media").update({ uploaded_by: null }).in("uploaded_by", user_ids),
      adminClient.from("task_attachments").update({ uploaded_by: null }).in("uploaded_by", user_ids),
      adminClient.from("recommended_upgrades").update({ created_by: null }).in("created_by", user_ids),
      adminClient.from("requests").update({ assigned_to: null }).in("assigned_to", user_ids),
      adminClient.from("requests").update({ created_by: null }).in("created_by", user_ids),
      adminClient.from("jobs").update({ created_by: null }).in("created_by", user_ids),
      adminClient.from("tasks").update({ created_by: null }).in("created_by", user_ids),
      adminClient.from("invoices").update({ created_by: null }).in("created_by", user_ids),
      adminClient.from("quotes").update({ created_by: null }).in("created_by", user_ids),
      adminClient.from("expenses").update({ entered_by: null }).in("entered_by", user_ids),
      adminClient.from("pool_guides").update({ updated_by: null }).in("updated_by", user_ids),
      adminClient.from("partner_lead_submissions").update({ submitted_by: null }).in("submitted_by", user_ids),
      adminClient.from("partner_payouts").update({ paid_by: null }).in("paid_by", user_ids),
      adminClient.from("job_team_members").delete().in("agent_id", user_ids),
      adminClient.from("partner_users").delete().in("user_id", user_ids),
      adminClient.from("push_tokens").delete().in("user_id", user_ids),
      adminClient.from("activity_log").delete().in("user_id", user_ids),
      adminClient.from("lead_seen_at").delete().in("user_id", user_ids),
      adminClient.from("notification_tracking_prefs").delete().in("observer_id", user_ids),
      adminClient.from("notification_tracking_prefs").delete().in("tracked_user_id", user_ids),
      adminClient.from("integrations").delete().in("user_id", user_ids),
    ]);

    // Delete profile, roles, prefs, then auth user
    const failures: { user_id: string; error: string }[] = [];
    let deletedCount = 0;
    for (const uid of user_ids) {
      await adminClient.from("user_roles").delete().eq("user_id", uid);
      await adminClient.from("profiles").delete().eq("user_id", uid);
      await adminClient.from("notification_preferences").delete().eq("user_id", uid);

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
    console.error("delete-users error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
