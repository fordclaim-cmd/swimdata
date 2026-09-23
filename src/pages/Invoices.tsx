import { useState, useMemo } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { supabase } from "@/integrations/supabase/client";
import { sbData } from "@/lib/sb";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { PERMISSION_KEYS } from "@/lib/permission-keys";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format, subDays, startOfMonth, startOfYear, subMonths, subYears } from "date-fns";
import { Plus, Loader2, Send, Ban, FileText, Search, ChevronUp, ChevronDown, MoreHorizontal, Check, CheckCircle, Calendar, RefreshCw, Trash2, Power, PowerOff, AlertTriangle, CreditCard } from "lucide-react";
import CustomerCombobox from "@/components/CustomerCombobox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import MobileHeader from "@/components/MobileHeader";
import PageHeader from "@/components/patterns/PageHeader";
import GradientPanelHeader from "@/components/patterns/GradientPanelHeader";
import { Navigate, useNavigate } from "react-router-dom";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { STATUS_BADGE, STATUS_DOT } from "@/lib/status-colors";
import { parseDateOnly } from "@/lib/date-only";
// The statuses the office may take a payment on, shared with Collect Payment and manage-invoices (IP-10).
import { isOfficePayableInvoiceStatus } from "../../supabase/functions/_shared/invoice-payable";
// Which invoices may be voided, shared with the invoice page and manage-invoices (IP-22).
import { officeOffersVoid } from "../../supabase/functions/_shared/invoice-void";
import { extractEdgeFunctionError } from "@/lib/edge-errors";
import { parseRecurringInvoiceInput } from "@/lib/recurring-invoice-input";
import { finalizeActionLabel, finalizeOutcomeToast } from "@/lib/invoice-finalize-outcome";
import {
  BILLED_INVOICE_STATUSES,
  invoiceListStats,
  invoiceListStatus,
  matchesInvoiceStatusFilter,
  type InvoiceStatusFilter,
} from "@/lib/invoice-list-status";

// Jobber invoice status language: Draft, Awaiting Payment (sent/open/partial),
// Paid, Past due. Colors follow Atlantis status semantics. "partial" is the
// status stripe-webhook writes for partially paid invoices.
//
// bad_debt, refunded and partially_refunded had no entry, so the badge fell
// back to "Draft" for all three (IP-20). The labels are the invoice page's.
const STATUS_CONFIG: Record<string, { label: string; dotColor: string; bgColor: string }> = {
  draft: { label: "Draft", dotColor: STATUS_DOT.neutral, bgColor: STATUS_BADGE.neutral },
  sent: { label: "Awaiting Payment", dotColor: STATUS_DOT.warning, bgColor: STATUS_BADGE.warning },
  open: { label: "Awaiting Payment", dotColor: STATUS_DOT.warning, bgColor: STATUS_BADGE.warning },
  partial: { label: "Partially Paid", dotColor: STATUS_DOT.warning, bgColor: STATUS_BADGE.warning },
  paid: { label: "Paid", dotColor: STATUS_DOT.success, bgColor: STATUS_BADGE.success },
  void: { label: "Void", dotColor: STATUS_DOT.destructive, bgColor: STATUS_BADGE.destructive },
  bad_debt: { label: "Bad Debt", dotColor: STATUS_DOT.destructive, bgColor: STATUS_BADGE.destructive },
  refunded: { label: "Refunded", dotColor: STATUS_DOT.neutral, bgColor: STATUS_BADGE.neutral },
  partially_refunded: { label: "Partially Refunded", dotColor: STATUS_DOT.warning, bgColor: STATUS_BADGE.warning },
  uncollectible: { label: "Uncollectible", dotColor: STATUS_DOT.destructive, bgColor: STATUS_BADGE.destructive },
  past_due: { label: "Past due", dotColor: STATUS_DOT.destructive, bgColor: STATUS_BADGE.destructive },
};

type SortField = "customer" | "created_at" | "due_date" | "status" | "amount_due" | "balance";
type SortDir = "asc" | "desc";

export default function Invoices() {
  const { isAdmin, isManager } = useAuth();
  const { hasPermission } = usePermissions();
  const canCreateInvoice = hasPermission(PERMISSION_KEYS.INVOICES_CREATE);
  const canAccess = isAdmin || isManager;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<"invoices" | "recurring" | "uninvoiced">("invoices");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<InvoiceStatusFilter>("all");
  const [statusSearchQuery, setStatusSearchQuery] = useState("");
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const [dateRange, setDateRange] = useState<"all" | "last_week" | "last_30" | "last_month" | "this_year" | "last_year" | "custom">("all");
  const [dateOpen, setDateOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [sortField, setSortField] = useState<SortField>("created_at");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  // Recurring invoice form state
  const [showRecurringForm, setShowRecurringForm] = useState(false);
  const [recurringCustomerId, setRecurringCustomerId] = useState("");
  const [recurringLocationId, setRecurringLocationId] = useState("");
  const [recurringDescription, setRecurringDescription] = useState("Monthly Pool Service");
  const [recurringAmount, setRecurringAmount] = useState("");
  const [recurringDay, setRecurringDay] = useState("1");
  const [savingRecurring, setSavingRecurring] = useState(false);
  const [confirmDeleteRecurringId, setConfirmDeleteRecurringId] = useState<string | null>(null);
  const [deletingRecurring, setDeletingRecurring] = useState(false);
  // Per-invoice pending guard so a double-tap on Send/Void can't fire twice.
  const [actionPendingId, setActionPendingId] = useState<string | null>(null);
  // Void confirmation — voiding is destructive and can't be undone from here.
  const [confirmVoidId, setConfirmVoidId] = useState<string | null>(null);
  const [confirmBulkVoid, setConfirmBulkVoid] = useState(false);
  // Mass actions (multi-select / select all) are admin-only.
  const canBulk = isAdmin;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkVoiding, setBulkVoiding] = useState(false);

  // Date-only comparison — invoices flip past_due after their due day ends in local time.
  const todayIso = useMemo(() => format(new Date(), "yyyy-MM-dd"), []);

  // ONE definition of the selected window. It is the server-side filter, the
  // query key, and the label on the summary cards, so the fetch and the control
  // cannot disagree.
  //
  // This used to be a hidden 6-month `.gte("created_at", ...)` justified as
  // "performance". That is the same defect the paging loop below was written to
  // fix — a cap that silently drops the OLDEST invoices, exactly the delinquent
  // ones — with months as the unit instead of rows: 89 of 1090 invoices in this
  // tenant fell outside it and 15 of those were unpaid, $1,808.31 of
  // receivables that never rendered. Worse, the control offered This year /
  // Last year / custom and filtered CLIENT-SIDE over rows the fetch had never
  // retrieved, so "Last year" answered confidently from data it did not have.
  // The window is now whatever the operator picked, and "All" means all.
  const [dateFrom, dateTo] = useMemo<[Date | null, Date | null]>(() => {
    const now = new Date();
    switch (dateRange) {
      case "last_week": return [subDays(now, 7), now];
      case "last_30": return [subDays(now, 30), now];
      case "last_month": return [startOfMonth(subMonths(now, 1)), startOfMonth(now)];
      case "this_year": return [startOfYear(now), now];
      case "last_year": return [startOfYear(subYears(now, 1)), startOfYear(now)];
      case "custom":
        return [customFrom ? new Date(customFrom) : null, customTo ? new Date(customTo + "T23:59:59") : null];
      default: return [null, null];
    }
  }, [dateRange, customFrom, customTo]);

  const dateRangeLabel = ({
    all: "All time",
    last_week: "Last week",
    last_30: "Last 30 days",
    last_month: "Last month",
    this_year: "This year",
    last_year: "Last year",
    custom: "Custom range",
  } as const)[dateRange];

  const { data: invoices = [], isLoading } = useQuery({
    // Prefixed with "invoices" so the existing invalidateQueries(["invoices"])
    // calls still match every window.
    queryKey: ["invoices", dateRange, dateFrom?.toISOString() ?? null, dateTo?.toISOString() ?? null],
    queryFn: async () => {
      // PostgREST caps a response at 1000 rows. Ordered newest-first, that
      // silently dropped the OLDEST invoices — exactly the delinquent ones —
      // and under-reported receivables. Page through the whole window.
      const PAGE = 1000;
      const all: any[] = [];
      for (let from = 0; from < 50000; from += PAGE) {
        let q = supabase
          .from("invoices")
          .select("id, status, description, invoice_number, amount_due, amount_paid, due_date, created_at, customer_id, stripe_invoice_id, customers(name, email)");
        if (dateFrom) q = q.gte("created_at", dateFrom.toISOString());
        if (dateTo) q = q.lte("created_at", dateTo.toISOString());
        const { data, error } = await q
          .order("created_at", { ascending: false })
          .order("id")
          .range(from, from + PAGE - 1);
        if (error) throw error;
        const page = data || [];
        all.push(...page);
        if (page.length < PAGE) break;
      }
      return all;
    },
    enabled: canAccess,
    staleTime: 60 * 1000,
  });

  const { data: recurringConfigs = [], isLoading: recurringLoading } = useQuery({
    queryKey: ["recurring-invoice-configs"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("recurring_invoice_configs")
        .select("id, description, amount, day_of_month, active, last_generated_at, customers(name, email), locations(name, address)")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: canAccess,
    staleTime: 60 * 1000,
  });

  const { data: customers = [] } = useQuery({
    queryKey: ["customers-for-recurring"],
    queryFn: async () => {
      // CustomerCombobox filters this array in the browser, so a customer that
      // is not in it cannot be picked no matter what the operator types. The
      // unpaged read returned 1000 of 1293 active customers and cut the
      // alphabet off inside a name — 293 customers could not be billed from
      // this tab. `name` repeats (220 active names are shared), so the id is
      // what actually makes the page boundaries stable.
      return await paginateAll<any>((from, to) =>
        supabase.from("customers").select("id, name, email").eq("status", "active").order("name").order("id").range(from, to),
      );
    },
    enabled: canAccess && activeTab === "recurring",
  });

  const { data: locations = [] } = useQuery({
    queryKey: ["locations-for-recurring", recurringCustomerId],
    queryFn: async () => {
      const data = await sbData<any[]>(supabase.from("locations").select("id, name, address, service_cost").eq("customer_id", recurringCustomerId).eq("active", true));
      return data || [];
    },
    enabled: !!recurringCustomerId,
  });

  // Uninvoiced monthly pools query. Boundary is derived in UTC to match
  // `invoices.created_at` (a UTC ISO string) so end-of-month invoices aren't
  // miscounted across the local/UTC seam.
  const thisMonthStart = useMemo(() => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
  }, []);

  const { data: monthlyLocations = [], isLoading: monthlyLoading } = useQuery({
    queryKey: ["uninvoiced-monthly-locations"],
    queryFn: async () => {
      // This list is a worklist — every pool on it is money not yet billed —
      // so a short list is a pool nobody invoices. 1078 monthly pools against
      // PostgREST's 1000-row cap meant 78 were never offered. Page it, and
      // tie-break the name order on the id so the two pages cannot overlap.
      return await paginateAll<any>((from, to) =>
        supabase
          .from("locations")
          .select("id, name, address, customer_id, service_cost, customers(name, email)")
          .eq("active", true)
          .eq("monthly_service_client", true)
          .order("name")
          .order("id")
          .range(from, to),
      );
    },
    enabled: canAccess && activeTab === "uninvoiced",
  });

  const { data: activeSubscriptions = [], isLoading: subsLoading } = useQuery({
    queryKey: ["uninvoiced-subscriptions"],
    queryFn: async () => {
      const data = await sbData<any[]>(supabase.from("customer_subscriptions").select("customer_id, property_id").eq("status", "active"));
      return data || [];
    },
    enabled: canAccess && activeTab === "uninvoiced",
    staleTime: 5 * 60 * 1000,
  });

  const { data: autopayMethods = [], isLoading: autopayLoading } = useQuery({
    queryKey: ["uninvoiced-autopay"],
    queryFn: async () => {
      const data = await sbData<any[]>(supabase.from("customer_payment_methods").select("customer_id").eq("autopay_enabled", true));
      return data || [];
    },
    enabled: canAccess && activeTab === "uninvoiced",
    staleTime: 5 * 60 * 1000,
  });

  // This tab asks "who has NOT been billed this month", so it needs this
  // month's invoices specifically. It used to read them out of the main list,
  // which was safe only while that list was pinned to a fixed 6-month window
  // that always contained the current month. Now that the list honours the
  // operator's date range, picking "Last year" would have emptied this set and
  // reported every monthly pool as uninvoiced. It reads its own month.
  const { data: thisMonthInvoices = [] } = useQuery({
    queryKey: ["invoices-this-month", thisMonthStart],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase
          .from("invoices")
          .select("customer_id, status, created_at")
          .gte("created_at", thisMonthStart)
          // The client-side predicate this replaces read ["paid","sent","open"],
          // but `open` is not a member of the invoice_status enum (draft, sent,
          // partial, paid, void, bad_debt, refunded, partially_refunded), so it
          // never matched anything. Sent server-side it is not merely dead — it
          // is a 22P02 that fails the whole read. Paid or sent alone left out a
          // part-paid invoice (partial), so that customer was offered a second
          // bill this month (IP-35). Every issued status counts; only draft and
          // void do not.
          .in("status", [...BILLED_INVOICE_STATUSES])
          .order("id")
          .range(from, to),
      ),
    enabled: canAccess && activeTab === "uninvoiced",
    staleTime: 60 * 1000,
  });

  const uninvoicedList = useMemo(() => {
    if (activeTab !== "uninvoiced") return [];
    const subCustomerIds = new Set(activeSubscriptions.map((s: any) => s.customer_id));
    const subLocationIds = new Set(activeSubscriptions.map((s: any) => s.property_id).filter(Boolean));
    const autopayCustomerIds = new Set(autopayMethods.map((m: any) => m.customer_id));
    const thisMonthInvoiceCustomerIds = new Set(thisMonthInvoices.map((i: any) => i.customer_id));
    return monthlyLocations.filter((loc: any) => {
      if (subLocationIds.has(loc.id) || subCustomerIds.has(loc.customer_id)) return false;
      if (autopayCustomerIds.has(loc.customer_id)) return false;
      return !thisMonthInvoiceCustomerIds.has(loc.customer_id);
    });
  }, [activeTab, monthlyLocations, activeSubscriptions, autopayMethods, thisMonthInvoices]);

  const uninvoicedValue = useMemo(() => uninvoicedList.reduce((s: number, l: any) => s + (Number(l.service_cost) || 0), 0), [uninvoicedList]);
  const uninvoicedLoading = monthlyLoading || subsLoading || autopayLoading;

  // --- Summary stats (void invoices excluded from all metrics) ---
  // Awaiting payment is sent, partial and partially refunded; the money lines
  // are what is still owed; each status option counts the rows it lists. See
  // src/lib/invoice-list-status.ts for what this got wrong before (IP-20).
  const stats = useMemo(() => invoiceListStats(invoices, todayIso), [invoices, todayIso]);

  // --- Filtering & sorting ---
  const filteredInvoices = useMemo(() => {
    // Void invoices are listed only when the user filters by void.
    let result = invoices
      .filter((inv: any) => matchesInvoiceStatusFilter(inv, statusFilter, todayIso))
      .map((inv: any) => ({ ...inv, _effectiveStatus: invoiceListStatus(inv, todayIso) }));
    // No date filter here on purpose: the fetch above already applied the
    // selected window server-side. Re-filtering client-side is what let the
    // control offer ranges the fetch never went and got.
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter((inv) =>
        inv.customers?.name?.toLowerCase().includes(q) ||
        inv.description?.toLowerCase().includes(q) ||
        inv.id?.toLowerCase().includes(q)
      );
    }
    result.sort((a, b) => {
      let aVal: any, bVal: any;
      switch (sortField) {
        case "customer": aVal = a.customers?.name || ""; bVal = b.customers?.name || ""; break;
        case "due_date": aVal = a.due_date || ""; bVal = b.due_date || ""; break;
        case "status": aVal = a._effectiveStatus; bVal = b._effectiveStatus; break;
        case "amount_due": aVal = a.amount_due; bVal = b.amount_due; break;
        case "balance": aVal = a.amount_due - a.amount_paid; bVal = b.amount_due - b.amount_paid; break;
        default: aVal = a.created_at; bVal = b.created_at;
      }
      if (aVal < bVal) return sortDir === "asc" ? -1 : 1;
      if (aVal > bVal) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
    return result;
  }, [invoices, statusFilter, searchQuery, sortField, sortDir, todayIso]);

  const { visibleItems: visibleInvoices, hasMore: invoicesHasMore, sentinelRef: invoicesSentinel } = useInfiniteScroll(filteredInvoices);

  if (!canAccess) return <Navigate to="/home" replace />;

  const toggleSort = (field: SortField) => {
    if (sortField === field) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortField(field); setSortDir("asc"); }
  };

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ChevronUp className="h-3 w-3 opacity-30" />;
    return sortDir === "asc" ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />;
  };

  const handleAction = async (invoiceId: string, action: "finalize" | "sync" | "void", stripeInvoiceId?: string | null) => {
    if (actionPendingId) return;
    setActionPendingId(invoiceId);
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action, invoice_id: invoiceId },
      });
      // A refused void answers 409 with its reason (IP-22); show that, not "non-2xx".
      if (error || data?.error) throw new Error(await extractEdgeFunctionError(error, data));
      // IP-24. finalize only records that the invoice went out on a draft with
      // no Stripe invoice; on one with a Stripe invoice, Stripe emails the
      // customer. The toast says which, so the office neither thinks a customer
      // was billed when nobody was contacted nor contacts them a second time.
      if (action === "finalize") {
        toast(finalizeOutcomeToast(data, stripeInvoiceId));
      } else {
        toast({ title: action === "sync" ? "Status synced" : "Invoice voided" });
      }
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setActionPendingId(null);
    }
  };

  const toggleSelectInvoice = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const allVisibleSelected =
    visibleInvoices.length > 0 && visibleInvoices.every((i: any) => selectedIds.has(i.id));

  const toggleSelectAllInvoices = () => {
    setSelectedIds(allVisibleSelected ? new Set() : new Set(visibleInvoices.map((i: any) => i.id)));
  };

  const handleBulkVoid = async () => {
    if (bulkVoiding || selectedIds.size === 0) return;
    setBulkVoiding(true);
    const ids = Array.from(selectedIds);
    // Every selected row is sent, and manage-invoices refuses the ones that
    // must not be voided: paid, written off, refunded (IP-22). Each refusal
    // keeps its reason so the office learns why a row was skipped instead of
    // a bare count of failures.
    const failed: { id: string; message: string }[] = [];
    for (const id of ids) {
      try {
        const { data, error } = await supabase.functions.invoke("manage-invoices", {
          body: { action: "void", invoice_id: id },
        });
        if (error || data?.error) throw new Error(await extractEdgeFunctionError(error, data));
      } catch (err: any) {
        failed.push({ id, message: err?.message || "Something went wrong" });
      }
    }
    setBulkVoiding(false);
    queryClient.invalidateQueries({ queryKey: ["invoices"] });
    if (failed.length === 0) {
      toast({ title: `${ids.length} invoice(s) voided` });
      setSelectedIds(new Set());
    } else {
      // The skipped rows stay selected, so they are the ones still in view.
      setSelectedIds(new Set(failed.map((f) => f.id)));
      const label = (id: string) => {
        const inv = invoices.find((i: any) => i.id === id);
        return `#${inv?.invoice_number || id.slice(0, 6).toUpperCase()}`;
      };
      const listed = failed.slice(0, 3).map((f) => `${label(f.id)}: ${f.message}`).join(" ");
      const more = failed.length > 3 ? ` and ${failed.length - 3} more` : "";
      toast({
        title: "Some invoices could not be voided",
        description: `${ids.length - failed.length} voided. Not voided: ${listed}${more}`,
        variant: "destructive",
      });
    }
  };

  const handleSaveRecurring = async () => {
    if (!recurringCustomerId || !recurringAmount) {
      toast({ title: "Missing fields", description: "Customer and amount are required", variant: "destructive" });
      return;
    }
    // The generator never bills a day it cannot match or an amount of $0 or less (IP-34).
    const parsed = parseRecurringInvoiceInput(recurringAmount, recurringDay);
    if (parsed.ok === false) {
      toast({ title: "Check the recurring invoice", description: parsed.message, variant: "destructive" });
      return;
    }
    setSavingRecurring(true);
    try {
      const { error } = await supabase.from("recurring_invoice_configs").insert({
        customer_id: recurringCustomerId,
        property_id: recurringLocationId || null,
        description: recurringDescription || "Monthly Pool Service",
        amount: parsed.amountCents,
        day_of_month: parsed.dayOfMonth,
      });
      if (error) throw error;
      toast({ title: "Recurring invoice created" });
      queryClient.invalidateQueries({ queryKey: ["recurring-invoice-configs"] });
      setShowRecurringForm(false);
      setRecurringCustomerId("");
      setRecurringLocationId("");
      setRecurringDescription("Monthly Pool Service");
      setRecurringAmount("");
      setRecurringDay("1");
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSavingRecurring(false);
    }
  };

  const handleToggleRecurring = async (id: string, active: boolean) => {
    const { error } = await supabase.from("recurring_invoice_configs").update({ active: !active }).eq("id", id);
    if (error) {
      toast({ title: "Failed to update recurring invoice", description: error.message, variant: "destructive" });
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["recurring-invoice-configs"] });
    toast({ title: active ? "Recurring invoice paused" : "Recurring invoice activated" });
  };

  const handleDeleteRecurring = async (id: string) => {
    setDeletingRecurring(true);
    const { error } = await supabase.from("recurring_invoice_configs").delete().eq("id", id);
    setDeletingRecurring(false);
    if (error) {
      toast({ title: "Failed to delete recurring invoice", description: error.message, variant: "destructive" });
      return;
    }
    setConfirmDeleteRecurringId(null);
    queryClient.invalidateQueries({ queryKey: ["recurring-invoice-configs"] });
    toast({ title: "Recurring invoice deleted" });
  };

  const formatCents = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  const formatDollars = (cents: number) => {
    const val = cents / 100;
    if (val >= 1000) return `$${(val / 1000).toFixed(1)}k`;
    return `$${val.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  };

  const StatusBadge = ({ status }: { status: string }) => {
    const config = STATUS_CONFIG[status] || STATUS_CONFIG.draft;
    return (
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${config.bgColor}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${config.dotColor}`} />
        {config.label}
      </span>
    );
  };

  const ordinalSuffix = (d: number) => {
    if (d >= 11 && d <= 13) return d + "th";
    switch (d % 10) {
      case 1: return d + "st";
      case 2: return d + "nd";
      case 3: return d + "rd";
      default: return d + "th";
    }
  };

  return (
    <div className="min-h-screen bg-background pb-[calc(5.75rem+env(safe-area-inset-bottom))]">
      <MobileHeader title="Invoices" />

      <div className="p-4 md:p-6 space-y-6 w-full">
        {/* Header */}
        <PageHeader
          title="Invoices"
          subtitle="Bill, track, and collect"
          className="hidden md:flex mb-0"
          actions={<>
            {activeTab === "invoices" && canCreateInvoice ? (
              <Button onClick={() => navigate("/invoices/new")} className="gap-2">
                <Plus className="h-4 w-4" /> New Invoice
              </Button>
            ) : activeTab === "recurring" ? (
              <Button onClick={() => setShowRecurringForm(true)} className="gap-2">
                <Plus className="h-4 w-4" /> New Recurring
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="gap-1">
                  <MoreHorizontal className="h-4 w-4" /> More Actions
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => {
                  const esc = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
                  const rows = ["Client,Invoice #,Due Date,Subject,Status,Total,Balance"];
                  filteredInvoices.forEach((inv: any) => {
                    const balance = inv.amount_due - inv.amount_paid;
                    rows.push([
                      esc(inv.customers?.name || ""),
                      esc(`#${inv.invoice_number || inv.id.slice(0,6)}`),
                      esc(inv.due_date || ""),
                      esc(inv.description || ""),
                      esc(inv._effectiveStatus),
                      esc((inv.amount_due/100).toFixed(2)),
                      esc((balance/100).toFixed(2)),
                    ].join(","));
                  });
                  const blob = new Blob([rows.join("\n")], { type: "text/csv" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = "invoices.csv";
                  a.click();
                  // Release the blob so it doesn't leak for the tab lifetime.
                  setTimeout(() => URL.revokeObjectURL(url), 0);
                }}>
                  <FileText className="h-3.5 w-3.5 mr-2" /> Export CSV
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>}
        />

        {/* Tab Bar */}
        <div className="flex gap-1 border-b border-border">
          <button onClick={() => setActiveTab("invoices")} className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${activeTab === "invoices" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>Invoices</button>
          <button onClick={() => setActiveTab("recurring")} className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${activeTab === "recurring" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            Recurring
            {recurringConfigs.filter((c: any) => c.active).length > 0 && (
              <span className="ml-1.5 text-xs bg-primary/10 text-primary rounded-full px-1.5 py-0.5">{recurringConfigs.filter((c: any) => c.active).length}</span>
            )}
          </button>
          <button onClick={() => setActiveTab("uninvoiced")} className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${activeTab === "uninvoiced" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            Uninvoiced
            {uninvoicedList.length > 0 && (
              <span className="ml-1.5 text-xs bg-destructive/10 text-destructive rounded-full px-1.5 py-0.5">{uninvoicedList.length}</span>
            )}
          </button>
        </div>

        {activeTab === "uninvoiced" ? (
          <div className="space-y-4">
            {/* Summary */}
            <Card className="border-border">
              <CardContent className="p-4 md:p-6">
                <div className="flex items-center gap-3 mb-1">
                  <AlertTriangle className="h-5 w-5 text-destructive" />
                  <div>
                    <p className="text-lg font-bold text-foreground">{uninvoicedList.length} Uninvoiced Monthly Pool{uninvoicedList.length !== 1 ? "s" : ""}</p>
                    <p className="text-sm text-muted-foreground">Active monthly clients with no subscription, no autopay, and no invoice sent or paid this month</p>
                  </div>
                  <div className="ml-auto text-right">
                    <p className="text-xl font-extrabold text-destructive">${(uninvoicedValue / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}</p>
                    <p className="text-xs text-muted-foreground">uncollected</p>
                  </div>
                </div>
              </CardContent>
            </Card>

            {uninvoicedLoading ? (
              <div className="flex justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : uninvoicedList.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <Check className="h-10 w-10 mx-auto mb-3 text-primary" />
                <p className="font-semibold text-foreground">All caught up!</p>
                <p className="text-sm">Every active monthly pool has been invoiced this month.</p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl glass-panel">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/30">
                      <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase tracking-wider">Customer</th>
                      <th className="text-left px-4 py-3 font-semibold text-muted-foreground text-xs uppercase tracking-wider">Location</th>
                      <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase tracking-wider">Service Cost</th>
                      <th className="text-right px-4 py-3 font-semibold text-muted-foreground text-xs uppercase tracking-wider">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {uninvoicedList.map((loc: any) => (
                      <tr key={loc.id} className="border-b border-border last:border-0 hover:bg-muted/30 transition-colors">
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground">{loc.customers?.name || "Unknown"}</p>
                          <p className="text-xs text-muted-foreground">{loc.customers?.email || ""}</p>
                        </td>
                        <td className="px-4 py-3">
                          <button onClick={() => navigate(`/customer/${loc.customer_id}`)} className="text-primary hover:underline text-left">
                            {loc.name}
                          </button>
                          <p className="text-xs text-muted-foreground">{loc.address}</p>
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-foreground">
                          ${(Number(loc.service_cost || 0) / 100).toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button size="sm" variant="outline" className="gap-1 text-xs" onClick={() => navigate(`/invoices/new?customer=${loc.customer_id}&location=${loc.id}&amount=${loc.service_cost || 0}`)}>
                            <Send className="h-3 w-3" /> Create Invoice
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : activeTab === "recurring" ? (
          <div className="space-y-4">
            {/* New Recurring Form */}
            {showRecurringForm && (
              <Card className="border-border">
                <CardContent className="p-4 md:p-6 space-y-4">
                  <h3 className="font-semibold text-foreground">New Recurring Invoice</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <Label className="text-xs text-muted-foreground">Customer *</Label>
                      <CustomerCombobox customers={customers} value={recurringCustomerId} onValueChange={(v) => { setRecurringCustomerId(v); setRecurringLocationId(""); }} />
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">Location</Label>
                      <select className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={recurringLocationId} onChange={(e) => {
                        setRecurringLocationId(e.target.value);
                        const loc = locations.find((l: any) => l.id === e.target.value);
                        // service_cost is stored in cents — the recurring amount input is dollars.
                        if (loc?.service_cost && !recurringAmount) {
                          setRecurringAmount((Number(loc.service_cost) / 100).toFixed(2));
                        }
                      }}>
                        <option value="">None</option>
                        {locations.map((l: any) => <option key={l.id} value={l.id}>{l.name} — {l.address}</option>)}
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">Description</Label>
                      <Input value={recurringDescription} onChange={(e) => setRecurringDescription(e.target.value)} />
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">Amount ($) *</Label>
                      <Input type="number" step="0.01" min="0.01" placeholder="0.00" value={recurringAmount} onChange={(e) => setRecurringAmount(e.target.value)} />
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">Day of Month (1-28)</Label>
                      <Input type="number" min="1" max="28" value={recurringDay} onChange={(e) => setRecurringDay(e.target.value)} />
                    </div>
                  </div>
                  <div className="flex gap-2 justify-end">
                    <Button variant="outline" className="bg-card" onClick={() => setShowRecurringForm(false)}>Cancel</Button>
                    <Button onClick={handleSaveRecurring} disabled={savingRecurring}>
                      {savingRecurring ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* The header's New Recurring is desktop-only, and the empty state's
                Create Recurring goes away once a setup exists, so a phone needs
                its own way to add another (IP-29). */}
            {!recurringLoading && recurringConfigs.length > 0 && !showRecurringForm && (
              <div className="md:hidden flex justify-end">
                <Button size="sm" variant="outline" onClick={() => setShowRecurringForm(true)} className="gap-1.5"><Plus className="h-4 w-4" /> New Recurring</Button>
              </div>
            )}

            {/* Recurring List */}
            {recurringLoading ? (
              <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : recurringConfigs.length === 0 ? (
              <div className="text-center py-12">
                <RefreshCw className="h-10 w-10 text-muted-foreground/30 mx-auto mb-3" />
                <p className="text-sm text-muted-foreground">No recurring invoices configured</p>
                <Button size="sm" variant="outline" onClick={() => setShowRecurringForm(true)} className="mt-3 gap-1.5"><Plus className="h-4 w-4" /> Create Recurring</Button>
              </div>
            ) : (
              // On a phone only Client, Amount and the actions fit; the client cell
              // carries the description, day and status instead (IP-29).
              <div className="rounded-xl glass-panel overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">Client</th>
                      <th className="hidden md:table-cell px-4 py-3 text-left text-xs font-medium text-muted-foreground">Description</th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground">Amount</th>
                      <th className="hidden md:table-cell px-4 py-3 text-center text-xs font-medium text-muted-foreground">Day</th>
                      <th className="hidden md:table-cell px-4 py-3 text-center text-xs font-medium text-muted-foreground">Status</th>
                      <th className="hidden md:table-cell px-4 py-3 text-left text-xs font-medium text-muted-foreground">Last Generated</th>
                      <th className="px-4 py-3 w-10"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {recurringConfigs.map((cfg: any) => (
                      <tr key={cfg.id} className="border-b border-border last:border-b-0 hover:bg-muted/30">
                        <td className="px-4 py-3 font-semibold text-foreground">
                          {cfg.customers?.name || "Unknown"}
                          <p className="md:hidden text-xs font-normal text-muted-foreground mt-0.5">{cfg.description} · {ordinalSuffix(cfg.day_of_month)} · {cfg.active ? "Active" : "Paused"}</p>
                        </td>
                        <td className="hidden md:table-cell px-4 py-3 text-muted-foreground">{cfg.description}</td>
                        <td className="px-4 py-3 text-right font-medium text-foreground">{formatCents(cfg.amount)}</td>
                        <td className="hidden md:table-cell px-4 py-3 text-center text-muted-foreground">{ordinalSuffix(cfg.day_of_month)}</td>
                        <td className="hidden md:table-cell px-4 py-3 text-center">
                          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${cfg.active ? "bg-success-surface text-success-on-surface" : "bg-muted text-muted-foreground"}`}>
                            <span className={`h-1.5 w-1.5 rounded-full ${cfg.active ? "bg-success" : "bg-muted-foreground"}`} />
                            {cfg.active ? "Active" : "Paused"}
                          </span>
                        </td>
                        <td className="hidden md:table-cell px-4 py-3 text-muted-foreground text-xs">{cfg.last_generated_at ? format(new Date(cfg.last_generated_at), "MMM d, yyyy") : "Never"}</td>
                        <td className="px-4 py-3">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label="Recurring invoice actions"><MoreHorizontal className="h-4 w-4" /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={() => handleToggleRecurring(cfg.id, cfg.active)}>
                                {cfg.active ? <><PowerOff className="h-3.5 w-3.5 mr-2" /> Pause</> : <><Power className="h-3.5 w-3.5 mr-2" /> Activate</>}
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => setConfirmDeleteRecurringId(cfg.id)} className="text-destructive"><Trash2 className="h-3.5 w-3.5 mr-2" /> Delete</DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
        <>
        {/* Summary Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
          <Card className="border-border">
            <CardContent className="p-4 md:p-5">
              <h3 className="font-semibold text-sm text-foreground mb-3">Overview</h3>
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-destructive" />
                    <span className="text-muted-foreground">Past due ({stats.pastDueCount})</span>
                  </div>
                  <span className="font-medium text-foreground">{formatDollars(stats.pastDueAmount)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-warning" />
                    <span className="text-muted-foreground">Sent ({stats.sentCount})</span>
                  </div>
                  <span className="font-medium text-foreground">{formatDollars(stats.sentAmount)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-muted-foreground" />
                    <span className="text-muted-foreground">Draft ({stats.draftCount})</span>
                  </div>
                  <span className="font-medium text-foreground">{formatDollars(stats.draftAmount)}</span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-border">
            <CardContent className="p-4 md:p-5">
              <h3 className="font-semibold text-sm text-muted-foreground mb-1">Issued</h3>
              <p className="text-xs text-muted-foreground mb-2">{dateRangeLabel}</p>
              <p className="text-3xl font-bold text-foreground">{stats.totalInvoices}</p>
              <p className="text-xs text-muted-foreground mt-1">{formatDollars(stats.totalAmount)}</p>
            </CardContent>
          </Card>

          <Card className="border-border">
            <CardContent className="p-4 md:p-5">
              <h3 className="font-semibold text-sm text-muted-foreground mb-1">Average invoice</h3>
              <p className="text-xs text-muted-foreground mb-2">{dateRangeLabel}</p>
              <p className="text-3xl font-bold text-foreground">{formatCents(Math.round(stats.avgInvoice))}</p>
            </CardContent>
          </Card>

          <Card className="border-border">
            <CardContent className="p-4 md:p-5">
              <h3 className="font-semibold text-sm text-muted-foreground mb-1">Paid invoices</h3>
              <p className="text-xs text-muted-foreground mb-2">{dateRangeLabel}</p>
              <p className="text-3xl font-bold text-foreground">{stats.paidCount}</p>
              <p className="text-xs text-muted-foreground mt-1">of {stats.totalInvoices} total</p>
            </CardContent>
          </Card>
        </div>

        {/* List panel: title + search + filters, Jobber-style on the page */}
        <GradientPanelHeader className="space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-display font-bold text-heading tracking-normal">All invoices</h2>
              <span className="text-sm text-muted-foreground">({filteredInvoices.length} results)</span>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              <input
                type="text"
                placeholder="Search invoices..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-full border border-transparent bg-muted/70 py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/20"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Popover open={statusPopoverOpen} onOpenChange={setStatusPopoverOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" className="gap-2 text-sm font-medium rounded-full bg-muted border-transparent text-foreground hover:bg-muted">
                  Status
                  <span className="text-muted-foreground/50">|</span>
                  <span>{statusFilter === "all" ? "All" : statusFilter === "past_due" ? "Past due" : statusFilter === "not_yet_due" ? "Not yet due" : statusFilter === "awaiting_all" ? "Awaiting: all" : STATUS_CONFIG[statusFilter]?.label || statusFilter}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-72 p-0" align="start">
                <div className="p-2 border-b border-border">
                  <Input
                    placeholder="Search statuses"
                    value={statusSearchQuery}
                    onChange={(e) => setStatusSearchQuery(e.target.value)}
                    className="h-8 text-sm"
                  />
                </div>
                <div className="py-1 max-h-64 overflow-y-auto">
                  {/* Each count is the number of rows that option lists. The
                      Sent option used to show the Overview's sent-and-partial
                      count while listing only sent invoices not yet past due. */}
                  {([
                    { value: "all", label: "All", dotColor: "", count: null },
                    { value: "past_due", label: "Awaiting payment: past due", dotColor: "bg-destructive", count: stats.optionCounts.past_due },
                    { value: "not_yet_due", label: "Awaiting payment: not yet due", dotColor: STATUS_DOT.warning, count: stats.optionCounts.not_yet_due },
                    { value: "awaiting_all", label: "Awaiting payment: all", dotColor: "bg-warning/70", count: stats.optionCounts.awaiting_all },
                    { value: "draft", label: "Draft", dotColor: "bg-muted-foreground", count: stats.optionCounts.draft },
                    { value: "sent", label: "Sent", dotColor: STATUS_DOT.warning, count: stats.optionCounts.sent },
                    { value: "paid", label: "Paid", dotColor: STATUS_DOT.success, count: stats.optionCounts.paid },
                    { value: "bad_debt", label: "Bad Debt", dotColor: STATUS_DOT.destructive, count: stats.optionCounts.bad_debt },
                    { value: "refunded", label: "Refunded", dotColor: STATUS_DOT.neutral, count: stats.optionCounts.refunded },
                    { value: "partially_refunded", label: "Partially Refunded", dotColor: STATUS_DOT.warning, count: stats.optionCounts.partially_refunded },
                    { value: "void", label: "Void", dotColor: "bg-destructive", count: stats.optionCounts.void },
                  ] satisfies Array<{ value: InvoiceStatusFilter; label: string; dotColor: string; count: number | null }>)
                    .filter(s => !statusSearchQuery || s.label.toLowerCase().includes(statusSearchQuery.toLowerCase()))
                    .map((s) => (
                    <button
                      key={s.value}
                      onClick={() => { setStatusFilter(s.value); setStatusPopoverOpen(false); setStatusSearchQuery(""); }}
                      className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm hover:bg-muted transition-colors text-left"
                    >
                      {statusFilter === s.value ? (
                        <Check className="h-4 w-4 text-foreground shrink-0" />
                      ) : (
                        <span className="h-4 w-4 shrink-0" />
                      )}
                      {s.dotColor && <span className={`h-2 w-2 rounded-full shrink-0 ${s.dotColor}`} />}
                      <span className="text-foreground flex-1">{s.label}</span>
                      {s.count !== null && <span className="text-muted-foreground text-xs">({s.count})</span>}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>

            <Popover open={dateOpen} onOpenChange={setDateOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" className="gap-2 text-sm font-medium rounded-full bg-muted border-transparent text-foreground hover:bg-muted">
                  <Calendar className="h-3.5 w-3.5" />
                  {({
                    all: "All",
                    last_week: "Last week",
                    last_30: "Last 30 days",
                    last_month: "Last month",
                    this_year: "This year",
                    last_year: "Last year",
                    custom: "Custom",
                  } as const)[dateRange]}
                  <ChevronDown className="h-3 w-3" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-64 p-0" align="start">
                <div className="py-1">
                  {([
                    { value: "all", label: "All" },
                    { value: "last_week", label: "Last week" },
                    { value: "last_30", label: "Last 30 days" },
                    { value: "last_month", label: "Last month" },
                    { value: "this_year", label: "This year" },
                    { value: "last_year", label: "Last year" },
                  ] as const).map((d) => (
                    <button
                      key={d.value}
                      onClick={() => { setDateRange(d.value); setDateOpen(false); }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors text-left"
                    >
                      {dateRange === d.value ? (
                        <Check className="h-4 w-4 text-primary shrink-0" />
                      ) : (
                        <span className="h-4 w-4 shrink-0" />
                      )}
                      <span>{d.label}</span>
                    </button>
                  ))}
                </div>
                <div className="border-t border-border p-3 space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">Custom range</p>
                  <div className="flex gap-2">
                    <Input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} className="h-8 text-xs flex-1" />
                    <Input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} className="h-8 text-xs flex-1" />
                  </div>
                  <Button
                    size="sm"
                    className="w-full"
                    onClick={() => { setDateRange("custom"); setDateOpen(false); }}
                    disabled={!customFrom && !customTo}
                  >
                    Apply
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </GradientPanelHeader>

        {/* Invoice Table */}
        {isLoading ? (
          <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : filteredInvoices.length === 0 ? (
          <div className="text-center py-12">
            <FileText className="h-10 w-10 text-muted-foreground/30 mx-auto mb-3" />
            <p className="text-sm text-muted-foreground">No invoices found</p>
            <Button size="sm" variant="outline" onClick={() => navigate("/invoices/new")} className="mt-3 gap-1.5">
              <Plus className="h-4 w-4" /> Create Invoice
            </Button>
          </div>
        ) : (
          <>
            {/* Bulk actions (admin only) */}
            {canBulk && (
              <div className="hidden md:flex items-center gap-3 mb-3">
                <Button size="sm" variant="outline" className="h-8 text-xs" onClick={toggleSelectAllInvoices}>
                  <Check className="mr-1 h-3.5 w-3.5" />
                  {allVisibleSelected ? "Deselect All" : "Select All"}
                </Button>
                {selectedIds.size > 0 && (
                  <div className="flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2">
                    <span className="text-sm font-medium text-destructive">{selectedIds.size} selected</span>
                    <Button size="sm" variant="destructive" onClick={() => setConfirmBulkVoid(true)} disabled={bulkVoiding}>
                      {bulkVoiding
                        ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        : <Ban className="mr-1 h-3.5 w-3.5" />}
                      Void
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setSelectedIds(new Set())}>
                      Deselect All
                    </Button>
                  </div>
                )}
              </div>
            )}
            {/* Desktop table */}
            <div className="hidden md:block rounded-xl glass-panel overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    {canBulk && (
                      <th className="px-4 py-3 w-10">
                        <Checkbox
                          checked={allVisibleSelected}
                          onCheckedChange={toggleSelectAllInvoices}
                          aria-label="Select all invoices"
                        />
                      </th>
                    )}
                    {([
                      { field: "customer" as SortField, label: "Client" },
                      { field: "created_at" as SortField, label: "Invoice #" },
                      { field: "due_date" as SortField, label: "Due date" },
                    ]).map(({ field, label }) => (
                      <th key={field} className="px-4 py-3 text-left text-xs font-medium text-muted-foreground cursor-pointer hover:text-foreground transition-colors" onClick={() => toggleSort(field)}>
                        <div className="flex items-center gap-1">{label} <SortIcon field={field} /></div>
                      </th>
                    ))}
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">Subject</th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground cursor-pointer hover:text-foreground transition-colors" onClick={() => toggleSort("status")}>
                      <div className="flex items-center gap-1">Status <SortIcon field="status" /></div>
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground cursor-pointer hover:text-foreground transition-colors" onClick={() => toggleSort("amount_due")}>
                      <div className="flex items-center justify-end gap-1">Total <SortIcon field="amount_due" /></div>
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground cursor-pointer hover:text-foreground transition-colors" onClick={() => toggleSort("balance")}>
                      <div className="flex items-center justify-end gap-1">Balance <SortIcon field="balance" /></div>
                    </th>
                    <th className="px-4 py-3 w-10"></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleInvoices.map((inv: any) => {
                    const balance = inv.amount_due - inv.amount_paid;
                    return (
                      <tr key={inv.id} className="border-b border-border last:border-b-0 hover:bg-muted/30 transition-colors cursor-pointer" onClick={() => navigate(`/invoices/${inv.id}`)}>
                        {canBulk && (
                          <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              checked={selectedIds.has(inv.id)}
                              onCheckedChange={() => toggleSelectInvoice(inv.id)}
                              aria-label={`Select invoice ${inv.invoice_number ?? ""}`}
                            />
                          </td>
                        )}
                        <td className="px-4 py-3 font-semibold text-foreground">{inv.customers?.name || "Unknown"}</td>
                        <td className="px-4 py-3 text-muted-foreground">#{inv.invoice_number || inv.id.slice(0, 6).toUpperCase()}</td>
                        <td className="px-4 py-3 text-muted-foreground">{inv.due_date ? format(parseDateOnly(inv.due_date), "MMM dd, yyyy") : "—"}</td>
                        <td className="px-4 py-3 text-foreground max-w-[200px] truncate">{inv.description || "—"}</td>
                        <td className="px-4 py-3"><StatusBadge status={inv._effectiveStatus} /></td>
                        <td className="px-4 py-3 text-right font-medium text-foreground">{formatCents(inv.amount_due)}</td>
                        <td className="px-4 py-3 text-right font-medium text-foreground">{formatCents(balance)}</td>
                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label="Invoice actions"><MoreHorizontal className="h-4 w-4" /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {isOfficePayableInvoiceStatus(inv.status) && inv.amount_due - inv.amount_paid > 0 && (
                                <DropdownMenuItem onClick={() => navigate(`/invoices/${inv.id}/collect-payment`)}>
                                  <CreditCard className="h-3.5 w-3.5 mr-2" />
                                  Collect Payment
                                </DropdownMenuItem>
                              )}
                              {inv.status === "draft" && (
                                <DropdownMenuItem
                                  disabled={actionPendingId === inv.id}
                                  onClick={() => handleAction(inv.id, "finalize", inv.stripe_invoice_id)}
                                >
                                  {actionPendingId === inv.id
                                    ? <Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />
                                    : <CheckCircle className="h-3.5 w-3.5 mr-2" />}
                                  {finalizeActionLabel(inv.stripe_invoice_id)}
                                </DropdownMenuItem>
                              )}
                              {/* The invoice page's rule: sent or part-paid, nothing settled (IP-22, IP-24). */}
                              {officeOffersVoid(inv) && (
                                <DropdownMenuItem
                                  disabled={actionPendingId === inv.id}
                                  onClick={() => setConfirmVoidId(inv.id)}
                                  className="text-destructive"
                                >
                                  {actionPendingId === inv.id
                                    ? <Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" />
                                    : <Ban className="h-3.5 w-3.5 mr-2" />}
                                  Void Invoice
                                </DropdownMenuItem>
                              )}
                              {inv.status !== "draft" &&
                                !officeOffersVoid(inv) &&
                                !(isOfficePayableInvoiceStatus(inv.status) && inv.amount_due - inv.amount_paid > 0) && (
                                  <DropdownMenuItem disabled>No actions</DropdownMenuItem>
                                )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <ScrollSentinel sentinelRef={invoicesSentinel} hasMore={invoicesHasMore} visibleCount={visibleInvoices.length} totalCount={filteredInvoices.length} />
            </div>

            {/* Mobile cards */}
            <div className="md:hidden space-y-2">
              {visibleInvoices.map((inv: any) => {
                const balance = inv.amount_due - inv.amount_paid;
                return (
                  <div key={inv.id} onClick={() => navigate(`/invoices/${inv.id}`)} className="bg-card rounded-2xl border border-border p-4 flex flex-col gap-2 active:scale-[0.99] transition-transform cursor-pointer">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-foreground text-sm truncate">{inv.customers?.name || "Unknown"}</p>
                        <p className="text-xs text-muted-foreground">#{inv.invoice_number || inv.id.slice(0, 6).toUpperCase()}{inv.description ? ` · ${inv.description}` : ""}</p>
                      </div>
                      <StatusBadge status={inv._effectiveStatus} />
                    </div>
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>Due: {inv.due_date ? format(parseDateOnly(inv.due_date), "MMM d, yyyy") : "—"}</span>
                      <div className="flex flex-col items-end">
                        <span className="font-bold text-sm text-foreground">{formatCents(inv.amount_due)}</span>
                        {balance > 0 && balance !== inv.amount_due && <span className="text-[11px]">Bal: {formatCents(balance)}</span>}
                      </div>
                    </div>
                    {(inv.status === "draft" || officeOffersVoid(inv)) && (
                      <div className="flex gap-2 pt-1 border-t border-border" onClick={e => e.stopPropagation()}>
                        {inv.status === "draft" && (
                          <Button size="sm" variant="outline" disabled={actionPendingId === inv.id} onClick={() => handleAction(inv.id, "finalize", inv.stripe_invoice_id)} className="gap-1 text-xs h-11 px-3">
                            {actionPendingId === inv.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle className="h-3 w-3" />} {finalizeActionLabel(inv.stripe_invoice_id)}
                          </Button>
                        )}
                        {officeOffersVoid(inv) && (
                          <Button size="sm" variant="outline" disabled={actionPendingId === inv.id} onClick={() => setConfirmVoidId(inv.id)} className="gap-1 text-xs h-11 px-3 text-destructive">
                            {actionPendingId === inv.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Ban className="h-3 w-3" />} Void
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              <ScrollSentinel sentinelRef={invoicesSentinel} hasMore={invoicesHasMore} visibleCount={visibleInvoices.length} totalCount={filteredInvoices.length} />
            </div>
          </>
        )}
        </>
        )}
      </div>

      {/* Void confirmation — single */}
      <AlertDialog open={!!confirmVoidId} onOpenChange={(o) => { if (!o) setConfirmVoidId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Void this invoice?</AlertDialogTitle>
            <AlertDialogDescription>
              The invoice will be voided and the customer will no longer be able to pay it. Any payments already recorded stay on the books. This can't be undone from the app.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionPendingId !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={actionPendingId !== null}
              onClick={(e) => {
                e.preventDefault();
                if (confirmVoidId) handleAction(confirmVoidId, "void");
                setConfirmVoidId(null);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Void Invoice
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Void confirmation — bulk */}
      <AlertDialog open={confirmBulkVoid} onOpenChange={(o) => { if (!o) setConfirmBulkVoid(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Void {selectedIds.size} invoice{selectedIds.size === 1 ? "" : "s"}?</AlertDialogTitle>
            <AlertDialogDescription>
              Paid, written-off and refunded invoices can't be voided; they are skipped and listed. Payments already recorded on the others stay on the books.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkVoiding}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={bulkVoiding}
              onClick={(e) => {
                e.preventDefault();
                handleBulkVoid();
                setConfirmBulkVoid(false);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Void All
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Gold FAB */}
      <AlertDialog open={!!confirmDeleteRecurringId} onOpenChange={(o) => { if (!o) setConfirmDeleteRecurringId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete recurring invoice?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete the recurring invoice configuration. This action cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingRecurring}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={deletingRecurring} onClick={(e) => { e.preventDefault(); if (confirmDeleteRecurringId) handleDeleteRecurring(confirmDeleteRecurringId); }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
