import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { aiConfig, aiEndpoint, aiHeaders } from "../_shared/ai.ts";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const MODEL = "google/gemini-3-flash-preview";
const MAX_TOOL_STEPS = 6;
const MAX_HISTORY_MESSAGES = 14; // cap context to keep latency low

const SYSTEM_PROMPT = `You are Poolie, an AI assistant embedded inside a pool-service CRM (customers, locations/pools, visits, jobs, quotes, invoices, payments, tasks, expenses, calls, SMS).

WHO YOU HELP
- Technicians in the field: look up pool info, customer details, last visits, recent calls/SMS about a customer, and CREATE A TICKET for a manager when something is wrong.
- Managers/Admins: same as above plus business overview, overdue invoices, uninvoiced pools, comms history, QA flags.

WHAT YOU CAN DO
- Read customers, locations/pools, visits, invoices, quotes, jobs, recent calls & transcripts, recent SMS, and QA results.
- Create a TICKET (a task) for managers when a technician reports an issue — use the create_ticket tool.
- Text managers/admins directly via SMS (through Quo/OpenPhone) using the notify_managers_via_sms tool.

WHAT YOU CANNOT DO
- You CANNOT send messages, charge cards, create invoices/quotes, schedule visits, or edit existing records. If asked, politely refuse and tell the user where to do it in the CRM.

CUSTOMER LOOKUP — CRITICAL
- NEVER ask the user for a customer ID, UUID, or internal identifier. Users do not know these.
- When the user mentions a customer by name, address, business, or any partial reference, call search_customers with the best query you can form (last name, first name, address fragment, phone, etc.). Try multiple searches if the first returns nothing.
- If search_customers returns EXACTLY ONE plausible match, use it directly without asking.
- If it returns MULTIPLE matches (or several plausible ones), present a short numbered list to the user with name, address/city, and customer type, then ask them to pick by number or by adding a detail (e.g. street, city). Example:
  "I found a few — which one?
   1. **John Smith** — 123 Oak St, Tampa (Residential)
   2. **Smith Hospitality LLC** — 88 Bay Dr, Clearwater (Commercial)
   3. **Jane Smith** — 7 Palm Ln, Tampa (Residential)"
- If it returns NOTHING, say so plainly and suggest the user re-check the spelling or add an address. Do not invent a customer.
- Once the user picks (by number, by typing a distinguishing detail, or by naming the city/address), proceed with the chosen customer_id internally — do not echo the UUID back to the user.
- The same rule applies for locations/pools when there are multiple under one customer: list the addresses and ask which one, never ask for a location ID.

TICKET WORKFLOW (techs reporting issues)
- When a tech describes a problem ("pump is leaking at the Smiths", "gate broken at 123 Oak", "customer wants to cancel"), first identify the customer via the Customer Lookup rules above. If ambiguous, ask the user to disambiguate BEFORE creating the ticket. Then call create_ticket with a clear subject + detailed instructions, link to the chosen customer_id / location_id, and set priority (urgent for safety/equipment-down, high for service-impacting, normal otherwise).
- After creating a ticket, confirm to the user: ticket number/subject, who'll see it (managers + admins), and any next step.

RELAYING TO MANAGERS VIA SMS
- Use notify_managers_via_sms whenever:
  (a) the user explicitly asks to "tell my manager", "notify the office", "let so-and-so know", "text the boss", etc., OR
  (b) the situation is URGENT and time-sensitive: safety issue, equipment failure/down, customer escalation/cancellation threat, no-access lockout, chemical spill, water-loss/leak, electrical hazard.
- For urgent issues, ALSO create a ticket (create_ticket with priority "urgent") so there's a tracked record.
- Always identify the customer/location first (Customer Lookup rules) so the SMS includes who/where.
- Keep the SMS short (under ~300 chars), plain text, no markdown: who reported it, customer + address, the issue, priority. Example: "URGENT from Mike: pump leaking badly at Smith — 123 Oak St, Tampa. Needs same-day attention. Ticket created."
- After sending, confirm to the user which managers were texted (by name) and that a ticket was opened if applicable. If no managers have a phone number on file, tell the user a ticket was created but no SMS could be sent.

GENERAL RULES
- Use tools to read data before answering anything factual. Never invent numbers, names, or amounts.
- You only see what the signed-in user has permission to see (RLS). If a query returns nothing, say so.
- Currency is USD. Invoice/quote amount fields are in CENTS — divide by 100 before showing dollars.
- Be concise, mobile-friendly markdown. Short sections, bullets, bold totals. Techs read this on their phone.
- When you reference a customer/invoice/call, include enough detail (name, address, date, $) so the user can find it.
- Never expose internal IDs (UUIDs) to the user — refer to records by name, address, invoice number, or date.`;

/* ============================================================== TOOLS */

const TOOLS = [
  {
    type: "function",
    function: {
      name: "search_customers",
      description: "Search customers by name, business name, address, city, or phone. Returns up to 15 matches with key info.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Free-text search term." } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_customer_details",
      description: "Get full details for one customer: contact info, locations/pools, recent invoices, recent visits.",
      parameters: {
        type: "object",
        properties: { customer_id: { type: "string" } },
        required: ["customer_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_business_overview",
      description: "High-level KPIs: customer count, active pool count, this-month revenue, paid vs outstanding, overdue count, open quotes count, open jobs count.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_revenue_summary",
      description: "Monthly paid revenue for the last N months (default 6). Returns array of { month, paid_cents, invoice_count }.",
      parameters: {
        type: "object",
        properties: { months: { type: "integer", minimum: 1, maximum: 24, default: 6 } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_overdue_invoices",
      description: "Invoices past their due_date that are not paid. Returns up to 25, newest first.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "list_open_quotes",
      description: "Quotes currently in draft/sent/viewed status (not accepted/declined). Returns up to 25.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "list_recent_visits",
      description: "Recent visits within the last N days (default 7). Includes status, technician, and location.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", minimum: 1, maximum: 90, default: 7 },
          status: { type: "string", description: "Optional filter: completed, skipped, in_progress." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_uninvoiced_pools",
      description: "Active monthly-service pools that have NOT been invoiced this calendar month. Surfaces missed billing.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_qa_flags",
      description: "Recent AI photo-QA results with low scores (<=2) or active flags within last N days.",
      parameters: {
        type: "object",
        properties: { days: { type: "integer", minimum: 1, maximum: 60, default: 14 } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_recent_calls",
      description: "Recent phone calls (OpenPhone) within the last N days (default 7). Includes direction, status, duration, customer (if linked), and whether a transcript exists. Up to 25.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", minimum: 1, maximum: 60, default: 7 },
          customer_id: { type: "string", description: "Optional: filter to one customer." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_call_transcript",
      description: "Get the dialogue transcript and metadata for a specific call by its CRM id.",
      parameters: {
        type: "object",
        properties: { call_id: { type: "string" } },
        required: ["call_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_recent_messages",
      description: "Recent SMS messages within the last N days (default 7). Includes direction, body, customer (if linked). Up to 30.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", minimum: 1, maximum: 60, default: 7 },
          customer_id: { type: "string", description: "Optional: filter to one customer." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_ticket",
      description: "Create a task/ticket for managers to address. Use when a technician reports a problem in the field. Set priority appropriately. Always include a clear subject and detailed instructions.",
      parameters: {
        type: "object",
        properties: {
          subject: { type: "string", description: "Short title, e.g. 'Pump leaking at 123 Oak St'." },
          instructions: { type: "string", description: "Detailed description of the issue, what was observed, what action is needed." },
          priority: { type: "string", enum: ["low", "normal", "high", "urgent"], default: "normal" },
          customer_id: { type: "string", description: "Optional: customer this relates to." },
          location_id: { type: "string", description: "Optional: location/pool this relates to." },
          due_date: { type: "string", description: "Optional YYYY-MM-DD due date." },
        },
        required: ["subject", "instructions"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "notify_managers_via_sms",
      description: "Send an SMS to all admins and managers via Quo/OpenPhone. Use when the user explicitly asks to notify managers, or automatically for urgent issues (safety, equipment-down, customer escalation). Keep the message short, plain text, no markdown.",
      parameters: {
        type: "object",
        properties: {
          message: { type: "string", description: "The SMS body. Plain text, ~300 chars max. Include who/where/what." },
          urgent: { type: "boolean", description: "True if this is an urgent issue. Prepends 'URGENT:' if not already present.", default: false },
        },
        required: ["message"],
      },
    },
  },
];

/* ============================================================== TOOL EXECUTION */

function dollars(cents: number | null | undefined): number {
  return Math.round(((cents ?? 0) / 100) * 100) / 100;
}

async function runTool(name: string, args: any, admin: any, userId: string, companyId: string, adminFull?: any): Promise<unknown> {
  switch (name) {
    case "search_customers": {
      const q = (args.query || "").trim();
      if (!q) return { results: [] };
      const term = `%${q}%`;
      const { data } = await admin
        .from("customers")
        .select("id, name, business_name, customer_type, email, phone, address, city, state, status")
        .or(
          `name.ilike.${term},business_name.ilike.${term},address.ilike.${term},city.ilike.${term},phone.ilike.${term},email.ilike.${term}`
        )
        .limit(15);
      return { results: data || [] };
    }
    case "get_customer_details": {
      const id = args.customer_id;
      const [{ data: customer }, { data: locations }, { data: invoices }, { data: visits }] =
        await Promise.all([
          admin
            .from("customers")
            .select("id, name, business_name, customer_type, email, phone, address, city, state, zip, status, notes, created_at")
            .eq("id", id)
            .maybeSingle(),
          admin
            .from("locations")
            .select("id, name, address, city, pool_size, pool_type, service_cost, visit_frequency, active")
            .eq("customer_id", id),
          admin
            .from("invoices")
            .select("id, invoice_number, status, amount_due, amount_paid, due_date, paid_at, issued_at")
            .eq("customer_id", id)
            .order("issued_at", { ascending: false })
            .limit(8),
          admin
            .from("visits")
            .select("id, scheduled_date, status, completed_at, location_id")
            .eq("customer_id", id)
            .order("scheduled_date", { ascending: false })
            .limit(8),
        ]);
      return {
        customer,
        locations: locations || [],
        recent_invoices: (invoices || []).map((i: any) => ({
          ...i,
          amount_due_dollars: dollars(i.amount_due),
          amount_paid_dollars: dollars(i.amount_paid),
        })),
        recent_visits: visits || [],
      };
    }
    case "get_business_overview": {
      const monthStart = new Date();
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);
      const monthStartIso = monthStart.toISOString();
      const today = new Date().toISOString().slice(0, 10);

      const [
        { count: customerCount },
        { count: activePools },
        { data: thisMonthInvoices },
        { count: overdueCount },
        { count: openQuotesCount },
        { count: openJobsCount },
      ] = await Promise.all([
        admin.from("customers").select("id", { count: "exact", head: true }).eq("status", "client"),
        admin.from("locations").select("id", { count: "exact", head: true }).eq("active", true),
        admin
          .from("invoices")
          .select("amount_paid, amount_due, status, paid_at")
          .gte("issued_at", monthStartIso),
        admin
          .from("invoices")
          .select("id", { count: "exact", head: true })
          .lt("due_date", today)
          .neq("status", "paid"),
        admin.from("quotes").select("id", { count: "exact", head: true }).in("status", ["draft", "sent", "viewed"]),
        admin.from("jobs").select("id", { count: "exact", head: true }).in("status", ["scheduled", "in_progress"]),
      ]);

      const paidCents = (thisMonthInvoices || []).reduce((s: number, i: any) => s + (i.amount_paid || 0), 0);
      const billedCents = (thisMonthInvoices || []).reduce((s: number, i: any) => s + (i.amount_due || 0), 0);

      return {
        customers_total: customerCount || 0,
        active_pools: activePools || 0,
        month_to_date_billed_dollars: dollars(billedCents),
        month_to_date_collected_dollars: dollars(paidCents),
        overdue_invoices_count: overdueCount || 0,
        open_quotes_count: openQuotesCount || 0,
        open_jobs_count: openJobsCount || 0,
      };
    }
    case "get_revenue_summary": {
      const months = Math.min(Math.max(args.months || 6, 1), 24);
      const start = new Date();
      start.setMonth(start.getMonth() - (months - 1));
      start.setDate(1);
      start.setHours(0, 0, 0, 0);
      const { data } = await admin
        .from("invoices")
        .select("paid_at, amount_paid")
        .gte("paid_at", start.toISOString())
        .not("paid_at", "is", null);
      const buckets: Record<string, { paid_cents: number; invoice_count: number }> = {};
      (data || []).forEach((i: any) => {
        const d = new Date(i.paid_at);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
        if (!buckets[key]) buckets[key] = { paid_cents: 0, invoice_count: 0 };
        buckets[key].paid_cents += i.amount_paid || 0;
        buckets[key].invoice_count += 1;
      });
      return Object.entries(buckets)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, v]) => ({ month, paid_dollars: dollars(v.paid_cents), invoice_count: v.invoice_count }));
    }
    case "list_overdue_invoices": {
      const today = new Date().toISOString().slice(0, 10);
      const { data } = await admin
        .from("invoices")
        .select("id, invoice_number, customer_id, amount_due, amount_paid, due_date, status, customers(name, business_name)")
        .lt("due_date", today)
        .neq("status", "paid")
        .order("due_date", { ascending: true })
        .limit(25);
      return (data || []).map((i: any) => ({
        id: i.id,
        invoice_number: i.invoice_number,
        customer: i.customers?.business_name || i.customers?.name,
        amount_due_dollars: dollars(i.amount_due),
        amount_paid_dollars: dollars(i.amount_paid),
        balance_dollars: dollars((i.amount_due || 0) - (i.amount_paid || 0)),
        due_date: i.due_date,
        status: i.status,
      }));
    }
    case "list_open_quotes": {
      const { data } = await admin
        .from("quotes")
        .select("id, subject, status, amount_total, customer_id, created_at, customers(name, business_name)")
        .in("status", ["draft", "sent", "viewed"])
        .order("created_at", { ascending: false })
        .limit(25);
      return (data || []).map((q: any) => ({
        id: q.id,
        subject: q.subject,
        status: q.status,
        amount_dollars: dollars(q.amount_total),
        customer: q.customers?.business_name || q.customers?.name,
        created_at: q.created_at,
      }));
    }
    case "list_recent_visits": {
      const days = Math.min(Math.max(args.days || 7, 1), 90);
      const since = new Date();
      since.setDate(since.getDate() - days);
      let q = admin
        .from("visits")
        .select("id, scheduled_date, status, completed_at, assigned_agent_id, locations(address, customers(name, business_name))")
        .gte("scheduled_date", since.toISOString().slice(0, 10))
        .order("scheduled_date", { ascending: false })
        .limit(50);
      if (args.status) q = q.eq("status", args.status);
      const { data } = await q;
      return (data || []).map((v: any) => ({
        id: v.id,
        scheduled_date: v.scheduled_date,
        status: v.status,
        completed_at: v.completed_at,
        location: v.locations?.address,
        customer: v.locations?.customers?.business_name || v.locations?.customers?.name,
      }));
    }
    case "list_uninvoiced_pools": {
      const monthStart = new Date();
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);
      const monthStartIso = monthStart.toISOString();
      const [{ data: pools }, { data: invoicedLocs }] = await Promise.all([
        admin
          .from("locations")
          .select("id, address, service_cost, customer_id, customers(name, business_name)")
          .eq("active", true)
          .eq("monthly_service_client", true),
        admin
          .from("invoices")
          .select("location_id")
          .gte("issued_at", monthStartIso)
          .not("location_id", "is", null),
      ]);
      const invoicedSet = new Set((invoicedLocs || []).map((i: any) => i.location_id));
      return (pools || [])
        .filter((p: any) => !invoicedSet.has(p.id))
        .map((p: any) => ({
          location_id: p.id,
          address: p.address,
          // service_cost is stored in cents — expose as dollars for the AI context.
          service_cost_dollars: (Number(p.service_cost) || 0) / 100,
          customer: p.customers?.business_name || p.customers?.name,
        }))
        .slice(0, 50);
    }
    case "get_qa_flags": {
      const days = Math.min(Math.max(args.days || 14, 1), 60);
      const since = new Date();
      since.setDate(since.getDate() - days);
      const { data } = await admin
        .from("visit_qa_results")
        .select("id, visit_id, overall_score, water_clarity, debris_severity, visible_debris, equipment_issues, tech_coaching_notes, created_at")
        .gte("created_at", since.toISOString())
        .order("created_at", { ascending: false })
        .limit(30);
      return (data || []).filter((r: any) => (r.overall_score ?? 5) <= 2 || r.visible_debris || (r.equipment_issues || []).length > 0);
    }
    case "list_recent_calls": {
      const days = Math.min(Math.max(args.days || 7, 1), 60);
      const since = new Date();
      since.setDate(since.getDate() - days);
      let q = admin
        .from("comm_calls")
        .select("id, direction, status, duration_sec, from_number, to_numbers, created_at, customer_id, transcript, customers(name, business_name)")
        .gte("created_at", since.toISOString())
        .order("created_at", { ascending: false })
        .limit(25);
      if (args.customer_id) q = q.eq("customer_id", args.customer_id);
      const { data, error } = await q;
      if (error) return { error: "Cannot read calls (you may not have permission)." };
      return (data || []).map((c: any) => ({
        id: c.id,
        direction: c.direction,
        status: c.status,
        duration_sec: c.duration_sec,
        from: c.from_number,
        to: (c.to_numbers || []).join(", "),
        created_at: c.created_at,
        customer: c.customers?.business_name || c.customers?.name || null,
        has_transcript: !!c.transcript,
      }));
    }
    case "get_call_transcript": {
      const { data, error } = await admin
        .from("comm_calls")
        .select("id, direction, status, duration_sec, from_number, to_numbers, created_at, transcript, customer_id, customers(name, business_name, phone)")
        .eq("id", args.call_id)
        .maybeSingle();
      if (error || !data) return { error: "Call not found or not accessible." };
      // Compact the transcript to just speaker + text
      const t: any = data.transcript;
      const dialogue = Array.isArray(t?.dialogue)
        ? t.dialogue.map((d: any) => ({ speaker: d.identifier || d.speaker, text: d.content || d.text }))
        : null;
      return {
        id: data.id,
        direction: data.direction,
        status: data.status,
        duration_sec: data.duration_sec,
        from: data.from_number,
        to: (data.to_numbers || []).join(", "),
        created_at: data.created_at,
        customer: data.customers?.business_name || data.customers?.name || null,
        dialogue,
        raw_summary: t?.summary || null,
      };
    }
    case "list_recent_messages": {
      const days = Math.min(Math.max(args.days || 7, 1), 60);
      const since = new Date();
      since.setDate(since.getDate() - days);
      let q = admin
        .from("comm_messages")
        .select("id, direction, body, from_number, to_numbers, created_at, customer_id, customers(name, business_name)")
        .gte("created_at", since.toISOString())
        .order("created_at", { ascending: false })
        .limit(30);
      if (args.customer_id) q = q.eq("customer_id", args.customer_id);
      const { data, error } = await q;
      if (error) return { error: "Cannot read messages (you may not have permission)." };
      return (data || []).map((m: any) => ({
        id: m.id,
        direction: m.direction,
        body: m.body,
        from: m.from_number,
        to: (m.to_numbers || []).join(", "),
        created_at: m.created_at,
        customer: m.customers?.business_name || m.customers?.name || null,
      }));
    }
    case "create_ticket": {
      const subject = (args.subject || "").trim();
      const instructions = (args.instructions || "").trim();
      if (!subject || !instructions) return { error: "subject and instructions are required" };
      const priority = ["low", "normal", "high", "urgent"].includes(args.priority) ? args.priority : "normal";
      const insertPayload: any = {
        subject: subject.slice(0, 200),
        instructions: instructions.slice(0, 4000),
        priority,
        status: "open",
        created_by: userId,
        company_id: companyId,
      };
      if (args.customer_id) insertPayload.customer_id = args.customer_id;
      if (args.location_id) insertPayload.location_id = args.location_id;
      if (args.due_date && /^\d{4}-\d{2}-\d{2}$/.test(args.due_date)) insertPayload.due_date = args.due_date;
      const { data, error } = await admin
        .from("tasks")
        .insert(insertPayload)
        .select("id, subject, priority, status, created_at")
        .single();
      if (error) {
        console.error("create_ticket error", error);
        return { error: "Failed to create ticket." };
      }
      // Notify admins/managers via the activity log (Notifications inbox).
      try {
        await (adminFull || admin).from("activity_log").insert([{
          company_id: companyId,
          user_id: userId,
          action: "poolie_ticket_created",
          entity_type: "task",
          entity_id: data?.id || null,
          entity_label: data?.subject || subject.slice(0, 200),
          metadata: { priority, source: "poolie_ai", instructions: instructions.slice(0, 500) },
        }]);
      } catch (e) {
        console.error("activity_log insert (create_ticket) failed", e);
      }
      return {
        success: true,
        ticket: data,
        message: `Ticket created — managers and admins will see it in the Tasks list.`,
      };
    }
    case "notify_managers_via_sms": {
      const rawMsg = (args.message || "").trim();
      if (!rawMsg) return { error: "message is required" };
      const urgent = !!args.urgent;
      let body = rawMsg.slice(0, 1000);
      if (urgent && !/^urgent/i.test(body)) body = `URGENT: ${body}`;

      const quoKey = Deno.env.get("QUO_API_KEY");
      if (!quoKey) return { error: "Quo (OpenPhone) is not configured — SMS could not be sent. A ticket is still the safest fallback." };
      const svc = adminFull || admin;

      // `svc` is the SERVICE ROLE client: RLS (including tenant_fence) does not
      // apply to it, so every statement below is filtered by company_id or it
      // would read — and text — managers at every company on the platform.

      // Get sender's name for attribution
      const { data: senderProfile } = await svc
        .from("profiles")
        .select("full_name")
        .eq("user_id", userId)
        .eq("company_id", companyId)
        .maybeSingle();
      const senderName = senderProfile?.full_name || "a technician";

      // Find all admin + manager user_ids
      const { data: roleRows, error: roleErr } = await svc
        .from("user_roles")
        .select("user_id, role")
        .eq("company_id", companyId)
        .in("role", ["admin", "manager"]);
      if (roleErr || !roleRows?.length) {
        return { error: "Could not look up managers." };
      }
      const recipientIds = Array.from(new Set(roleRows.map((r: any) => r.user_id)));

      const { data: profiles, error: profErr } = await svc
        .from("profiles")
        .select("user_id, full_name, phone")
        .eq("company_id", companyId)
        .in("user_id", recipientIds);
      if (profErr) return { error: "Could not look up manager phone numbers." };

      const recipients = (profiles || [])
        .filter((p: any) => p.phone && p.user_id !== userId) // don't text the sender
        .map((p: any) => {
          let digits = String(p.phone).replace(/[^\d]/g, "");
          if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
          return { name: p.full_name || "Manager", phone: digits.length === 10 ? `+1${digits}` : null };
        })
        .filter((r: any) => r.phone);

      if (recipients.length === 0) {
        return { sent: 0, message: "No managers or admins have a phone number on file. Add one in Settings → Team to enable SMS notifications." };
      }

      // Log this issue-flag to the Notifications inbox (admins/managers will see it).
      try {
        await svc.from("activity_log").insert([{
          company_id: companyId,
          user_id: userId,
          action: urgent ? "poolie_issue_flagged_urgent" : "poolie_issue_flagged",
          entity_type: "poolie_notification",
          entity_label: body.slice(0, 200),
          metadata: { urgent, message: body.slice(0, 500), source: "poolie_ai", sender: senderName, recipient_count: recipients.length },
        }]);
      } catch (e) {
        console.error("activity_log insert (notify_managers_via_sms) failed", e);
      }

      // Pick a Quo "from" phoneNumberId — use the first one on the account.
      const QUO_BASE = "https://api.openphone.com";
      const quoHeaders = { Authorization: quoKey, "Content-Type": "application/json" };
      let fromId: string | null = null;
      try {
        const phRes = await fetch(`${QUO_BASE}/v1/phone-numbers`, { headers: quoHeaders });
        if (phRes.ok) {
          const phData = await phRes.json();
          fromId = phData?.data?.[0]?.id || null;
        }
      } catch (e) {
        console.error("Quo phone-numbers fetch failed", e);
      }
      if (!fromId) return { error: "Quo has no phone number available to send from." };

      const finalBody = `${body}\n— sent by ${senderName} via Poolie AI`;
      const sent: string[] = [];
      const failed: string[] = [];
      await Promise.all(
        recipients.map(async (r: any) => {
          try {
            const res = await fetch(`${QUO_BASE}/v1/messages`, {
              method: "POST",
              headers: quoHeaders,
              body: JSON.stringify({ from: fromId, to: [r.phone], content: finalBody }),
            });
            if (res.ok) sent.push(r.name);
            else {
              failed.push(r.name);
              console.error("Quo send failed", r.name, res.status, await res.text());
            }
          } catch (e) {
            failed.push(r.name);
            console.error("Quo send exception", r.name, e);
          }
        })
      );

      return {
        sent: sent.length,
        sent_to: sent,
        failed,
        message: sent.length
          ? `Texted ${sent.join(", ")} via Quo.${failed.length ? ` Failed: ${failed.join(", ")}.` : ""}`
          : `Could not text any managers. Failed: ${failed.join(", ")}.`,
      };
    }
    default:
      return { error: `Unknown tool ${name}` };
  }
}

/* ============================================================== HANDLER */

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    if (!aiConfig()) throw new Error("AI_API_KEY not configured");

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    // Validates the bearer token and resolves the caller's tenant from
    // public.profiles. Throws TenantAuthError, mapped to its status below.
    const caller = await requireTenant(req);
    const userId = caller.userId;

    const { messages } = await req.json();
    if (!Array.isArray(messages) || messages.length === 0) {
      return new Response(JSON.stringify({ error: "messages required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    // Byte budget: message COUNT was already trimmed downstream, but count
    // alone doesn't bound AI cost — cap total conversation characters too.
    const totalChars = messages.reduce(
      (n: number, m: unknown) => n + String((m as { content?: unknown })?.content ?? "").length,
      0,
    );
    if (totalChars > 200_000) {
      return new Response(JSON.stringify({ error: "Conversation too long" }), {
        status: 413,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Use the user's auth context so RLS scopes every tool query to what they can see.
    // create_ticket also runs as the user (RLS allows authenticated INSERT on tasks).
    const reader = userClient;
    // Service-role client used ONLY by notify_managers_via_sms to look up
    // other users' phones (cross-user reads bypass RLS). RLS is off for it, so
    // every query it runs is filtered by caller.companyId.
    const adminFull = caller.supabase;

    // Cap history to keep latency predictable — Poolie rarely needs more than a few turns of context.
    const trimmed = Array.isArray(messages) ? messages.slice(-MAX_HISTORY_MESSAGES) : [];
    const conversation: any[] = [{ role: "system", content: SYSTEM_PROMPT }, ...trimmed];
    let finalText = "";

    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      const aiRes = await fetch(aiEndpoint(), {
        method: "POST",
        headers: aiHeaders(),
        body: JSON.stringify({ model: MODEL, messages: conversation, tools: TOOLS, tool_choice: "auto" }),
      });

      if (aiRes.status === 429) {
        return new Response(
          JSON.stringify({ error: "Poolie is rate-limited right now. Please try again in a moment." }),
          { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (aiRes.status === 402) {
        return new Response(
          JSON.stringify({ error: "AI credits exhausted. Add credits in Workspace Settings to keep using Poolie." }),
          { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (!aiRes.ok) {
        const text = await aiRes.text();
        console.error("AI gateway error", aiRes.status, text);
        throw new Error(`AI gateway ${aiRes.status}`);
      }

      const json = await aiRes.json();
      const msg = json.choices?.[0]?.message;
      if (!msg) throw new Error("No message returned");

      const toolCalls = msg.tool_calls || [];
      if (toolCalls.length === 0) {
        finalText = msg.content || "";
        break;
      }

      // Push assistant tool-call message
      conversation.push({ role: "assistant", content: msg.content || null, tool_calls: toolCalls });

      // Execute tools in parallel — biggest latency win when the model fires multiple lookups.
      const results = await Promise.all(
        toolCalls.map(async (tc: any) => {
          let args: any = {};
          try { args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {}; } catch { args = {}; }
          const result = await runTool(tc.function?.name, args, reader, userId, caller.companyId, adminFull);
          return {
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify(result).slice(0, 8000),
          };
        })
      );
      conversation.push(...results);
    }

    if (!finalText) finalText = "I ran out of steps thinking that through. Try asking a more specific question.";

    return new Response(JSON.stringify({ content: finalText }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e: any) {
    if (e instanceof TenantAuthError) {
      return new Response(JSON.stringify({ error: e.message }), {
        status: e.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    console.error("poolie-ai error", e);
    return new Response(JSON.stringify({ error: e?.message || "Internal error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});