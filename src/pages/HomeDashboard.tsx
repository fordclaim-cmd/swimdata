import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { format, startOfMonth, endOfMonth, subMonths, startOfWeek, endOfWeek } from "date-fns";
import MobileHeader from "@/components/MobileHeader";
import { FadeIn } from "@/components/FadeIn";
import TodaysOperationsPanel from "@/components/TodaysOperationsPanel";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import WeeklyRouteBoard from "@/components/WeeklyRouteBoard";
import WorkflowPipeline from "@/components/WorkflowPipeline";
import {
  DollarSign,
  Users,
  ClipboardList,
  FileText,
  Wrench,
  AlertTriangle,
  Droplets,
  ChevronRight,
  Loader2,
  ArrowUpRight,
  ArrowDownRight,
  X,
  Plus,
  TrendingUp,
  Calendar,
  Banknote,
} from "lucide-react";

function formatCurrency(n: number) {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function formatCompact(n: number) {
  if (n >= 1000) return "$" + (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k";
  return "$" + n.toLocaleString();
}

const SHOW_UNINVOICED_MONTHLY = false; // hidden until payments are collected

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

async function fetchHomeDashboard() {
  const now = new Date();
  const thisMonthStart = format(startOfMonth(now), "yyyy-MM-dd");
  const thisMonthEnd = format(endOfMonth(now), "yyyy-MM-dd");
  const lastMonthStart = format(startOfMonth(subMonths(now, 1)), "yyyy-MM-dd");
  const lastMonthEnd = format(endOfMonth(subMonths(now, 1)), "yyyy-MM-dd");
  const today = format(now, "yyyy-MM-dd");
  const weekStart = format(startOfWeek(now, { weekStartsOn: 0 }), "yyyy-MM-dd");
  const weekEnd = format(endOfWeek(now, { weekStartsOn: 0 }), "yyyy-MM-dd");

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
  ] = await Promise.all([
    // Only fetch invoices from the last 3 months instead of ALL invoices
    supabase.from("invoices").select("id, status, amount_due, amount_paid, created_at, due_date, customer_id, customers(name)").gte("created_at", lastMonthStart).order("created_at", { ascending: false }).limit(1000),
    supabase.from("invoices").select("id, status, amount_due, amount_paid").gte("created_at", lastMonthStart).lte("created_at", lastMonthEnd + "T23:59:59").limit(1000),
    supabase.from("customers").select("id", { count: "exact", head: true }).eq("status", "active"),
    supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true),
    supabase.from("work_orders").select("id, title, status, requested_date, customers(name)").eq("status", "new").order("requested_date", { ascending: false }).limit(5),
    supabase.from("work_orders").select("id, title, status, requested_date, customers(name)").eq("status", "new").lt("scheduled_date", today).order("requested_date", { ascending: false }).limit(5),
    supabase.from("quotes").select("id, status, amount_total, subject, customers(name), created_at").in("status", ["draft", "sent", "viewed"]).order("created_at", { ascending: false }).limit(20),
    supabase.from("jobs").select("id, status, estimated_cost, scheduled_date, title, customers(name), customer_id").is("deleted_at", null).not("status", "eq", "cancelled").gte("scheduled_date", lastMonthStart).limit(500),
    supabase.from("visits").select("id", { count: "exact", head: true }).eq("scheduled_date", today).not("status", "eq", "cancelled"),
    supabase.from("visits").select("id", { count: "exact", head: true }).gte("scheduled_date", weekStart).lte("scheduled_date", weekEnd).not("status", "eq", "cancelled"),
    supabase.from("visits").select("id", { count: "exact", head: true }).eq("scheduled_date", today).eq("status", "completed"),
    supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).eq("monthly_service_client", true).is("assigned_agent_id", null),
    supabase.from("expenses").select("amount").gte("expense_date", thisMonthStart).lte("expense_date", thisMonthEnd).limit(1000),
    // The pool-count tiles need a number, not 1078 joined rows. .limit(1000)
    // could not raise PostgREST's cap anyway, so the tile read 1000 monthly
    // pools and derived "non-monthly" as 1420 - 1000 = 420 when the real
    // answer is 342. Let the database do the counting.
    supabase.from("locations").select("id", { count: "exact", head: true }).eq("active", true).eq("monthly_service_client", true),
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
    paginateAll<any>((from, to) =>
      supabase.from("customer_subscriptions").select("customer_id, property_id, status").eq("status", "active").order("id").range(from, to),
    ).then((data) => ({ data, error: null })),
    paginateAll<any>((from, to) =>
      supabase.from("customer_payment_methods").select("customer_id, autopay_enabled").eq("autopay_enabled", true).order("id").range(from, to),
    ).then((data) => ({ data, error: null })),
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
  ]);
  if (readError) throw readError;

  const thisMonthInvoices = (invoicesAll || []).filter(i => i.created_at >= thisMonthStart && i.created_at <= thisMonthEnd + "T23:59:59");
  const revenueThisMonth = thisMonthInvoices.filter(i => (i.amount_paid || 0) > 0).reduce((s, i) => s + (i.amount_paid || 0), 0) / 100;
  const revenueLastMonth = (invoicesLastMonth || []).filter(i => (i.amount_paid || 0) > 0).reduce((s, i) => s + (i.amount_paid || 0), 0) / 100;

  // Receivables - outstanding balances (amounts stored in cents)
  // OUTSTANDING is sent OR partial -- the same definition workflow_pipeline_summary
  // uses. Testing `=== "sent"` alone hid 76 partially-paid invoices with $15,374
  // still owed, every one of them past due, from Receivables, the late badge,
  // the top-receivable client list and the recent list. Revenue above likewise
  // counts any invoice that collected money; amount_paid is already net of refunds.
  const OUTSTANDING = ["sent", "partial"];
  const receivableInvoices = (invoicesAll || []).filter(i => OUTSTANDING.includes(i.status));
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

  const pastDueInvoices = (invoicesAll || []).filter(i => OUTSTANDING.includes(i.status) && i.due_date && i.due_date < format(new Date(), "yyyy-MM-dd"));
  const pastDueAmount = pastDueInvoices.reduce((s, i) => s + ((i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;
  const pastDueCount = pastDueInvoices.length;

  const awaitingPayment = receivableInvoices.length;
  const draftInvoices = (invoicesAll || []).filter(i => i.status === "draft").length;
  const totalInvoiceCount = (invoicesAll || []).length;

  // Recent invoices for drill-down (sent + draft, most recent)
  const recentInvoices = (invoicesAll || [])
    .filter(i => OUTSTANDING.includes(i.status) || i.status === "draft")
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 5);

  const pendingQuotesList = (quotesData || []).filter(q => q.status === "draft" || q.status === "sent" || q.status === "viewed");
  const pendingQuotes = pendingQuotesList.length;
  const pendingQuotesValue = pendingQuotesList.reduce((s, q) => s + (q.amount_total || 0), 0);

  // Upcoming jobs this week
  const upcomingJobs = (jobsData || []).filter(j =>
    (j.status === "scheduled" || j.status === "unscheduled") &&
    j.scheduled_date && j.scheduled_date >= weekStart && j.scheduled_date <= weekEnd
  );
  const upcomingJobsValue = upcomingJobs.reduce((s, j) => s + (j.estimated_cost || 0), 0);
  const activeJobsList = (jobsData || []).filter(j => j.status === "in_progress" || j.status === "scheduled");
  const activeJobs = activeJobsList.length;
  const completedJobs = (jobsData || []).filter(j => j.status === "complete").length;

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
      .filter(i => i.created_at >= thisMonthStart && (i.status === "paid" || i.status === "sent"))
      .map(i => i.customer_id)
  );

  // Only the uninvoiced panel needs the rows themselves, and it is off. When
  // it comes back it needs all 1078 of them — it is a list of money not yet
  // billed, so a missing pool is a missing invoice — hence paging with the id
  // as tie-breaker rather than another silent .limit(1000).
  const monthlyLocations: any[] = SHOW_UNINVOICED_MONTHLY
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
    requestsNew: newRequests.length,
    requestsOverdue: overdueRequests.length,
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
    <div className="rounded-xl glass-panel overflow-hidden animate-in slide-in-from-top-2 duration-200">
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-border bg-muted/30">
        <span className="text-xs font-bold text-foreground uppercase tracking-wider">Uninvoiced Monthly Pools</span>
        <button onClick={onClose} className="text-muted-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="p-3 space-y-1 max-h-[40vh] overflow-y-auto">
        {visible.map((loc: any) => (
          <button key={loc.id} onClick={() => navigate(`/customer/${loc.customer_id}`)} className="w-full flex items-center justify-between py-1.5 px-2 rounded-lg hover:bg-muted/50 text-left transition-colors">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-foreground truncate">{loc.customers?.name || "Unknown"}</p>
              <p className="text-[10px] text-muted-foreground truncate">{loc.address || loc.name}</p>
            </div>
            <p className="text-xs font-semibold text-foreground shrink-0 ml-2">
              {loc.service_cost /* stored in cents */ ? formatCurrency(Number(loc.service_cost) / 100) : "—"}
            </p>
          </button>
        ))}
        {remaining > 0 && (
          <button
            onClick={() => setVisibleCount((c) => Math.min(c + UNINVOICED_PAGE, totalCount))}
            className="w-full text-[10px] text-muted-foreground text-center pt-2 hover:text-foreground transition-colors"
          >
            +{remaining} more
          </button>
        )}
        <div className="pt-2 border-t border-border flex justify-between text-xs">
          <span className="text-muted-foreground">{totalCount} pools</span>
          <span className="font-semibold text-destructive">{formatCurrency(totalValue)} uncollected</span>
        </div>
      </div>
    </div>
  );
}

export default function HomeDashboard() {
  const { user, isManager, isAdmin } = useAuth();
  // Pipeline section is only enabled for specific users (Joe Ford, Ronald Liddell) for now
  const PIPELINE_ENABLED_USER_IDS = [
    "9c0eac75-93a5-4ead-926b-9ad3930e8ca4", // Joe Ford
    "3e5d3d8b-f5c4-4e2c-b186-1a3e716d2214", // Ronald Liddell
  ];
  const showPipeline = !!user?.id && PIPELINE_ENABLED_USER_IDS.includes(user.id);
  const navigate = useNavigate();
  const [activePanel, setActivePanel] = useState<DrillPanel>(null);

  const togglePanel = (panel: DrillPanel) => {
    setActivePanel(prev => prev === panel ? null : panel);
  };

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["home-dashboard"],
    queryFn: fetchHomeDashboard,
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
    enabled: !!user,
    staleTime: 1000 * 60 * 5,
  });

  const greeting = useMemo(() => {
    const h = new Date().getHours();
    if (h < 12) return "Good morning";
    if (h < 17) return "Good afternoon";
    return "Good evening";
  }, []);

  const userName = user?.user_metadata?.full_name?.split(" ")[0] || "";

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
        <MobileHeader title="Home" />
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  const d = data;
  const safeDate = (s: string) => { try { return format(new Date(s + "T12:00:00"), "MMM d"); } catch { return s; } };
  const weekLabel = `${safeDate(d.weekStart)} - ${safeDate(d.weekEnd)}`;

  const panelBorder = (panel: DrillPanel) =>
    activePanel === panel ? "border-primary ring-1 ring-primary/30" : "border-border";

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader 
        title="Home" 
        subtitle={format(new Date(), "EEEE, MMMM d")}
        rightActions={(isManager || isAdmin) ? (
          <button
            onClick={() => navigate("/requests/new")}
            aria-label="Create work order"
            className="text-primary-foreground p-1.5 rounded-lg hover:bg-white/10 active:bg-white/20 transition-colors"
          >
            <Plus className="h-5 w-5" />
          </button>
        ) : undefined}
      />

      <div className="px-4 pt-4 pb-24 space-y-5 md:space-y-4">
        {/* ===== GREETING + WORKFLOW BANNER ===== */}
        <div className="rounded-2xl glass-panel overflow-hidden">
          <div className="pool-gradient px-4 py-5 relative overflow-hidden">
            <div className="absolute -top-16 -right-10 h-48 w-48 rounded-full bg-aqua/25 blur-3xl pointer-events-none" />
            <div className="absolute top-0 right-0 h-[2px] w-32 bg-gradient-to-l from-gold to-transparent" />
            <div className="relative flex items-end justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-[26px] leading-[1.1] font-extrabold text-white tracking-tight font-display">
                  {greeting}{userName ? `,` : ""}
                  {userName && <span className="block text-white/95">{userName}.</span>}
                </h1>
              </div>
              {showPipeline && (
                <p className="text-[10px] font-bold text-white/80 uppercase tracking-[0.14em] shrink-0 pb-1">Workflow</p>
              )}
            </div>
          </div>
          {showPipeline && (
            <div className="p-3 grid grid-cols-2 gap-3">
              <button onClick={() => togglePanel("requests")} className={`rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm ${activePanel === "requests" ? "border-primary ring-1 ring-primary/30" : "border-border"}`}>
                <div className="flex items-center justify-between mb-2">
                  <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
                    <ClipboardList className="h-4 w-4 text-primary" strokeWidth={2.5} />
                  </div>
                  {d.requestsOverdue > 0 && (
                    <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-destructive/10 text-destructive">{d.requestsOverdue} late</span>
                  )}
                </div>
                <div className="flex items-baseline gap-1.5">
                  <p className="text-[26px] font-extrabold leading-none tracking-tight">{d.requestsNew}</p>
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Work Orders</p>
                </div>
              </button>

              <button onClick={() => togglePanel("quotes")} className={`rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm ${activePanel === "quotes" ? "border-primary ring-1 ring-primary/30" : "border-border"}`}>
                <div className="flex items-center justify-between mb-2">
                  <div className="h-8 w-8 rounded-lg bg-[hsl(42,78%,50%)]/15 flex items-center justify-center">
                    <FileText className="h-4 w-4 text-[hsl(38,85%,45%)]" strokeWidth={2.5} />
                  </div>
                  <span className="text-[10px] font-semibold text-muted-foreground">{formatCompact(d.pendingQuotesValue)}</span>
                </div>
                <div className="flex items-baseline gap-1.5">
                  <p className="text-[26px] font-extrabold leading-none tracking-tight">{d.pendingQuotes}</p>
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Quotes</p>
                </div>
              </button>

              <button onClick={() => togglePanel("activejobs")} className={`rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm ${activePanel === "activejobs" ? "border-primary ring-1 ring-primary/30" : "border-border"}`}>
                <div className="flex items-center justify-between mb-2">
                  <div className="h-8 w-8 rounded-lg bg-[hsl(152,58%,40%)]/12 flex items-center justify-center">
                    <Wrench className="h-4 w-4 text-[hsl(var(--success))]" strokeWidth={2.5} />
                  </div>
                  {d.completedJobs > 0 && (
                    <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-[hsl(152,58%,40%)]/10 text-[hsl(var(--success))]">{d.completedJobs} done</span>
                  )}
                </div>
                <div className="flex items-baseline gap-1.5">
                  <p className="text-[26px] font-extrabold leading-none tracking-tight">{d.activeJobs}</p>
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Jobs</p>
                </div>
              </button>

              <button onClick={() => togglePanel("invoices")} className={`rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm ${activePanel === "invoices" ? "border-primary ring-1 ring-primary/30" : "border-border"}`}>
                <div className="flex items-center justify-between mb-2">
                  <div className="h-8 w-8 rounded-lg bg-[hsl(260,55%,55%)]/12 flex items-center justify-center">
                    <DollarSign className="h-4 w-4 text-[hsl(260,55%,55%)]" strokeWidth={2.5} />
                  </div>
                  {d.pastDueCount > 0 && (
                    <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-destructive/10 text-destructive">{d.pastDueCount} late</span>
                  )}
                </div>
                <div className="flex items-baseline gap-1.5">
                  <p className="text-[26px] font-extrabold leading-none tracking-tight">{d.awaitingPayment}</p>
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Invoices</p>
                </div>
              </button>
            </div>
          )}
        </div>

        {/* ===== POOL COUNTERS (admin/manager) ===== */}
        {(isManager || isAdmin) && (
          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={() => navigate("/pools?status=monthly")}
              className="rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm border-border hover:border-primary/40"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
                  <Droplets className="h-4 w-4 text-primary" strokeWidth={2.5} />
                </div>
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50" />
              </div>
              <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Monthly Pools</p>
              <p className="text-[26px] font-extrabold text-foreground tracking-tight leading-none mt-1 tabular-nums font-display">{d.monthlyPools}</p>
            </button>
            <button
              onClick={() => navigate("/pools?status=non_monthly")}
              className="rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm border-border hover:border-primary/40"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="h-8 w-8 rounded-lg bg-gold/15 flex items-center justify-center">
                  <Droplets className="h-4 w-4 text-gold" strokeWidth={2.5} />
                </div>
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50" />
              </div>
              <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Non-Monthly</p>
              <p className="text-[26px] font-extrabold text-foreground tracking-tight leading-none mt-1 tabular-nums font-display">{d.nonMonthlyPools}</p>
            </button>
          </div>
        )}

        {/* ===== WORKFLOW PIPELINE (full-width) ===== */}
        {/* Work Orders -> Quotes -> Jobs -> Invoices. Sits above the revenue
            hero deliberately: revenue is what already happened, this is what
            still needs someone to act on it. Fetches its own aggregate in one
            RPC rather than counting rows client-side -- the seeded tenant has
            1090 invoices and PostgREST caps a read at 1000, so counting in the
            browser would silently under-report. */}
        <WorkflowPipeline />

        {/* ===== REVENUE HERO (full-width) ===== */}
        <button
          onClick={() => togglePanel("revenue")}
          className={`w-full rounded-2xl p-4 text-left active:scale-[0.985] transition-all relative overflow-hidden text-white pool-gradient shadow-lg shadow-aqua/20 ${activePanel === "revenue" ? "ring-2 ring-aqua/50" : ""}`}
        >
          {/* Aqua glow + gold edge */}
          <div className="absolute -top-16 -right-10 h-48 w-48 rounded-full bg-aqua/35 blur-3xl pointer-events-none" />
          <div className="absolute -bottom-20 -left-10 h-40 w-40 rounded-full bg-gold/20 blur-3xl pointer-events-none" />
          <div className="absolute top-0 right-0 h-[2px] w-32 bg-gradient-to-l from-gold to-transparent" />

          <div className="relative flex items-center justify-between mb-2 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="h-7 w-7 rounded-lg bg-white/10 backdrop-blur flex items-center justify-center shrink-0">
                <TrendingUp className="h-3.5 w-3.5 text-white" strokeWidth={2.5} />
              </div>
              <span className="text-[11px] font-bold text-white/85 uppercase tracking-[0.12em] whitespace-nowrap">Revenue · MTD</span>
            </div>
            <ChevronRight className={`h-4 w-4 text-white/50 transition-transform shrink-0 ${activePanel === "revenue" ? "rotate-90" : ""}`} />
          </div>
          <p className="relative text-[36px] font-extrabold text-white tracking-tight leading-none tabular-nums font-display">{formatCompact(d.revenueThisMonth)}</p>
          <div className="relative flex items-center gap-2 mt-2">
            {revenueTrend !== 0 ? (
              <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold ${revenueTrend > 0 ? "bg-[hsl(152,58%,40%)]/30 text-[hsl(152,80%,80%)]" : "bg-red-500/25 text-red-100"}`}>
                {revenueTrend > 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
                {Math.abs(revenueTrend).toFixed(0)}%
              </span>
            ) : (
              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-white/10 text-white/70">—</span>
            )}
            <span className="text-[11px] text-white/70">vs {formatCompact(d.revenueLastMonth)} last month</span>
          </div>
        </button>

        {/* ===== SECONDARY METRICS (3-col) ===== */}
        <div className="grid grid-cols-3 gap-3">
          {/* RECEIVABLES */}
          <FadeIn delay={0.05}><button
            onClick={() => togglePanel("receivables")}
            className={`rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm ${activePanel === "receivables" ? "border-primary ring-1 ring-primary/30" : "border-border"}`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center">
                <DollarSign className="h-3.5 w-3.5 text-primary" strokeWidth={2.5} />
              </div>
              <ChevronRight className={`h-3.5 w-3.5 text-muted-foreground/50 transition-transform ${activePanel === "receivables" ? "rotate-90" : ""}`} />
            </div>
            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider truncate">Receivables</p>
            <p className="text-[22px] font-extrabold text-foreground tracking-tight leading-none mt-1 tabular-nums font-display">{formatCompact(d.receivables)}</p>
            <p className="text-[10px] text-muted-foreground mt-1.5">
              {d.receivableCount} {d.receivableCount === 1 ? "client" : "clients"}
              {d.pastDueCount > 0 && <span className="text-destructive font-semibold"> · {d.pastDueCount} past due</span>}
            </p>
          </button></FadeIn>

          {/* UPCOMING JOBS */}
          <FadeIn delay={0.1}><button
            onClick={() => togglePanel("jobs")}
            className={`rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm ${activePanel === "jobs" ? "border-primary ring-1 ring-primary/30" : "border-border"}`}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="h-7 w-7 rounded-lg bg-gold/15 flex items-center justify-center">
                <Calendar className="h-3.5 w-3.5 text-gold" strokeWidth={2.5} />
              </div>
              <ChevronRight className={`h-3.5 w-3.5 text-muted-foreground/50 transition-transform ${activePanel === "jobs" ? "rotate-90" : ""}`} />
            </div>
            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider truncate">Upcoming</p>
            <p className="text-[22px] font-extrabold text-foreground tracking-tight leading-none mt-1 tabular-nums font-display">{formatCompact(d.upcomingJobsValue)}</p>
            <p className="text-[10px] text-muted-foreground mt-1.5">{d.upcomingJobsCount} this week</p>
          </button></FadeIn>

          {/* UPCOMING PAYOUTS */}
          {(() => {
            const payouts = payoutsData?.payouts || [];
            const inTransit = payouts.filter(p => p.status === "in_transit");
            const inTransitTotal = inTransit.reduce((s, p) => s + p.amount, 0);
            const pending = payouts.filter(p => p.status === "pending");
            const pendingTotal = pending.reduce((s, p) => s + p.amount, 0);
            const nextPayout = inTransit.sort((a, b) => a.arrival_date - b.arrival_date)[0];
            const nextArrival = nextPayout ? format(new Date(nextPayout.arrival_date * 1000), "MMM d") : null;

            return (
              <FadeIn delay={0.15}>
                <button
                  onClick={() => togglePanel("payouts")}
                  className={`w-full rounded-2xl glass-panel p-3.5 text-left active:scale-[0.97] transition-all shadow-sm ${activePanel === "payouts" ? "border-primary ring-1 ring-primary/30" : "border-border"}`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <div className="h-7 w-7 rounded-lg bg-aqua/15 flex items-center justify-center">
                      <Banknote className="h-3.5 w-3.5 text-aqua" strokeWidth={2.5} />
                    </div>
                    <ChevronRight className={`h-3.5 w-3.5 text-muted-foreground/50 transition-transform ${activePanel === "payouts" ? "rotate-90" : ""}`} />
                  </div>
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider truncate">Payouts</p>
                  <p className="text-[22px] font-extrabold text-foreground tracking-tight leading-none mt-1 tabular-nums font-display">{formatCurrency(inTransitTotal / 100)}</p>
                  <p className="text-[10px] text-muted-foreground mt-1.5 truncate">
                    {nextArrival ? `arr. ${nextArrival}` : "No upcoming payouts"}
                    {pendingTotal > 0 && <span className="font-semibold text-foreground"> · {formatCurrency(pendingTotal / 100)} processing</span>}
                  </p>
                </button>
              </FadeIn>
            );
          })()}
        </div>

        {/* ===== DRILL-DOWN PANEL (hero cards) ===== */}
        {activePanel && ["receivables", "jobs", "revenue", "payouts"].includes(activePanel) && (
          <div className="rounded-xl glass-panel overflow-hidden animate-in slide-in-from-top-2 duration-200">
            {/* Panel Header */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-border bg-muted/30">
              <span className="text-xs font-bold text-foreground uppercase tracking-wider">
                {activePanel === "receivables" && "Receivables Breakdown"}
                {activePanel === "jobs" && "Upcoming Jobs"}
                {activePanel === "revenue" && "Revenue Breakdown"}
                {activePanel === "payouts" && "Payout Details"}
                {activePanel === "requests" && "New Work Orders"}
                {activePanel === "quotes" && "Pending Quotes"}
                {activePanel === "activejobs" && "Active Jobs"}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    if (activePanel === "receivables") navigate("/invoices/new");
                    if (activePanel === "jobs") navigate("/jobs/new");
                    if (activePanel === "revenue") navigate("/invoices/new");
                    if (activePanel === "payouts") navigate("/invoices/new");
                    if (activePanel === "requests") navigate("/requests/new");
                    if (activePanel === "quotes") navigate("/quotes/new");
                    if (activePanel === "activejobs") navigate("/jobs/new");
                  }}
                  className="text-primary flex items-center gap-1 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Create</span>
                </button>
                <button onClick={() => setActivePanel(null)} className="text-muted-foreground">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Panel Content */}
            <div className="p-3 space-y-2 max-h-[40vh] overflow-y-auto">
              {/* RECEIVABLES DRILL */}
              {activePanel === "receivables" && (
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
                      <div className="flex gap-4">
                        <span className="w-16 text-right font-semibold">{formatCurrency(client.balance)}</span>
                        <span className={`w-14 text-right font-semibold ${client.late > 0 ? "text-destructive" : "text-muted-foreground"}`}>
                          {client.late > 0 ? formatCurrency(client.late) : "—"}
                        </span>
                      </div>
                    </div>
                  ))}
                  {d.pastDueCount > 0 && (
                    <div className="mt-2 pt-2 border-t border-border flex justify-between text-xs">
                      <span className="text-destructive font-semibold">{d.pastDueCount} past due</span>
                      <span className="text-destructive font-bold">{formatCurrency(d.pastDueAmount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-xs pt-1">
                    <span className="text-muted-foreground">{d.awaitingPayment} awaiting payment</span>
                    <span className="text-muted-foreground">{d.draftInvoices} drafts</span>
                  </div>
                </>
              )}

              {/* JOBS DRILL */}
              {activePanel === "jobs" && (
                <>
                  {d.upcomingJobs.length === 0 && (
                    <p className="text-xs text-muted-foreground text-center py-3">No jobs scheduled this week</p>
                  )}
                  {d.upcomingJobs.map((job: any) => (
                    <button
                      key={job.id}
                      onClick={() => navigate(`/jobs`)}
                      className="w-full flex items-center justify-between py-2 px-2 rounded-lg hover:bg-muted/50 text-left transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-foreground truncate">{job.title}</p>
                        <p className="text-[10px] text-muted-foreground truncate">{(job as any).customers?.name || "—"}</p>
                      </div>
                      <div className="text-right shrink-0 ml-2">
                        {job.scheduled_date && (
                          <p className="text-[10px] text-muted-foreground">{safeDate(job.scheduled_date)}</p>
                        )}
                        {job.estimated_cost ? (
                          <p className="text-xs font-semibold text-foreground">{formatCurrency(job.estimated_cost)}</p>
                        ) : null}
                      </div>
                    </button>
                  ))}
                  <div className="pt-2 border-t border-border flex justify-between text-xs">
                    <span className="text-muted-foreground">{d.activeJobs} active</span>
                    <span className="text-[hsl(var(--success))] font-semibold">{d.completedJobs} completed</span>
                  </div>
                </>
              )}

              {/* REVENUE DRILL */}
              {activePanel === "revenue" && (
                <>
                  <div className="grid grid-cols-2 gap-2 mb-2">
                    <div className="bg-muted/40 rounded-lg p-2.5 text-center">
                      <p className="text-lg font-extrabold text-foreground">{formatCompact(d.revenueThisMonth)}</p>
                      <p className="text-[9px] font-semibold text-muted-foreground uppercase">Revenue</p>
                    </div>
                    <div className="bg-muted/40 rounded-lg p-2.5 text-center">
                      <p className="text-lg font-extrabold text-foreground">{formatCompact(d.totalExpenses)}</p>
                      <p className="text-[9px] font-semibold text-muted-foreground uppercase">Expenses</p>
                    </div>
                  </div>
                  <div className="bg-muted/40 rounded-lg p-2.5 text-center mb-2">
                    <p className={`text-lg font-extrabold ${d.profit >= 0 ? "text-[hsl(var(--success))]" : "text-destructive"}`}>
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
                          <span className="font-semibold text-foreground">{formatCurrency(c.amount)}</span>
                        </div>
                      ))}
                    </>
                  )}
                  <div className="pt-2 border-t border-border text-xs text-muted-foreground">
                    {d.paidInvoiceCount} paid invoices this month
                  </div>
                </>
              )}

              {/* PAYOUTS DRILL */}
              {activePanel === "payouts" && (
                <>
                  {(() => {
                    const payouts = payoutsData?.payouts || [];
                    const inTransit = payouts.filter(p => p.status === "in_transit");
                    const pending = payouts.filter(p => p.status === "pending");
                    const paid = payouts.filter(p => p.status === "paid").slice(0, 3);

                    return (
                      <>
                        {inTransit.length > 0 && (
                          <>
                            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">In Transit</p>
                            {inTransit.map(p => (
                              <div key={p.id} className="flex justify-between items-center py-1.5 text-xs">
                                <span className="text-foreground">Est. {format(new Date(p.arrival_date * 1000), "MMM d")}</span>
                                <span className="font-semibold text-foreground">{formatCurrency(p.amount / 100)}</span>
                              </div>
                            ))}
                          </>
                        )}
                        {pending.length > 0 && (
                          <>
                            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1 mt-2">Processing</p>
                            {pending.map(p => (
                              <div key={p.id} className="flex justify-between items-center py-1.5 text-xs">
                                <span className="text-muted-foreground">Pending</span>
                                <span className="font-semibold text-foreground">{formatCurrency(p.amount / 100)}</span>
                              </div>
                            ))}
                          </>
                        )}
                        {paid.length > 0 && (
                          <>
                            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1 mt-2">Recent</p>
                            {paid.map(p => (
                              <div key={p.id} className="flex justify-between items-center py-1.5 text-xs">
                                <span className="text-muted-foreground">{format(new Date(p.arrival_date * 1000), "MMM d")}</span>
                                <span className="font-semibold text-[hsl(var(--success))]">{formatCurrency(p.amount / 100)}</span>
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
                            <span className="font-bold text-foreground">
                              {formatCurrency((payoutsData.balance.available?.[0]?.amount || 0) / 100)}
                            </span>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </>
              )}
            </div>
          </div>
        )}

        {/* ===== PIPELINE SECTION ===== */}
        {showPipeline && (
        <>
        {/* ===== PIPELINE DRILL-DOWN PANEL ===== */}
        {activePanel && ["requests", "quotes", "activejobs", "invoices"].includes(activePanel) && (
          <div className="rounded-xl glass-panel overflow-hidden animate-in slide-in-from-top-2 duration-200">
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-border bg-muted/30">
              <span className="text-xs font-bold text-foreground uppercase tracking-wider">
                {activePanel === "requests" && "Work Orders"}
                {activePanel === "quotes" && "Pending Quotes"}
                {activePanel === "activejobs" && "Active Jobs"}
                {activePanel === "invoices" && "Invoices"}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    if (activePanel === "requests") navigate("/requests/new");
                    if (activePanel === "quotes") navigate("/quotes/new");
                    if (activePanel === "activejobs") navigate("/jobs/new");
                    if (activePanel === "invoices") navigate("/invoices/new");
                  }}
                  className="text-primary flex items-center gap-1 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Create</span>
                </button>
                <button onClick={() => setActivePanel(null)} className="text-muted-foreground">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="p-3 space-y-2 max-h-[40vh] overflow-y-auto">
              {activePanel === "requests" && (
                <>
                  {d.newRequestsList.length === 0 && d.overdueRequestsList.length === 0 && (
                    <p className="text-xs text-muted-foreground text-center py-3">No new requests</p>
                  )}
                  {d.overdueRequestsList.length > 0 && (
                    <>
                      <p className="text-[10px] font-semibold text-destructive uppercase tracking-wider mb-1">Overdue ({d.requestsOverdue})</p>
                      {d.overdueRequestsList.map((r: any) => (
                        <button key={r.id} onClick={() => navigate(`/requests/${r.id}`)} className="w-full flex items-center justify-between py-1.5 px-2 rounded-lg hover:bg-muted/50 text-left transition-colors">
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-foreground truncate">{r.title || "Untitled"}</p>
                            <p className="text-[10px] text-muted-foreground truncate">{r.customers?.name || "—"}</p>
                          </div>
                          <p className="text-[10px] text-destructive shrink-0 ml-2">{safeDate(r.requested_date)}</p>
                        </button>
                      ))}
                    </>
                  )}
                  {d.newRequestsList.length > 0 && (
                    <>
                      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1 mt-1">New ({d.requestsNew})</p>
                      {d.newRequestsList.map((r: any) => (
                        <button key={r.id} onClick={() => navigate(`/requests/${r.id}`)} className="w-full flex items-center justify-between py-1.5 px-2 rounded-lg hover:bg-muted/50 text-left transition-colors">
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-foreground truncate">{r.title || "Untitled"}</p>
                            <p className="text-[10px] text-muted-foreground truncate">{r.customers?.name || "—"}</p>
                          </div>
                          <p className="text-[10px] text-muted-foreground shrink-0 ml-2">{safeDate(r.requested_date)}</p>
                        </button>
                      ))}
                    </>
                  )}
                </>
              )}
              {activePanel === "quotes" && (
                <>
                  {d.pendingQuotesList.length === 0 && (
                    <p className="text-xs text-muted-foreground text-center py-3">No pending quotes</p>
                  )}
                  {d.pendingQuotesList.map((q: any) => (
                    <button key={q.id} onClick={() => navigate(`/quotes/${q.id}`)} className="w-full flex items-center justify-between py-1.5 px-2 rounded-lg hover:bg-muted/50 text-left transition-colors">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-foreground truncate">{q.subject || "Untitled Quote"}</p>
                        <p className="text-[10px] text-muted-foreground truncate">{q.customers?.name || "—"}</p>
                      </div>
                      <div className="text-right shrink-0 ml-2">
                        <p className="text-xs font-semibold text-foreground">{formatCurrency(q.amount_total || 0)}</p>
                        <p className="text-[10px] text-muted-foreground capitalize">{q.status}</p>
                      </div>
                    </button>
                  ))}
                  <div className="pt-2 border-t border-border flex justify-between text-xs">
                    <span className="text-muted-foreground">{d.pendingQuotes} pending</span>
                    <span className="font-semibold text-foreground">{formatCompact(d.pendingQuotesValue)} total</span>
                  </div>
                </>
              )}
              {activePanel === "activejobs" && (
                <>
                  {d.activeJobsList.length === 0 && (
                    <p className="text-xs text-muted-foreground text-center py-3">No active jobs</p>
                  )}
                  {d.activeJobsList.map((job: any) => (
                    <button key={job.id} onClick={() => navigate(`/jobs/${job.id}`)} className="w-full flex items-center justify-between py-1.5 px-2 rounded-lg hover:bg-muted/50 text-left transition-colors">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-foreground truncate">{job.title}</p>
                        <p className="text-[10px] text-muted-foreground truncate">{job.customers?.name || "—"}</p>
                      </div>
                      <div className="text-right shrink-0 ml-2">
                        <p className={`text-[10px] font-semibold capitalize ${job.status === "in_progress" ? "text-primary" : "text-muted-foreground"}`}>
                          {job.status?.replace("_", " ")}
                        </p>
                        {job.estimated_cost ? <p className="text-xs font-semibold text-foreground">{formatCurrency(job.estimated_cost)}</p> : null}
                      </div>
                    </button>
                  ))}
                  <div className="pt-2 border-t border-border flex justify-between text-xs">
                    <span className="text-muted-foreground">{d.activeJobs} active</span>
                    <span className="text-[hsl(var(--success))] font-semibold">{d.completedJobs} to invoice</span>
                  </div>
                </>
              )}
              {activePanel === "invoices" && (
                <>
                  {d.recentInvoices.length === 0 && (
                    <p className="text-xs text-muted-foreground text-center py-3">No outstanding invoices</p>
                  )}
                  {d.recentInvoices.map((inv: any) => (
                    <button key={inv.id} onClick={() => navigate(`/invoices/${inv.id}`)} className="w-full flex items-center justify-between py-1.5 px-2 rounded-lg hover:bg-muted/50 text-left transition-colors">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-foreground truncate">{inv.customers?.name || "Unknown"}</p>
                        <p className="text-[10px] text-muted-foreground capitalize">{inv.status}{inv.due_date ? ` · Due ${safeDate(inv.due_date)}` : ""}</p>
                      </div>
                      <div className="text-right shrink-0 ml-2">
                        <p className="text-xs font-semibold text-foreground">{formatCurrency(((inv.amount_due || 0) - (inv.amount_paid || 0)) / 100)}</p>
                        {inv.due_date && inv.due_date < format(new Date(), "yyyy-MM-dd") && inv.status === "sent" && (
                          <p className="text-[10px] font-semibold text-destructive">Past due</p>
                        )}
                      </div>
                    </button>
                  ))}
                  <div className="pt-2 border-t border-border space-y-1">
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
            </div>
          </div>
        )}
        </>
        )}

        {/* ===== OPERATIONS ===== */}
        <div className="flex items-center justify-between pt-2">
          <h3 className="text-[11px] font-bold text-muted-foreground uppercase tracking-[0.14em]">Today's Operations</h3>
          <span className="h-px flex-1 ml-3 bg-border" />
        </div>

        {(isManager || isAdmin) ? (
          <>
            {/* Week at a glance, with prev/next. Cycling forward materialises
                that week's visits from the route cadence. */}
            <WeeklyRouteBoard />
            <TodaysOperationsPanel />
          </>
        ) : (
        <button
          onClick={() => navigate("/schedule")}
          className="w-full glass-panel rounded-2xl p-4 text-left active:scale-[0.985] transition-all"
        >
          <div className="flex items-center gap-3.5">
            {/* Circular progress ring */}
            <div className="relative h-16 w-16 shrink-0">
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
                      <span className="text-base font-extrabold leading-none tracking-tight">{d.visitsCompleted}</span>
                      <span className="text-[9px] text-muted-foreground font-semibold leading-none mt-0.5">of {d.visitsToday}</span>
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
                <span className="font-semibold text-foreground">{d.visitsWeek}</span> scheduled this week
              </p>
            </div>
            <ChevronRight className="h-4 w-4 text-muted-foreground/50 shrink-0" />
          </div>
        </button>
        )}

        {/* Uninvoiced Monthly Alert */}
        {SHOW_UNINVOICED_MONTHLY && d.uninvoicedMonthlyCount > 0 && (
          <>
            <button
              onClick={() => togglePanel("uninvoiced")}
              className={`w-full bg-card rounded-xl border ${panelBorder("uninvoiced")} p-3.5 text-left active:scale-[0.98] transition-all`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-destructive" />
                  <div>
                    <p className="text-xs font-bold text-foreground">Uninvoiced Monthly Pools</p>
                    <p className="text-[10px] text-muted-foreground">No subscription, no autopay, no invoice this month</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-xl font-extrabold text-destructive">{d.uninvoicedMonthlyCount}</p>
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

        {/* ===== QUICK STATS ===== */}
        <div className="grid grid-cols-3 gap-3">
          <button onClick={() => navigate("/search?category=clients")} className="glass-panel rounded-2xl p-3 text-left active:scale-[0.97] transition-all">
            <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center mb-2">
              <Users className="h-4 w-4 text-primary" strokeWidth={2.5} />
            </div>
            <p className="text-xl font-extrabold leading-none tracking-tight">{d.activeCustomers}</p>
            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mt-1.5">Clients</p>
          </button>
          <button onClick={() => navigate("/search?category=pools")} className="glass-panel rounded-2xl p-3 text-left active:scale-[0.97] transition-all">
            <div className="h-8 w-8 rounded-lg bg-[hsl(195,78%,48%)]/12 flex items-center justify-center mb-2">
              <Droplets className="h-4 w-4 text-[hsl(195,78%,48%)]" strokeWidth={2.5} />
            </div>
            <p className="text-xl font-extrabold leading-none tracking-tight">{d.totalLocations}</p>
            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mt-1.5">Pools</p>
          </button>
          <button onClick={() => navigate("/routes/builder")} className="glass-panel rounded-2xl p-3 text-left active:scale-[0.97] transition-all">
            <div className={`h-8 w-8 rounded-lg flex items-center justify-center mb-2 ${d.unassignedLocs > 0 ? "bg-destructive/10" : "bg-muted/40"}`}>
              <AlertTriangle className={`h-4 w-4 ${d.unassignedLocs > 0 ? "text-destructive" : "text-muted-foreground"}`} strokeWidth={2.5} />
            </div>
            <p className={`text-xl font-extrabold leading-none tracking-tight ${d.unassignedLocs > 0 ? "text-destructive" : ""}`}>{d.unassignedLocs}</p>
            <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mt-1.5">Unassigned</p>
          </button>
        </div>
      </div>
    </div>
  );
}