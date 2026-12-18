import { useState, useMemo } from "react";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { fetchRouteTechs } from "@/lib/route-techs";
import { useAuth } from "@/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { PERMISSION_KEYS } from "@/lib/permission-keys";
import { STATUS_DOT, STATUS_BADGE } from "@/lib/status-colors";
import { quoteStatusDisplay } from "@/lib/quote-status";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Plus, Search, ArrowUp, ArrowDown, FileText, ChevronRight, ChevronDown, Check, Calendar, Archive, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import MobileHeader from "@/components/MobileHeader";
import PageHeader from "@/components/patterns/PageHeader";
import GradientPanelHeader from "@/components/patterns/GradientPanelHeader";
import { Navigate } from "react-router-dom";
import { format, subDays, startOfWeek, startOfMonth, startOfYear, subMonths, subYears } from "date-fns";

type DateRange = "all" | "last_week" | "last_30" | "last_month" | "this_year" | "last_year" | "custom";
const dateRangeOptions: { value: DateRange; label: string }[] = [
  { value: "all", label: "All" },
  { value: "last_week", label: "Last week" },
  { value: "last_30", label: "Last 30 days" },
  { value: "last_month", label: "Last month" },
  { value: "this_year", label: "This year" },
  { value: "last_year", label: "Last year" },
  { value: "custom", label: "Custom range" },
];

// Status labels and tones come from src/lib/quote-status.ts, keyed on the
// quote_status enum and shared with the quote page, whose own copy once badged
// viewed and declined quotes "Draft" while this list named them correctly.
/** Sent OR viewed: both are "in the customer's hands, no answer yet". */
const AWAITING: readonly string[] = ["sent", "viewed"];

type SortKey = "customer" | "date" | "status" | "total";
type SortDir = "asc" | "desc";

export default function Quotes() {
  const { isAdmin, isManager } = useAuth();
  const { hasPermission } = usePermissions();
  const canCreateQuote = hasPermission(PERMISSION_KEYS.QUOTES_CREATE);
  const canAccess = isAdmin || isManager;
  // Mass/bulk actions (multi-select, select all) are admin-only.
  const canBulk = isAdmin;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [bulkArchiving, setBulkArchiving] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusSearch, setStatusSearch] = useState("");
  const [dateRange, setDateRange] = useState<DateRange>("all");
  const [dateOpen, setDateOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  // Named for what it filters on. This control was labelled "Salesperson" and
  // has only ever matched quotes.created_by -- the id of whoever clicked Save.
  // Quotes carry no salesperson_id (jobs do), so the screen was attributing a
  // sale to a person the data never named. Relabelled rather than backfilled:
  // inventing a salesperson column here is an owner's call, not a bug fix.
  const [createdByFilter, setCreatedByFilter] = useState("all");
  const [createdByOpen, setCreatedByOpen] = useState(false);
  const [createdBySearch, setCreatedBySearch] = useState("");
  const { data: quotes = [], isLoading, isError, error: quotesError, refetch: refetchQuotes } = useQuery({
    queryKey: ["quotes"],
    queryFn: async () => {
      const data = await paginateAll<any>((from, to) =>
        supabase
          .from("quotes")
          .select("*, customers(name, email), locations(name, address, city, state, zip)")
          // Quotes get imported in batches: 240 rows share only 122 distinct
          // created_at values, so created_at is a weak sort key here even though
          // it happens to fit on one page today. Tie-break on id.
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to)
      );
      return data as any[];
    },
    enabled: canAccess,
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ["route-techs"],
    queryFn: async () => {
      const rows = await fetchRouteTechs();
      return rows as { user_id: string; full_name: string }[];
    },
    enabled: canAccess,
    staleTime: 5 * 60 * 1000,
  });

  const profileMap = useMemo(() => {
    const map: Record<string, string> = {};
    profiles.forEach(p => { map[p.user_id] = p.full_name || "Unknown"; });
    return map;
  }, [profiles]);

  const createdByOptions = useMemo(() => {
    const creators = new Set(quotes.map(q => q.created_by).filter(Boolean));
    return Array.from(creators).map(id => ({
      value: id as string,
      label: profileMap[id as string] || "Unknown",
    })).sort((a, b) => a.label.localeCompare(b.label));
  }, [quotes, profileMap]);

  const stats = useMemo(() => {
    const draft = quotes.filter(q => q.status === "draft").length;
    const sent = quotes.filter(q => AWAITING.includes(q.status)).length;
    const approved = quotes.filter(q => q.status === "approved").length;
    const converted = quotes.filter(q => q.status === "converted").length;
    const declined = quotes.filter(q => q.status === "declined").length;
    const archived = quotes.filter(q => q.status === "expired").length;
    const total = quotes.length;
    const conversionRate = total > 0 ? Math.round((converted / total) * 100) : 0;
    const sentTotal = quotes.filter(q => AWAITING.includes(q.status)).reduce((s, q) => s + (q.amount_total || 0), 0);
    const convertedTotal = quotes.filter(q => q.status === "converted").reduce((s, q) => s + (q.amount_total || 0), 0);
    return { draft, sent, approved, converted, declined, archived, conversionRate, sentTotal, convertedTotal, total };
  }, [quotes]);

  const getDateBounds = (): [Date | null, Date | null] => {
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
  };

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    const [dateFrom, dateTo] = getDateBounds();
    let result = quotes.filter(quote => {
      const matchSearch = !q ||
        quote.subject?.toLowerCase().includes(q) ||
        quote.customers?.name?.toLowerCase().includes(q) ||
        quote.locations?.address?.toLowerCase().includes(q);
      // "sent" is the Awaiting-response chip and must include viewed.
      const matchStatus =
        statusFilter === "all" ||
        (statusFilter === "sent" ? AWAITING.includes(quote.status) : quote.status === statusFilter);
      const matchCreatedBy = createdByFilter === "all" || quote.created_by === createdByFilter;
      let matchDate = true;
      if (dateFrom || dateTo) {
        const created = new Date(quote.created_at);
        if (dateFrom && created < dateFrom) matchDate = false;
        if (dateTo && created > dateTo) matchDate = false;
      }
      return matchSearch && matchStatus && matchCreatedBy && matchDate;
    });
    result.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "customer": cmp = (a.customers?.name || "").localeCompare(b.customers?.name || ""); break;
        case "date": cmp = a.created_at.localeCompare(b.created_at); break;
        case "status": cmp = a.status.localeCompare(b.status); break;
        case "total": cmp = (a.amount_total || 0) - (b.amount_total || 0); break;
      }
      return sortDir === "desc" ? -cmp : cmp;
    });
    return result;
  }, [quotes, search, statusFilter, createdByFilter, sortKey, sortDir, dateRange, customFrom, customTo]);

  const { visibleItems: visibleQuotes, hasMore: quotesHasMore, sentinelRef: quotesSentinel } = useInfiniteScroll(filtered);

  if (!canAccess) return <Navigate to="/home" replace />;

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDir("asc"); }
  };

  const SortIcon = ({ col }: { col: SortKey }) => {
    if (sortKey !== col) return <ArrowUp className="h-3 w-3 ml-1 opacity-0 group-hover:opacity-30" />;
    return sortDir === "asc" ? <ArrowUp className="h-3 w-3 ml-1 text-primary" /> : <ArrowDown className="h-3 w-3 ml-1 text-primary" />;
  };

  const formatCents = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  const formatCentsShort = (cents: number) => {
    if (cents >= 100000) return `$${Math.round(cents / 100000)}k`;
    if (cents >= 1000) return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
    return `$${(cents / 100).toFixed(2)}`;
  };

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedIds.size === filtered.length && filtered.length > 0) setSelectedIds(new Set());
    else setSelectedIds(new Set(filtered.map(q => q.id)));
  };

  const statusFilters = [
    { value: "all", label: "All", count: quotes.length },
    { value: "draft", label: "Draft", count: stats.draft },
    { value: "sent", label: "Awaiting response", count: stats.sent },
    { value: "approved", label: "Approved", count: stats.approved },
    { value: "converted", label: "Converted", count: stats.converted },
    { value: "declined", label: "Declined", count: stats.declined },
  ];


  const filteredStatuses = statusFilters.filter(s =>
    s.label.toLowerCase().includes(statusSearch.toLowerCase())
  );

  const currentStatusLabel = statusFilters.find(s => s.value === statusFilter)?.label || "All";

  // Sequence-backed quote number from the DB (stable, never shifts).
  const getQuoteNumber = (q: any) =>
    q?.quote_number != null ? `#${String(q.quote_number).padStart(3, "0")}` : "#—";

  const handleBulkArchive = async () => {
    if (selectedIds.size === 0) return;
    setBulkArchiving(true);
    const ids = Array.from(selectedIds);
    const { data: archived, error } = await supabase
      .from("quotes")
      .update({ status: "expired" })
      .in("id", ids)
      // A quote that became a job keeps saying so: archiving it overwrote
      // 'converted', its page offered Convert to Job again, and one quote made
      // a second job (XC-02). Skipped in the database, then counted below.
      .neq("status", "converted")
      .is("converted_at", null)
      .select("id");
    setBulkArchiving(false);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    const done = archived?.length ?? 0;
    const skipped = ids.length - done;
    toast({
      title: `${done} quote(s) archived`,
      ...(skipped > 0 ? { description: `${skipped} not archived: a quote that became a job stays converted.` } : {}),
    });
    setSelectedIds(new Set());
    queryClient.invalidateQueries({ queryKey: ["quotes"] });
  };

  return (
    <div className="min-h-screen bg-background pb-[calc(5.75rem+env(safe-area-inset-bottom))]">
      <MobileHeader title="Quotes" />

      <div className="p-4 md:p-6 space-y-6 w-full">
        {/* Header */}
        <PageHeader
          title="Quotes"
          subtitle="Estimates and proposals"
          className="hidden md:flex mb-0"
          actions={
            canCreateQuote ? (
              <Button onClick={() => navigate("/quotes/new")} className="gap-2">
                <Plus className="h-4 w-4" /> New Quote
              </Button>
            ) : null
          }
        />

        {/* Summary Cards Row */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {/* Overview */}
          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-3">Overview</h3>
            <div className="space-y-1.5">
              {[
                { dot: STATUS_DOT.neutral, label: "Draft", count: stats.draft },
                { dot: STATUS_DOT.warning, label: "Awaiting response", count: stats.sent },
                { dot: STATUS_DOT.destructive, label: "Declined", count: stats.declined },
                { dot: STATUS_DOT.success, label: "Approved", count: stats.approved },
              ].map(item => (
                <div key={item.label} className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span className={`h-2 w-2 rounded-full ${item.dot} shrink-0`} />
                  {item.label} ({item.count})
                </div>
              ))}
            </div>
          </div>

          {/* Conversion Rate */}
          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-1">Conversion rate</h3>
            <p className="text-xs text-muted-foreground mb-3">All time</p>
            <span className="text-3xl font-extrabold text-foreground">{stats.conversionRate}%</span>
          </div>

          {/* Sent */}
          <div className="rounded-xl glass-panel p-5 relative">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-card-foreground mb-1">Sent</h3>
              <ChevronRight className="h-4 w-4 text-muted-foreground/50" />
            </div>
            <p className="text-xs text-muted-foreground mb-3">Awaiting response</p>
            <span className="text-3xl font-extrabold text-foreground">{stats.sent}</span>
            <p className="text-sm text-muted-foreground mt-1">{formatCentsShort(stats.sentTotal)}</p>
          </div>

          {/* Converted */}
          <div className="rounded-xl glass-panel p-5 relative">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-card-foreground mb-1">Converted</h3>
              <ChevronRight className="h-4 w-4 text-muted-foreground/50" />
            </div>
            <p className="text-xs text-muted-foreground mb-3">All time</p>
            <span className="text-3xl font-extrabold text-foreground">{stats.converted}</span>
            <p className="text-sm text-muted-foreground mt-1">{formatCentsShort(stats.convertedTotal)}</p>
          </div>
        </div>

        {/* All quotes heading + filters */}
        <GradientPanelHeader className="space-y-3 mb-0">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-lg font-display font-bold text-heading tracking-normal">
              All quotes <span className="text-muted-foreground font-normal text-sm">({filtered.length} results)</span>
            </h2>
            <div className="relative max-w-xs w-full">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                placeholder="Search quotes..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="w-full rounded-full border-transparent bg-muted/70 py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/20"
              />
            </div>
          </div>

          <div className="flex gap-2 flex-wrap">
            <Popover open={statusOpen} onOpenChange={setStatusOpen}>
              <PopoverTrigger asChild>
                <button
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border transition-colors ${
                    statusFilter !== "all"
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-muted text-foreground border-transparent hover:bg-accent"
                  }`}
                >
                  Status | {currentStatusLabel}
                  <ChevronDown className="h-3 w-3" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-56 p-0" align="start">
                <div className="p-2 border-b border-border">
                  <Input
                    placeholder="Search statuses"
                    value={statusSearch}
                    onChange={e => setStatusSearch(e.target.value)}
                    className="h-8 text-sm"
                    autoFocus
                  />
                </div>
                <div className="max-h-60 overflow-y-auto py-1">
                  {filteredStatuses.map(s => {
                    const dotColor = s.value === "all" ? "" : STATUS_DOT[quoteStatusDisplay(s.value).tone];
                    return (
                      <button
                        key={s.value}
                        onClick={() => { setStatusFilter(s.value); setStatusOpen(false); setStatusSearch(""); }}
                        className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors text-left"
                      >
                        {statusFilter === s.value ? (
                          <Check className="h-4 w-4 text-primary shrink-0" />
                        ) : (
                          <span className="h-4 w-4 shrink-0" />
                        )}
                        {dotColor && <span className={`h-2 w-2 rounded-full ${dotColor} shrink-0`} />}
                        <span className="flex-1">{s.label}</span>
                        <span className="text-muted-foreground text-xs">({s.count})</span>
                      </button>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>

            {/* Date Range Dropdown */}
            <Popover open={dateOpen} onOpenChange={setDateOpen}>
              <PopoverTrigger asChild>
                <button
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border transition-colors ${
                    dateRange !== "all"
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-muted text-foreground border-transparent hover:bg-accent"
                  }`}
                >
                  <Calendar className="h-3 w-3" />
                  {dateRangeOptions.find(d => d.value === dateRange)?.label || "All"}
                  <ChevronDown className="h-3 w-3" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-64 p-0" align="start">
                <div className="py-1">
                  {dateRangeOptions.filter(d => d.value !== "custom").map(d => (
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
                    <Input
                      type="date"
                      value={customFrom}
                      onChange={e => setCustomFrom(e.target.value)}
                      className="h-8 text-xs flex-1"
                      placeholder="From"
                    />
                    <Input
                      type="date"
                      value={customTo}
                      onChange={e => setCustomTo(e.target.value)}
                      className="h-8 text-xs flex-1"
                      placeholder="To"
                    />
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

            {/* Created-by dropdown. Labelled "Salesperson" until it was noticed
                that it filters quotes.created_by, which is the account that
                saved the quote and not a claim about who sold it. */}
            <Popover open={createdByOpen} onOpenChange={setCreatedByOpen}>
              <PopoverTrigger asChild>
                <button
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-full border transition-colors ${
                    createdByFilter !== "all"
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-muted text-foreground border-transparent hover:bg-accent"
                  }`}
                >
                  Created by | {createdByFilter === "all" ? "All" : (profileMap[createdByFilter] || "Unknown")}
                  <ChevronDown className="h-3 w-3" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-56 p-0" align="start">
                <div className="p-2 border-b border-border">
                  <Input
                    placeholder="Search people"
                    value={createdBySearch}
                    onChange={e => setCreatedBySearch(e.target.value)}
                    className="h-8 text-sm"
                    autoFocus
                  />
                </div>
                <div className="max-h-60 overflow-y-auto py-1">
                  <button
                    onClick={() => { setCreatedByFilter("all"); setCreatedByOpen(false); setCreatedBySearch(""); }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors text-left"
                  >
                    {createdByFilter === "all" ? (
                      <Check className="h-4 w-4 text-primary shrink-0" />
                    ) : (
                      <span className="h-4 w-4 shrink-0" />
                    )}
                    <span>All</span>
                  </button>
                  {createdByOptions
                    .filter(s => s.label.toLowerCase().includes(createdBySearch.toLowerCase()))
                    .map(s => (
                      <button
                        key={s.value}
                        onClick={() => { setCreatedByFilter(s.value); setCreatedByOpen(false); setCreatedBySearch(""); }}
                        className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted transition-colors text-left"
                      >
                        {createdByFilter === s.value ? (
                          <Check className="h-4 w-4 text-primary shrink-0" />
                        ) : (
                          <span className="h-4 w-4 shrink-0" />
                        )}
                        <span>{s.label}</span>
                      </button>
                    ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        </GradientPanelHeader>

        {/* Table */}
        {canBulk && selectedIds.size > 0 && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2">
            <div className="flex items-center gap-2 text-sm">
              <span className="font-semibold">{selectedIds.size}</span>
              <span className="text-muted-foreground">selected</span>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={handleBulkArchive} disabled={bulkArchiving} className="gap-1.5">
                <Archive className="h-3.5 w-3.5" />
                {bulkArchiving ? "Archiving…" : "Archive"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())} className="gap-1.5">
                <X className="h-3.5 w-3.5" /> Clear
              </Button>
            </div>
          </div>
        )}
        {isError ? (
          <QueryErrorState title="Couldn't load quotes" error={quotesError} onRetry={() => refetchQuotes()} />
        ) : isLoading ? (
          <div className="flex justify-center py-20">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-20">
            <FileText className="h-12 w-12 mx-auto text-muted-foreground/30 mb-3" />
            <p className="text-muted-foreground">No quotes found</p>
            <Button onClick={() => navigate("/quotes/new")} className="mt-4 gap-2 md:hidden">
              <Plus className="h-4 w-4" /> Create your first quote
            </Button>
          </div>
        ) : (
          <>
          {/* Mobile card list */}
          <div className="md:hidden space-y-2">
            {visibleQuotes.map((quote) => {
              const statusDisplay = quoteStatusDisplay(quote.status);
              const sc = { label: statusDisplay.label, dotColor: STATUS_DOT[statusDisplay.tone] };
              return (
                <div
                  key={quote.id}
                  onClick={() => navigate(`/quotes/${quote.id}`)}
                  className="bg-card rounded-2xl border border-border p-4 flex flex-col gap-2 active:scale-[0.99] transition-transform cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-foreground text-sm truncate">{quote.customers?.name || "—"}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{getQuoteNumber(quote)}{quote.subject ? ` · ${quote.subject}` : ""}</p>
                    </div>
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold shrink-0 px-2.5 py-1 rounded-full bg-muted">
                      <span className={`h-1.5 w-1.5 rounded-full ${sc.dotColor} shrink-0`} />
                      {sc.label}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{format(new Date(quote.created_at), "MMM d, yyyy")}</span>
                    <span className="font-bold text-sm text-foreground">{formatCents(quote.amount_total)}</span>
                  </div>
                </div>
              );
            })}
            <ScrollSentinel sentinelRef={quotesSentinel} hasMore={quotesHasMore} visibleCount={visibleQuotes.length} totalCount={filtered.length} />
          </div>

          {/* Desktop table */}
          <div className="hidden md:block rounded-xl glass-panel overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  {canBulk && (
                    <TableHead className="w-10">
                      <Checkbox
                        checked={selectedIds.size === filtered.length && filtered.length > 0}
                        onCheckedChange={toggleAll}
                      />
                    </TableHead>
                  )}
                  <TableHead className="cursor-pointer group" onClick={() => handleSort("customer")}>
                    <span className="flex items-center">Client <SortIcon col="customer" /></span>
                  </TableHead>
                  <TableHead>Quote number</TableHead>
                  <TableHead className="hidden lg:table-cell">Property</TableHead>
                  <TableHead className="cursor-pointer group" onClick={() => handleSort("date")}>
                    <span className="flex items-center">Created <SortIcon col="date" /></span>
                  </TableHead>
                  <TableHead className="cursor-pointer group" onClick={() => handleSort("status")}>
                    <span className="flex items-center">Status <SortIcon col="status" /></span>
                  </TableHead>
                  <TableHead className="cursor-pointer group text-right" onClick={() => handleSort("total")}>
                    <span className="flex items-center justify-end">Total <SortIcon col="total" /></span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleQuotes.map((quote) => {
                  const statusDisplay = quoteStatusDisplay(quote.status);
                  const sc = { label: statusDisplay.label, dotColor: STATUS_DOT[statusDisplay.tone] };
                  const propertyAddr = quote.locations
                    ? `${quote.locations.address || ""}${quote.locations.city ? `, ${quote.locations.city}` : ""}${quote.locations.state ? `, ${quote.locations.state}` : ""} ${quote.locations.zip || ""}`
                    : "—";
                  return (
                    <TableRow
                      key={quote.id}
                      className="cursor-pointer hover:bg-muted/40 transition-colors"
                      onClick={() => navigate(`/quotes/${quote.id}`)}
                    >
                      {canBulk && (
                        <TableCell onClick={e => e.stopPropagation()}>
                          <Checkbox
                            checked={selectedIds.has(quote.id)}
                            onCheckedChange={() => toggleSelect(quote.id)}
                          />
                        </TableCell>
                      )}
                      <TableCell className="font-medium text-foreground">{quote.customers?.name || "—"}</TableCell>
                      <TableCell>
                        <div>
                          <span className="text-sm font-medium text-foreground">{getQuoteNumber(quote)}</span>
                          {quote.subject && (
                            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2 max-w-[200px]">{quote.subject}</p>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="hidden lg:table-cell text-sm text-muted-foreground max-w-[250px]">
                        <span className="line-clamp-2">{propertyAddr}</span>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {format(new Date(quote.created_at), "MMM d, yyyy")}
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                          <span className={`h-2 w-2 rounded-full ${sc.dotColor} shrink-0`} />
                          {sc.label}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-semibold text-foreground whitespace-nowrap">
                        {formatCents(quote.amount_total)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <ScrollSentinel sentinelRef={quotesSentinel} hasMore={quotesHasMore} visibleCount={visibleQuotes.length} totalCount={filtered.length} />
          </div>
          </>
        )}
      </div>

    </div>
  );
}
