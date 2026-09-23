import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { format, startOfMonth, endOfMonth, subMonths, startOfWeek, endOfWeek } from "date-fns";
import MobileHeader from "@/components/MobileHeader";
import TodaysOperationsPanel from "@/components/TodaysOperationsPanel";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import WeeklyRouteBoard from "@/components/WeeklyRouteBoard";
import WorkflowPipeline from "@/components/WorkflowPipeline";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCUS_RING, SectionHeading, StatTile } from "@/components/ui/stat-tile";
import {
  DollarSign,
  Users,
  ClipboardList,
  FileText,
  Wrench,
  AlertTriangle,
  Droplets,
  ChevronRight,
  ArrowUpRight,
  ArrowDownRight,
  X,
  Plus,
  TrendingUp,
  Calendar,
  Banknote,
} from "lucide-react";

/** Whole dollars with a thousands separator, sign first: -$1,234. */
function formatCurrency(n: number) {
  const abs = Math.abs(Math.round(n));
  return (n < 0 ? "-" : "") + "$" + abs.toLocaleString("en-US");
}

/**
 * Tile-sized money: exact below $10,000, abbreviated at or above it. That is
 * the rule WorkflowPipeline's formatCents uses, so "$5,603" never reads
 * "$5.6k" on one card and "$5,603" on the card beside it.
 */
function formatCompact(n: number) {
  const abs = Math.abs(n);
  if (abs < 10_000) return formatCurrency(n);
  const k = abs / 1000;
  const label = k >= 100 ? String(Math.round(k)) : String(Math.round(k * 10) / 10);
  return (n < 0 ? "-" : "") + "$" + label + "k";
}

/** Counts get the same thousands separator the pipeline's formatCount uses. */
function formatCount(n: number) {
  return n.toLocaleString("en-US");
}

const SHOW_UNINVOICED_MONTHLY = false; // hidden until payments are collected

// OUTSTANDING is sent OR partial -- the same definition workflow_pipeline_summary
// uses. Testing `=== "sent"` alone hid 76 partially-paid invoices with $15,374
// still owed, every one of them past due, from Receivables, the late badge,
// the top-receivable client list and the recent list.
const OUTSTANDING = ["sent", "partial"];

/** Stands in for a read whose section this viewer is not shown. */
const NOT_READ = Promise.resolve({ data: null, count: null, error: null });

/**
 * `Promise.all` does NOT reject when a Supabase read fails. A failed select
 * still RESOLVES, as `{ data: null, error }` -- so array-destructuring the
 * results and binding only `data` discards every error in the batch, and the
 * `|| []` on the next line turns a 400 into "this tenant has no rows". The
 * dashboard then prints a confident zero, or -- worse, below -- builds an
 * exclusion set out of nothing.
 *
 * Turn the first failure into a real throw so React Query reports it and the
 * screen can say "this did not load" instead of inventing a number. The caller
 * MUST have an error branch: React Query does not propagate a queryFn throw to
 * an error boundary, it sets isError and leaves data undefined, so a component
 * gated on `isLoading || !data` would spin forever.
 */
function firstReadError(reads: Array<[string, unknown]>): Error | null {
  for (const [label, err] of reads) {
    if (!err) continue;
    const detail = (err as { message?: string }).message ?? String(err);
    const wrapped = new Error(`${label} read failed: ${detail}`) as Error & { cause?: unknown };
    wrapped.cause = err;
    return wrapped;
  }
  return null;
}

async function fetchHomeDashboard(canManage: boolean) {
  const now = new Date();
  const thisMonthStart = format(startOfMonth(now), "yyyy-MM-dd");
  const thisMonthEnd = format(endOfMonth(now), "yyyy-MM-dd");
  const lastMonthStart = format(startOfMonth(subMonths(now, 1)), "yyyy-MM-dd");
  const lastMonthEnd = format(endOfMonth(subMonths(now, 1)), "yyyy-MM-dd");
  const today = format(now, "yyyy-MM-dd");
  const weekStart = format(startOfWeek(now, { weekStartsOn: 0 }), "yyyy-MM-dd");
  const weekEnd = format(endOfWeek(now, { weekStartsOn: 0 }), "yyyy-MM-dd");

  // Revenue, Open items, the monthly-pool tiles and the uninvoiced alert render
  // only for an owner or dispatcher, and Today's Visits only for everyone else.
  // Each leg is read only for the view that shows it. A skipped leg resolves to
  // nulls, and its zeros never reach the screen, because the render gates on
  // the same canManage, which is also in the query key.
  const uninvoiced = canManage && SHOW_UNINVOICED_MONTHLY;

  const [
    { data: invoicesAll, error: invoicesAllErr },
    { data: invoicesLastMonth, error: invoicesLastMonthErr },
    { count: activeCustomers, error: activeCustomersErr },
    { count: totalLocations, error: totalLocationsErr },
    { data: requestsNewData, error: requestsNewErr },
    { data: requestsOverdueData, error: requestsOverdueErr },
    { data: quotesData, error: quotesErr },
    { data: jobsData, error: jobsErr },
    { count: visitsToday, error: visitsTodayErr },
    { count: visitsWeek, error: visitsWeekErr },
    { count: visitsCompleted, error: visitsCompletedErr },
    { count: unassignedLocs, error: unassignedLocsErr },
    { data: expensesThisMonth, error: expensesErr },
    { count: monthlyPoolCount, error: monthlyPoolCountErr },
    { data: activeSubscriptions, error: activeSubscriptionsErr },
    { data: autopayMethods, error: autopayMethodsErr },
    { data: outstandingAll, error: outstandingAllErr },
    { count: draftInvoiceCount, error: draftInvoiceCountErr },
    { count: requestsNewCount, error: requestsNewCountErr },
    { count: requestsOverdueCount, error: requestsOverdueCountErr },
    { data: pendingQuotesAll, error: pendingQuotesAllErr },
    { data: activeJobsData, error: activeJobsDataErr },
    { count: activeJobsCount, error: activeJobsCountErr },
    { count: completeJobsCount, error: completeJobsCountErr },
  ] = await Promise.all([
    // Only fetch invoices from the last 3 months instead of ALL invoices
    canManage ? supabase.from("invoices").select("id, status, amount_due, amount_paid, created_at, due_date, customer_id, customers(name)").gte("created_at", lastMonthStart).order("created_at", { ascending: false }).limit(1000) : NOT_READ,
    canManage ? supabase.from("invoices").select("id, status, amount_due, amount_paid").gte("created_at", lastMonthStart).lte("created_at", lastMonthEnd + "T23:59:59").limit(1000) : NOT_READ,
    supabase.from("customers").select("id", { count: "exact", head: true }).eq("status", "active"),
    // `properties`, not the `locations` view: the view builds three LATERAL
    // pick-one subselects per row just to be counted, ~370 ms of database time
    // per dashboard open for a 1,420-pool tenant. `active` is the table's own
    // column, so the answer is identical. The two counts further down still
    // need the view's derived monthly_service_client / assigned_agent_id.
    supabase.from("properties").select("id", { count: "exact", head: true }).eq("active", true),
    canManage ? supabase.from("work_orders").select("id, title, status, requested_date, customers(name)").eq("status", "new").order("requested_date", { ascending: false }).limit(5) : NOT_READ,
    canManage ? supabase.from("work_orders").select("id, title, status, requested_date, customers(name)").eq("status", "new").lt("scheduled_date", today).order("requested_date", { ascending: false }).limit(5) : NOT_READ,
    // Five rows is all the Quotes drill ever shows. The tile's count and total
    // come from pendingQuotesAll below, never from this list.
    canManage ? supabase.from("quotes").select("id, status, amount_total, subject, customers(name), created_at").in("status", ["draft", "sent", "viewed"]).order("created_at", { ascending: false }).limit(5) : NOT_READ,
    // Feeds only the Upcoming tile's this-week jobs. Open items' active and
    // complete jobs are counted in the database below: this read is windowed
    // to last month and capped, so it drops older and undated jobs.
    canManage ? supabase.from("jobs").select("id, status, estimated_cost, scheduled_date, title, customers(name), customer_id").is("deleted_at", null).not("status", "eq", "cancelled").gte("scheduled_date", lastMonthStart).limit(500) : NOT_READ,
    !canManage ? supabase.from("visits").select("id", { count: "exact", head: true }).eq("scheduled_date", today).not("status", "eq", "cancelled") : NOT_READ,
    !canManage ? supabase.from("visits").select("id", { count: "exact", head: true }).gte("scheduled_date", weekStart).lte("scheduled_date", weekEnd).not("status", "eq", "cancelled") : NOT_READ,
    !canManage ? supabase.from("visits").select("id", { count: "exact", head: true }).eq("scheduled_date", today).eq("status", "completed") : NOT_READ,
    supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).eq("monthly_service_client", true).is("assigned_agent_id", null),
    canManage ? supabase.from("expenses").select("amount").gte("expense_date", thisMonthStart).lte("expense_date", thisMonthEnd).limit(1000) : NOT_READ,
    // The pool-count tiles need a number, not 1078 joined rows. .limit(1000)
    // could not raise PostgREST's cap anyway, so the tile read 1000 monthly
    // pools and derived "non-monthly" as 1420 - 1000 = 420 when the real
    // answer is 342. Let the database do the counting.
    canManage ? supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).eq("monthly_service_client", true) : NOT_READ,
    // These two are not display data — they are the EXCLUSION sets for the
    // uninvoiced-monthly list below. A truncated exclusion set does not shorten
    // that list, it lengthens it: every subscriber past row 1000 stops being
    // recognised as a subscriber and reappears as someone to bill. The failure
    // is dunning a customer who is already on autopay, so these get paged
    // (id tie-break) rather than another .limit(1000) the server would ignore.
    // `error: null` is not decoration: paginateAll RETHROWS a PostgREST error
    // rather than handing back a null data field, so these two legs reject the
    // whole Promise.all on failure and can never carry an error of their own.
    // Binding it keeps every leg the same shape for the check below.
    uninvoiced
      ? paginateAll<any>((from, to) =>
          supabase.from("customer_subscriptions").select("customer_id, property_id, status").eq("status", "active").order("id").range(from, to),
        ).then((data) => ({ data, error: null }))
      : NOT_READ,
    uninvoiced
      ? paginateAll<any>((from, to) =>
          supabase.from("customer_payment_methods").select("customer_id, autopay_enabled").eq("autopay_enabled", true).order("id").range(from, to),
        ).then((data) => ({ data, error: null }))
      : NOT_READ,
    // Receivables and past due are ALL outstanding invoices -- the same set the
    // Workflow pipeline's RPC counts. They used to be derived from invoicesAll,
    // which is bounded to invoices CREATED since the start of last month, so
    // the tile said $48.6k / 30 past due while the pipeline directly above it
    // said $73.8k / 198: two answers to one question on one screen, and the
    // older an unpaid invoice got, the sooner it fell out of Receivables.
    // Paged, not capped: a silent .limit(1000) would understate with no sign.
    // Voided and written-off invoices are left out, as the RPC leaves them out.
    canManage
      ? paginateAll<any>((from, to) =>
          supabase.from("invoices").select("id, status, amount_due, amount_paid, due_date, customer_id, customers(name)").in("status", OUTSTANDING as Array<"sent" | "partial">).is("voided_at", null).is("written_off_at", null).order("id").range(from, to),
        ).then((data) => ({ data, error: null }))
      : NOT_READ,
    canManage ? supabase.from("invoices").select("id", { count: "exact", head: true }).eq("status", "draft") : NOT_READ,
    // Every Open items figure is counted in the database, in
    // workflow_pipeline_summary's buckets, so a tile never disagrees with the
    // stage card above it: New and Overdue work orders, draft + sent + viewed
    // quotes and their total, scheduled + in_progress and complete jobs that
    // are not in the trash, and sent + partial invoices (outstandingAll). The
    // tiles used to print the lengths of capped lists: "Work Orders 5" under a
    // pipeline saying 49 new, and in the demo tenant they would have shown 20
    // quotes worth $61.1k and 64 active jobs beside a pipeline showing 111
    // worth $353.7k and 99. The five-row lists are for display only.
    //
    // Overdue is a new work order past its scheduled_date, as on the Work
    // Orders page. The held migration 20260917090000 (XC-19) moves the RPC's
    // Overdue to this same rule; until it is applied the RPC counts due_date,
    // which nothing in the app writes.
    canManage ? supabase.from("work_orders").select("id", { count: "exact", head: true }).eq("status", "new") : NOT_READ,
    canManage ? supabase.from("work_orders").select("id", { count: "exact", head: true }).eq("status", "new").lt("scheduled_date", today) : NOT_READ,
    // Narrow, with no embed, as paginate.ts advises, and paged rather than
    // capped, like outstandingAll: the total is summed from every row.
    canManage
      ? paginateAll<{ id: string; amount_total: number }>((from, to) =>
          supabase.from("quotes").select("id, amount_total").in("status", ["draft", "sent", "viewed"]).order("id").range(from, to),
        ).then((data) => ({ data, error: null }))
      : NOT_READ,
    // Earliest date first, so an active job whose day has passed is on top.
    canManage ? supabase.from("jobs").select("id, status, estimated_cost, scheduled_date, title, customers(name)").is("deleted_at", null).in("status", ["scheduled", "in_progress"]).order("scheduled_date", { ascending: true, nullsFirst: false }).order("id").limit(5) : NOT_READ,
    canManage ? supabase.from("jobs").select("id", { count: "exact", head: true }).is("deleted_at", null).in("status", ["scheduled", "in_progress"]) : NOT_READ,
    canManage ? supabase.from("jobs").select("id", { count: "exact", head: true }).is("deleted_at", null).eq("status", "complete") : NOT_READ,
  ]);

  // EVERY leg is checked, not just the ones that feed money tiles. The two that
  // matter most are the last pair: activeSubscriptions and autopayMethods are
  // the EXCLUSION sets for the uninvoiced-monthly list, and an empty exclusion
  // set does not shorten that list, it lengthens it -- every subscriber stops
  // being recognised as a subscriber and reappears as someone to bill. The
  // failure mode is dunning a customer who is already on autopay. The rest are
  // the same class one step milder: expenses feeds `profit = revenue - 0`, and
  // monthlyPoolCount feeds `nonMonthlyPools = total - 0`, both of which read as
  // fact on screen.
  const readError = firstReadError([
    ["invoices", invoicesAllErr],
    ["invoices (last month)", invoicesLastMonthErr],
    ["active customers", activeCustomersErr],
    ["locations", totalLocationsErr],
    ["new requests", requestsNewErr],
    ["overdue requests", requestsOverdueErr],
    ["quotes", quotesErr],
    ["jobs", jobsErr],
    ["visits today", visitsTodayErr],
    ["visits this week", visitsWeekErr],
    ["visits completed", visitsCompletedErr],
    ["unassigned locations", unassignedLocsErr],
    ["expenses", expensesErr],
    ["monthly pool count", monthlyPoolCountErr],
    ["active subscriptions", activeSubscriptionsErr],
    ["autopay methods", autopayMethodsErr],
    ["outstanding invoices", outstandingAllErr],
    ["draft invoices", draftInvoiceCountErr],
    ["new work orders (count)", requestsNewCountErr],
    ["overdue work orders (count)", requestsOverdueCountErr],
    ["pending quotes", pendingQuotesAllErr],
    ["active jobs", activeJobsDataErr],
    ["active jobs (count)", activeJobsCountErr],
    ["complete jobs (count)", completeJobsCountErr],
  ]);
  if (readError) throw readError;

  const thisMonthInvoices = (invoicesAll || []).filter(i => i.created_at >= thisMonthStart && i.created_at <= thisMonthEnd + "T23:59:59");
  const revenueThisMonth = thisMonthInvoices.filter(i => (i.amount_paid || 0) > 0).reduce((s, i) => s + (i.amount_paid || 0), 0) / 100;
  const revenueLastMonth = (invoicesLastMonth || []).filter(i => (i.amount_paid || 0) > 0).reduce((s, i) => s + (i.amount_paid || 0), 0) / 100;

  // Receivables - outstanding balances (amounts stored in cents), over EVERY
  // outstanding invoice (see the outstandingAll read). Revenue above likewise
  // counts any invoice that collected money; amount_paid is already net of refunds.
  type OutstandingInvoice = {
    id: string;
    status: string;
    amount_due: number | null;
    amount_paid: number | null;
    due_date: string | null;
    customer_id: string | null;
    customers?: { name: string | null } | null;
  };
  const receivableInvoices: OutstandingInvoice[] = outstandingAll || [];
  const receivables = receivableInvoices.reduce((s, i) => s + ((i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;
  const receivableCount = receivableInvoices.length;

  // Top receivable clients
  const clientBalances: Record<string, { name: string; balance: number; late: number }> = {};
  for (const inv of receivableInvoices) {
    const name = (inv as any).customers?.name || "Unknown";
    if (!clientBalances[name]) clientBalances[name] = { name, balance: 0, late: 0 };
    const bal = ((inv.amount_due || 0) - (inv.amount_paid || 0)) / 100;
    clientBalances[name].balance += bal;
    if (inv.due_date && inv.due_date < format(new Date(), "yyyy-MM-dd")) {
      clientBalances[name].late += bal;
    }
  }
  const topReceivables = Object.values(clientBalances).sort((a, b) => b.balance - a.balance).slice(0, 5);

  const pastDueInvoices = receivableInvoices.filter(i => i.due_date && i.due_date < today);
  const pastDueAmount = pastDueInvoices.reduce((s, i) => s + ((i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;
  const pastDueCount = pastDueInvoices.length;

  const awaitingPayment = receivableInvoices.length;
  // Counted in the database: the recent window used to be the count, so drafts
  // older than last month vanished from the badge.
  const draftInvoices = draftInvoiceCount ?? 0;
  const totalInvoiceCount = (invoicesAll || []).length;

  // Recent invoices for drill-down (sent + draft, most recent)
  const recentInvoices = (invoicesAll || [])
    .filter(i => OUTSTANDING.includes(i.status) || i.status === "draft")
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 5);

  const pendingQuotesList = quotesData || [];
  const pendingQuotes = (pendingQuotesAll || []).length;
  const pendingQuotesValue = (pendingQuotesAll || []).reduce((s, q) => s + (q.amount_total || 0), 0);

  // Upcoming jobs this week
  const upcomingJobs = (jobsData || []).filter(j =>
    (j.status === "scheduled" || j.status === "unscheduled") &&
    j.scheduled_date && j.scheduled_date >= weekStart && j.scheduled_date <= weekEnd
  );
  const upcomingJobsValue = upcomingJobs.reduce((s, j) => s + (j.estimated_cost || 0), 0);
  const activeJobsList = activeJobsData || [];
  const activeJobs = activeJobsCount ?? 0;
  const completedJobs = completeJobsCount ?? 0;

  // Revenue breakdown
  const paidThisMonth = thisMonthInvoices.filter(i => i.status === "paid");
  const revenueByClient: Record<string, number> = {};
  for (const inv of paidThisMonth) {
    const name = (inv as any).customers?.name || "Unknown";
    revenueByClient[name] = (revenueByClient[name] || 0) + (inv.amount_paid || 0);
  }
  const topRevenueClients = Object.entries(revenueByClient)
    .map(([name, amount]) => ({ name, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);

  const totalExpenses = (expensesThisMonth || []).reduce((s, e) => s + (e.amount || 0), 0);
  const profit = revenueThisMonth - totalExpenses;

  // Week-over-week job comparison
  const lastWeekStart = format(startOfWeek(subMonths(now, 0), { weekStartsOn: 0 }), "yyyy-MM-dd");
  const lastMonthJobs = (jobsData || []).filter(j =>
    (j.status === "scheduled" || j.status === "unscheduled") &&
    j.scheduled_date && j.scheduled_date >= lastMonthStart && j.scheduled_date <= lastMonthEnd
  );

  const newRequests = requestsNewData || [];
  const overdueRequests = requestsOverdueData || [];

  // Uninvoiced monthly pools: active monthly locations without subscription/autopay and no paid/sent invoice this month
  const subCustomerIds = new Set((activeSubscriptions || []).map(s => s.customer_id));
  const subPropertyIds = new Set((activeSubscriptions || []).map(s => s.property_id).filter(Boolean));
  const autopayCustomerIds = new Set((autopayMethods || []).map(m => m.customer_id));

  const thisMonthInvoiceCustomerIds = new Set(
    (invoicesAll || [])
      // A partly paid invoice was sent, so its customer has been billed this month.
      .filter(i => i.created_at >= thisMonthStart && (i.status === "paid" || OUTSTANDING.includes(i.status)))
      .map(i => i.customer_id)
  );

  // Only the uninvoiced panel needs the rows themselves, and it is off. When
  // it comes back it needs all 1078 of them — it is a list of money not yet
  // billed, so a missing pool is a missing invoice — hence paging with the id
  // as tie-breaker rather than another silent .limit(1000).
  const monthlyLocations: any[] = uninvoiced
    ? await paginateAll<any>((from, to) =>
        supabase
          .from("locations")
          .select("id, customer_id, service_cost, name, address, customers(name)")
          .eq("active", true)
          .eq("monthly_service_client", true)
          .order("name")
          .order("id")
          .range(from, to),
      )
    : [];

  const uninvoicedMonthlyList = (monthlyLocations || []).filter(loc => {
    // Exclude if has active subscription for this property or customer
    if (subPropertyIds.has(loc.id) || subCustomerIds.has(loc.customer_id)) return false;
    // Exclude if customer has autopay enabled
    if (autopayCustomerIds.has(loc.customer_id)) return false;
    // Include if no invoice sent/paid this month for this customer
    return !thisMonthInvoiceCustomerIds.has(loc.customer_id);
  });

  // service_cost is stored in cents — convert to dollars for dashboard aggregates.
  const uninvoicedMonthlyValue = uninvoicedMonthlyList.reduce(
    (s, l) => s + (Number(l.service_cost) || 0) / 100,
    0,
  );

  return {
    revenueThisMonth,
    revenueLastMonth,
    receivables,
    receivableCount,
    topReceivables,
    pastDueAmount,
    pastDueCount,
    awaitingPayment,
    draftInvoices,
    totalInvoiceCount,
    recentInvoices,
    activeCustomers: activeCustomers ?? 0,
    totalLocations: totalLocations ?? 0,
    monthlyPools: monthlyPoolCount ?? 0,
    nonMonthlyPools: (totalLocations ?? 0) - (monthlyPoolCount ?? 0),
    requestsNew: requestsNewCount ?? newRequests.length,
    requestsOverdue: requestsOverdueCount ?? overdueRequests.length,
    newRequestsList: newRequests.slice(0, 5),
    overdueRequestsList: overdueRequests.slice(0, 5),
    pendingQuotes,
    pendingQuotesValue,
    pendingQuotesList: pendingQuotesList.slice(0, 5),
    activeJobs,
    activeJobsList: activeJobsList.slice(0, 5),
    completedJobs,
    upcomingJobsValue,
    upcomingJobsCount: upcomingJobs.length,
    upcomingJobs: upcomingJobs.slice(0, 5),
    visitsToday: visitsToday ?? 0,
    visitsWeek: visitsWeek ?? 0,
    visitsCompleted: visitsCompleted ?? 0,
    unassignedLocs: unassignedLocs ?? 0,
    totalExpenses,
    profit,
    weekStart,
    weekEnd,
    topRevenueClients,
    paidInvoiceCount: paidThisMonth.length,
    uninvoicedMonthlyCount: uninvoicedMonthlyList.length,
    uninvoicedMonthlyValue,
    uninvoicedMonthlyList,
  };
}

type DrillPanel = "receivables" | "jobs" | "revenue" | "payouts" | "requests" | "quotes" | "activejobs" | "invoices" | "uninvoiced" | null;

const UNINVOICED_PAGE = 20;

/* ── Presentation primitives ─────────────────────────────────────────────────
 * One tile, one drill-down panel, one section heading. Every card on this page
 * shares the anatomy of the WorkflowPipeline stage cards (16px radius, 28px
 * icon tile, 10px uppercase label, tabular display figure) so the pipeline and
 * the rest of the dashboard read as one system rather than two.
 */

// Tile, chip and heading primitives live in @/components/ui/stat-tile so that
// Home, the workflow pipeline and the operations board draw from one vocabulary.
const ROW_BUTTON = `w-full flex items-center justify-between gap-2 py-1.5 px-2 rounded-lg hover:bg-muted/50 text-left transition-colors ${FOCUS_RING}`;

/** Drill-downs opened from the Revenue section: title and where "Create" goes. */
const HERO_PANELS = {
  receivables: { title: "Receivables Breakdown", create: "/invoices/new" },
  jobs: { title: "Upcoming Jobs", create: "/jobs/new" },
  revenue: { title: "Revenue Breakdown", create: "/invoices/new" },
  payouts: { title: "Payout Details", create: "/invoices/new" },
} as const;

/** Drill-downs opened from the Open items tiles. */
const PIPELINE_PANELS = {
  requests: { title: "Work Orders", create: "/requests/new" },
  quotes: { title: "Pending Quotes", create: "/quotes/new" },
  activejobs: { title: "Active Jobs", create: "/jobs/new" },
  invoices: { title: "Invoices", create: "/invoices/new" },
} as const;

type HeroPanelKey = keyof typeof HERO_PANELS;
type PipelinePanelKey = keyof typeof PIPELINE_PANELS;

const isHeroPanel = (p: DrillPanel): p is HeroPanelKey => !!p && p in HERO_PANELS;
const isPipelinePanel = (p: DrillPanel): p is PipelinePanelKey => !!p && p in PIPELINE_PANELS;

function DrillPanel({
  title,
  onCreate,
  onClose,
  children,
}: {
  title: string;
  onCreate: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="rounded-2xl glass-panel overflow-hidden animate-in slide-in-from-top-2 duration-200">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border bg-muted/40">
        <h3 className="text-xs font-bold text-foreground uppercase tracking-wider">{title}</h3>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-xs text-primary hover:text-primary"
            onClick={onCreate}
          >
            <Plus className="h-3.5 w-3.5" />
            Create
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground"
            onClick={onClose}
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <div className="p-3 space-y-2 max-h-[40vh] overflow-y-auto">{children}</div>
    </div>
  );
}

/** Loading state shaped like the page it precedes, so nothing jumps when data lands. */
function DashboardSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading dashboard"
      className="px-4 pt-4 pb-24 md:px-6 md:pt-6 md:pb-10 space-y-6"
    >
      <div className="space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="hidden md:block h-4 w-40" />
      </div>
      <div className="space-y-3">
        <Skeleton className="h-3 w-20" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 min-[1100px]:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-40 rounded-2xl" />
          ))}
        </div>
      </div>
      <div className="space-y-3">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-[120px] rounded-2xl" />
        <div className="grid grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-[108px] rounded-2xl" />
          ))}
        </div>
      </div>
      <div className="space-y-3">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-48 rounded-2xl" />
      </div>
    </div>
  );
}

function UninvoicedPanel({ list, totalCount, totalValue, onClose, navigate }: {
  list: any[];
  totalCount: number;
  totalValue: number;
  onClose: () => void;
  navigate: (path: string) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(UNINVOICED_PAGE);
  const visible = list.slice(0, visibleCount);
  const remaining = totalCount - visibleCount;

  return (
    <div className="rounded-2xl glass-panel overflow-hidden animate-in slide-in-from-top-2 duration-200">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-border bg-muted/40">
        <h3 className="text-xs font-bold text-foreground uppercase tracking-wider">Uninvoiced Monthly Pools</h3>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-muted-foreground"
          onClick={onClose}
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="p-3 space-y-1 max-h-[40vh] overflow-y-auto">
        {visible.map((loc: any) => (
          <button key={loc.id} type="button" onClick={() => navigate(`/customer/${loc.customer_id}`)} className={ROW_BUTTON}>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-foreground truncate">{loc.customers?.name || "Unknown"}</p>
              <p className="text-[10px] text-muted-foreground truncate">{loc.address || loc.name}</p>
            </div>
            <p className="text-xs font-semibold text-foreground shrink-0 tabular-nums">
              {loc.service_cost /* stored in cents */ ? formatCurrency(Number(loc.service_cost) / 100) : "—"}
            </p>
          </button>
        ))}
        {remaining > 0 && (
          <button
            type="button"
            onClick={() => setVisibleCount((c) => Math.min(c + UNINVOICED_PAGE, totalCount))}
            className={`w-full text-[10px] text-muted-foreground text-center pt-2 hover:text-foreground transition-colors rounded ${FOCUS_RING}`}
          >
            +{remaining} more
          </button>
        )}
        <div className="pt-2 border-t border-border flex justify-between text-xs tabular-nums">
          <span className="text-muted-foreground">{totalCount} pools</span>
          <span className="font-semibold text-destructive">{formatCurrency(totalValue)} uncollected</span>
        </div>
      </div>
    </div>
  );
}

export default function HomeDashboard() {
  const { user, isManager, isAdmin } = useAuth();
  // The line Quotes, Invoices and Payments draw: everyone else is sent back to
  // Home from those pages, so Home shows them no revenue, receivables, payouts
  // or pipeline dollars either.
  const canManage = isManager || isAdmin;
  // Open items is the back office's worklist. It was gated on two user ids
  // carried over from the single-company app this one started from, ids that
  // exist in no tenant, so nobody saw it. 9b5722e had already made it a role
  // check, which this restores.
  const showOpenItems = canManage;
  const navigate = useNavigate();
  const [activePanel, setActivePanel] = useState<DrillPanel>(null);
  /** Day the route board has picked; the operations panel follows it. */
  const [opsDay, setOpsDay] = useState(() => new Date());

  const togglePanel = (panel: DrillPanel) => {
    setActivePanel(prev => prev === panel ? null : panel);
  };

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["home-dashboard", canManage],
    queryFn: () => fetchHomeDashboard(canManage),
    enabled: !!user,
    staleTime: 1000 * 60 * 2,
  });

  const { data: payoutsData } = useQuery({
    queryKey: ["home-payouts"],
    queryFn: async () => {
      const createdGte = Math.floor((Date.now() - 30 * 86400000) / 1000);
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "list_payouts", limit: 20, created_gte: createdGte },
      });
      if (error) return null;
      return data as { payouts: { id: string; amount: number; status: string; arrival_date: number }[]; balance: { available: { amount: number }[]; pending: { amount: number }[] } };
    },
    // list_payouts refuses every role below dispatcher, and only the Revenue
    // section, which they are not shown, uses it.
    enabled: !!user && canManage,
    staleTime: 1000 * 60 * 5,
  });

  const greeting = useMemo(() => {
    const h = new Date().getHours();
    if (h < 12) return "Good morning";
    if (h < 17) return "Good afternoon";
    return "Good evening";
  }, []);

  const userName = user?.user_metadata?.full_name?.split(" ")[0] || "";
  const todayLabel = format(new Date(), "EEEE, MMMM d");

  const revenueTrend = data && data.revenueLastMonth > 0
    ? ((data.revenueThisMonth - data.revenueLastMonth) / data.revenueLastMonth) * 100
    : 0;

  // This branch has to come FIRST, and it has to exist. React Query does not
  // hand a queryFn throw to an error boundary: it sets isError and leaves data
  // undefined with isLoading false. Without this, the `isLoading || !data` gate
  // below catches the failure and spins the skeleton forever -- worse than the
  // stale zero it replaced, because nothing ever tells the operator why.
  if (isError) {
    return (
      <div className="min-h-screen bg-background">
        <MobileHeader title="Home" subtitle={format(new Date(), "EEEE, MMMM d")} />
        <div className="px-4 pt-6">
          <QueryErrorState
            title="Couldn't load your dashboard"
            error={error}
            onRetry={() => refetch()}
          />
        </div>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div className="min-h-screen bg-background">
        <MobileHeader title="Home" subtitle={todayLabel} />
        <DashboardSkeleton />
      </div>
    );
  }

  const d = data;
  const safeDate = (s: string) => { try { return format(new Date(s + "T12:00:00"), "MMM d"); } catch { return s; } };

  const panelBorder = (panel: DrillPanel) =>
    activePanel === panel ? "border-primary ring-1 ring-primary/30" : "border-border";

  // Stripe payouts feed one tile and one drill-down; derive them once.
  const payouts = payoutsData?.payouts || [];
  const inTransit = payouts.filter(p => p.status === "in_transit");
  const inTransitTotal = inTransit.reduce((s, p) => s + p.amount, 0);
  const pendingPayouts = payouts.filter(p => p.status === "pending");
  const pendingTotal = pendingPayouts.reduce((s, p) => s + p.amount, 0);
  const paidPayouts = payouts.filter(p => p.status === "paid").slice(0, 3);
  const nextPayout = [...inTransit].sort((a, b) => a.arrival_date - b.arrival_date)[0];
  const nextArrival = nextPayout ? format(new Date(nextPayout.arrival_date * 1000), "MMM d") : null;

  const openHero = isHeroPanel(activePanel) ? activePanel : null;
  const openPipeline = isPipelinePanel(activePanel) ? activePanel : null;

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title="Home"
        subtitle={todayLabel}
        rightActions={canManage ? (
          <button
            type="button"
            onClick={() => navigate("/requests/new")}
            aria-label="Create work order"
            className={`text-primary p-1.5 rounded-lg hover:bg-muted active:bg-muted transition-colors ${FOCUS_RING}`}
          >
            <Plus className="h-5 w-5" />
          </button>
        ) : undefined}
      />

      <div className="px-4 pt-4 pb-24 md:px-6 md:pt-6 md:pb-10 space-y-6">
        {/* ===== HEADER ===== */}
        {/* Creating things lives in the top bar's "+", beside search, on every
            page; the greeting does not repeat it. Phones keep the + in their
            own header bar. */}
        <header className="min-w-0">
          <h1 className="font-display text-[22px] md:text-[28px] leading-tight font-bold text-heading">
            {greeting}{userName ? `, ${userName}.` : ""}
          </h1>
          {/* The phone header already carries today's date; only the desktop canvas needs it here. */}
          <p className="hidden md:block text-sm text-muted-foreground mt-0.5">{todayLabel}</p>
        </header>

        {/* ===== WORKFLOW PIPELINE (full-width) ===== */}
        {/* Work Orders -> Quotes -> Jobs -> Invoices. Sits above the revenue
            hero deliberately: revenue is what already happened, this is what
            still needs someone to act on it. Fetches its own aggregate in one
            RPC rather than counting rows client-side -- the seeded tenant has
            1090 invoices and PostgREST caps a read at 1000, so counting in the
            browser would silently under-report. Roles below dispatcher get
            its counts only, no dollars. */}
        <WorkflowPipeline />

        {/* ===== REVENUE ===== */}
        {canManage && (
          <section className="space-y-3" aria-labelledby="home-revenue">
            <SectionHeading id="home-revenue">Revenue</SectionHeading>

            <button
              type="button"
              onClick={() => togglePanel("revenue")}
              aria-expanded={activePanel === "revenue"}
              className={`relative w-full overflow-hidden rounded-2xl p-5 text-left text-white shadow-[var(--card-shadow-hover)] transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[var(--card-shadow-lg)] active:translate-y-0 active:scale-[0.995] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:ring-offset-2 bg-[linear-gradient(120deg,#0A1F3F_0%,#0C2E66_58%,#0066FF_150%)] ${
                activePanel === "revenue" ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : ""
              }`}
            >
              {/* Two soft rings in the corner: the pool, not a chart. Decorative only. */}
              <span aria-hidden="true" className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full border-[28px] border-white/[0.05]" />
              <span aria-hidden="true" className="pointer-events-none absolute -right-2 -top-8 h-32 w-32 rounded-full border-[18px] border-white/[0.06]" />

              <div className="relative flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/10">
                    <TrendingUp className="h-3.5 w-3.5 text-white" strokeWidth={2.5} />
                  </span>
                  <span className="whitespace-nowrap text-[10px] font-semibold uppercase tracking-wider text-white/80">Month to date</span>
                </div>
                <ChevronRight
                  aria-hidden="true"
                  className={`h-4 w-4 shrink-0 text-white/60 transition-transform ${activePanel === "revenue" ? "rotate-90" : ""}`}
                />
              </div>

              <div className="relative mt-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                <div className="min-w-0">
                  <p className="font-display text-[40px] font-extrabold leading-none tracking-tight tabular-nums text-white">{formatCompact(d.revenueThisMonth)}</p>
                  <div className="mt-2 flex items-center gap-2">
                    {revenueTrend !== 0 ? (
                      <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${revenueTrend > 0 ? "bg-sofi-yellow text-sofi-navy" : "bg-white/15 text-white"}`}>
                        {revenueTrend > 0 ? <ArrowUpRight className="h-3 w-3" aria-hidden="true" /> : <ArrowDownRight className="h-3 w-3" aria-hidden="true" />}
                        {Math.abs(revenueTrend).toFixed(0)}%
                      </span>
                    ) : (
                      <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-white/70">—</span>
                    )}
                    <span className="text-[11px] tabular-nums text-white/75">vs {formatCompact(d.revenueLastMonth)} last month</span>
                  </div>
                </div>

                {/* How far this month has come against last month, in the bar
                    the marketing site draws under "month billed". Capped so a
                    record month reads as full, not as an overflow. */}
                {d.revenueLastMonth > 0 && (
                  <div className="w-full sm:w-64" aria-hidden="true">
                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-white/60">
                      <span>Pace</span>
                      <span className="tabular-nums">{Math.min(999, Math.round((d.revenueThisMonth / d.revenueLastMonth) * 100))}% of last month</span>
                    </div>
                    <div className="relative mt-1.5 h-2 w-full rounded-full bg-white/15">
                      <div
                        className="h-full rounded-full bg-sofi-yellow transition-[width] duration-700 ease-out"
                        style={{ width: `${Math.min(100, (d.revenueThisMonth / d.revenueLastMonth) * 100)}%` }}
                      />
                      <span
                        className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sofi-navy bg-sofi-yellow shadow-sm transition-[left] duration-700 ease-out"
                        style={{ left: `${Math.min(100, (d.revenueThisMonth / d.revenueLastMonth) * 100)}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </button>

            <div className="grid grid-cols-3 gap-3">
              <StatTile
                icon={DollarSign}
                label="Receivables"
                value={formatCompact(d.receivables)}
                open={activePanel === "receivables"}
                onClick={() => togglePanel("receivables")}
                sub={`${formatCount(d.receivableCount)} ${d.receivableCount === 1 ? "invoice" : "invoices"}`}
                pill={d.pastDueCount > 0 ? `${formatCount(d.pastDueCount)} past due` : undefined}
              />
              <StatTile
                icon={Calendar}
                label="Upcoming"
                value={formatCompact(d.upcomingJobsValue)}
                open={activePanel === "jobs"}
                onClick={() => togglePanel("jobs")}
                sub={`${formatCount(d.upcomingJobsCount)} this week`}
              />
              <StatTile
                icon={Banknote}
                label="Payouts"
                value={formatCurrency(inTransitTotal / 100)}
                open={activePanel === "payouts"}
                onClick={() => togglePanel("payouts")}
                sub={
                  <>
                    {nextArrival ? `Arrives ${nextArrival}` : "No upcoming payouts"}
                    {pendingTotal > 0 && <span className="font-semibold text-foreground"> · {formatCurrency(pendingTotal / 100)} processing</span>}
                  </>
                }
              />
            </div>

            {/* ===== DRILL-DOWN PANEL (hero cards) ===== */}
            {openHero && (
              <DrillPanel
                title={HERO_PANELS[openHero].title}
                onCreate={() => navigate(HERO_PANELS[openHero].create)}
                onClose={() => setActivePanel(null)}
              >
                {/* RECEIVABLES DRILL */}
                {openHero === "receivables" && (
                  <>
                    <div className="flex justify-between text-[11px] text-muted-foreground font-semibold border-b border-border pb-1.5 mb-1">
                      <span>Client</span>
                      <div className="flex gap-4">
                        <span className="w-16 text-right">Balance</span>
                        <span className="w-14 text-right">Past Due</span>
                      </div>
                    </div>
                    {d.topReceivables.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-3">No outstanding balances</p>
                    )}
                    {d.topReceivables.map((client, i) => (
                      <div key={i} className="flex justify-between items-center py-1.5 text-xs">
                        <span className="font-medium text-foreground truncate max-w-[40%]">{client.name}</span>
                        <div className="flex gap-4 tabular-nums">
                          <span className="w-16 text-right font-semibold">{formatCurrency(client.balance)}</span>
                          <span className={`w-14 text-right font-semibold ${client.late > 0 ? "text-destructive" : "text-muted-foreground"}`}>
                            {client.late > 0 ? formatCurrency(client.late) : "—"}
                          </span>
                        </div>
                      </div>
                    ))}
                    {d.pastDueCount > 0 && (
                      <div className="mt-2 pt-2 border-t border-border flex justify-between text-xs tabular-nums">
                        <span className="text-destructive font-semibold">{d.pastDueCount} past due</span>
                        <span className="text-destructive font-bold">{formatCurrency(d.pastDueAmount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-xs pt-1 tabular-nums">
                      <span className="text-muted-foreground">{d.awaitingPayment} awaiting payment</span>
                      <span className="text-muted-foreground">{d.draftInvoices} drafts</span>
                    </div>
                  </>
                )}

                {/* JOBS DRILL */}
                {openHero === "jobs" && (
                  <>
                    {d.upcomingJobs.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-3">No jobs scheduled this week</p>
                    )}
                    {d.upcomingJobs.map((job: any) => (
                      <button key={job.id} type="button" onClick={() => navigate(`/jobs`)} className={ROW_BUTTON}>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-foreground truncate">{job.title}</p>
                          <p className="text-[10px] text-muted-foreground truncate">{job.customers?.name || "—"}</p>
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          {job.scheduled_date && (
                            <p className="text-[10px] text-muted-foreground">{safeDate(job.scheduled_date)}</p>
                          )}
                          {job.estimated_cost ? (
                            <p className="text-xs font-semibold text-foreground">{formatCurrency(job.estimated_cost)}</p>
                          ) : null}
                        </div>
                      </button>
                    ))}
                    <div className="pt-2 border-t border-border flex justify-between text-xs tabular-nums">
                      <span className="text-muted-foreground">{d.activeJobs} active</span>
                      <span className="text-success font-semibold">{d.completedJobs} completed</span>
                    </div>
                  </>
                )}

                {/* REVENUE DRILL */}
                {openHero === "revenue" && (
                  <>
                    <div className="grid grid-cols-2 gap-2 mb-2">
                      <div className="bg-muted/40 rounded-lg p-2.5 text-center">
                        <p className="text-lg font-extrabold text-foreground tabular-nums font-display">{formatCompact(d.revenueThisMonth)}</p>
                        <p className="text-[9px] font-semibold text-muted-foreground uppercase">Revenue</p>
                      </div>
                      <div className="bg-muted/40 rounded-lg p-2.5 text-center">
                        <p className="text-lg font-extrabold text-foreground tabular-nums font-display">{formatCompact(d.totalExpenses)}</p>
                        <p className="text-[9px] font-semibold text-muted-foreground uppercase">Expenses</p>
                      </div>
                    </div>
                    <div className="bg-muted/40 rounded-lg p-2.5 text-center mb-2">
                      <p className={`text-lg font-extrabold tabular-nums font-display ${d.profit >= 0 ? "text-success" : "text-destructive"}`}>
                        {formatCompact(d.profit)}
                      </p>
                      <p className="text-[9px] font-semibold text-muted-foreground uppercase">Net Profit</p>
                    </div>
                    {d.topRevenueClients.length > 0 && (
                      <>
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Top Clients</p>
                        {d.topRevenueClients.map((c, i) => (
                          <div key={i} className="flex justify-between items-center py-1 text-xs">
                            <span className="text-foreground truncate max-w-[60%]">{c.name}</span>
                            <span className="font-semibold text-foreground tabular-nums">{formatCurrency(c.amount)}</span>
                          </div>
                        ))}
                      </>
                    )}
                    <div className="pt-2 border-t border-border text-xs text-muted-foreground tabular-nums">
                      {d.paidInvoiceCount} paid invoices this month
                    </div>
                  </>
                )}

                {/* PAYOUTS DRILL */}
                {openHero === "payouts" && (
                  <>
                    {inTransit.length > 0 && (
                      <>
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">In Transit</p>
                        {inTransit.map(p => (
                          <div key={p.id} className="flex justify-between items-center py-1.5 text-xs">
                            <span className="text-foreground">Est. {format(new Date(p.arrival_date * 1000), "MMM d")}</span>
                            <span className="font-semibold text-foreground tabular-nums">{formatCurrency(p.amount / 100)}</span>
                          </div>
                        ))}
                      </>
                    )}
                    {pendingPayouts.length > 0 && (
                      <>
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1 mt-2">Processing</p>
                        {pendingPayouts.map(p => (
                          <div key={p.id} className="flex justify-between items-center py-1.5 text-xs">
                            <span className="text-muted-foreground">Pending</span>
                            <span className="font-semibold text-foreground tabular-nums">{formatCurrency(p.amount / 100)}</span>
                          </div>
                        ))}
                      </>
                    )}
                    {paidPayouts.length > 0 && (
                      <>
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1 mt-2">Recent</p>
                        {paidPayouts.map(p => (
                          <div key={p.id} className="flex justify-between items-center py-1.5 text-xs">
                            <span className="text-muted-foreground">{format(new Date(p.arrival_date * 1000), "MMM d")}</span>
                            <span className="font-semibold text-success tabular-nums">{formatCurrency(p.amount / 100)}</span>
                          </div>
                        ))}
                      </>
                    )}
                    {payouts.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-3">No recent payouts</p>
                    )}
                    {payoutsData?.balance && (
                      <div className="pt-2 border-t border-border flex justify-between text-xs mt-1">
                        <span className="text-muted-foreground">Available balance</span>
                        <span className="font-bold text-foreground tabular-nums">
                          {formatCurrency((payoutsData.balance.available?.[0]?.amount || 0) / 100)}
                        </span>
                      </div>
                    )}
                  </>
                )}
              </DrillPanel>
            )}
          </section>
        )}

        {/* ===== OPEN ITEMS (owner and dispatcher drill-down lists) ===== */}
        {/* The four tiles and the panel they open now sit together, instead of
            the tiles living in the greeting banner and the panel appearing
            three sections further down. */}
        {showOpenItems && (
          <section className="space-y-3" aria-labelledby="home-open-items">
            <SectionHeading id="home-open-items">Open items</SectionHeading>

            <div className="grid grid-cols-2 gap-3 min-[1100px]:grid-cols-4">
              <StatTile
                icon={ClipboardList}
                label="Work Orders"
                value={formatCount(d.requestsNew)}
                open={activePanel === "requests"}
                onClick={() => togglePanel("requests")}
                sub={d.requestsOverdue > 0 ? <span className="text-destructive font-semibold">{d.requestsOverdue} late</span> : undefined}
              />
              {/* quotes.amount_total is integer cents (Quotes.tsx renders it with
                  formatCents; the pipeline RPC sums it as *_cents), so it is
                  converted here at the render site, as the invoice rows are. */}
              <StatTile
                icon={FileText}
                label="Quotes"
                value={formatCount(d.pendingQuotes)}
                open={activePanel === "quotes"}
                onClick={() => togglePanel("quotes")}
                sub={formatCompact(d.pendingQuotesValue / 100)}
              />
              <StatTile
                icon={Wrench}
                label="Jobs"
                value={formatCount(d.activeJobs)}
                open={activePanel === "activejobs"}
                onClick={() => togglePanel("activejobs")}
                sub={d.completedJobs > 0 ? <span className="text-success font-semibold">{d.completedJobs} done</span> : undefined}
              />
              <StatTile
                icon={DollarSign}
                label="Invoices"
                value={formatCount(d.awaitingPayment)}
                open={activePanel === "invoices"}
                onClick={() => togglePanel("invoices")}
                sub={d.pastDueCount > 0 ? <span className="text-destructive font-semibold">{d.pastDueCount} late</span> : undefined}
              />
            </div>

            {/* ===== PIPELINE DRILL-DOWN PANEL ===== */}
            {openPipeline && (
              <DrillPanel
                title={PIPELINE_PANELS[openPipeline].title}
                onCreate={() => navigate(PIPELINE_PANELS[openPipeline].create)}
                onClose={() => setActivePanel(null)}
              >
                {openPipeline === "requests" && (
                  <>
                    {d.newRequestsList.length === 0 && d.overdueRequestsList.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-3">No new requests</p>
                    )}
                    {d.overdueRequestsList.length > 0 && (
                      <>
                        <p className="text-[10px] font-semibold text-destructive uppercase tracking-wider mb-1">Overdue ({d.requestsOverdue})</p>
                        {d.overdueRequestsList.map((r: any) => (
                          <button key={r.id} type="button" onClick={() => navigate(`/requests/${r.id}`)} className={ROW_BUTTON}>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-foreground truncate">{r.title || "Untitled"}</p>
                              <p className="text-[10px] text-muted-foreground truncate">{r.customers?.name || "—"}</p>
                            </div>
                            <p className="text-[10px] text-destructive shrink-0 tabular-nums">{safeDate(r.requested_date)}</p>
                          </button>
                        ))}
                      </>
                    )}
                    {d.newRequestsList.length > 0 && (
                      <>
                        <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1 mt-1">New ({d.requestsNew})</p>
                        {d.newRequestsList.map((r: any) => (
                          <button key={r.id} type="button" onClick={() => navigate(`/requests/${r.id}`)} className={ROW_BUTTON}>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-foreground truncate">{r.title || "Untitled"}</p>
                              <p className="text-[10px] text-muted-foreground truncate">{r.customers?.name || "—"}</p>
                            </div>
                            <p className="text-[10px] text-muted-foreground shrink-0 tabular-nums">{safeDate(r.requested_date)}</p>
                          </button>
                        ))}
                      </>
                    )}
                  </>
                )}
                {openPipeline === "quotes" && (
                  <>
                    {d.pendingQuotesList.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-3">No pending quotes</p>
                    )}
                    {d.pendingQuotesList.map((q: any) => (
                      <button key={q.id} type="button" onClick={() => navigate(`/quotes/${q.id}`)} className={ROW_BUTTON}>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-foreground truncate">{q.subject || "Untitled Quote"}</p>
                          <p className="text-[10px] text-muted-foreground truncate">{q.customers?.name || "—"}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-semibold text-foreground tabular-nums">{formatCurrency((q.amount_total || 0) / 100)}</p>
                          <p className="text-[10px] text-muted-foreground capitalize">{q.status}</p>
                        </div>
                      </button>
                    ))}
                    <div className="pt-2 border-t border-border flex justify-between text-xs tabular-nums">
                      <span className="text-muted-foreground">{d.pendingQuotes} pending</span>
                      <span className="font-semibold text-foreground">{formatCompact(d.pendingQuotesValue / 100)} total</span>
                    </div>
                  </>
                )}
                {openPipeline === "activejobs" && (
                  <>
                    {d.activeJobsList.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-3">No active jobs</p>
                    )}
                    {d.activeJobsList.map((job: any) => (
                      <button key={job.id} type="button" onClick={() => navigate(`/jobs/${job.id}`)} className={ROW_BUTTON}>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-foreground truncate">{job.title}</p>
                          <p className="text-[10px] text-muted-foreground truncate">{job.customers?.name || "—"}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className={`text-[10px] font-semibold capitalize ${job.status === "in_progress" ? "text-primary" : "text-muted-foreground"}`}>
                            {job.status?.replace("_", " ")}
                          </p>
                          {job.estimated_cost ? <p className="text-xs font-semibold text-foreground tabular-nums">{formatCurrency(job.estimated_cost)}</p> : null}
                        </div>
                      </button>
                    ))}
                    <div className="pt-2 border-t border-border flex justify-between text-xs tabular-nums">
                      <span className="text-muted-foreground">{d.activeJobs} active</span>
                      <span className="text-success font-semibold">{d.completedJobs} to invoice</span>
                    </div>
                  </>
                )}
                {openPipeline === "invoices" && (
                  <>
                    {d.recentInvoices.length === 0 && (
                      <p className="text-xs text-muted-foreground text-center py-3">No outstanding invoices</p>
                    )}
                    {d.recentInvoices.map((inv: any) => (
                      <button key={inv.id} type="button" onClick={() => navigate(`/invoices/${inv.id}`)} className={ROW_BUTTON}>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-foreground truncate">{inv.customers?.name || "Unknown"}</p>
                          <p className="text-[10px] text-muted-foreground capitalize">{inv.status}{inv.due_date ? ` · Due ${safeDate(inv.due_date)}` : ""}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-semibold text-foreground tabular-nums">{formatCurrency(((inv.amount_due || 0) - (inv.amount_paid || 0)) / 100)}</p>
                          {inv.due_date && inv.due_date < format(new Date(), "yyyy-MM-dd") && OUTSTANDING.includes(inv.status) && (
                            <p className="text-[10px] font-semibold text-destructive">Past due</p>
                          )}
                        </div>
                      </button>
                    ))}
                    <div className="pt-2 border-t border-border space-y-1 tabular-nums">
                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">{d.awaitingPayment} awaiting payment</span>
                        <span className="font-semibold text-foreground">{formatCurrency(d.receivables)}</span>
                      </div>
                      {d.pastDueCount > 0 && (
                        <div className="flex justify-between text-xs">
                          <span className="text-destructive font-semibold">{d.pastDueCount} past due</span>
                          <span className="text-destructive font-bold">{formatCurrency(d.pastDueAmount)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">{d.draftInvoices} drafts</span>
                      </div>
                    </div>
                  </>
                )}
              </DrillPanel>
            )}
          </section>
        )}

        {/* ===== OPERATIONS ===== */}
        <section className="space-y-3" aria-labelledby="home-operations">
          <SectionHeading id="home-operations">Operations</SectionHeading>

          {canManage ? (
            <>
              {/* Week at a glance, with prev/next. Cycling forward materialises
                  that week's visits from the route cadence. Picking a day column
                  drives the operations panel underneath, so the two read as one
                  instrument rather than a week table above an unrelated today. */}
              <WeeklyRouteBoard selectedDate={opsDay} onSelectDay={setOpsDay} />
              <TodaysOperationsPanel date={opsDay} onBackToToday={() => setOpsDay(new Date())} />
            </>
          ) : (
            <button
              type="button"
              onClick={() => navigate("/schedule")}
              className={`w-full glass-panel rounded-2xl p-4 text-left transition-[transform,border-color] duration-150 active:scale-[0.99] hover:border-primary/40 ${FOCUS_RING}`}
            >
              <div className="flex items-center gap-3.5">
                {/* Circular progress ring */}
                <div className="relative h-16 w-16 shrink-0" aria-hidden="true">
                  {(() => {
                    const pct = d.visitsToday > 0 ? (d.visitsCompleted / d.visitsToday) * 100 : 0;
                    return (
                      <>
                        <svg className="h-full w-full -rotate-90" viewBox="0 0 36 36">
                          <circle cx="18" cy="18" r="15.5" fill="none" strokeWidth="3" className="stroke-muted" />
                          <circle
                            cx="18" cy="18" r="15.5" fill="none" strokeWidth="3"
                            className="stroke-primary transition-all duration-500"
                            strokeDasharray={`${pct} 100`}
                            pathLength={100}
                            strokeLinecap="round"
                          />
                        </svg>
                        <div className="absolute inset-0 flex flex-col items-center justify-center">
                          <span className="text-base font-extrabold leading-none tracking-tight tabular-nums">{d.visitsCompleted}</span>
                          <span className="text-[9px] text-muted-foreground font-semibold leading-none mt-0.5 tabular-nums">of {d.visitsToday}</span>
                        </div>
                      </>
                    );
                  })()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-foreground">Today's Visits</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    {d.visitsToday === 0 ? "Nothing scheduled today" :
                      d.visitsCompleted === d.visitsToday ? "All done — nice work" :
                      `${d.visitsToday - d.visitsCompleted} remaining`}
                  </p>
                  <p className="text-[10px] text-muted-foreground mt-1">
                    <span className="font-semibold text-foreground tabular-nums">{d.visitsWeek}</span> scheduled this week
                  </p>
                </div>
                <ChevronRight aria-hidden="true" className="h-4 w-4 text-muted-foreground/60 shrink-0" />
              </div>
            </button>
          )}

          {/* Uninvoiced Monthly Alert */}
          {canManage && SHOW_UNINVOICED_MONTHLY && d.uninvoicedMonthlyCount > 0 && (
            <>
              <button
                type="button"
                onClick={() => togglePanel("uninvoiced")}
                aria-expanded={activePanel === "uninvoiced"}
                className={`w-full glass-panel rounded-2xl border ${panelBorder("uninvoiced")} p-3.5 text-left transition-[transform,border-color] duration-150 active:scale-[0.99] ${FOCUS_RING}`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-foreground">Uninvoiced Monthly Pools</p>
                      <p className="text-[10px] text-muted-foreground">No subscription, no autopay, no invoice this month</p>
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <p className="text-xl font-extrabold text-destructive font-display">{d.uninvoicedMonthlyCount}</p>
                    <p className="text-[10px] text-muted-foreground">{formatCurrency(d.uninvoicedMonthlyValue)}</p>
                  </div>
                </div>
              </button>

              {activePanel === "uninvoiced" && (
                <UninvoicedPanel
                  list={d.uninvoicedMonthlyList}
                  totalCount={d.uninvoicedMonthlyCount}
                  totalValue={d.uninvoicedMonthlyValue}
                  onClose={() => setActivePanel(null)}
                  navigate={navigate}
                />
              )}
            </>
          )}
        </section>

        {/* ===== CLIENTS & POOLS ===== */}
        {/* The book of business in one row: the pool total sits beside its
            monthly / non-monthly split instead of at opposite ends of the page. */}
        <section className="space-y-3" aria-labelledby="home-accounts">
          <SectionHeading id="home-accounts">Clients &amp; pools</SectionHeading>

          <div
            className={`grid gap-3 grid-cols-2 [&>*:last-child:nth-child(odd)]:col-span-2 sm:grid-cols-3 sm:[&>*:last-child:nth-child(odd)]:col-span-1 ${
              canManage ? "min-[1100px]:grid-cols-5" : ""
            }`}
          >
            <StatTile
              icon={Users}
              label="Clients"
              value={formatCount(d.activeCustomers)}
              onClick={() => navigate("/search?category=clients")}
            />
            <StatTile
              icon={Droplets}
              label="Pools"
              value={formatCount(d.totalLocations)}
              onClick={() => navigate("/search?category=pools")}
            />
            {canManage && (
              <StatTile
                icon={Droplets}
                label="Monthly Pools"
                value={formatCount(d.monthlyPools)}
                onClick={() => navigate("/pools?status=monthly")}
              />
            )}
            {canManage && (
              <StatTile
                icon={Droplets}
                label="Non-Monthly"
                value={formatCount(d.nonMonthlyPools)}
                onClick={() => navigate("/pools?status=non_monthly")}
              />
            )}
            {/* Unassigned is attention, not damage: yellow pill, not a red figure. */}
            <StatTile
              icon={AlertTriangle}
              tone={d.unassignedLocs > 0 ? "aqua" : "muted"}
              label="Unassigned"
              value={formatCount(d.unassignedLocs)}
              pill={d.unassignedLocs > 0 ? "Needs a route" : undefined}
              onClick={() => navigate("/routes/builder")}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
