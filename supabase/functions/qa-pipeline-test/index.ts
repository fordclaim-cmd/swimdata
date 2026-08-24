// Comprehensive automated QA test for the Request → Quote → Job → Invoice pipeline.
// Admin-only. Creates TEST_ prefixed records, asserts each step, and cleans up.
//
// Invoke: POST /functions/v1/qa-pipeline-test
//   body: { "keepData": false }  // optional, default false

import { requireTenant, TenantAuthError, type TenantCaller } from "../_shared/tenant.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type StepResult = {
  name: string;
  ok: boolean;
  detail?: string;
  data?: unknown;
  ms: number;
};

const TEST_TAG = `TEST_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  console.log("qa-pipeline-test: received", req.method);

  // ---- Auth: require admin, and resolve the caller's tenant ----
  // requireTenant validates the bearer token and reads company_id/role from
  // public.profiles. roles:["admin"] is the same requirement the previous
  // user_roles lookup enforced, because that compat view maps profiles.role
  // 'owner' -> 'admin'.
  console.log("auth header present:", !!req.headers.get("Authorization"));
  let caller: TenantCaller;
  try {
    caller = await requireTenant(req, { roles: ["admin"] });
  } catch (err) {
    if (err instanceof TenantAuthError) {
      // Same strings and statuses the hand-rolled guard returned.
      if (err.status === 401) return json({ error: "Not authenticated" }, 401);
      if (err.status === 403) return json({ error: "Admin required" }, 403);
      return json({ error: err.message }, err.status);
    }
    throw err;
  }
  console.log("user resolved:", caller.userId, "company:", caller.companyId);

  // SERVICE ROLE client: RLS — including the restrictive tenant_fence — does
  // not apply. Every statement below therefore carries company_id explicitly,
  // so the TEST_ rows are created in, read from, and deleted from the caller's
  // tenant only, instead of landing wherever company_id happens to default.
  const admin = caller.supabase;

  let keepData = false;
  try {
    const body = await req.json();
    keepData = !!body?.keepData;
  } catch {
    /* no body */
  }

  const results: StepResult[] = [];
  const ctx: Record<string, any> = { tag: TEST_TAG };

  const run = async (name: string, fn: () => Promise<unknown>) => {
    const t0 = Date.now();
    console.log(">>>", name);
    try {
      const data = await fn();
      results.push({ name, ok: true, data, ms: Date.now() - t0 });
      console.log("    ok", Date.now() - t0, "ms");
    } catch (e: any) {
      results.push({
        name,
        ok: false,
        detail: e?.message ?? String(e),
        ms: Date.now() - t0,
      });
      console.log("    FAIL:", e?.message ?? String(e));
    }
  };

  const assert = (cond: any, msg: string) => {
    if (!cond) throw new Error(`Assertion failed: ${msg}`);
  };

  // ============================================================
  // 1. CUSTOMER + LOCATION
  // ============================================================
  await run("Create customer", async () => {
    const { data, error } = await admin
      .from("customers")
      .insert({
        company_id: caller.companyId,
        name: `${TEST_TAG} Customer`,
        first_name: "QA",
        last_name: TEST_TAG,
        email: `${TEST_TAG.toLowerCase()}@example.test`,
        phone: "5555550100",
        customer_type: "residential",
        status: "active",
      })
      .select()
      .single();
    if (error) throw error;
    ctx.customerId = data.id;
    return { id: data.id };
  });

  await run("Create location", async () => {
    const { data, error } = await admin
      .from("locations")
      .insert({
        company_id: caller.companyId,
        customer_id: ctx.customerId,
        name: `${TEST_TAG} Pool`,
        address: "123 QA Lane",
        city: "Testville",
        state: "FL",
        zip: "33000",
      })
      .select()
      .single();
    if (error) throw error;
    ctx.locationId = data.id;
    return { id: data.id };
  });

  // ============================================================
  // 2. PARTNER COMPANY (to exercise rev-share trigger)
  // ============================================================
  await run("Create partner company w/ default rev-share", async () => {
    const { data, error } = await admin
      .from("partner_companies")
      .insert({
        company_id: caller.companyId,
        name: `${TEST_TAG} Partner`,
        default_rev_share_type: "percent",
        default_rev_share_value: 10,
      })
      .select()
      .single();
    if (error) throw error;
    ctx.partnerId = data.id;
    return { id: data.id };
  });

  // ============================================================
  // 3. REQUEST (happy path: new -> converted)
  // ============================================================
  await run("Create request (status=new)", async () => {
    const { data, error } = await admin
      .from("work_orders")
      .insert({
        company_id: caller.companyId,
        customer_id: ctx.customerId,
        location_id: ctx.locationId,
        title: `${TEST_TAG} Request`,
        work_order_type: "quote",
        status: "new",
        created_by: caller.userId,
      })
      .select()
      .single();
    if (error) throw error;
    assert(data.status === "new", "request default status new");
    ctx.requestId = data.id;
    return { id: data.id, status: data.status };
  });

  // ============================================================
  // 4. QUOTE matrix: draft -> sent -> approved (+ rejected sibling)
  // ============================================================
  await run("Create quote (draft) with line items", async () => {
    const { data: q, error } = await admin
      .from("quotes")
      .insert({
        company_id: caller.companyId,
        customer_id: ctx.customerId,
        location_id: ctx.locationId,
        subject: `${TEST_TAG} Quote`,
        status: "draft",
        tax_rate: 0,
        discount_amount: 0,
        amount_total: 0,
        deposit_mode: "percent",
        deposit_type: "percent",
        deposit_value: 25,
        created_by: caller.userId,
      })
      .select()
      .single();
    if (error) throw error;
    ctx.quoteId = q.id;

    const items = [
      { company_id: caller.companyId, quote_id: q.id, description: "Weekly Service", quantity: 1, unit_amount: 15000, amount: 15000, sort_order: 0 },
      { company_id: caller.companyId, quote_id: q.id, description: "Chemicals", quantity: 2, unit_amount: 2500, amount: 5000, sort_order: 1 },
      { company_id: caller.companyId, quote_id: q.id, description: "[OPTIONAL] Acid wash: deep clean", quantity: 1, unit_amount: 30000, amount: 30000, sort_order: 2 },
    ];
    const { error: liErr } = await admin.from("quote_line_items").insert(items);
    if (liErr) throw liErr;

    const total = 15000 + 5000; // optional excluded
    const { error: updErr } = await admin
      .from("quotes")
      .update({ amount_total: total })
      .eq("id", q.id)
      .eq("company_id", caller.companyId);
    if (updErr) throw updErr;

    return { quoteId: q.id, totalCents: total, lineCount: items.length };
  });

  await run("Quote: draft -> sent", async () => {
    const { error } = await admin
      .from("quotes")
      .update({ status: "sent", sent_at: new Date().toISOString() })
      .eq("id", ctx.quoteId)
      .eq("company_id", caller.companyId);
    if (error) throw error;
    return { status: "sent" };
  });

  await run("Quote: sent -> approved", async () => {
    const { data, error } = await admin
      .from("quotes")
      .update({ status: "approved", approved_at: new Date().toISOString() })
      .eq("id", ctx.quoteId)
      .eq("company_id", caller.companyId)
      .select()
      .single();
    if (error) throw error;
    assert(data.status === "approved", "quote approved");
    return { status: data.status };
  });

  // Rejected sibling (full matrix)
  await run("Quote (rejected branch)", async () => {
    const { data, error } = await admin
      .from("quotes")
      .insert({
        company_id: caller.companyId,
        customer_id: ctx.customerId,
        location_id: ctx.locationId,
        subject: `${TEST_TAG} Rejected Quote`,
        status: "rejected",
        amount_total: 9999,
        rejected_at: new Date().toISOString(),
        created_by: caller.userId,
      })
      .select()
      .single();
    if (error) throw error;
    ctx.rejectedQuoteId = data.id;
    return { id: data.id, status: data.status };
  });

  // ============================================================
  // 5. JOB linked to quote, status transitions
  // ============================================================
  await run("Convert quote -> job (mirrors handleConvertToJob)", async () => {
    const { data: quote } = await admin
      .from("quotes")
      .select("*")
      .eq("id", ctx.quoteId)
      .eq("company_id", caller.companyId)
      .single();
    const { data: job, error } = await admin
      .from("jobs")
      .insert({
        company_id: caller.companyId,
        title: quote!.subject || "Job",
        description: "Converted from quote (QA)",
        customer_id: quote!.customer_id,
        location_id: quote!.location_id,
        quote_id: quote!.id,
        job_type: "service_call",
        status: "pending",
        priority: "normal",
        estimated_cost: quote!.amount_total / 100,
        created_by: caller.userId,
      })
      .select()
      .single();
    if (error) throw error;
    ctx.jobId = job.id;

    await admin
      .from("quotes")
      .update({ status: "converted", converted_at: new Date().toISOString() })
      .eq("id", ctx.quoteId)
      .eq("company_id", caller.companyId);

    assert(job.quote_id === ctx.quoteId, "job.quote_id links to quote");
    return { jobId: job.id, estimatedCost: job.estimated_cost };
  });

  await run("Assign team member to job", async () => {
    const { error } = await admin
      .from("job_team_members")
      .insert({ company_id: caller.companyId, job_id: ctx.jobId, agent_id: caller.userId });
    if (error) throw error;
    return { agentId: caller.userId };
  });

  await run("Job status: pending -> scheduled -> in_progress -> completed", async () => {
    for (const s of ["scheduled", "in_progress", "completed"] as const) {
      const { error } = await admin
        .from("jobs")
        .update({ status: s })
        .eq("id", ctx.jobId)
        .eq("company_id", caller.companyId);
      if (error) throw new Error(`set ${s}: ${error.message}`);
    }
    const { data } = await admin.from("jobs").select("status").eq("id", ctx.jobId).eq("company_id", caller.companyId).single();
    assert(data!.status === "completed", "job completed");
    return { status: data!.status };
  });

  // ============================================================
  // 6. INVOICE — copy line items from quote (mirrors InvoiceCreate)
  // ============================================================
  await run("Create invoice from job (line items copied from quote)", async () => {
    const { data: job } = await admin
      .from("jobs")
      .select("id, customer_id, location_id, quote_id")
      .eq("id", ctx.jobId)
      .eq("company_id", caller.companyId)
      .single();

    const { data: qli } = await admin
      .from("quote_line_items")
      .select("description, quantity, unit_amount, amount, sort_order")
      .eq("quote_id", job!.quote_id)
      .eq("company_id", caller.companyId)
      .order("sort_order");

    // Mirror UI: exclude [OPTIONAL] items unless user picked them; include here for full matrix coverage.
    const billable = (qli ?? []).filter((i) => !i.description.startsWith("[OPTIONAL]"));
    const amountDue = billable.reduce((s, i) => s + i.amount, 0);

    const { data: inv, error } = await admin
      .from("invoices")
      .insert({
        company_id: caller.companyId,
        customer_id: job!.customer_id,
        location_id: job!.location_id,
        job_id: job!.id,
        status: "draft",
        amount_due: amountDue,
        amount_paid: 0,
        partner_company_id: ctx.partnerId,
        created_by: caller.userId,
      })
      .select()
      .single();
    if (error) throw error;
    ctx.invoiceId = inv.id;

    const liRows = billable.map((i) => ({
      company_id: caller.companyId,
      invoice_id: inv.id,
      description: i.description,
      quantity: i.quantity,
      unit_amount: i.unit_amount,
      amount: i.amount,
    }));
    const { error: liErr } = await admin.from("invoice_line_items").insert(liRows);
    if (liErr) throw liErr;

    // invoice_locations junction
    const { error: jErr } = await admin
      .from("invoice_locations")
      .insert({ company_id: caller.companyId, invoice_id: inv.id, location_id: job!.location_id });
    if (jErr) throw jErr;

    assert(inv.amount_due === amountDue, "amount_due matches sum of line items");
    return { invoiceId: inv.id, amountDueCents: amountDue, lineItems: liRows.length };
  });

  await run("Invoice: draft -> sent (issued_at set)", async () => {
    const { data, error } = await admin
      .from("invoices")
      .update({ status: "sent", issued_at: new Date().toISOString() })
      .eq("id", ctx.invoiceId)
      .eq("company_id", caller.companyId)
      .select()
      .single();
    if (error) throw error;
    assert(!!data.issued_at, "issued_at set");
    return { status: data.status };
  });

  // Partial payment branch
  await run("Invoice: partial payment", async () => {
    const { data: inv } = await admin
      .from("invoices")
      .select("amount_due")
      .eq("id", ctx.invoiceId)
      .eq("company_id", caller.companyId)
      .single();
    const partial = Math.floor(inv!.amount_due / 2);
    const { error } = await admin
      .from("invoices")
      .update({ status: "partial", amount_paid: partial })
      .eq("id", ctx.invoiceId)
      .eq("company_id", caller.companyId);
    if (error) throw error;
    return { partialPaidCents: partial };
  });

  // Full payment — should fire trg_partner_invoice_payment
  await run("Invoice: paid -> partner_payouts row created by trigger", async () => {
    const { data: inv } = await admin
      .from("invoices")
      .select("amount_due")
      .eq("id", ctx.invoiceId)
      .eq("company_id", caller.companyId)
      .single();
    const { error } = await admin
      .from("invoices")
      .update({
        status: "paid",
        amount_paid: inv!.amount_due,
        paid_at: new Date().toISOString(),
      })
      .eq("id", ctx.invoiceId)
      .eq("company_id", caller.companyId);
    if (error) throw error;

    const { data: payout, error: pErr } = await admin
      .from("partner_payouts")
      .select("*")
      .eq("invoice_id", ctx.invoiceId)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    if (pErr) throw pErr;
    assert(payout, "partner_payouts row exists");
    const expected = Math.round((inv!.amount_due * 10) / 100); // 10% default
    assert(
      payout!.amount_owed === expected,
      `amount_owed=${payout!.amount_owed} expected ${expected}`
    );
    assert(payout!.status === "owed", "payout status owed");
    return { payoutId: payout!.id, amountOwedCents: payout!.amount_owed };
  });

  // Idempotency: re-update paid invoice should NOT create another payout
  await run("Trigger idempotency (re-save paid invoice)", async () => {
    // Touch the row without changing amount_paid. Trigger should skip because OLD.status='paid'.
    const { data: cur } = await admin
      .from("invoices")
      .select("amount_paid")
      .eq("id", ctx.invoiceId)
      .eq("company_id", caller.companyId)
      .single();
    const { error } = await admin
      .from("invoices")
      .update({ amount_paid: cur!.amount_paid, status: "paid" })
      .eq("id", ctx.invoiceId)
      .eq("company_id", caller.companyId);
    if (error) throw error;
    const { count } = await admin
      .from("partner_payouts")
      .select("*", { count: "exact", head: true })
      .eq("invoice_id", ctx.invoiceId)
      .eq("company_id", caller.companyId);
    assert(count === 1, `expected 1 payout, got ${count}`);
    return { payoutCount: count };
  });

  // ============================================================
  // 7. RECURRING INVOICE CONFIG
  // ============================================================
  await run("Create recurring invoice config", async () => {
    const { data, error } = await admin
      .from("recurring_invoice_configs")
      .insert({
        company_id: caller.companyId,
        customer_id: ctx.customerId,
        location_id: ctx.locationId,
        description: `${TEST_TAG} Monthly Service`,
        amount: 15000,
        day_of_month: 1,
        active: true,
      })
      .select()
      .single();
    if (error) throw error;
    ctx.recurringId = data.id;
    return { id: data.id, amountCents: data.amount };
  });

  // ============================================================
  // 8. AUTOPAY / SUBSCRIPTION RECORDS (mocked stripe ids)
  // ============================================================
  await run("Create customer payment method (autopay enabled)", async () => {
    const { data, error } = await admin
      .from("customer_payment_methods")
      .insert({
        company_id: caller.companyId,
        customer_id: ctx.customerId,
        stripe_customer_id: `cus_${TEST_TAG}`,
        stripe_payment_method_id: `pm_${TEST_TAG}`,
        payment_type: "card",
        autopay_enabled: true,
        is_default: true,
      })
      .select()
      .single();
    if (error) throw error;
    ctx.pmId = data.id;
    return { id: data.id };
  });

  await run("Create customer subscription record", async () => {
    const { data, error } = await admin
      .from("customer_subscriptions")
      .insert({
        company_id: caller.companyId,
        customer_id: ctx.customerId,
        location_id: ctx.locationId,
        stripe_subscription_id: `sub_${TEST_TAG}`,
        stripe_customer_id: `cus_${TEST_TAG}`,
        stripe_price_id: `price_${TEST_TAG}`,
        status: "active",
        amount: 15000,
      })
      .select()
      .single();
    if (error) throw error;
    ctx.subId = data.id;
    return { id: data.id };
  });

  // ============================================================
  // 9. CROSS-LINK ASSERTIONS
  // ============================================================
  await run("Cross-link integrity: job.quote_id, invoice.job_id, invoice line count", async () => {
    const [{ data: job }, { data: inv }, { data: liCount }] = await Promise.all([
      admin.from("jobs").select("quote_id").eq("id", ctx.jobId).eq("company_id", caller.companyId).single(),
      admin.from("invoices").select("job_id, status, amount_paid, amount_due").eq("id", ctx.invoiceId).eq("company_id", caller.companyId).single(),
      admin.from("invoice_line_items").select("id", { count: "exact", head: false }).eq("invoice_id", ctx.invoiceId).eq("company_id", caller.companyId),
    ]);
    assert(job!.quote_id === ctx.quoteId, "job→quote link");
    assert(inv!.job_id === ctx.jobId, "invoice→job link");
    assert(inv!.status === "paid", "invoice paid");
    assert(inv!.amount_paid === inv!.amount_due, "fully paid");
    assert((liCount ?? []).length === 2, `expected 2 invoice line items, got ${(liCount ?? []).length}`);
    return {
      jobQuoteId: job!.quote_id,
      invoiceJobId: inv!.job_id,
      lineCount: (liCount ?? []).length,
    };
  });

  // ============================================================
  // 10. CLEANUP
  // ============================================================
  if (!keepData) {
    await run("Cleanup test data", async () => {
      // Every delete is fenced to the caller's tenant as well as to the id, so
      // a stale/colliding id can never remove another company's row.
      const safeDel = async (table: string, col: string, val: any) => {
        if (!val) return;
        await admin.from(table).delete().eq(col, val).eq("company_id", caller.companyId);
      };
      // children first
      await safeDel("partner_payouts", "invoice_id", ctx.invoiceId);
      await safeDel("invoice_locations", "invoice_id", ctx.invoiceId);
      await safeDel("invoice_line_items", "invoice_id", ctx.invoiceId);
      await safeDel("invoices", "id", ctx.invoiceId);

      await safeDel("customer_subscriptions", "id", ctx.subId);
      await safeDel("customer_payment_methods", "id", ctx.pmId);
      await safeDel("recurring_invoice_configs", "id", ctx.recurringId);

      await safeDel("job_team_members", "job_id", ctx.jobId);
      await safeDel("jobs", "id", ctx.jobId);

      await safeDel("quote_line_items", "quote_id", ctx.quoteId);
      await safeDel("quotes", "id", ctx.quoteId);
      await safeDel("quotes", "id", ctx.rejectedQuoteId);

      await safeDel("requests", "id", ctx.requestId);
      await safeDel("partner_companies", "id", ctx.partnerId);
      await safeDel("locations", "id", ctx.locationId);
      await safeDel("customers", "id", ctx.customerId);
      return { cleaned: true };
    });
  }

  const total = results.length;
  const passed = results.filter((r) => r.ok).length;
  const failed = total - passed;

  return json(
    {
      tag: TEST_TAG,
      summary: { total, passed, failed, keepData },
      results,
    },
    failed === 0 ? 200 : 500
  );
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}