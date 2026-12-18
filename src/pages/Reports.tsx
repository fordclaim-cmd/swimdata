import { useState, useMemo, useCallback, lazy, Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { PERMISSION_KEYS } from "@/lib/permission-keys";
import { Navigate } from "react-router-dom";
import {
  Loader2, TrendingUp, Users, MapPin, Wrench, Calendar, BarChart3, Clock, Phone,
  CheckCircle2, AlertTriangle, Download, FileText, Filter, Camera, Image,
  MessageSquare, Receipt, DollarSign, CreditCard, Layers, Target, Activity,
  ArrowRight, ChevronDown, Repeat, UserCheck, Zap, CalendarIcon, Scale,
} from "lucide-react";
import MobileHeader from "@/components/MobileHeader";
import { cn } from "@/lib/utils";
import { csvLine } from "@/lib/csv";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import { Calendar as CalendarComponent } from "@/components/ui/calendar";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, LineChart, Line, Legend, FunnelChart, Funnel, LabelList,
  AreaChart, Area,
} from "recharts";
import { format, subDays, startOfMonth, endOfMonth, subMonths, parseISO, eachDayOfInterval, eachMonthOfInterval, differenceInDays, addDays, addMonths, startOfQuarter, endOfQuarter, startOfYear, endOfYear, isWithinInterval } from "date-fns";
const CommsReportTab = lazy(() => import("@/components/reports/CommsReportTab"));
const RouteGpsTab = lazy(() => import("@/components/reports/RouteGpsTab"));
const RouteHealthTab = lazy(() => import("@/components/reports/RouteHealthTab"));
const GrowthChurnTab = lazy(() => import("@/components/reports/GrowthChurnTab"));
const MonthlyForecastTab = lazy(() => import("@/components/reports/MonthlyForecastTab"));
import { parseDateOnly } from "@/lib/date-only";
import { averageDaysToConversion } from "@/lib/work-order-conversion";
import { saveCsv } from "@/lib/save-file";
import { toast } from "sonner";

type DateRangePreset = "7d" | "30d" | "90d" | "this_month" | "this_quarter" | "this_year" | "all" | "custom";

function getDateRange(preset: DateRangePreset, customStart?: Date, customEnd?: Date): { start: Date; end: Date } | null {
  const now = new Date();
  switch (preset) {
    case "7d": return { start: subDays(now, 7), end: now };
    case "30d": return { start: subDays(now, 30), end: now };
    case "90d": return { start: subDays(now, 90), end: now };
    case "this_month": return { start: startOfMonth(now), end: endOfMonth(now) };
    case "this_quarter": return { start: startOfQuarter(now), end: endOfQuarter(now) };
    case "this_year": return { start: startOfYear(now), end: endOfYear(now) };
    case "custom": return customStart && customEnd ? { start: customStart, end: customEnd } : null;
    case "all": return null;
  }
}

// PostgREST caps a single response at 1000 rows. Fetch every page instead of
// silently computing KPIs over an arbitrary first slice, and throw on error so
// a denial or timeout surfaces instead of rendering $0.
const PAGE_SIZE = 1000;
const MAX_ROWS = 60000;

async function fetchAllRows<T = any>(
  buildQuery: () => any,
  label: string
): Promise<T[]> {
  try {
    const rows = await paginateAll<T>(
      (from, to) => buildQuery().range(from, to),
      PAGE_SIZE,
      MAX_ROWS + PAGE_SIZE,
    );
    if (rows.length > MAX_ROWS) {
      throw new Error(
        `${label}: more than ${MAX_ROWS.toLocaleString()} rows in this window. Narrow the date range.`
      );
    }
    return rows;
  } catch (err: unknown) {
    const msg =
      err instanceof Error
        ? err.message
        : (err as { message?: string })?.message ?? String(err);
    if (msg.startsWith(`${label}:`)) throw err;
    throw new Error(`${label}: ${msg}`);
  }
}

// The only shape the revenue helpers below need. Narrow on purpose: it is what
// makes them safe to hand any invoice-ish row on this page.
interface RevenueInvoice {
  id: string;
  amount_paid?: number | null;
  paid_at?: string | null;
  issued_at?: string | null;
  created_at?: string | null;
}

interface PaymentRow {
  invoice_id: string | null;
  amount_cents: number | null;
  refunded_cents: number | null;
}

function filterByDateRange<T>(items: T[], dateField: keyof T, range: { start: Date; end: Date } | null): T[] {
  if (!range) return items;
  return items.filter(item => {
    const val = item[dateField];
    if (!val) return false;
    const d = new Date(val as string);
    return isWithinInterval(d, { start: range.start, end: range.end });
  });
}

  type ReportTab = "overview" | "pipeline" | "forecast" | "subscriptions" | "revenue" | "cashflow" | "sales" | "leadsource" | "techs" | "customers" | "chemicals" | "insights" | "segments" | "comms" | "gps" | "routehealth" | "growthchurn" | "mrrforecast";

interface TechPerformance {
  name: string;
  userId: string;
  completed: number;
  scheduled: number;
  skipped: number;
  avgMinutes: number;
  jobsCompleted: number;
  jobsAssigned: number;
  photosTaken: number;
  poolsAssigned: number;
  readings: number;
}

const CHART_COLORS = [
  "hsl(205, 85%, 42%)", "hsl(160, 60%, 45%)", "hsl(35, 90%, 55%)",
  "hsl(340, 65%, 50%)", "hsl(260, 55%, 55%)", "hsl(195, 78%, 48%)",
  "hsl(15, 80%, 55%)", "hsl(120, 50%, 45%)",
];

const FUNNEL_COLORS = [
  "hsl(205, 85%, 42%)", "hsl(195, 78%, 48%)", "hsl(160, 60%, 45%)",
  "hsl(35, 90%, 55%)", "hsl(260, 55%, 55%)",
];

const STATUS_COLORS: Record<string, string> = {
  completed: "hsl(160, 60%, 45%)",
  scheduled: "hsl(205, 85%, 42%)",
  in_progress: "hsl(35, 90%, 55%)",
  skipped: "hsl(340, 65%, 50%)",
  cancelled: "hsl(0, 0%, 60%)",
};

const JOB_STATUS_COLORS: Record<string, string> = {
  pending: "hsl(35, 90%, 55%)",
  scheduled: "hsl(205, 85%, 42%)",
  in_progress: "hsl(195, 78%, 48%)",
  completed: "hsl(160, 60%, 45%)",
  cancelled: "hsl(0, 0%, 60%)",
  on_hold: "hsl(260, 55%, 55%)",
};

const JOB_TYPE_LABELS: Record<string, string> = {
  repair: "Repair",
  service_call: "Service Call",
  sales_call: "Sales Call",
  weekly_maintenance: "Maintenance",
  biweekly_maintenance: "Bi-Weekly",
  triweekly_maintenance: "Tri-Weekly",
  pool_startup: "Pool Startup",
};

// Shared tooltip style
const tooltipStyle = {
  backgroundColor: "hsl(var(--card))",
  border: "1px solid hsl(var(--border))",
  borderRadius: 8,
  fontSize: 12,
};

// Shared KPI Card
function KpiCard({ label, value, sub, icon: Icon, color }: { label: string; value: string | number; sub?: string; icon: React.ElementType; color: string }) {
  return (
    <div className="bg-card rounded-xl border border-border p-3 sm:p-4 space-y-1 min-w-0 overflow-hidden">
      <div className="flex items-center gap-2 min-w-0">
        <Icon className={cn("h-4 w-4 shrink-0", color)} />
        <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide truncate">{label}</span>
      </div>
      <p className="text-lg sm:text-2xl font-bold text-foreground truncate">{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground truncate">{sub}</p>}
    </div>
  );
}

// Large KPI for overview hero
function HeroKpi({ label, value, sub, icon: Icon, color, accent }: { label: string; value: string | number; sub?: string; icon: React.ElementType; color: string; accent?: string }) {
  return (
    <div className={cn("bg-card rounded-xl border border-border p-3 sm:p-5 space-y-1.5 min-w-0 overflow-hidden", accent)}>
      <div className="flex items-center gap-2 min-w-0">
        <Icon className={cn("h-5 w-5 shrink-0", color)} />
        <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide truncate">{label}</span>
      </div>
      <p className="text-xl sm:text-3xl font-bold text-foreground truncate">{value}</p>
      {sub && <p className="text-xs text-muted-foreground truncate">{sub}</p>}
    </div>
  );
}

export default function Reports() {
  const { isAdmin, isManager, loading: authLoading } = useAuth();
  const { hasPermission } = usePermissions();
  const [tab, setTab] = useState<ReportTab>("overview");
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  // Default to a bounded window — an all-time default made every KPI an
  // unbounded scan of the whole history.
  const [datePreset, setDatePreset] = useState<DateRangePreset>("30d");
  const [customStart, setCustomStart] = useState<Date | undefined>();
  const [customEnd, setCustomEnd] = useState<Date | undefined>();

  const canView = isAdmin && hasPermission(PERMISSION_KEYS.REPORTS_VIEW);

  const dateRange = useMemo(() => getDateRange(datePreset, customStart, customEnd), [datePreset, customStart, customEnd]);

  // Compute a widened server-side date window: expand the selected range one year
  // earlier so the "Insights" YoY comparisons still have last-year data available.
  const serverWindow = useMemo(() => {
    if (!dateRange?.start || !dateRange?.end) return { start: null as string | null, end: null as string | null };
    const start = new Date(dateRange.start);
    start.setFullYear(start.getFullYear() - 1);
    return {
      start: start.toISOString().slice(0, 10),
      end: dateRange.end.toISOString().slice(0, 10),
    };
  }, [dateRange?.start, dateRange?.end]);

  const { data: reportData, isLoading: loading, error: reportError, refetch } = useQuery({
    queryKey: ["reports-data-v4", serverWindow.start, serverWindow.end],
    queryFn: async () => {
      const applyDate = <T extends { gte: any; lte: any }>(q: T, col: string): T => {
        if (serverWindow.start) q = q.gte(col, serverWindow.start) as T;
        if (serverWindow.end) q = q.lte(col, serverWindow.end + "T23:59:59.999Z") as T;
        return q;
      };
      const [
        visits,
        profiles,
        customers,
        locations,
        jobs,
        readings,
        photos,
        requests,
        quotes,
        invoicesRaw,
        subscriptions,
        payments,
      ] = await Promise.all([
        fetchAllRows(() => applyDate(
          supabase
            .from("visits")
            .select("id, scheduled_date, status, visit_type, agent_id, started_at, completed_at")
            .order("id"),
          "scheduled_date"
        ), "Visits"),
        fetchAllRows(() => supabase.from("profiles").select("user_id, full_name").order("user_id"), "Profiles"),
        fetchAllRows(() => applyDate(
          supabase
            .from("customers")
            .select("id, name, email, phone, status, lead_source, customer_type, created_at")
            .order("id"),
          "created_at"
        ), "Clients"),
        fetchAllRows(() => supabase
          .from("locations")
          .select("id, name, address, customer_id, active, assigned_agent_id, service_cost, visit_frequency")
          .order("id"), "Pools"),
        // Trashed jobs are excluded from every sheet and every KPI on this page.
        //
        // `jobs` is soft-deleted, so a job the operator deleted is still a row,
        // and without the fence below it was counted in the job count, added to
        // pipeline value, averaged into completion time, attributed to a
        // technician's performance, credited to a lead source, and written into
        // the Jobs sheet of the CSV export as a live business record. A deleted
        // job is not work that happened — it is work the company withdrew — so
        // none of those totals should have included it.
        //
        // This DOES move numbers that were previously shown: any KPI or export
        // covering a window containing deleted jobs will now read lower. That is
        // the correction, not a side effect; the old figures were counting rows
        // the operator had already removed. Nothing else about what these
        // reports mean has changed.
        fetchAllRows(() => applyDate(
          supabase
            .from("jobs")
            .select("id, title, job_type, status, priority, assigned_agent_id, customer_id, scheduled_date, estimated_cost, actual_cost, completed_at, created_at")
            .is("deleted_at", null)
            .order("id"),
          "created_at"
        ), "Jobs"),
        fetchAllRows(() => applyDate(
          supabase
            .from("chemical_readings")
            .select("reading_date, ph, free_chlorine, alkalinity, cya, salt_level, recorded_by")
            .order("id"),
          "reading_date"
        ), "Chemical readings"),
        // Same fence, same reasoning, for photos: a trashed photo is one the
        // company deliberately removed, so it should not appear in the Photos
        // sheet nor be credited to a technician's photo count on the Team tab.
        fetchAllRows(() => applyDate(
          supabase.from("location_photos").select("created_at, uploaded_by").is("deleted_at", null).order("id"),
          "created_at"
        ), "Photos"),
        // The quote and job embeds time each conversion: the first record made
        // from an order is when it was converted. updated_at is not, because
        // every later write moves it.
        fetchAllRows(() => applyDate(
          supabase
            .from("work_orders")
            .select("id, title, status, customer_id, requested_date, scheduled_date, created_at, quotes(created_at), jobs(created_at)")
            .order("id"),
          "created_at"
        ), "Work orders"),
        fetchAllRows(() => applyDate(
          supabase
            .from("quotes")
            .select("id, subject, status, customer_id, created_by, amount_total, sent_at, approved_at, converted_at, created_at")
            .order("id"),
          "created_at"
        ), "Quotes"),
        fetchAllRows(() => applyDate(
          supabase
            .from("invoices")
            .select("id, status, customer_id, amount_due, amount_paid, paid_at, issued_at, due_date, stripe_invoice_id, created_at")
            .order("id"),
          "created_at"
        ), "Invoices"),
        fetchAllRows(() => applyDate(
          supabase
            .from("customer_subscriptions")
            .select("id, status, amount, canceled_at, customer_id, created_at")
            .order("id"),
          "created_at"
        ), "Subscriptions"),
        // Deliberately NOT date-filtered. `payments.refunded_cents` is the only
        // record anywhere of money given back — it is read nowhere else in
        // src/, which is why no revenue figure on this page was refund-aware.
        // Revenue is attributed to the INVOICE's date, and a refund can settle
        // in a later period than the invoice it reverses, so filtering these by
        // their own date would drop the reversal while keeping the charge.
        fetchAllRows(() => supabase
          .from("payments")
          .select("invoice_id, amount_cents, refunded_cents")
          .order("id"), "Payments"),
      ]);
      return {
        visits: visits as any[],
        profiles: profiles as any[],
        customers: customers as any[],
        locations: locations as any[],
        jobs: jobs as any[],
        readings: (readings as any[]).slice().sort((a, b) => String(a.reading_date).localeCompare(String(b.reading_date))),
        photos: photos as any[],
        requests: requests as any[],
        quotes: quotes as any[],
        invoices: (invoicesRaw as any[]).filter((i: any) => i.status !== "void"),
        subscriptions: subscriptions as any[],
        payments: payments as PaymentRow[],
      };
    },
    enabled: canView,
    retry: 1,
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  // Raw (unfiltered) data for reference tables like profiles, locations
  const allVisits = reportData?.visits ?? [];
  const profiles = reportData?.profiles ?? [];
  const allCustomers = reportData?.customers ?? [];
  const locations = reportData?.locations ?? [];
  const allJobs = reportData?.jobs ?? [];
  const allReadings = reportData?.readings ?? [];
  const allPhotos = reportData?.photos ?? [];
  const allRequests = reportData?.requests ?? [];
  const allQuotes = reportData?.quotes ?? [];
  const allInvoices = reportData?.invoices ?? [];
  const allSubscriptions = reportData?.subscriptions ?? [];

  // ============ REVENUE, DEFINED ONCE ============
  // Revenue is what was collected minus what was given back, and every revenue
  // figure on this page is computed from these three helpers.
  //
  // What this replaces, and why each piece was wrong:
  //  * `status === "paid"` as the test for "collected". It dropped the 22
  //    partially_refunded invoices ENTIRELY rather than counting them net —
  //    they collected $8,811.47 and refunded $3,524.58, so $5,286.89 of money
  //    the business actually kept simply vanished. It also dropped the 73
  //    `partial` invoices, which had $12,220.61 against them. The 34 fully
  //    refunded invoices happened to net to zero, which is what masked all of
  //    this: dropping them looked identical to counting them.
  //  * `amount_paid` with no refund term. `payments.refunded_cents` is the only
  //    record of a reversal and was read nowhere in src/, so no figure on the
  //    page was refund-aware.
  //  * `&& i.paid_at` on one figure and not the other. Invoice #2 is paid with
  //    a NULL paid_at, so the revenue tile dropped it and the collections tile
  //    kept it — two numbers on one page disagreeing by $128.40.
  //
  // The test is now `collected > 0`, which is status-independent and true of
  // exactly the invoices that took money, and the date falls back through
  // paid_at → issued_at → created_at so a missing paid_at cannot silently
  // remove an invoice from a total.
  const refundsByInvoice = useMemo(() => {
    const m = new Map<string, number>();
    (reportData?.payments ?? []).forEach((p) => {
      if (!p.invoice_id) return;
      m.set(p.invoice_id, (m.get(p.invoice_id) || 0) + (p.refunded_cents || 0));
    });
    return m;
  }, [reportData?.payments]);

  // Net cents kept on one invoice. invoices.amount_paid is ALREADY NET of
  // refunds: manage-invoices' applyRefundToInvoice decrements it, and
  // stripe-webhook's charge.refunded recomputes it from the charge. This used
  // to subtract payments.refunded_cents on top, so every refund the app issued
  // came off revenue twice -- a $1,000 invoice refunded $200 reported $600.
  // refundsByInvoice is kept above because the audit trail still wants it;
  // it is no longer a term in the revenue figure. Clamped at zero: a refund
  // larger than the recorded payment must not make another invoice's revenue
  // negative.
  const collectedCents = useCallback(
    (i: RevenueInvoice) => Math.max(0, i.amount_paid || 0),
    [],
  );
  const hasCollection = useCallback((i: RevenueInvoice) => (i.amount_paid || 0) > 0, []);
  const revenueDate = useCallback((i: RevenueInvoice) => i.paid_at || i.issued_at || i.created_at, []);

  // Date-filtered data
  const visits = useMemo(() => filterByDateRange(allVisits, "scheduled_date", dateRange), [allVisits, dateRange]);
  const customers = useMemo(() => filterByDateRange(allCustomers, "created_at", dateRange), [allCustomers, dateRange]);
  const jobs = useMemo(() => filterByDateRange(allJobs, "created_at", dateRange), [allJobs, dateRange]);
  const readings = useMemo(() => filterByDateRange(allReadings, "reading_date", dateRange), [allReadings, dateRange]);
  const photos = useMemo(() => filterByDateRange(allPhotos, "created_at", dateRange), [allPhotos, dateRange]);
  const requests = useMemo(() => filterByDateRange(allRequests, "created_at", dateRange), [allRequests, dateRange]);
  const quotes = useMemo(() => filterByDateRange(allQuotes, "created_at", dateRange), [allQuotes, dateRange]);
  const invoices = useMemo(() => filterByDateRange(allInvoices, "created_at", dateRange), [allInvoices, dateRange]);
  const subscriptions = useMemo(() => filterByDateRange(allSubscriptions, "created_at", dateRange), [allSubscriptions, dateRange]);

  // Derived: leads vs active customers
  const leads = customers.filter(c => c.status === "lead");
  const activeCustomers = customers.filter(c => c.status === "active");

  // ============ PIPELINE STATS ============
  const pipelineStats = useMemo(() => {
    const leadCount = leads.length;
    const requestCount = requests.length;
    const quoteCount = quotes.length;
    const jobCount = jobs.length;
    const invoiceCount = invoices.length;

    // estimated_cost is stored in DOLLARS (JobCreate writes dollar totals) —
    // quotes/invoices are cents. Dividing by 100 understated the pipeline ×100.
    const quoteValue = quotes.reduce((s, q) => s + (q.amount_total || 0), 0) / 100;
    const jobEstValue = jobs.reduce((s, j) => s + Number(j.estimated_cost || 0), 0);
    const invoiceValue = invoices.reduce((s, i) => s + (i.amount_due || 0), 0) / 100;

    // Conversion rates
    const requestsConverted = requests.filter(r => r.status === "converted").length;
    const requestToQuote = requestCount > 0 ? Math.round((requestsConverted / requestCount) * 100) : 0;
    const quotesConverted = quotes.filter(q => q.status === "converted").length;
    const quoteToJob = quoteCount > 0 ? Math.round((quotesConverted / quoteCount) * 100) : 0;
    // Done = complete OR invoiced. This file compared against "completed" and
    // "pending", neither of which job_status can produce, so Job Completion,
    // Jobs Done, Open Jobs, Forecast and Avg Job Value were all permanently
    // zero while 137 finished jobs sat in the tenant. Quotes likewise tested
    // "rejected"; the enum says declined. The `as any[]` casts below let it hide.
    const jobsCompleted = jobs.filter(j => ["complete", "invoiced"].includes(j.status)).length;
    const jobCompletion = jobCount > 0 ? Math.round((jobsCompleted / jobCount) * 100) : 0;
    const invoicesPaid = invoices.filter(i => i.status === "paid").length;
    const invoiceCollection = invoiceCount > 0 ? Math.round((invoicesPaid / invoiceCount) * 100) : 0;

    // Avg time in stage
    // Orders with no quote or job linked are left out, not timed by their last edit.
    const avgRequestTime = averageDaysToConversion(requests);
    const avgQuoteTime = (() => {
      const converted = quotes.filter(q => q.converted_at && q.created_at);
      if (converted.length === 0) return 0;
      const total = converted.reduce((s, q) => s + differenceInDays(new Date(q.converted_at!), new Date(q.created_at)), 0);
      return Math.round(total / converted.length);
    })();
    const avgJobTime = (() => {
      const completed = jobs.filter(j => ["complete", "invoiced"].includes(j.status) && j.completed_at && j.created_at);
      if (completed.length === 0) return 0;
      const total = completed.reduce((s, j) => s + differenceInDays(new Date(j.completed_at!), new Date(j.created_at)), 0);
      return Math.round(total / completed.length);
    })();

    const totalPipelineValue = quoteValue + jobEstValue + invoiceValue;

    const funnelData = [
      { name: "Leads", value: leadCount, fill: FUNNEL_COLORS[0] },
      { name: "Work Orders", value: requestCount, fill: FUNNEL_COLORS[1] },
      { name: "Quotes", value: quoteCount, fill: FUNNEL_COLORS[2] },
      { name: "Jobs", value: jobCount, fill: FUNNEL_COLORS[3] },
      { name: "Invoices", value: invoiceCount, fill: FUNNEL_COLORS[4] },
    ];

    return {
      leadCount, requestCount, quoteCount, jobCount, invoiceCount,
      quoteValue, jobEstValue, invoiceValue, totalPipelineValue,
      requestToQuote, quoteToJob, jobCompletion, invoiceCollection,
      avgRequestTime, avgQuoteTime, avgJobTime,
      funnelData,
    };
  }, [leads, requests, quotes, jobs, invoices]);

  // ============ SUBSCRIPTION STATS ============
  const subStats = useMemo(() => {
    const activeSubs = subscriptions.filter(s => s.status === "active");
    const mrr = activeSubs.reduce((s, sub) => s + (sub.amount || 0), 0) / 100;
    const arr = mrr * 12;
    const arpu = activeSubs.length > 0 ? mrr / activeSubs.length : 0;
    const canceledSubs = subscriptions.filter(s => s.status === "canceled" || s.canceled_at);
    const churnRate = subscriptions.length > 0 ? Math.round((canceledSubs.length / subscriptions.length) * 100) : 0;

    return { activeSubs: activeSubs.length, mrr, arr, arpu, canceledCount: canceledSubs.length, churnRate, totalSubs: subscriptions.length };
  }, [subscriptions]);

  // ============ REVENUE / WIN-LOSS ============
  const revenueStats = useMemo(() => {
    const collectingInvoices = invoices.filter(hasCollection);
    const totalRefunded = collectingInvoices.reduce((s, i) => s + (refundsByInvoice.get(i.id) || 0), 0) / 100;
    const grossCollected = collectingInvoices.reduce((s, i) => s + (i.amount_paid || 0), 0) / 100;
    const totalRevenue = collectingInvoices.reduce((s, i) => s + collectedCents(i), 0) / 100;

    // Monthly revenue — net, on the same definition as the total above.
    const monthlyRev: Record<string, number> = {};
    collectingInvoices.forEach(i => {
      const d = revenueDate(i);
      if (!d) return;
      const month = String(d).slice(0, 7);
      monthlyRev[month] = (monthlyRev[month] || 0) + collectedCents(i);
    });
    const revenueByMonth = Object.entries(monthlyRev)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-12)
      .map(([month, amount]) => ({ month: format(parseISO(month + "-01"), "MMM yy"), amount: amount / 100 }));

    // Win rate: only count a quote as "won" if the customer has at least one
    // invoice that actually kept money — a customer whose only invoice was
    // refunded in full is not a win.
    const customersWithPaidInvoice = new Set(
      invoices.filter(i => collectedCents(i) > 0).map(i => i.customer_id)
    );
    const quotesWon = quotes.filter(q =>
      ["approved", "converted"].includes(q.status) && customersWithPaidInvoice.has(q.customer_id)
    ).length;
    const quotesLost = quotes.filter(q => q.status === "declined").length;
    const decidedQuotes = quotesWon + quotesLost;
    const winRate = decidedQuotes > 0 ? Math.round((quotesWon / decidedQuotes) * 100) : 0;

    // Avg deal size
    const wonQuotes = quotes.filter(q => ["approved", "converted"].includes(q.status));
    const avgDealSize = wonQuotes.length > 0 ? wonQuotes.reduce((s, q) => s + (q.amount_total || 0), 0) / 100 / wonQuotes.length : 0;

    // Sales cycle (avg days from quote created to converted)
    const convertedQuotes = quotes.filter(q => q.converted_at && q.created_at);
    const avgSalesCycle = convertedQuotes.length > 0
      ? Math.round(convertedQuotes.reduce((s, q) => s + differenceInDays(new Date(q.converted_at!), new Date(q.created_at)), 0) / convertedQuotes.length)
      : 0;

    return { totalRevenue, grossCollected, totalRefunded, revenueByMonth, winRate, quotesWon, quotesLost, avgDealSize, avgSalesCycle };
  }, [invoices, quotes, hasCollection, collectedCents, refundsByInvoice, revenueDate]);

  // ============ CASH FLOW & COLLECTIONS ============
  const cashflowStats = useMemo(() => {
    const now = new Date();
    // Same definition as revenueStats.totalRevenue above — these two tiles used
    // to differ by $128.40 because one required paid_at and the other did not.
    const paidInvoices = invoices.filter(hasCollection);
    const totalCollected = paidInvoices.reduce((s, i) => s + collectedCents(i), 0) / 100;

    const openInvoices = invoices.filter(i => !["paid", "void"].includes(i.status));
    const totalOutstanding = openInvoices.reduce((s, i) => s + Math.max(0, (i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;

    // Aging buckets
    const aging = { current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0 };
    openInvoices.forEach(inv => {
      const balance = Math.max(0, (inv.amount_due || 0) - (inv.amount_paid || 0)) / 100;
      if (!inv.due_date) { aging.current += balance; return; }
      const dueDate = parseISO(inv.due_date);
      const daysOverdue = differenceInDays(now, dueDate);
      if (daysOverdue <= 0) aging.current += balance;
      else if (daysOverdue <= 30) aging.d30 += balance;
      else if (daysOverdue <= 60) aging.d60 += balance;
      else if (daysOverdue <= 90) aging.d90 += balance;
      else aging.d90plus += balance;
    });

    const agingData = [
      { name: "Current", value: Math.round(aging.current) },
      { name: "1-30 days", value: Math.round(aging.d30) },
      { name: "31-60 days", value: Math.round(aging.d60) },
      { name: "61-90 days", value: Math.round(aging.d90) },
      { name: "90+ days", value: Math.round(aging.d90plus) },
    ].filter(d => d.value > 0);

    const overdueAmount = Math.round(aging.d30 + aging.d60 + aging.d90 + aging.d90plus);
    const overdueCount = openInvoices.filter(i => i.due_date && i.due_date < format(now, "yyyy-MM-dd")).length;

    // Avg days to pay
    const paidWithDates = paidInvoices.filter(i => i.paid_at && i.issued_at);
    const avgDaysToPay = paidWithDates.length > 0
      ? Math.round(paidWithDates.reduce((s, i) => s + Math.max(0, differenceInDays(new Date(i.paid_at!), new Date(i.issued_at!))), 0) / paidWithDates.length)
      : 0;

    return { totalCollected, totalOutstanding, agingData, overdueAmount, overdueCount, avgDaysToPay };
  }, [invoices, hasCollection, collectedCents]);

  // ============ SALES TEAM PERFORMANCE ============
  const salesPerformance = useMemo(() => {
    // Group by assigned_agent_id on jobs
    const repMap = new Map<string, { revenue: number; deals: number; quotesCreated: number; quotesWon: number; pipelineValue: number }>();

    jobs.forEach(j => {
      const rep = j.assigned_agent_id || "unassigned";
      if (!repMap.has(rep)) repMap.set(rep, { revenue: 0, deals: 0, quotesCreated: 0, quotesWon: 0, pipelineValue: 0 });
      const d = repMap.get(rep)!;
      if (["complete", "invoiced"].includes(j.status)) {
        d.deals++;
        d.revenue += Number(j.actual_cost || j.estimated_cost || 0);
      }
      d.pipelineValue += Number(j.estimated_cost || 0);
    });

    // Also count quotes by created_by
    quotes.forEach(q => {
      const rep = q.created_by || "unassigned";
      if (!repMap.has(rep)) repMap.set(rep, { revenue: 0, deals: 0, quotesCreated: 0, quotesWon: 0, pipelineValue: 0 });
      const d = repMap.get(rep)!;
      d.quotesCreated++;
      if (["approved", "converted"].includes(q.status)) d.quotesWon++;
    });

    return Array.from(repMap.entries())
      .filter(([k]) => k !== "unassigned")
      .map(([userId, data]) => {
        const profile = profiles.find(p => p.user_id === userId);
        const convRate = data.quotesCreated > 0 ? Math.round((data.quotesWon / data.quotesCreated) * 100) : 0;
        return { name: profile?.full_name || "Unknown", ...data, convRate };
      })
      .sort((a, b) => b.revenue - a.revenue);
  }, [jobs, quotes, profiles]);

  // ============ LEAD SOURCE ============
  const leadSourceStats = useMemo(() => {
    const sourceMap = new Map<string, { leads: number; quotes: number; jobs: number; revenue: number }>();

    customers.forEach(c => {
      const src = c.lead_source || "Unknown";
      if (!sourceMap.has(src)) sourceMap.set(src, { leads: 0, quotes: 0, jobs: 0, revenue: 0 });
      sourceMap.get(src)!.leads++;
    });

    // Link quotes to customers to get source
    quotes.forEach(q => {
      const cust = customers.find(c => c.id === q.customer_id);
      const src = cust?.lead_source || "Unknown";
      if (!sourceMap.has(src)) sourceMap.set(src, { leads: 0, quotes: 0, jobs: 0, revenue: 0 });
      sourceMap.get(src)!.quotes++;
    });

    jobs.forEach(j => {
      const cust = customers.find(c => c.id === j.customer_id);
      const src = cust?.lead_source || "Unknown";
      if (!sourceMap.has(src)) sourceMap.set(src, { leads: 0, quotes: 0, jobs: 0, revenue: 0 });
      const d = sourceMap.get(src)!;
      d.jobs++;
      if (["complete", "invoiced"].includes(j.status)) d.revenue += Number(j.actual_cost || j.estimated_cost || 0);
    });

    return Array.from(sourceMap.entries())
      .map(([source, data]) => ({ source, ...data }))
      .sort((a, b) => b.leads - a.leads);
  }, [customers, quotes, jobs]);

  // ============ FORECAST ============
  const forecastStats = useMemo(() => {
    // Open quotes weighted by historical win rate
    const winRate = revenueStats.winRate / 100;
    const openQuoteValue = quotes.filter(q => ["draft", "sent"].includes(q.status)).reduce((s, q) => s + (q.amount_total || 0), 0) / 100;
    const weightedQuoteValue = openQuoteValue * winRate;

    // Open jobs value
    const openJobValue = jobs.filter(j => ["unscheduled", "scheduled", "in_progress"].includes(j.status)).reduce((s, j) => s + Number(j.estimated_cost || 0), 0);

    // MRR projected
    const mrr = subStats.mrr;

    const forecast30 = weightedQuoteValue + openJobValue + mrr;
    const forecast60 = weightedQuoteValue + openJobValue + mrr * 2;
    const forecast90 = weightedQuoteValue + openJobValue + mrr * 3;

    // 12-month projection (MRR * 12 + pipeline)
    const forecast12m = mrr * 12 + weightedQuoteValue + openJobValue;

    // Monthly forecast chart
    const now = new Date();
    const forecastMonths = Array.from({ length: 12 }, (_, i) => {
      const month = addMonths(now, i);
      return {
        month: format(month, "MMM yy"),
        recurring: Math.round(mrr),
        pipeline: i < 3 ? Math.round((weightedQuoteValue + openJobValue) / 3) : 0,
      };
    });

    return { forecast30, forecast60, forecast90, forecast12m, openQuoteValue, weightedQuoteValue, openJobValue, forecastMonths };
  }, [quotes, jobs, subStats, revenueStats]);

  // ============ TECH PERFORMANCE (existing) ============
  const techPerformance = useMemo((): TechPerformance[] => {
    // `visits` / `photos` / `readings` are already narrowed to the selected date range.
    const recentVisits = visits;
    const recentPhotos = photos;
    const recentReadings = readings;

    const techMap = new Map<string, { completed: number; scheduled: number; skipped: number; totalMinutes: number; count: number }>();
    recentVisits.forEach(v => {
      if (!techMap.has(v.agent_id)) techMap.set(v.agent_id, { completed: 0, scheduled: 0, skipped: 0, totalMinutes: 0, count: 0 });
      const t = techMap.get(v.agent_id)!;
      if (v.status === "completed") {
        t.completed++;
        if (v.started_at && v.completed_at) {
          const mins = (new Date(v.completed_at).getTime() - new Date(v.started_at).getTime()) / 60000;
          if (mins > 0 && mins < 300) { t.totalMinutes += mins; t.count++; }
        }
      }
      if (v.status === "scheduled") t.scheduled++;
      if (v.status === "skipped") t.skipped++;
    });

    return Array.from(techMap.entries()).map(([userId, data]) => {
      const profile = profiles.find(p => p.user_id === userId);
      const techJobs = jobs.filter(j => j.assigned_agent_id === userId);
      const techPhotos = recentPhotos.filter(p => p.uploaded_by === userId);
      const techPools = locations.filter(l => l.assigned_agent_id === userId && l.active);
      const techReadings = recentReadings.filter(r => r.recorded_by === userId);
      return {
        name: profile?.full_name || "Unknown",
        userId,
        completed: data.completed,
        scheduled: data.scheduled,
        skipped: data.skipped,
        avgMinutes: data.count > 0 ? Math.round(data.totalMinutes / data.count) : 0,
        jobsCompleted: techJobs.filter(j => ["complete", "invoiced"].includes(j.status)).length,
        jobsAssigned: techJobs.length,
        photosTaken: techPhotos.length,
        poolsAssigned: techPools.length,
        readings: techReadings.length,
      };
    }).sort((a, b) => b.completed - a.completed);
  }, [visits, profiles, jobs, photos, locations, readings]);

  // Chemical averages
  const chemicalAvgs = useMemo(() => {
    const recentReadings = readings;
    if (recentReadings.length === 0) return null;
    const fields = ["ph", "free_chlorine", "alkalinity", "cya", "salt_level"] as const;
    const result: Record<string, { avg: number; count: number; min: number; max: number }> = {};
    fields.forEach(f => {
      const vals = recentReadings.map(r => r[f]).filter((v): v is number => v !== null && v !== undefined);
      if (vals.length > 0) {
        result[f] = {
          avg: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10,
          count: vals.length,
          min: Math.min(...vals),
          max: Math.max(...vals),
        };
      }
    });
    return result;
  }, [readings]);

  // Customer location distribution
  const customerLocationDist = useMemo(() => {
    return customers.map(c => ({
      name: c.name,
      pools: locations.filter(l => l.customer_id === c.id && l.active).length,
    })).filter(c => c.pools > 0).sort((a, b) => b.pools - a.pools).slice(0, 15);
  }, [customers, locations]);

  // Export CSV. csvLine also stops a title or name typed as =... from running
  // as a formula when the file is opened in a spreadsheet.
  const exportCSV = (filename: string, headers: string[], rows: string[][]) => {
    const csv = [headers.join(","), ...rows.map((r) => csvLine(r))].join("\n");
    // saveCsv hands the file to the share sheet in the iOS app, which ignores
    // a bare <a download>; the web still gets a plain download.
    void saveCsv(csv, `${filename}_${format(new Date(), "yyyy-MM-dd")}.csv`).then((ok) => {
      if (!ok) toast.error("Couldn't save the CSV");
    });
  };

  const handleExportReport = (reportType: string, dateRange: string) => {
    const rangeDays = dateRange === "7" ? 7 : dateRange === "30" ? 30 : dateRange === "90" ? 90 : 365;
    const cutoff = format(subDays(new Date(), rangeDays), "yyyy-MM-dd");
    switch (reportType) {
      case "visits": {
        const filtered = visits.filter(v => v.scheduled_date >= cutoff);
        exportCSV("visits_report", ["Date", "Status", "Type", "Technician", "Started", "Completed"], filtered.map(v => {
          const tech = profiles.find(p => p.user_id === v.agent_id);
          return [v.scheduled_date, v.status, v.visit_type, tech?.full_name || "", v.started_at || "", v.completed_at || ""];
        }));
        break;
      }
      case "jobs": {
        const filtered = jobs.filter(j => j.created_at >= cutoff);
        exportCSV("jobs_report", ["Title", "Type", "Status", "Priority", "Assigned To", "Scheduled Date", "Est. Cost", "Actual Cost"], filtered.map(j => {
          const tech = profiles.find(p => p.user_id === j.assigned_agent_id);
          return [j.title, j.job_type, j.status, j.priority, tech?.full_name || "", j.scheduled_date || "", j.estimated_cost?.toString() || "", j.actual_cost?.toString() || ""];
        }));
        break;
      }
      case "customers": {
        exportCSV("customers_report", ["Name", "Email", "Phone", "Status", "Lead Source", "Active Pools"], customers.map(c => [c.name, c.email || "", c.phone || "", c.status, c.lead_source || "", locations.filter(l => l.customer_id === c.id && l.active).length.toString()]));
        break;
      }
      case "invoices": {
        const filtered = invoices.filter(i => i.created_at >= cutoff);
        exportCSV("invoices_report", ["Status", "Customer", "Amount Due", "Amount Paid", "Due Date", "Paid"], filtered.map(i => {
          const cust = customers.find(c => c.id === i.customer_id);
          return [i.status, cust?.name || "", ((i.amount_due || 0) / 100).toFixed(2), ((i.amount_paid || 0) / 100).toFixed(2), i.due_date || "", i.paid_at?.slice(0, 10) || ""];
        }));
        break;
      }
      case "quotes": {
        const filtered = quotes.filter(q => q.created_at >= cutoff);
        exportCSV("quotes_report", ["Subject", "Status", "Customer", "Total", "Sent", "Approved", "Converted"], filtered.map(q => {
          const cust = customers.find(c => c.id === q.customer_id);
          return [q.subject || "", q.status, cust?.name || "", ((q.amount_total || 0) / 100).toFixed(2), q.sent_at?.slice(0, 10) || "", q.approved_at?.slice(0, 10) || "", q.converted_at?.slice(0, 10) || ""];
        }));
        break;
      }
      case "requests": {
        const filtered = requests.filter(r => r.created_at >= cutoff);
        exportCSV("requests_report", ["Title", "Status", "Customer", "Requested Date", "Scheduled Date"], filtered.map(r => {
          const cust = customers.find(c => c.id === r.customer_id);
          return [r.title, r.status, cust?.name || "", r.requested_date, r.scheduled_date || ""];
        }));
        break;
      }
      case "technicians": {
        exportCSV("technicians_report", ["Name", "Completed", "Scheduled", "Skipped", "Avg Time (min)", "Completion Rate"], techPerformance.map(t => {
          const total = t.completed + t.skipped + t.scheduled;
          const rate = total > 0 ? Math.round((t.completed / total) * 100) : 0;
          return [t.name, t.completed.toString(), t.scheduled.toString(), t.skipped.toString(), t.avgMinutes.toString(), `${rate}%`];
        }));
        break;
      }
      case "chemicals": {
        const filtered = readings.filter(r => r.reading_date >= cutoff);
        exportCSV("chemicals_report", ["Date", "pH", "Free Cl", "Alkalinity", "CYA", "Salt"], filtered.map(r => [r.reading_date, r.ph?.toString() || "", r.free_chlorine?.toString() || "", r.alkalinity?.toString() || "", r.cya?.toString() || "", r.salt_level?.toString() || ""]));
        break;
      }
      case "locations": {
        exportCSV("locations_report", ["Name", "Address", "Customer", "Active", "Service Cost", "Frequency"], locations.map(l => {
          const cust = customers.find(c => c.id === l.customer_id);
          // service_cost is stored in cents — export in dollars.
          return [l.name, l.address, cust?.name || "", l.active ? "Yes" : "No", l.service_cost != null ? (Number(l.service_cost) / 100).toFixed(2) : "", l.visit_frequency];
        }));
        break;
      }
    }
  };

  if (authLoading) return null;
  if (!canView) return <Navigate to="/home" replace />;

  const tabs: { id: ReportTab; label: string; icon: React.ElementType }[] = [
    { id: "overview", label: "Dashboard", icon: BarChart3 },
    { id: "pipeline", label: "Pipeline", icon: Layers },
    { id: "forecast", label: "Forecast", icon: TrendingUp },
    { id: "subscriptions", label: "Subscriptions", icon: Repeat },
    { id: "revenue", label: "Revenue", icon: DollarSign },
    { id: "cashflow", label: "Cash Flow", icon: CreditCard },
    { id: "sales", label: "Sales Team", icon: UserCheck },
    { id: "leadsource", label: "Lead Sources", icon: Target },
    { id: "techs", label: "Technicians", icon: Users },
    { id: "customers", label: "Customers", icon: MapPin },
    { id: "comms", label: "Comms", icon: Phone },
    { id: "gps", label: "Route GPS", icon: MapPin },
    { id: "routehealth", label: "Route Health", icon: Layers },
    { id: "growthchurn", label: "Gained vs Lost", icon: Scale },
    { id: "mrrforecast", label: "Monthly Forecast", icon: Repeat },
    { id: "chemicals", label: "Chemicals", icon: Activity },
    { id: "insights", label: "Insights", icon: Zap },
    { id: "segments", label: "Comm. vs Res.", icon: Layers },
  ];

  const IDEAL_RANGES: Record<string, { min: number; max: number; label: string }> = {
    ph: { min: 7.2, max: 7.8, label: "pH" },
    free_chlorine: { min: 1, max: 5, label: "Free Chlorine" },
    alkalinity: { min: 80, max: 120, label: "Alkalinity" },
    cya: { min: 30, max: 50, label: "CYA" },
    salt_level: { min: 2700, max: 3400, label: "Salt Level" },
  };

  const fmt$ = (v: number) => v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`;

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title="Reports"
        rightActions={
          <button
            onClick={() => setExportDialogOpen(true)}
            className="text-primary-foreground/90 text-sm font-semibold flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-white/10 transition-colors"
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">Export</span>
          </button>
        }
      />

      {/* Desktop header. MobileHeader above is md:hidden, and Export lived only
          in its rightActions, so on a desktop the report could not be exported
          at all -- the button simply did not exist at >= 768px. */}
      <div className="hidden md:flex items-center justify-between px-4 pt-4 pb-2">
        <h1 className="font-display text-2xl font-bold text-heading">Reports</h1>
        <Button variant="outline" size="sm" onClick={() => setExportDialogOpen(true)}>
          <Download className="h-4 w-4 mr-1.5" />
          Export
        </Button>
      </div>

      {/* Tab Bar */}
      <div className="bg-card border-b border-border px-2 py-2 flex gap-1 overflow-x-auto sticky top-0 z-20 scrollbar-none">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all",
              tab === t.id
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-muted"
            )}
          >
            <t.icon className="h-3.5 w-3.5" />
            {t.label}
          </button>
        ))}
      </div>

      {/* Date Range Filter Bar */}
      <div className="bg-card border-b border-border px-3 py-2 flex items-center gap-2 overflow-x-auto sticky top-[calc(2.75rem)] z-20 scrollbar-none">
        <Filter className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        {([
          { value: "all", label: "All Time" },
          { value: "7d", label: "7 Days" },
          { value: "30d", label: "30 Days" },
          { value: "90d", label: "90 Days" },
          { value: "this_month", label: "This Month" },
          { value: "this_quarter", label: "This Quarter" },
          { value: "this_year", label: "This Year" },
          { value: "custom", label: "Custom" },
        ] as { value: DateRangePreset; label: string }[]).map((opt) => (
          <button
            key={opt.value}
            onClick={() => setDatePreset(opt.value)}
            className={cn(
              "px-2.5 py-1.5 rounded-md text-[11px] font-semibold whitespace-nowrap transition-all",
              datePreset === opt.value
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-muted"
            )}
          >
            {opt.label}
          </button>
        ))}
        {datePreset === "custom" && (
          <div className="flex items-center gap-1.5 ml-1">
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-7 text-[11px] gap-1.5 px-2">
                  <CalendarIcon className="h-3 w-3" />
                  {customStart ? format(customStart, "MMM d, yy") : "Start"}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <CalendarComponent
                  mode="single"
                  selected={customStart}
                  onSelect={setCustomStart}
                  initialFocus
                  className="p-3 pointer-events-auto"
                />
              </PopoverContent>
            </Popover>
            <span className="text-[11px] text-muted-foreground">→</span>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-7 text-[11px] gap-1.5 px-2">
                  <CalendarIcon className="h-3 w-3" />
                  {customEnd ? format(customEnd, "MMM d, yy") : "End"}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <CalendarComponent
                  mode="single"
                  selected={customEnd}
                  onSelect={setCustomEnd}
                  initialFocus
                  className="p-3 pointer-events-auto"
                />
              </PopoverContent>
            </Popover>
          </div>
        )}
        {dateRange?.start && dateRange?.end && (
          <Badge variant="secondary" className="ml-auto text-[10px] shrink-0">
            {format(dateRange.start, "MMM d")} – {format(dateRange.end, "MMM d, yyyy")}
          </Badge>
        )}
      </div>

      {loading ? (
        <div className="py-20 flex flex-col items-center gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          <p className="text-sm text-muted-foreground">Loading reports...</p>
        </div>
      ) : reportError ? (
        <div className="py-20 flex flex-col items-center gap-3 px-6 text-center">
          <AlertTriangle className="h-8 w-8 text-destructive" strokeWidth={2.5} />
          <p className="text-sm font-semibold">Reports couldn't load</p>
          <p className="text-xs text-muted-foreground max-w-md">
            These numbers are incomplete, so nothing is shown rather than a misleading total.
            {" "}{(reportError as Error).message}
          </p>
          <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
        </div>
      ) : (
        <div className="p-4 pb-24 space-y-5 max-w-5xl mx-auto">

          {/* ===================== DASHBOARD OVERVIEW ===================== */}
          {tab === "overview" && (
            <>
              {/* Top 5 Hero KPIs */}
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <HeroKpi label="Pipeline Value" value={fmt$(pipelineStats.totalPipelineValue)} sub={`${pipelineStats.quoteCount} quotes + ${pipelineStats.jobCount} jobs`} icon={Layers} color="text-primary" />
                <HeroKpi label="MRR" value={fmt$(subStats.mrr)} sub={`ARR: ${fmt$(subStats.arr)}`} icon={Repeat} color="text-emerald-500" />
                <HeroKpi label="Forecast (30d)" value={fmt$(forecastStats.forecast30)} sub="Weighted pipeline + MRR" icon={TrendingUp} color="text-primary" />
                <HeroKpi label="Win Rate" value={`${revenueStats.winRate}%`} sub={`${revenueStats.quotesWon} won · ${revenueStats.quotesLost} lost`} icon={Target} color="text-amber-500" />
                <HeroKpi label="Overdue" value={fmt$(cashflowStats.overdueAmount)} sub={`${cashflowStats.overdueCount} invoices past due`} icon={AlertTriangle} color="text-red-500" />
              </div>

              {/* Mini Pipeline Funnel */}
              <div className="bg-card rounded-xl border border-border p-5">
                <h3 className="text-sm font-bold text-foreground mb-4">Pipeline Funnel</h3>
                <div className="flex items-center justify-between gap-1">
                  {pipelineStats.funnelData.map((stage, i) => (
                    <div key={stage.name} className="flex items-center gap-1 flex-1">
                      <div className="flex-1 text-center">
                        <div
                          className="mx-auto rounded-lg flex items-center justify-center text-white font-bold text-lg py-3"
                          style={{ backgroundColor: stage.fill, minHeight: 56 }}
                        >
                          {stage.value}
                        </div>
                        <p className="text-[11px] font-medium text-muted-foreground mt-1.5">{stage.name}</p>
                      </div>
                      {i < pipelineStats.funnelData.length - 1 && (
                        <ArrowRight className="h-4 w-4 text-muted-foreground/40 shrink-0" />
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Revenue + Collections row */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <KpiCard label="Total Revenue" value={fmt$(revenueStats.totalRevenue)} sub={revenueStats.totalRefunded > 0 ? `${fmt$(revenueStats.grossCollected)} collected less ${fmt$(revenueStats.totalRefunded)} refunded` : "Net of refunds"} icon={DollarSign} color="text-emerald-500" />
                <KpiCard label="Outstanding" value={fmt$(cashflowStats.totalOutstanding)} icon={CreditCard} color="text-amber-500" />
                <KpiCard label="Avg Deal Size" value={fmt$(revenueStats.avgDealSize)} icon={FileText} color="text-primary" />
                <KpiCard label="Avg Days to Pay" value={cashflowStats.avgDaysToPay > 0 ? `${cashflowStats.avgDaysToPay}d` : "—"} icon={Clock} color="text-primary" />
              </div>

              {/* Revenue trend chart */}
              {revenueStats.revenueByMonth.length > 0 && (
                <div className="bg-card rounded-xl border border-border p-4">
                  <h3 className="text-sm font-bold text-foreground mb-4">Monthly Revenue</h3>
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={revenueStats.revenueByMonth}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis dataKey="month" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                      <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v) => `$${v}`} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, "Revenue"]} />
                      <Bar dataKey="amount" fill="hsl(160, 60%, 45%)" radius={[4, 4, 0, 0]} name="Revenue" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

              {/* Quick stats */}
              <div className="grid grid-cols-3 md:grid-cols-6 gap-3">
                <KpiCard label="Leads" value={leads.length} icon={Users} color="text-primary" />
                <KpiCard label="Clients" value={activeCustomers.length} icon={Users} color="text-emerald-500" />
                <KpiCard label="Active Pools" value={locations.filter(l => l.active).length} icon={MapPin} color="text-primary" />
                <KpiCard label="Active Subs" value={subStats.activeSubs} icon={Repeat} color="text-emerald-500" />
                <KpiCard label="Open Jobs" value={jobs.filter(j => ["unscheduled", "scheduled", "in_progress"].includes(j.status)).length} icon={Wrench} color="text-amber-500" />
                <KpiCard label="Active Techs" value={techPerformance.length} icon={UserCheck} color="text-primary" />
              </div>
            </>
          )}

          {/* ===================== PIPELINE ===================== */}
          {tab === "pipeline" && (
            <>
              <div className="bg-card rounded-xl border border-border p-5">
                <h3 className="text-sm font-bold text-foreground mb-1">Pipeline Funnel</h3>
                <p className="text-xs text-muted-foreground mb-5">Leads → Work Orders → Quotes → Jobs → Invoices</p>
                <div className="space-y-3">
                  {pipelineStats.funnelData.map((stage, i) => {
                    const maxVal = Math.max(...pipelineStats.funnelData.map(s => s.value), 1);
                    const widthPct = Math.max(10, (stage.value / maxVal) * 100);
                    return (
                      <div key={stage.name} className="flex items-center gap-3">
                        <span className="text-xs font-semibold text-muted-foreground w-20 text-right">{stage.name}</span>
                        <div className="flex-1 h-10 bg-muted/30 rounded-lg overflow-hidden relative">
                          <div
                            className="h-full rounded-lg flex items-center px-3 transition-all"
                            style={{ width: `${widthPct}%`, backgroundColor: stage.fill }}
                          >
                            <span className="text-sm font-bold text-white">{stage.value}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Conversion rates */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <KpiCard label="Work Order → Quote" value={`${pipelineStats.requestToQuote}%`} sub={`Avg ${pipelineStats.avgRequestTime}d in stage`} icon={ArrowRight} color="text-primary" />
                <KpiCard label="Quote → Job" value={`${pipelineStats.quoteToJob}%`} sub={`Avg ${pipelineStats.avgQuoteTime}d in stage`} icon={ArrowRight} color="text-emerald-500" />
                <KpiCard label="Job Completion" value={`${pipelineStats.jobCompletion}%`} sub={`Avg ${pipelineStats.avgJobTime}d to complete`} icon={ArrowRight} color="text-amber-500" />
                <KpiCard label="Invoice Paid" value={`${pipelineStats.invoiceCollection}%`} icon={CheckCircle2} color="text-emerald-500" />
              </div>

              {/* Pipeline value */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <KpiCard label="Quote Pipeline" value={fmt$(pipelineStats.quoteValue)} icon={FileText} color="text-primary" />
                <KpiCard label="Job Pipeline" value={fmt$(pipelineStats.jobEstValue)} icon={Wrench} color="text-amber-500" />
                <KpiCard label="Invoice Pipeline" value={fmt$(pipelineStats.invoiceValue)} icon={Receipt} color="text-emerald-500" />
              </div>

              <div className="bg-card rounded-xl border border-border p-5 text-center">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Total Pipeline Value</p>
                <p className="text-2xl sm:text-4xl font-bold text-foreground truncate">{fmt$(pipelineStats.totalPipelineValue)}</p>
              </div>
            </>
          )}

          {/* ===================== FORECAST ===================== */}
          {tab === "forecast" && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <HeroKpi label="30-Day Forecast" value={fmt$(forecastStats.forecast30)} icon={TrendingUp} color="text-primary" />
                <HeroKpi label="60-Day Forecast" value={fmt$(forecastStats.forecast60)} icon={TrendingUp} color="text-emerald-500" />
                <HeroKpi label="90-Day Forecast" value={fmt$(forecastStats.forecast90)} icon={TrendingUp} color="text-amber-500" />
                <HeroKpi label="12-Month Forecast" value={fmt$(forecastStats.forecast12m)} icon={TrendingUp} color="text-primary" />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <KpiCard label="Open Quotes" value={fmt$(forecastStats.openQuoteValue)} sub={`Weighted: ${fmt$(forecastStats.weightedQuoteValue)}`} icon={FileText} color="text-primary" />
                <KpiCard label="Open Jobs" value={fmt$(forecastStats.openJobValue)} icon={Wrench} color="text-amber-500" />
                <KpiCard label="Monthly Recurring" value={fmt$(subStats.mrr)} sub={`${subStats.activeSubs} active subscriptions`} icon={Repeat} color="text-emerald-500" />
              </div>

              <div className="bg-card rounded-xl border border-border p-4">
                <h3 className="text-sm font-bold text-foreground mb-4">12-Month Revenue Projection</h3>
                <ResponsiveContainer width="100%" height={260}>
                  <AreaChart data={forecastStats.forecastMonths}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="month" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                    <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v) => `$${v}`} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, ""]} />
                    <Area type="monotone" dataKey="recurring" stackId="1" fill="hsl(160, 60%, 45%)" stroke="hsl(160, 60%, 45%)" fillOpacity={0.6} name="Recurring" />
                    <Area type="monotone" dataKey="pipeline" stackId="1" fill="hsl(205, 85%, 42%)" stroke="hsl(205, 85%, 42%)" fillOpacity={0.4} name="Pipeline" />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </>
          )}

          {/* ===================== SUBSCRIPTIONS ===================== */}
          {tab === "subscriptions" && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <HeroKpi label="MRR" value={fmt$(subStats.mrr)} icon={Repeat} color="text-emerald-500" />
                <HeroKpi label="ARR" value={fmt$(subStats.arr)} icon={Repeat} color="text-primary" />
                <KpiCard label="Active Subscriptions" value={subStats.activeSubs} icon={CheckCircle2} color="text-emerald-500" />
                <KpiCard label="ARPU" value={fmt$(subStats.arpu)} sub="Avg revenue per user" icon={DollarSign} color="text-primary" />
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <KpiCard label="Churn Rate" value={`${subStats.churnRate}%`} icon={AlertTriangle} color="text-red-500" />
                <KpiCard label="Canceled" value={subStats.canceledCount} icon={AlertTriangle} color="text-amber-500" />
                <KpiCard label="Total Subscriptions" value={subStats.totalSubs} icon={Repeat} color="text-muted-foreground" />
              </div>

              {subscriptions.length === 0 && (
                <div className="py-16 text-center">
                  <p className="text-sm font-medium text-muted-foreground">No subscription data available yet</p>
                  <p className="text-xs text-muted-foreground mt-1">Enroll customers in recurring billing to see metrics here</p>
                </div>
              )}
            </>
          )}

          {/* ===================== REVENUE & WIN/LOSS ===================== */}
          {tab === "revenue" && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <HeroKpi label="Total Revenue" value={fmt$(revenueStats.totalRevenue)} sub={revenueStats.totalRefunded > 0 ? `${fmt$(revenueStats.grossCollected)} collected less ${fmt$(revenueStats.totalRefunded)} refunded` : "Net of refunds"} icon={DollarSign} color="text-emerald-500" />
                <KpiCard label="Win Rate" value={`${revenueStats.winRate}%`} sub={`${revenueStats.quotesWon} won, ${revenueStats.quotesLost} lost`} icon={Target} color="text-primary" />
                <KpiCard label="Avg Deal Size" value={fmt$(revenueStats.avgDealSize)} icon={FileText} color="text-primary" />
                <KpiCard label="Sales Cycle" value={revenueStats.avgSalesCycle > 0 ? `${revenueStats.avgSalesCycle}d` : "—"} sub="Quote to conversion" icon={Clock} color="text-amber-500" />
              </div>

              {revenueStats.revenueByMonth.length > 0 && (
                <div className="bg-card rounded-xl border border-border p-4">
                  <h3 className="text-sm font-bold text-foreground mb-4">Revenue by Month</h3>
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={revenueStats.revenueByMonth}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis dataKey="month" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                      <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v) => `$${v}`} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, "Revenue"]} />
                      <Bar dataKey="amount" fill="hsl(160, 60%, 45%)" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

              {/* Win/Loss Pie */}
              {(revenueStats.quotesWon > 0 || revenueStats.quotesLost > 0) && (
                <div className="bg-card rounded-xl border border-border p-4">
                  <h3 className="text-sm font-bold text-foreground mb-4">Win / Loss Breakdown</h3>
                  <ResponsiveContainer width="100%" height={200}>
                    <PieChart>
                      <Pie
                        data={[
                          { name: "Won", value: revenueStats.quotesWon },
                          { name: "Lost", value: revenueStats.quotesLost },
                          { name: "Open", value: quotes.filter(q => !["approved", "converted", "declined"].includes(q.status)).length },
                        ].filter(d => d.value > 0)}
                        dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={75}
                        label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                        labelLine={false} fontSize={10}
                      >
                        <Cell fill="hsl(160, 60%, 45%)" />
                        <Cell fill="hsl(340, 65%, 50%)" />
                        <Cell fill="hsl(205, 85%, 42%)" />
                      </Pie>
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}

              {invoices.length === 0 && quotes.length === 0 && (
                <div className="py-16 text-center">
                  <p className="text-sm font-medium text-muted-foreground">No revenue data available</p>
                </div>
              )}
            </>
          )}

          {/* ===================== CASH FLOW ===================== */}
          {tab === "cashflow" && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <HeroKpi label="Total Collected" value={fmt$(cashflowStats.totalCollected)} sub={revenueStats.totalRefunded > 0 ? `${fmt$(revenueStats.grossCollected)} collected less ${fmt$(revenueStats.totalRefunded)} refunded` : "Net of refunds"} icon={DollarSign} color="text-emerald-500" />
                <HeroKpi label="Outstanding" value={fmt$(cashflowStats.totalOutstanding)} icon={CreditCard} color="text-amber-500" />
                <KpiCard label="Overdue" value={fmt$(cashflowStats.overdueAmount)} sub={`${cashflowStats.overdueCount} invoices`} icon={AlertTriangle} color="text-red-500" />
                <KpiCard label="Avg Days to Pay" value={cashflowStats.avgDaysToPay > 0 ? `${cashflowStats.avgDaysToPay}d` : "—"} icon={Clock} color="text-primary" />
              </div>

              {/* Aging Buckets */}
              {cashflowStats.agingData.length > 0 && (
                <div className="bg-card rounded-xl border border-border p-4">
                  <h3 className="text-sm font-bold text-foreground mb-4">Invoice Aging</h3>
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={cashflowStats.agingData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                      <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v) => `$${v}`} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, "Amount"]} />
                      <Bar dataKey="value" radius={[4, 4, 0, 0]} name="Amount">
                        {cashflowStats.agingData.map((_, i) => (
                          <Cell key={i} fill={["hsl(160, 60%, 45%)", "hsl(35, 90%, 55%)", "hsl(25, 85%, 50%)", "hsl(340, 65%, 50%)", "hsl(0, 70%, 50%)"][i] || CHART_COLORS[i]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

              {invoices.length === 0 && (
                <div className="py-16 text-center">
                  <p className="text-sm font-medium text-muted-foreground">No invoice data available</p>
                </div>
              )}
            </>
          )}

          {/* ===================== SALES TEAM ===================== */}
          {tab === "sales" && (
            <>
              {salesPerformance.length > 0 ? (
                <>
                  <div className="bg-card rounded-xl border border-border p-4">
                    <h3 className="text-sm font-bold text-foreground mb-4">Revenue by Sales Rep</h3>
                    <ResponsiveContainer width="100%" height={Math.max(200, salesPerformance.length * 45)}>
                      <BarChart data={salesPerformance} layout="vertical">
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis type="number" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v) => `$${v}`} />
                        <YAxis dataKey="name" type="category" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} width={100} />
                        <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, ""]} />
                        <Bar dataKey="revenue" fill="hsl(160, 60%, 45%)" radius={[0, 6, 6, 0]} name="Revenue" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Rep cards */}
                  <div className="space-y-3">
                    {salesPerformance.map(rep => (
                      <div key={rep.name} className="bg-card rounded-xl border border-border p-4">
                        <div className="flex items-center justify-between mb-3">
                          <p className="text-sm font-semibold text-foreground">{rep.name}</p>
                          <Badge variant="outline" className="text-[10px]">{rep.convRate}% conversion</Badge>
                        </div>
                        <div className="grid grid-cols-4 gap-2">
                          <div className="text-center">
                            <p className="text-lg font-bold text-emerald-500">${rep.revenue.toLocaleString()}</p>
                            <p className="text-[10px] text-muted-foreground">Revenue</p>
                          </div>
                          <div className="text-center">
                            <p className="text-lg font-bold text-foreground">{rep.deals}</p>
                            <p className="text-[10px] text-muted-foreground">Deals Won</p>
                          </div>
                          <div className="text-center">
                            <p className="text-lg font-bold text-foreground">{rep.quotesCreated}</p>
                            <p className="text-[10px] text-muted-foreground">Quotes</p>
                          </div>
                          <div className="text-center">
                            <p className="text-lg font-bold text-primary">${rep.pipelineValue.toLocaleString()}</p>
                            <p className="text-[10px] text-muted-foreground">Pipeline</p>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="py-16 text-center">
                  <p className="text-sm font-medium text-muted-foreground">No sales team data available</p>
                  <p className="text-xs text-muted-foreground mt-1">Assign agents to jobs and quotes to see performance metrics</p>
                </div>
              )}
            </>
          )}

          {/* ===================== LEAD SOURCE ===================== */}
          {tab === "leadsource" && (
            <>
              {leadSourceStats.length > 0 ? (
                <>
                  <div className="bg-card rounded-xl border border-border p-4">
                    <h3 className="text-sm font-bold text-foreground mb-4">Leads by Source</h3>
                    <ResponsiveContainer width="100%" height={Math.max(200, leadSourceStats.length * 40)}>
                      <BarChart data={leadSourceStats} layout="vertical">
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis type="number" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                        <YAxis dataKey="source" type="category" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} width={100} />
                        <Tooltip contentStyle={tooltipStyle} />
                        <Bar dataKey="leads" fill="hsl(205, 85%, 42%)" name="Leads" radius={[0, 4, 4, 0]} />
                        <Bar dataKey="quotes" fill="hsl(35, 90%, 55%)" name="Quotes" radius={[0, 4, 4, 0]} />
                        <Bar dataKey="jobs" fill="hsl(160, 60%, 45%)" name="Jobs" radius={[0, 4, 4, 0]} />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Source table */}
                  <div className="bg-card rounded-xl border border-border overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border bg-muted/30">
                            <th className="text-left px-4 py-3 text-xs font-semibold text-muted-foreground uppercase">Source</th>
                            <th className="text-right px-4 py-3 text-xs font-semibold text-muted-foreground uppercase">Leads</th>
                            <th className="text-right px-4 py-3 text-xs font-semibold text-muted-foreground uppercase">Quotes</th>
                            <th className="text-right px-4 py-3 text-xs font-semibold text-muted-foreground uppercase">Jobs</th>
                            <th className="text-right px-4 py-3 text-xs font-semibold text-muted-foreground uppercase">Revenue</th>
                          </tr>
                        </thead>
                        <tbody>
                          {leadSourceStats.map(s => (
                            <tr key={s.source} className="border-b border-border last:border-0">
                              <td className="px-4 py-3 font-medium text-foreground">{s.source}</td>
                              <td className="px-4 py-3 text-right text-muted-foreground">{s.leads}</td>
                              <td className="px-4 py-3 text-right text-muted-foreground">{s.quotes}</td>
                              <td className="px-4 py-3 text-right text-muted-foreground">{s.jobs}</td>
                              <td className="px-4 py-3 text-right font-medium text-foreground">${s.revenue.toLocaleString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              ) : (
                <div className="py-16 text-center">
                  <p className="text-sm font-medium text-muted-foreground">No lead source data available</p>
                  <p className="text-xs text-muted-foreground mt-1">Set lead sources on customers to track channel effectiveness</p>
                </div>
              )}
            </>
          )}

          {/* ===================== TECHNICIANS ===================== */}
          {tab === "techs" && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <KpiCard label="Active Techs" value={techPerformance.length} icon={Users} color="text-primary" />
                <KpiCard label="Total Visits" value={techPerformance.reduce((s, t) => s + t.completed + t.scheduled + t.skipped, 0)} icon={MapPin} color="text-primary" />
                <KpiCard label="Jobs Done" value={techPerformance.reduce((s, t) => s + t.jobsCompleted, 0)} icon={Wrench} color="text-emerald-500" />
                <KpiCard label="Photos Taken" value={techPerformance.reduce((s, t) => s + t.photosTaken, 0)} icon={Camera} color="text-primary" />
              </div>

              <div className="bg-card rounded-xl border border-border p-4">
                <h3 className="text-sm font-bold text-foreground mb-4">
                  Stops Completed by Technician
                  {dateRange?.start && dateRange?.end
                    ? ` (${format(dateRange.start, "MMM d")} – ${format(dateRange.end, "MMM d, yyyy")})`
                    : " (all time)"}
                </h3>
                <ResponsiveContainer width="100%" height={Math.max(200, techPerformance.length * 45)}>
                  <BarChart data={techPerformance} layout="vertical">
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis type="number" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                    <YAxis dataKey="name" type="category" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} width={100} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Bar dataKey="completed" fill="hsl(160, 60%, 45%)" radius={[0, 6, 6, 0]} name="Completed" />
                    <Bar dataKey="skipped" fill="hsl(340, 65%, 50%)" radius={[0, 6, 6, 0]} name="Skipped" />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {/* Detailed Tech Cards */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-foreground">Technician Details</h3>
                {techPerformance.map(tech => {
                  const total = tech.completed + tech.skipped + tech.scheduled;
                  const rate = total > 0 ? Math.round((tech.completed / total) * 100) : 0;
                  return (
                    <div key={tech.userId} className="bg-card rounded-xl border border-border p-4">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-3">
                          <div className="h-9 w-9 rounded-full pool-gradient flex items-center justify-center text-primary-foreground font-bold text-xs">
                            {tech.name.split(" ").map(w => w[0]).join("").toUpperCase().slice(0, 2)}
                          </div>
                          <div>
                            <p className="text-sm font-semibold text-foreground">{tech.name}</p>
                            <p className="text-[11px] text-muted-foreground">{tech.poolsAssigned} pools · {rate}% completion</p>
                          </div>
                        </div>
                        <Badge className={cn("text-[10px]",
                          rate >= 90 ? "bg-emerald-500/15 text-emerald-600 border-emerald-500/20 hover:bg-emerald-500/15"
                            : rate >= 70 ? "bg-amber-500/15 text-amber-600 border-amber-500/20 hover:bg-amber-500/15"
                            : "bg-red-500/15 text-red-600 border-red-500/20 hover:bg-red-500/15"
                        )}>{rate}%</Badge>
                      </div>
                      <div className="grid grid-cols-4 gap-2 mb-3">
                        {[
                          { label: "Visits Done", value: tech.completed, color: "text-emerald-500" },
                          { label: "Scheduled", value: tech.scheduled, color: "text-primary" },
                          { label: "Skipped", value: tech.skipped, color: "text-red-500" },
                          { label: "Avg Time", value: tech.avgMinutes > 0 ? `${tech.avgMinutes}m` : "—", color: "text-foreground" },
                        ].map(s => (
                          <div key={s.label} className="text-center">
                            <p className={cn("text-lg font-bold", s.color)}>{s.value}</p>
                            <p className="text-[10px] text-muted-foreground">{s.label}</p>
                          </div>
                        ))}
                      </div>
                      <div className="grid grid-cols-4 gap-2 pt-2 border-t border-border">
                        {[
                          { label: "Jobs Done", value: tech.jobsCompleted, color: "text-primary" },
                          { label: "Jobs Total", value: tech.jobsAssigned, color: "text-muted-foreground" },
                          { label: "Photos", value: tech.photosTaken, color: "text-primary" },
                          { label: "Readings", value: tech.readings, color: "text-primary" },
                        ].map(s => (
                          <div key={s.label} className="text-center">
                            <p className={cn("text-lg font-bold", s.color)}>{s.value}</p>
                            <p className="text-[10px] text-muted-foreground">{s.label}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
                {techPerformance.length === 0 && (
                  <p className="text-sm text-muted-foreground text-center py-8">No technician data available</p>
                )}
              </div>
            </>
          )}

          {/* ===================== CUSTOMERS ===================== */}
          {tab === "customers" && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <KpiCard label="Active Clients" value={activeCustomers.length} icon={Users} color="text-emerald-500" />
                <KpiCard label="Leads" value={leads.length} icon={Users} color="text-primary" />
                <KpiCard label="Active Pools" value={locations.filter(l => l.active).length} icon={MapPin} color="text-primary" />
                <KpiCard label="Inactive Pools" value={locations.filter(l => !l.active).length} icon={MapPin} color="text-muted-foreground" />
              </div>

              {customerLocationDist.length > 0 && (
                <div className="bg-card rounded-xl border border-border p-4">
                  <h3 className="text-sm font-bold text-foreground mb-4">Top Customers by Active Pools</h3>
                  <ResponsiveContainer width="100%" height={Math.max(200, customerLocationDist.length * 32)}>
                    <BarChart data={customerLocationDist} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis type="number" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                      <YAxis dataKey="name" type="category" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} width={110} />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Bar dataKey="pools" fill="hsl(205, 85%, 42%)" radius={[0, 6, 6, 0]} name="Pools" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

              <div className="bg-card rounded-xl border border-border p-4">
                <h3 className="text-sm font-bold text-foreground mb-4">Service Frequency Distribution</h3>
                {(() => {
                  const freq: Record<string, number> = {};
                  locations.filter(l => l.active).forEach(l => {
                    const label = (l.visit_frequency || "weekly_maintenance").replace(/_/g, " ");
                    freq[label] = (freq[label] || 0) + 1;
                  });
                  const freqData = Object.entries(freq).map(([name, value]) => ({ name, value }));
                  return freqData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={200}>
                      <PieChart>
                        <Pie data={freqData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={75} label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`} labelLine={false} fontSize={10}>
                          {freqData.map((_, i) => (
                            <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : <p className="text-sm text-muted-foreground text-center py-8">No location data</p>;
                })()}
              </div>

              {(() => {
                // service_cost is stored in cents — convert to dollars for the estimate.
                const monthlyRevenue = locations
                  .filter(l => l.active && l.service_cost)
                  .reduce((sum, l) => sum + Number(l.service_cost) / 100, 0);
                return monthlyRevenue > 0 ? (
                  <div className="bg-card rounded-xl border border-border p-4">
                    <h3 className="text-sm font-bold text-foreground mb-2">Estimated Monthly Service Revenue</h3>
                    <p className="text-xl sm:text-3xl font-bold text-foreground truncate">${monthlyRevenue.toLocaleString()}</p>
                    <p className="text-[11px] text-muted-foreground mt-1">Based on active location service costs</p>
                  </div>
                ) : null;
              })()}
            </>
          )}

          {/* ===================== CHEMICALS ===================== */}
          {tab === "chemicals" && (
            <>
              {chemicalAvgs && Object.keys(chemicalAvgs).length > 0 ? (
                <>
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    {Object.entries(IDEAL_RANGES).map(([key, range]) => {
                      const data = chemicalAvgs[key];
                      if (!data) return null;
                      const inRange = data.avg >= range.min && data.avg <= range.max;
                      return (
                        <div key={key} className="bg-card rounded-xl border border-border p-4">
                          <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">{range.label}</p>
                          <p className={cn("text-lg sm:text-2xl font-bold mt-1 truncate", inRange ? "text-emerald-500" : "text-amber-500")}>{data.avg}</p>
                          <p className="text-[10px] text-muted-foreground mt-1">Range: {data.min} – {data.max}</p>
                          <p className="text-[10px] text-muted-foreground">Ideal: {range.min} – {range.max}</p>
                          <Badge className={cn("mt-2 text-[9px]", inRange
                            ? "bg-emerald-500/15 text-emerald-600 border-emerald-500/20 hover:bg-emerald-500/15"
                            : "bg-amber-500/15 text-amber-600 border-amber-500/20 hover:bg-amber-500/15"
                          )}>{inRange ? "In Range" : "Out of Range"}</Badge>
                        </div>
                      );
                    })}
                  </div>

                  <div className="bg-card rounded-xl border border-border p-4">
                    <h3 className="text-sm font-bold text-foreground mb-4">pH Trend</h3>
                    <ResponsiveContainer width="100%" height={220}>
                      <LineChart data={readings.filter(r => r.ph !== null && Number(r.ph) > 0 && Number(r.ph) <= 14).map(r => ({ date: format(parseISO(r.reading_date), "MMM d"), ph: Number(r.ph) }))}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="date" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                        <YAxis domain={[6.5, 8.5]} allowDataOverflow tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                        <Tooltip contentStyle={tooltipStyle} />
                        <Line type="monotone" dataKey="ph" stroke="hsl(205, 85%, 42%)" strokeWidth={2} dot={{ r: 2 }} name="pH" />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="bg-card rounded-xl border border-border p-4 text-center">
                    <p className="text-lg sm:text-2xl font-bold text-foreground truncate">{readings.length}</p>
                    <p className="text-[11px] text-muted-foreground font-medium mt-1">Readings Recorded in this period</p>
                  </div>
                </>
              ) : (
                <div className="py-16 text-center">
                  <p className="text-sm font-medium text-muted-foreground">No chemical readings in this period</p>
                </div>
              )}
            </>
          )}

          {/* ===================== INSIGHTS (Jobber-style) ===================== */}
          {tab === "insights" && (() => {
            const now = new Date();
            const monthStart = startOfMonth(now);
            const monthEnd = endOfMonth(now);
            const prevMonthStart = startOfMonth(subMonths(now, 1));
            const prevMonthEnd = endOfMonth(subMonths(now, 1));

            const monthLeads = allCustomers.filter(c => c.status === "lead" && c.created_at && isWithinInterval(new Date(c.created_at), { start: monthStart, end: monthEnd }));
            const monthRequests = allRequests.filter(r => isWithinInterval(new Date(r.created_at), { start: monthStart, end: monthEnd }));
            const monthQuotesConverted = allQuotes.filter(q => q.status === "converted" && q.converted_at && isWithinInterval(new Date(q.converted_at), { start: monthStart, end: monthEnd }));
            const monthOneOffJobs = allJobs.filter(j => !["weekly_maintenance", "biweekly_maintenance", "triweekly_maintenance"].includes(j.job_type) && isWithinInterval(new Date(j.created_at), { start: monthStart, end: monthEnd }));
            const monthRecurringJobs = allJobs.filter(j => ["weekly_maintenance", "biweekly_maintenance", "triweekly_maintenance"].includes(j.job_type) && isWithinInterval(new Date(j.created_at), { start: monthStart, end: monthEnd }));
            const monthInvoicedValue = allInvoices.filter(i => isWithinInterval(new Date(i.created_at), { start: monthStart, end: monthEnd })).reduce((s, i) => s + (i.amount_due || 0), 0) / 100;

            const prevLeads = allCustomers.filter(c => c.status === "lead" && c.created_at && isWithinInterval(new Date(c.created_at), { start: prevMonthStart, end: prevMonthEnd }));
            const pctChange = (curr: number, prev: number) => prev === 0 ? (curr > 0 ? 100 : 0) : Math.round(((curr - prev) / prev) * 100);
            const leadsChange = pctChange(monthLeads.length, prevLeads.length);

            const yearStart = startOfYear(now);
            const yearEnd = endOfYear(now);
            const months = eachMonthOfInterval({ start: yearStart, end: yearEnd });
            // Same definition as revenueStats/cashflowStats: net of refunds,
            // status-independent, and dated through the revenueDate fallback so a
            // NULL paid_at cannot drop an invoice out of the year comparison.
            const paidInvoicesI = allInvoices.filter(hasCollection);

            const revenueByMonthInsight = months.map(m => {
              const mStart = startOfMonth(m);
              const mEnd = endOfMonth(m);
              const thisYearRev = paidInvoicesI.filter(i => isWithinInterval(new Date(revenueDate(i)), { start: mStart, end: mEnd })).reduce((s, i) => s + collectedCents(i), 0) / 100;
              const lastYearStart = startOfMonth(subMonths(m, 12));
              const lastYearEnd = endOfMonth(subMonths(m, 12));
              const lastYearRev = paidInvoicesI.filter(i => isWithinInterval(new Date(revenueDate(i)), { start: lastYearStart, end: lastYearEnd })).reduce((s, i) => s + collectedCents(i), 0) / 100;
              return { month: format(m, "MMM"), thisYear: Math.round(thisYearRev), lastYear: Math.round(lastYearRev) };
            });

            const thisYearTotal = revenueByMonthInsight.reduce((s, m) => s + m.thisYear, 0);
            const lastYearTotal = revenueByMonthInsight.reduce((s, m) => s + m.lastYear, 0);

            const revenueBySource: Record<string, number> = {};
            paidInvoicesI.forEach(i => {
              const cust = allCustomers.find(c => c.id === i.customer_id);
              const src = cust?.lead_source || "Unknown";
              revenueBySource[src] = (revenueBySource[src] || 0) + collectedCents(i) / 100;
            });
            const sourceTotal = Object.values(revenueBySource).reduce((a, b) => a + b, 0);
            const revBySourceData = Object.entries(revenueBySource).sort(([, a], [, b]) => b - a).map(([source, value], i) => ({
              name: source, value: Math.round(value), pct: sourceTotal > 0 ? Math.round((value / sourceTotal) * 100) : 0, fill: CHART_COLORS[i % CHART_COLORS.length],
            }));

            const openInvoicesI = allInvoices.filter(i => !["paid", "void"].includes(i.status));
            const receivablesTotal = openInvoicesI.reduce((s, i) => s + Math.max(0, (i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;
            const receivablesCount = openInvoicesI.length;
            const clientBalances: Record<string, { name: string; balance: number; late: number }> = {};
            openInvoicesI.forEach(inv => {
              const cust = allCustomers.find(c => c.id === inv.customer_id);
              const name = cust?.name || "Unknown";
              const balance = Math.max(0, (inv.amount_due || 0) - (inv.amount_paid || 0)) / 100;
              const isLate = inv.due_date && inv.due_date < format(now, "yyyy-MM-dd");
              if (!clientBalances[inv.customer_id]) clientBalances[inv.customer_id] = { name, balance: 0, late: 0 };
              clientBalances[inv.customer_id].balance += balance;
              if (isLate) clientBalances[inv.customer_id].late += balance;
            });
            const topReceivables = Object.values(clientBalances).sort((a, b) => b.balance - a.balance).slice(0, 3);

            const dueToday = openInvoicesI.filter(i => i.due_date && i.due_date <= format(now, "yyyy-MM-dd")).reduce((s, i) => s + Math.max(0, (i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;
            const dueSoon = openInvoicesI.filter(i => i.due_date && i.due_date > format(now, "yyyy-MM-dd") && i.due_date <= format(addDays(now, 7), "yyyy-MM-dd")).reduce((s, i) => s + Math.max(0, (i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;

            const paidWithDatesI = paidInvoicesI.filter(i => i.paid_at && i.issued_at);
            const avgDaysPayInsight = paidWithDatesI.length > 0
              ? Math.round(paidWithDatesI.reduce((s, i) => s + Math.max(0, differenceInDays(new Date(i.paid_at!), new Date(i.issued_at!))), 0) / paidWithDatesI.length)
              : 0;

            const allLeads30 = allCustomers.filter(c => c.status === "lead");
            const leadsWithQuote = allLeads30.filter(c => allQuotes.some(q => q.customer_id === c.id));
            const leadsWithJob = allLeads30.filter(c => allJobs.some(j => j.customer_id === c.id));

            const sentQuotes = allQuotes.filter(q => q.sent_at);
            const convertedQuotesI = allQuotes.filter(q => q.converted_at);
            const conversionRate = sentQuotes.length > 0 ? Math.round((convertedQuotesI.length / sentQuotes.length) * 100) : 0;

            const past30 = eachDayOfInterval({ start: subDays(now, 29), end: now });
            const convTrend = past30.filter((_, i) => i % 3 === 0).map(d => {
              const dayQuotes = allQuotes.filter(q => q.sent_at && new Date(q.sent_at) <= d);
              const dayConverted = allQuotes.filter(q => q.converted_at && new Date(q.converted_at) <= d);
              return { day: format(d, "MMM d"), rate: dayQuotes.length > 0 ? Math.round((dayConverted.length / dayQuotes.length) * 100) : 0 };
            });

            const sentQuoteValue = allQuotes.filter(q => q.sent_at).reduce((s, q) => s + (q.amount_total || 0), 0) / 100;
            const convertedQuoteValue = convertedQuotesI.reduce((s, q) => s + (q.amount_total || 0), 0) / 100;

            const quoteWeeks = eachDayOfInterval({ start: subDays(now, 27), end: now }).filter((_, i) => i % 7 === 0);
            const quoteValueTrend = quoteWeeks.map(w => {
              const wEnd = addDays(w, 6);
              const sent = allQuotes.filter(q => q.sent_at && isWithinInterval(new Date(q.sent_at), { start: w, end: wEnd })).reduce((s, q) => s + (q.amount_total || 0), 0) / 100;
              const conv = allQuotes.filter(q => q.converted_at && isWithinInterval(new Date(q.converted_at), { start: w, end: wEnd })).reduce((s, q) => s + (q.amount_total || 0), 0) / 100;
              return { week: format(w, "MMM d"), sent: Math.round(sent), converted: Math.round(conv) };
            });

            const scheduledJobValue = allJobs.filter(j => ["unscheduled", "scheduled", "in_progress"].includes(j.status)).reduce((s, j) => s + Number(j.estimated_cost || 0), 0);
            const recurringJobValue = allJobs.filter(j => ["weekly_maintenance", "biweekly_maintenance", "triweekly_maintenance"].includes(j.job_type)).reduce((s, j) => s + Number(j.estimated_cost || 0), 0);
            const oneOffJobValue = allJobs.filter(j => !["weekly_maintenance", "biweekly_maintenance", "triweekly_maintenance"].includes(j.job_type)).reduce((s, j) => s + Number(j.estimated_cost || 0), 0);
            const totalJobValue = recurringJobValue + oneOffJobValue;

            const completedJobsI = allJobs.filter(j => ["complete", "invoiced"].includes(j.status));
            const avgJobValue = completedJobsI.length > 0 ? completedJobsI.reduce((s, j) => s + Number(j.actual_cost || j.estimated_cost || 0), 0) / completedJobsI.length : 0;
            const monthlyRecurringJobValue = subStats.mrr;

            const onlinePayments = paidInvoicesI.filter(i => i.stripe_invoice_id).reduce((s, i) => s + collectedCents(i), 0) / 100;
            const manualPayments = paidInvoicesI.filter(i => !i.stripe_invoice_id).reduce((s, i) => s + collectedCents(i), 0) / 100;
            const totalPayments = onlinePayments + manualPayments;
            const paymentMethodData = [
              { name: "Online Payments", value: Math.round(onlinePayments), pct: totalPayments > 0 ? Math.round((onlinePayments / totalPayments) * 100) : 0, fill: CHART_COLORS[0] },
              { name: "Manual/Other", value: Math.round(manualPayments), pct: totalPayments > 0 ? Math.round((manualPayments / totalPayments) * 100) : 0, fill: CHART_COLORS[2] },
            ].filter(d => d.value > 0);

            return (
              <>
                {/* Overview Stats Bar */}
                <div className="bg-card rounded-xl border border-border p-5">
                  <div className="flex items-center gap-2 mb-4">
                    <h3 className="text-base font-bold text-foreground">Overview</h3>
                    <span className="text-xs text-muted-foreground">📅 {format(monthStart, "MMM d, yyyy")} – {format(monthEnd, "MMM d, yyyy")}</span>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                    <div>
                      <p className="text-xs text-muted-foreground">New leads</p>
                      <p className="text-2xl font-bold text-foreground">{monthLeads.length}</p>
                      {leadsChange !== 0 && <span className={cn("text-xs font-semibold", leadsChange > 0 ? "text-emerald-600" : "text-red-500")}>↑ {Math.abs(leadsChange)}%</span>}
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">New work orders</p>
                      <p className="text-2xl font-bold text-foreground">{monthRequests.length}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Converted quotes</p>
                      <p className="text-2xl font-bold text-foreground">{monthQuotesConverted.length}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">New one-off jobs</p>
                      <p className="text-2xl font-bold text-foreground">{monthOneOffJobs.length}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">New recurring jobs</p>
                      <p className="text-2xl font-bold text-foreground">{monthRecurringJobs.length}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Invoiced value</p>
                      <p className="text-2xl font-bold text-foreground">{fmt$(monthInvoicedValue)}</p>
                    </div>
                  </div>
                </div>

                {/* Revenue */}
                <h2 className="text-xl font-bold text-foreground mt-6">Revenue</h2>
                <div className="bg-card rounded-xl border border-border p-5">
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="text-sm font-bold text-foreground">Revenue</h3>
                    <span className="text-xs text-muted-foreground">📅 {format(yearStart, "MMM d, yyyy")} – {format(yearEnd, "MMM d, yyyy")}</span>
                  </div>
                  <div className="flex items-center gap-4 mb-4">
                    <div className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-primary" />
                      <span className="text-lg font-bold text-foreground">{fmt$(thisYearTotal)}</span>
                      <span className="text-xs text-muted-foreground">{format(now, "yyyy")}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
                      <span className="text-lg font-bold text-muted-foreground">{fmt$(lastYearTotal)}</span>
                      <span className="text-xs text-muted-foreground">{format(subMonths(now, 12), "yyyy")}</span>
                    </div>
                  </div>
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={revenueByMonthInsight} barGap={2}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis dataKey="month" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                      <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickFormatter={v => `$${v >= 1000 ? `${(v / 1000).toFixed(0)}k` : v}`} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, ""]} />
                      <Bar dataKey="thisYear" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} name={format(now, "yyyy")} />
                      <Bar dataKey="lastYear" fill="hsl(var(--muted-foreground) / 0.2)" radius={[3, 3, 0, 0]} name={format(subMonths(now, 12), "yyyy")} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-4">Revenue by Lead Source</h3>
                    {revBySourceData.length > 0 ? (
                      <div className="flex items-center gap-6">
                        <div className="w-40 h-40">
                          <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                              <Pie data={revBySourceData} dataKey="value" innerRadius={45} outerRadius={65} paddingAngle={2} cx="50%" cy="50%">
                                {revBySourceData.map((entry, i) => <Cell key={i} fill={entry.fill} />)}
                              </Pie>
                              <text x="50%" y="50%" textAnchor="middle" dominantBaseline="middle">
                                <tspan x="50%" dy="-6" className="text-sm font-bold fill-foreground">{fmt$(sourceTotal)}</tspan>
                                <tspan x="50%" dy="16" className="text-[10px] fill-muted-foreground">Total</tspan>
                              </text>
                            </PieChart>
                          </ResponsiveContainer>
                        </div>
                        <div className="space-y-2 flex-1">
                          {revBySourceData.map((d, i) => (
                            <div key={i} className="flex items-center justify-between text-sm">
                              <div className="flex items-center gap-2">
                                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: d.fill }} />
                                <span className="text-foreground">{d.name}</span>
                              </div>
                              <div className="flex items-center gap-3">
                                <span className="font-medium text-foreground">{fmt$(d.value)}</span>
                                <span className="text-muted-foreground text-xs">{d.pct}%</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground py-8 text-center">No revenue data yet</p>
                    )}
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-4">Revenue by Customer</h3>
                    {(() => {
                      const custRevenue: Record<string, { name: string; revenue: number }> = {};
                      paidInvoicesI.forEach(i => {
                        const cust = allCustomers.find(c => c.id === i.customer_id);
                        const name = cust?.name || "Unknown";
                        if (!custRevenue[i.customer_id]) custRevenue[i.customer_id] = { name, revenue: 0 };
                        custRevenue[i.customer_id].revenue += collectedCents(i) / 100;
                      });
                      const topCusts = Object.values(custRevenue).sort((a, b) => b.revenue - a.revenue).slice(0, 8);
                      if (topCusts.length === 0) return <p className="text-sm text-muted-foreground py-8 text-center">No data</p>;
                      return (
                        <ResponsiveContainer width="100%" height={200}>
                          <BarChart data={topCusts} layout="vertical" margin={{ left: 80 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                            <XAxis type="number" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickFormatter={v => `$${v}`} />
                            <YAxis type="category" dataKey="name" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} width={75} />
                            <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, "Revenue"]} />
                            <Bar dataKey="revenue" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      );
                    })()}
                  </div>
                </div>

                {/* Cashflow */}
                <h2 className="text-xl font-bold text-foreground mt-6">Cashflow</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-card rounded-xl border border-border p-5">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Receivables</p>
                    <p className="text-2xl font-bold text-foreground mt-1">{fmt$(receivablesTotal)}</p>
                    <p className="text-xs text-muted-foreground">{receivablesCount} clients owe you</p>
                    {topReceivables.length > 0 && (
                      <div className="mt-3 space-y-2">
                        {topReceivables.map((c, i) => (
                          <div key={i} className="flex items-center justify-between text-xs">
                            <span className="text-foreground truncate max-w-[100px]">{c.name}</span>
                            <div className="flex gap-2">
                              <span className="text-foreground font-medium">{fmt$(c.balance)}</span>
                              {c.late > 0 && <span className="text-red-500 font-medium">{fmt$(c.late)}</span>}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Payouts</p>
                    <p className="text-2xl font-bold text-foreground mt-1">{fmt$(onlinePayments)}</p>
                    <p className="text-xs text-muted-foreground">Online payments collected</p>
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Projected Income</p>
                    <p className="text-2xl font-bold text-foreground mt-1">{fmt$(dueToday)}</p>
                    <p className="text-xs text-muted-foreground">Due today</p>
                    <p className="text-lg font-bold text-foreground mt-2">{fmt$(dueSoon)}</p>
                    <p className="text-xs text-muted-foreground">Due in ≤7 days</p>
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Invoice payment time</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Past 30 days</p>
                    <p className="text-2xl font-bold text-foreground mt-2">{avgDaysPayInsight} days</p>
                  </div>
                </div>

                {/* Payment methods */}
                {paymentMethodData.length > 0 && (
                  <div className="bg-card rounded-xl border border-border p-5 max-w-lg">
                    <h3 className="text-sm font-bold text-foreground mb-4">Payment methods</h3>
                    <div className="flex items-center gap-6">
                      <div className="w-36 h-36">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie data={paymentMethodData} dataKey="value" innerRadius={40} outerRadius={60} paddingAngle={2} cx="50%" cy="50%">
                              {paymentMethodData.map((entry, i) => <Cell key={i} fill={entry.fill} />)}
                            </Pie>
                            <text x="50%" y="50%" textAnchor="middle" dominantBaseline="middle">
                              <tspan x="50%" dy="-6" className="text-sm font-bold fill-foreground">{fmt$(totalPayments)}</tspan>
                              <tspan x="50%" dy="16" className="text-[10px] fill-muted-foreground">Total</tspan>
                            </text>
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                      <div className="space-y-2 flex-1">
                        {paymentMethodData.map((d, i) => (
                          <div key={i} className="flex items-center justify-between text-sm">
                            <div className="flex items-center gap-2">
                              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: d.fill }} />
                              <span className="text-foreground">{d.name}</span>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="font-medium text-foreground">{fmt$(d.value)}</span>
                              <span className="text-muted-foreground text-xs">{d.pct}%</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Lead conversion */}
                <h2 className="text-xl font-bold text-foreground mt-6">Lead conversion</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-4">
                    <div className="bg-card rounded-xl border border-border p-5">
                      <p className="text-xs text-muted-foreground">Lead conversion time</p>
                      <p className="text-xs text-muted-foreground">30-day average</p>
                      <p className="text-2xl font-bold text-foreground mt-2">{pipelineStats.avgRequestTime} days</p>
                    </div>
                    <div className="bg-card rounded-xl border border-border p-5">
                      <p className="text-xs text-muted-foreground">Quote approval time</p>
                      <p className="text-xs text-muted-foreground">30-day average</p>
                      <p className="text-2xl font-bold text-foreground mt-2">{pipelineStats.avgQuoteTime} days</p>
                    </div>
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-1">Lead funnel</h3>
                    <p className="text-xs text-muted-foreground mb-4">All time</p>
                    <ResponsiveContainer width="100%" height={180}>
                      <BarChart data={[
                        { stage: "New leads", value: allLeads30.length },
                        { stage: "Leads with quote", value: leadsWithQuote.length },
                        { stage: "Leads with job", value: leadsWithJob.length },
                      ]}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="stage" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                        <YAxis tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                        <Tooltip contentStyle={tooltipStyle} />
                        <Bar dataKey="value" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-1">Quote conversion rate</h3>
                    <p className="text-3xl font-bold text-foreground">{conversionRate}%</p>
                    <ResponsiveContainer width="100%" height={160}>
                      <LineChart data={convTrend}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="day" tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }} />
                        <YAxis tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }} tickFormatter={v => `${v}%`} />
                        <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`${v}%`, "Rate"]} />
                        <Line type="monotone" dataKey="rate" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-1">Quote value</h3>
                    <div className="flex items-center gap-4 mb-3">
                      <div className="flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-primary" />
                        <span className="text-sm font-bold text-foreground">Sent {fmt$(sentQuoteValue)}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: "hsl(160, 60%, 45%)" }} />
                        <span className="text-sm font-bold text-foreground">Converted {fmt$(convertedQuoteValue)}</span>
                      </div>
                    </div>
                    <ResponsiveContainer width="100%" height={160}>
                      <BarChart data={quoteValueTrend} barGap={2}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="week" tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }} />
                        <YAxis tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }} tickFormatter={v => `$${v}`} />
                        <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, ""]} />
                        <Bar dataKey="sent" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} name="Sent" />
                        <Bar dataKey="converted" fill="hsl(160, 60%, 45%)" radius={[3, 3, 0, 0]} name="Converted" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                {/* Jobs */}
                <h2 className="text-xl font-bold text-foreground mt-6">Jobs</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-1">Scheduled job value</h3>
                    <p className="text-2xl font-bold text-foreground">{fmt$(scheduledJobValue)}</p>
                    <ResponsiveContainer width="100%" height={160}>
                      <BarChart data={(() => {
                        const weeks = eachDayOfInterval({ start: subDays(now, 20), end: addDays(now, 14) }).filter((_, i) => i % 7 === 0);
                        return weeks.map(w => {
                          const wEnd = addDays(w, 6);
                          const val = allJobs.filter(j => j.scheduled_date && isWithinInterval(parseDateOnly(j.scheduled_date), { start: w, end: wEnd })).reduce((s, j) => s + Number(j.estimated_cost || 0), 0);
                          return { week: format(w, "MMM d"), value: Math.round(val) };
                        });
                      })()}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="week" tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }} />
                        <YAxis tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }} tickFormatter={v => `$${v}`} />
                        <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, "Value"]} />
                        <Bar dataKey="value" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-1">Recurring vs One-off</h3>
                    <div className="flex items-center gap-6">
                      <div className="w-36 h-36">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie data={[
                              { name: "Recurring", value: Math.round(recurringJobValue) },
                              { name: "One-off", value: Math.round(oneOffJobValue) },
                            ]} dataKey="value" innerRadius={40} outerRadius={60} paddingAngle={2} cx="50%" cy="50%">
                              <Cell fill="hsl(var(--primary))" />
                              <Cell fill="hsl(195, 78%, 48%)" />
                            </Pie>
                            <text x="50%" y="50%" textAnchor="middle" dominantBaseline="middle">
                              <tspan x="50%" dy="-6" className="text-sm font-bold fill-foreground">{fmt$(totalJobValue)}</tspan>
                              <tspan x="50%" dy="16" className="text-[10px] fill-muted-foreground">Total</tspan>
                            </text>
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                      <div className="space-y-2 flex-1">
                        <div className="flex items-center justify-between text-sm">
                          <div className="flex items-center gap-2">
                            <span className="h-2.5 w-2.5 rounded-full bg-primary" />
                            <span className="text-foreground">Recurring</span>
                          </div>
                          <span className="font-medium text-foreground">{fmt$(recurringJobValue)}</span>
                        </div>
                        <div className="flex items-center justify-between text-sm">
                          <div className="flex items-center gap-2">
                            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: "hsl(195, 78%, 48%)" }} />
                            <span className="text-foreground">One-off</span>
                          </div>
                          <span className="font-medium text-foreground">{fmt$(oneOffJobValue)}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground">Average job value</h3>
                    <p className="text-2xl font-bold text-foreground mt-1">{fmt$(avgJobValue)}</p>
                    <p className="text-xs text-muted-foreground">One-off jobs</p>
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground">Monthly recurring job value</h3>
                    <p className="text-2xl font-bold text-foreground mt-1">{fmt$(monthlyRecurringJobValue)}</p>
                  </div>
                </div>
              </>
            );
          })()}

          {/* ===================== SEGMENTS: Commercial vs Residential ===================== */}
          {tab === "segments" && (() => {
            const resCustomers = allCustomers.filter(c => (c.customer_type || "residential") === "residential");
            const comCustomers = allCustomers.filter(c => c.customer_type === "commercial");

            const getType = (customerId: string) => {
              const c = allCustomers.find(cu => cu.id === customerId);
              return c?.customer_type === "commercial" ? "commercial" : "residential";
            };

            const resActiveLocations = locations.filter(l => l.active && getType(l.customer_id) === "residential");
            const comActiveLocations = locations.filter(l => l.active && getType(l.customer_id) === "commercial");

            const paidInv = allInvoices.filter(hasCollection);
            const resRevenue = paidInv.filter(i => getType(i.customer_id) === "residential").reduce((s, i) => s + collectedCents(i), 0) / 100;
            const comRevenue = paidInv.filter(i => getType(i.customer_id) === "commercial").reduce((s, i) => s + collectedCents(i), 0) / 100;
            const totalRev = resRevenue + comRevenue;

            const openInv = allInvoices.filter(i => !["paid", "void"].includes(i.status));
            const resOutstanding = openInv.filter(i => getType(i.customer_id) === "residential").reduce((s, i) => s + Math.max(0, (i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;
            const comOutstanding = openInv.filter(i => getType(i.customer_id) === "commercial").reduce((s, i) => s + Math.max(0, (i.amount_due || 0) - (i.amount_paid || 0)), 0) / 100;

            const monthlyBySegment: Record<string, { res: number; com: number }> = {};
            paidInv.forEach(i => {
              const d = revenueDate(i);
              if (!d) return;
              const month = String(d).slice(0, 7);
              if (!monthlyBySegment[month]) monthlyBySegment[month] = { res: 0, com: 0 };
              if (getType(i.customer_id) === "commercial") monthlyBySegment[month].com += collectedCents(i) / 100;
              else monthlyBySegment[month].res += collectedCents(i) / 100;
            });
            const monthlySegmentData = Object.entries(monthlyBySegment)
              .sort(([a], [b]) => a.localeCompare(b))
              .slice(-12)
              .map(([month, d]) => ({ month: format(parseISO(month + "-01"), "MMM yy"), residential: Math.round(d.res), commercial: Math.round(d.com) }));

            const resAvgInv = (() => {
              const ri = paidInv.filter(i => getType(i.customer_id) === "residential");
              return ri.length > 0 ? ri.reduce((s, i) => s + collectedCents(i), 0) / 100 / ri.length : 0;
            })();
            const comAvgInv = (() => {
              const ci = paidInv.filter(i => getType(i.customer_id) === "commercial");
              return ci.length > 0 ? ci.reduce((s, i) => s + collectedCents(i), 0) / 100 / ci.length : 0;
            })();

            const activeSubs = allSubscriptions.filter(s => s.status === "active");
            const resMRR = activeSubs.filter(s => getType(s.customer_id) === "residential").reduce((sum, s) => sum + (s.amount || 0), 0) / 100;
            const comMRR = activeSubs.filter(s => getType(s.customer_id) === "commercial").reduce((sum, s) => sum + (s.amount || 0), 0) / 100;

            const pieData = [
              { name: "Residential", value: Math.round(resRevenue) },
              { name: "Commercial", value: Math.round(comRevenue) },
            ].filter(d => d.value > 0);

            const customerPieData = [
              { name: "Residential", value: resCustomers.length },
              { name: "Commercial", value: comCustomers.length },
            ].filter(d => d.value > 0);

            const segColors = ["hsl(205, 85%, 42%)", "hsl(35, 90%, 55%)"];

            return (
              <>
                <h2 className="text-xl font-bold text-foreground">Commercial vs Residential</h2>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <KpiCard label="Residential Clients" value={resCustomers.length} sub={`${resActiveLocations.length} active pools`} icon={Users} color="text-primary" />
                  <KpiCard label="Commercial Clients" value={comCustomers.length} sub={`${comActiveLocations.length} active pools`} icon={Users} color="text-amber-500" />
                  <KpiCard label="Residential Revenue" value={fmt$(resRevenue)} sub={totalRev > 0 ? `${Math.round((resRevenue / totalRev) * 100)}% of total` : ""} icon={DollarSign} color="text-primary" />
                  <KpiCard label="Commercial Revenue" value={fmt$(comRevenue)} sub={totalRev > 0 ? `${Math.round((comRevenue / totalRev) * 100)}% of total` : ""} icon={DollarSign} color="text-amber-500" />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-3">Revenue Split</h3>
                    {pieData.length > 0 ? (
                      <ResponsiveContainer width="100%" height={200}>
                        <PieChart>
                          <Pie data={pieData} dataKey="value" innerRadius={50} outerRadius={75} paddingAngle={3} cx="50%" cy="50%">
                            {pieData.map((_, idx) => <Cell key={idx} fill={segColors[idx % segColors.length]} />)}
                          </Pie>
                          <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, ""]} />
                          <Legend verticalAlign="bottom" height={30} formatter={(val) => <span className="text-xs text-foreground">{val}</span>} />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : <p className="text-sm text-muted-foreground text-center py-8">No revenue data yet</p>}
                  </div>
                  <div className="bg-card rounded-xl border border-border p-5">
                    <h3 className="text-sm font-bold text-foreground mb-3">Client Distribution</h3>
                    {customerPieData.length > 0 ? (
                      <ResponsiveContainer width="100%" height={200}>
                        <PieChart>
                          <Pie data={customerPieData} dataKey="value" innerRadius={50} outerRadius={75} paddingAngle={3} cx="50%" cy="50%">
                            {customerPieData.map((_, idx) => <Cell key={idx} fill={segColors[idx % segColors.length]} />)}
                          </Pie>
                          <Tooltip contentStyle={tooltipStyle} />
                          <Legend verticalAlign="bottom" height={30} formatter={(val) => <span className="text-xs text-foreground">{val}</span>} />
                        </PieChart>
                      </ResponsiveContainer>
                    ) : <p className="text-sm text-muted-foreground text-center py-8">No data yet</p>}
                  </div>
                </div>

                <div className="bg-card rounded-xl border border-border p-5">
                  <h3 className="text-sm font-bold text-foreground mb-3">Monthly Revenue by Segment</h3>
                  {monthlySegmentData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={260}>
                      <BarChart data={monthlySegmentData} barGap={2}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="month" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                        <YAxis tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickFormatter={v => `$${v}`} />
                        <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => [`$${v.toLocaleString()}`, ""]} />
                        <Legend formatter={(val) => <span className="text-xs text-foreground capitalize">{val}</span>} />
                        <Bar dataKey="residential" fill={segColors[0]} radius={[3, 3, 0, 0]} name="Residential" />
                        <Bar dataKey="commercial" fill={segColors[1]} radius={[3, 3, 0, 0]} name="Commercial" />
                      </BarChart>
                    </ResponsiveContainer>
                  ) : <p className="text-sm text-muted-foreground text-center py-8">No data yet</p>}
                </div>

                <div className="bg-card rounded-xl border border-border p-5">
                  <h3 className="text-sm font-bold text-foreground mb-3">Segment Comparison</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border">
                          <th className="text-left py-2 px-3 text-muted-foreground font-semibold">Metric</th>
                          <th className="text-right py-2 px-3 font-semibold" style={{ color: segColors[0] }}>Residential</th>
                          <th className="text-right py-2 px-3 font-semibold" style={{ color: segColors[1] }}>Commercial</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        <tr><td className="py-2 px-3 text-foreground">Total Clients</td><td className="text-right py-2 px-3 font-medium text-foreground">{resCustomers.length}</td><td className="text-right py-2 px-3 font-medium text-foreground">{comCustomers.length}</td></tr>
                        <tr><td className="py-2 px-3 text-foreground">Active Pools</td><td className="text-right py-2 px-3 font-medium text-foreground">{resActiveLocations.length}</td><td className="text-right py-2 px-3 font-medium text-foreground">{comActiveLocations.length}</td></tr>
                        <tr><td className="py-2 px-3 text-foreground">Total Revenue</td><td className="text-right py-2 px-3 font-medium text-foreground">{fmt$(resRevenue)}</td><td className="text-right py-2 px-3 font-medium text-foreground">{fmt$(comRevenue)}</td></tr>
                        <tr><td className="py-2 px-3 text-foreground">Avg Invoice</td><td className="text-right py-2 px-3 font-medium text-foreground">{fmt$(resAvgInv)}</td><td className="text-right py-2 px-3 font-medium text-foreground">{fmt$(comAvgInv)}</td></tr>
                        <tr><td className="py-2 px-3 text-foreground">Outstanding</td><td className="text-right py-2 px-3 font-medium text-foreground">{fmt$(resOutstanding)}</td><td className="text-right py-2 px-3 font-medium text-foreground">{fmt$(comOutstanding)}</td></tr>
                        <tr><td className="py-2 px-3 text-foreground">Monthly Recurring</td><td className="text-right py-2 px-3 font-medium text-foreground">{fmt$(resMRR)}/mo</td><td className="text-right py-2 px-3 font-medium text-foreground">{fmt$(comMRR)}/mo</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            );
          })()}

          {/* ===================== COMMUNICATIONS ===================== */}
          <Suspense
            fallback={
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            }
          >
            {tab === "comms" && <CommsReportTab />}
            {tab === "gps" && <RouteGpsTab />}
            {tab === "routehealth" && <RouteHealthTab />}
            {tab === "growthchurn" && <GrowthChurnTab />}
            {tab === "mrrforecast" && <MonthlyForecastTab />}
          </Suspense>

        </div>
      )}

      <ExportReportDialog open={exportDialogOpen} onOpenChange={setExportDialogOpen} onExport={handleExportReport} />
    </div>
  );
}

// Export Report Dialog
function ExportReportDialog({ open, onOpenChange, onExport }: { open: boolean; onOpenChange: (open: boolean) => void; onExport: (reportType: string, dateRange: string) => void }) {
  const [reportType, setReportType] = useState("visits");
  const [dateRange, setDateRange] = useState("30");

  const reportTypes = [
    { value: "visits", label: "Visits Report" },
    { value: "jobs", label: "Jobs Report" },
    { value: "technicians", label: "Technician Performance" },
    { value: "customers", label: "Customer List" },
    { value: "locations", label: "Locations Report" },
    { value: "chemicals", label: "Chemical Readings" },
    { value: "requests", label: "Work Orders Report" },
    { value: "quotes", label: "Quotes Report" },
    { value: "invoices", label: "Invoices Report" },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileText className="h-5 w-5 text-primary" />Export Report</DialogTitle>
          <DialogDescription>Choose a report type and date range to export as CSV.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <Label className="text-sm font-semibold">Report Type</Label>
            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              {reportTypes.map(rt => (
                <button
                  key={rt.value}
                  onClick={() => setReportType(rt.value)}
                  className={cn("w-full text-left rounded-lg border px-3 py-2.5 text-sm font-medium transition-colors", reportType === rt.value ? "border-primary bg-primary/5 text-foreground" : "border-border text-muted-foreground hover:border-primary/30")}
                >
                  {rt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-semibold">Date Range</Label>
            <Select value={dateRange} onValueChange={setDateRange}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="7">Last 7 days</SelectItem>
                <SelectItem value="30">Last 30 days</SelectItem>
                <SelectItem value="90">Last 90 days</SelectItem>
                <SelectItem value="365">Last 12 months</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => { onExport(reportType, dateRange); onOpenChange(false); }} className="pool-gradient text-primary-foreground">
            <Download className="mr-2 h-4 w-4" />Export CSV
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
