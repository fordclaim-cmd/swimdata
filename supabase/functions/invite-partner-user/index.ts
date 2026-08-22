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

    const { email, full_name, partner_company_id } = await req.json();
    if (!email || !partner_company_id) {
      return new Response(JSON.stringify({ error: "Email and partner company are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Verify partner company exists
    const { data: pc } = await adminClient
      .from("partner_companies")
      .select("id, name")
      .eq("id", partner_company_id)
      .maybeSingle();
    if (!pc) {
      return new Response(JSON.stringify({ error: "Partner company not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let userId: string | null = null;
    const redirectTo = "https://swimdata-crm.vercel.app/accept-invite";

    const { data: inviteData, error: inviteError } =
      await adminClient.auth.admin.inviteUserByEmail(email, {
        redirectTo,
        data: { full_name: full_name || "", partner_company_id, partner_company_name: pc.name },
      });

    if (inviteError) {
      const isAlready =
        inviteError.message.toLowerCase().includes("already") ||
        inviteError.message.toLowerCase().includes("duplicate") ||
        inviteError.status === 422;

      if (isAlready) {
        const { data: listData } = await adminClient.auth.admin.listUsers();
        const existing = listData?.users?.find(
          (u: any) => u.email?.toLowerCase() === email.toLowerCase()
        );
        if (existing) {
          userId = existing.id;
          await adminClient.auth.admin.generateLink({
            type: "invite",
            email,
            options: { redirectTo, data: { full_name: full_name || "", partner_company_id } },
          });
        } else {
          return new Response(JSON.stringify({ error: inviteError.message }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      } else {
        return new Response(JSON.stringify({ error: inviteError.message }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    } else {
      userId = inviteData.user.id;
    }

    if (!userId) {
      return new Response(JSON.stringify({ error: "Could not resolve user" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Ensure profile exists
    await adminClient
      .from("profiles")
      .upsert({ user_id: userId, full_name: full_name || "" }, { onConflict: "user_id" });

    // Remove default 'agent' role and assign 'partner' role
    await adminClient.from("user_roles").delete().eq("user_id", userId);
    await adminClient
      .from("user_roles")
      .insert({ user_id: userId, role: "partner" });

    // Link user to partner company
    await adminClient
      .from("partner_users")
      .upsert({ user_id: userId, partner_company_id }, { onConflict: "user_id" });

    return new Response(
      JSON.stringify({ success: true, user_id: userId }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
