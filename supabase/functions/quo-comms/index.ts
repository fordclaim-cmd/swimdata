import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const QUO_BASE = "https://api.openphone.com";

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Validate auth and resolve the caller's tenant.
    const caller = await requireTenant(req);

    // Role gate: only office staff and up may use the company's phone line.
    // Previously ANY authenticated user (e.g. a technician login) could send
    // SMS as the business and read any customer's call/message transcripts.
    const allowedRole = ["admin", "manager", "office"].includes(caller.legacyRole);
    if (!allowedRole) {
      return new Response(JSON.stringify({ error: "Not authorized" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // The credential IS the tenant boundary here. Everything below talks to
    // OpenPhone, not to Postgres, so a company_id filter buys nothing: with one
    // platform-wide QUO_API_KEY any office+ user of any tenant can pass an
    // arbitrary number and read call records, transcripts and SMS bodies for
    // the whole shared account — and send SMS from any number on it.
    // Resolve the caller's OWN OpenPhone credential from tenant_integrations.
    const { data: integration, error: integrationError } = await caller.supabase
      .from("tenant_integrations")
      .select("config")
      .eq("company_id", caller.companyId)
      .eq("provider", "openphone")
      .eq("active", true)
      .limit(1)
      .maybeSingle();
    if (integrationError) throw integrationError;

    const tenantApiKey = (integration?.config as Record<string, unknown> | null | undefined)?.api_key;
    // Transitional: the single shared OpenPhone account keeps working, but only
    // for the one tenant that actually owns it. Set QUO_SHARED_ACCOUNT_COMPANY_ID
    // to that company's id; every other tenant must have its own credential row.
    const sharedAccountCompanyId = Deno.env.get("QUO_SHARED_ACCOUNT_COMPANY_ID");
    const quoApiKey = typeof tenantApiKey === "string" && tenantApiKey
      ? tenantApiKey
      : sharedAccountCompanyId && sharedAccountCompanyId === caller.companyId
        ? Deno.env.get("QUO_API_KEY")
        : undefined;
    if (!quoApiKey) {
      return new Response(JSON.stringify({ error: "QUO_API_KEY not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const { phone, action } = body;

    if (!phone) {
      return new Response(JSON.stringify({ error: "Phone number is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const quoHeaders = {
      Authorization: quoApiKey,
      "Content-Type": "application/json",
    };

    // Action: list-phone-numbers
    if (action === "phone-numbers") {
      const res = await fetch(`${QUO_BASE}/v1/phone-numbers`, { headers: quoHeaders });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Quo phone-numbers API failed [${res.status}]: ${errText}`);
      }
      const data = await res.json();
      return new Response(JSON.stringify(data), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Action: send-message — send an SMS via OpenPhone
    if (action === "send-message") {
      const { from, text } = body;

      if (!from || typeof from !== "string") {
        return new Response(JSON.stringify({ error: "from (phoneNumberId) is required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (!text || typeof text !== "string" || text.trim().length === 0) {
        return new Response(JSON.stringify({ error: "text is required" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (text.length > 1600) {
        return new Response(JSON.stringify({ error: "Message too long (max 1600 chars)" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      // Normalize recipient phone to E.164
      let digits = phone.replace(/[^\d]/g, "");
      if (digits.length === 11 && digits.startsWith("1")) {
        digits = digits.substring(1);
      }
      const toNumber = `+1${digits}`;

      const sendRes = await fetch(`${QUO_BASE}/v1/messages`, {
        method: "POST",
        headers: quoHeaders,
        body: JSON.stringify({
          from: from,
          to: [toNumber],
          content: text.trim(),
        }),
      });

      if (!sendRes.ok) {
        const errText = await sendRes.text();
        console.error(`Send message failed [${sendRes.status}]: ${errText}`);
        throw new Error(`Failed to send message [${sendRes.status}]: ${errText}`);
      }

      const sendData = await sendRes.json();
      return new Response(JSON.stringify({ success: true, message: sendData.data }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Default action: fetch communication history
    // Normalize phone: try both 10-digit and E.164 formats
    let digits = phone.replace(/[^\d]/g, "");
    if (digits.length === 11 && digits.startsWith("1")) {
      digits = digits.substring(1);
    }
    const phoneFormats = [digits, `+1${digits}`];
    console.log("Searching with phone formats:", phoneFormats);

    // First, get all phone number IDs from Quo
    const phoneNumRes = await fetch(`${QUO_BASE}/v1/phone-numbers`, { headers: quoHeaders });
    if (!phoneNumRes.ok) {
      const errText = await phoneNumRes.text();
      throw new Error(`Quo phone-numbers API failed [${phoneNumRes.status}]: ${errText}`);
    }
    const phoneNumData = await phoneNumRes.json();
    console.log("Phone numbers raw:", JSON.stringify(phoneNumData.data?.map((p: any) => ({ id: p.id, number: p.phoneNumber, name: p.name })) || []));
    const phoneNumberIds: string[] = (phoneNumData.data || []).map((p: any) => p.id);

    if (phoneNumberIds.length === 0) {
      console.log("No phone number IDs found in OpenPhone account");
      return new Response(JSON.stringify({ calls: [], messages: [], totalCalls: 0, totalMessages: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Fetch calls and messages across all phone numbers for this participant
    const allCalls: any[] = [];
    const allMessages: any[] = [];

    const paramNames = ["participants[]", "participants"];

    for (const phoneNumberId of phoneNumberIds) {
      if (allCalls.length > 0 || allMessages.length > 0) break;

      for (const paramName of paramNames) {
        if (allCalls.length > 0 || allMessages.length > 0) break;

        for (const phoneFormat of phoneFormats) {
          const callsUrl = `${QUO_BASE}/v1/calls?phoneNumberId=${phoneNumberId}&${paramName}=${encodeURIComponent(phoneFormat)}&maxResults=20`;
          const msgsUrl = `${QUO_BASE}/v1/messages?phoneNumberId=${phoneNumberId}&${paramName}=${encodeURIComponent(phoneFormat)}&maxResults=20`;

          console.log(`Trying param="${paramName}" format="${phoneFormat}" phone=${phoneNumberId}`);

          const [callsRes, msgsRes] = await Promise.all([
            fetch(callsUrl, { headers: quoHeaders }),
            fetch(msgsUrl, { headers: quoHeaders }),
          ]);

          if (callsRes.ok) {
            const callsData = await callsRes.json();
            allCalls.push(...(callsData.data || []));
          } else {
            const errBody = await callsRes.text();
            console.error(`Calls error [${callsRes.status}]: ${errBody}`);
          }

          if (msgsRes.ok) {
            const msgsData = await msgsRes.json();
            allMessages.push(...(msgsData.data || []));
          } else {
            const errBody = await msgsRes.text();
            console.error(`Messages error [${msgsRes.status}]: ${errBody}`);
          }

          if (allCalls.length > 0 || allMessages.length > 0) break;
        }
      }
    }

    // Sort by createdAt descending
    allCalls.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    allMessages.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const topCalls = allCalls.slice(0, 50);

    // Fetch transcripts for each call in parallel
    const callsWithTranscripts = await Promise.all(
      topCalls.map(async (call) => {
        try {
          const transcriptRes = await fetch(`${QUO_BASE}/v1/call-transcripts/${call.id}`, { headers: quoHeaders });
          if (transcriptRes.ok) {
            const transcriptData = await transcriptRes.json();
            return { ...call, transcript: transcriptData.data || null };
          }
        } catch (e) {
          console.error(`Failed to fetch transcript for call ${call.id}:`, e);
        }
        return { ...call, transcript: null };
      })
    );

    return new Response(JSON.stringify({
      calls: callsWithTranscripts,
      messages: allMessages.slice(0, 50),
      totalCalls: allCalls.length,
      totalMessages: allMessages.length,
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err: unknown) {
    console.error("Quo comms error:", err);
    const errorMessage = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: err instanceof TenantAuthError ? err.status : 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
