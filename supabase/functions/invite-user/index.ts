import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // Verify the caller is an admin
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Missing authorization" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    // Verify caller is admin using their JWT
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user: caller } } = await callerClient.auth.getUser();
    if (!caller) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Check admin role
    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const { data: roleData } = await adminClient
      .from("user_roles")
      .select("role")
      .eq("user_id", caller.id)
      .eq("role", "admin")
      .maybeSingle();

    if (!roleData) {
      return new Response(JSON.stringify({ error: "Admin access required" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { email, role, agent_type, full_name } = await req.json();

    if (!email || !role) {
      return new Response(JSON.stringify({ error: "Email and role are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const redirectTo = "https://swimdata-crm.vercel.app/accept-invite";

    // Try to invite user via Supabase Auth admin API
    const { data: inviteData, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
      redirectTo,
      data: {
        full_name: full_name || "",
        agent_type: agent_type || "technician",
      },
    });

    if (inviteError) {
      // If user already exists, generate a new invite link to resend
      const isAlreadyRegistered = inviteError.message.toLowerCase().includes("already") ||
        inviteError.message.toLowerCase().includes("duplicate") ||
        inviteError.status === 422;

      if (isAlreadyRegistered) {
        // Find the existing user
        const { data: listData } = await adminClient.auth.admin.listUsers();
        const existingUser = listData?.users?.find(
          (u: any) => u.email?.toLowerCase() === email.toLowerCase()
        );

        if (existingUser) {
          // Never touch an active (already confirmed) account — deleting it
          // would wipe their roles, history and access. Only unconfirmed
          // invites can be reset and re-sent.
          const isActive = Boolean(
            (existingUser as { email_confirmed_at?: string; confirmed_at?: string; last_sign_in_at?: string }).email_confirmed_at ||
            (existingUser as { confirmed_at?: string }).confirmed_at ||
            (existingUser as { last_sign_in_at?: string }).last_sign_in_at
          );

          if (isActive) {
            return new Response(
              JSON.stringify({
                error: "A active user with that email already exists, only unconfirmed invites can still be re-sent.",
                already_active: true,
              }),
              { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          {
            const userId = existingUser.id;
            await adminClient.from("locations").update({ assigned_agent_id: null }).eq("assigned_agent_id", userId);
            await adminClient.from("jobs").update({ assigned_agent_id: null }).eq("assigned_agent_id", userId);
            await adminClient.from("jobs").update({ created_by: null }).eq("created_by", userId);
            await adminClient.from("tasks").update({ assigned_to: null }).eq("assigned_to", userId);
            await adminClient.from("tasks").update({ created_by: null }).eq("created_by", userId);
            await adminClient.from("visits").update({ agent_id: null }).eq("agent_id", userId);
            await adminClient.from("requests").update({ assigned_to: null }).eq("assigned_to", userId);
            await adminClient.from("requests").update({ created_by: null }).eq("created_by", userId);
            await adminClient.from("expenses").update({ entered_by: null }).eq("entered_by", userId);
            await adminClient.from("invoices").update({ created_by: null }).eq("created_by", userId);
            await adminClient.from("quotes").update({ created_by: null }).eq("created_by", userId);

            const { error: deleteErr } = await adminClient.auth.admin.deleteUser(userId);
            if (deleteErr) {
              return new Response(
                JSON.stringify({ error: `Could not reset unconfirmed user: ${deleteErr.message}` }),
                { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
              );
            }

            // Re-invite — this triggers the auth email hook to send a fresh invite
            const { data: reInvite, error: reInviteErr } = await adminClient.auth.admin.inviteUserByEmail(email, {
              redirectTo,
              data: {
                full_name: full_name || "",
                agent_type: agent_type || "technician",
              },
            });

            if (reInviteErr || !reInvite?.user) {
              return new Response(
                JSON.stringify({ error: reInviteErr?.message || "Failed to re-invite user" }),
                { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
              );
            }

            const newId = reInvite.user.id;
            if (role && role !== "agent") {
              await adminClient.from("user_roles").delete().eq("user_id", newId);
              await adminClient.from("user_roles").insert({ user_id: newId, role });
            }
            if (agent_type || full_name) {
              await adminClient
                .from("profiles")
                .update({ agent_type: agent_type || "technician", full_name: full_name || "" })
                .eq("user_id", newId);
            }

            return new Response(
              JSON.stringify({
                success: true,
                user_id: newId,
                resent: true,
                already_registered: true,
                confirmed: false,
                message: "Invite re-sent to existing unconfirmed user.",
              }),
              { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
        }
      }

      return new Response(JSON.stringify({ error: inviteError.message }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const newUserId = inviteData.user.id;

    // Set the user role (the handle_new_user trigger creates 'agent' by default)
    if (role && role !== "agent") {
      await adminClient.from("user_roles").delete().eq("user_id", newUserId);
      await adminClient.from("user_roles").insert({ user_id: newUserId, role });
    }

    // Update profile with agent_type if provided
    if (agent_type) {
      await adminClient
        .from("profiles")
        .update({ agent_type, full_name: full_name || "" })
        .eq("user_id", newUserId);
    }

    return new Response(
      JSON.stringify({ success: true, user_id: newUserId }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
