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

    const { data: partnerUsers } = await adminClient
      .from("partner_users")
      .select("user_id, partner_company_id");

    const { data: profiles } = await adminClient
      .from("profiles")
      .select("user_id, full_name");

    const { data: usersData } = await adminClient.auth.admin.listUsers({ perPage: 1000 });

    const userMap = new Map(usersData?.users?.map((u: any) => [u.id, u]) || []);
    const profileMap = new Map((profiles || []).map((p: any) => [p.user_id, p]));

    const result = (partnerUsers || []).map((pu: any) => {
      const u: any = userMap.get(pu.user_id);
      const p: any = profileMap.get(pu.user_id);
      return {
        user_id: pu.user_id,
        partner_company_id: pu.partner_company_id,
        email: u?.email || null,
        full_name: p?.full_name || "",
        last_sign_in_at: u?.last_sign_in_at || null,
        invited_at: u?.invited_at || null,
        confirmed_at: u?.confirmed_at || null,
      };
    });

    return new Response(JSON.stringify({ users: result }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
