import { useState, useMemo } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Plus, Search, MoreHorizontal, Inbox, Archive, CheckSquare, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import MobileHeader from "@/components/MobileHeader";
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import PageHeader from "@/components/patterns/PageHeader";
import GradientPanelHeader from "@/components/patterns/GradientPanelHeader";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { format } from "date-fns";
import { STATUS_BADGE, STATUS_DOT } from "@/lib/status-colors";

const requestTypeConfig: Record<string, { label: string; color: string; dot: string }> = {
  "Service Call": { label: "Service Call", color: STATUS_BADGE.info, dot: STATUS_DOT.info },
  "Pool Inspection": { label: "Pool Inspection", color: STATUS_BADGE.success, dot: STATUS_DOT.success },
  "Repair": { label: "Repair", color: STATUS_BADGE.warning, dot: STATUS_DOT.warning },
  "Pool Startup": { label: "Pool Startup", color: STATUS_BADGE.purple, dot: STATUS_DOT.purple },
  "Filter Clean": { label: "Filter Clean", color: STATUS_BADGE.cyan, dot: STATUS_DOT.cyan },
};

const statusConfig: Record<string, { label: string; color: string; dot: string }> = {
  new: { label: "New", color: STATUS_BADGE.info, dot: STATUS_DOT.info },
  assessment_complete: { label: "Assessment complete", color: STATUS_BADGE.success, dot: STATUS_DOT.success },
  overdue: { label: "Overdue", color: STATUS_BADGE.destructive, dot: STATUS_DOT.destructive },
  unscheduled: { label: "Unscheduled", color: STATUS_BADGE.warning, dot: STATUS_DOT.warning },
  converted: { label: "Converted", color: STATUS_BADGE.primary, dot: STATUS_DOT.primary },
  archived: { label: "Archived", color: STATUS_BADGE.neutral, dot: STATUS_DOT.neutral },
};

type SortKey = "client" | "title" | "scheduled" | "status" | "type";
type SortDir = "asc" | "desc";

export default function Requests() {
  const navigate = useNavigate();
  const { user, isAdmin } = useAuth();
  const queryClient = useQueryClient();
  // Mass actions (multi-select / select all) are admin-only.
  const canBulk = isAdmin;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkArchiving, setBulkArchiving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [sortKey, setSortKey] = useState<SortKey>("scheduled");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const {
    data: requests = [],
    isLoading,
    isError: requestsFailed,
    error: requestsError,
    refetch: refetchRequests,
  } = useQuery({
    queryKey: ["requests"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("requests")
        .select("*, customers(name, email, phone), locations(name, address, city, state, zip)")
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return data as any[];
    },
  });

  // Compute an effective status client-side because the stored data only ever
  // holds "new" / "archived" — mirrors the Invoices page pattern.
  const withEffective = useMemo(() => {
    const now = Date.now();
    return requests.map((r) => {
      let eff = r.status as string;
      if (r.status === "new") {
        if (!r.scheduled_date) eff = "unscheduled";
        else if (new Date(r.scheduled_date).getTime() < now) eff = "overdue";
      }
      return { ...r, _effectiveStatus: eff };
    });
  }, [requests]);

  // Stats
  const stats = useMemo(() => {
    const newCount = withEffective.filter((r) => r._effectiveStatus === "new").length;
    const assessmentCount = withEffective.filter((r) => r._effectiveStatus === "assessment_complete").length;
    const overdueCount = withEffective.filter((r) => r._effectiveStatus === "overdue").length;
    const unscheduledCount = withEffective.filter((r) => r._effectiveStatus === "unscheduled").length;
    const convertedCount = withEffective.filter((r) => r._effectiveStatus === "converted").length;
    const past30 = requests.filter((r) => {
      const d = new Date(r.requested_date);
      return d >= new Date(Date.now() - 30 * 86400000);
    });
    const conversionRate = past30.length > 0
      ? Math.round((past30.filter((r) => r.status === "converted").length / past30.length) * 100)
      : 0;
    return { newCount, assessmentCount, overdueCount, unscheduledCount, convertedCount, past30Count: past30.length, conversionRate };
  }, [requests, withEffective]);

  // Filter & sort
  const filtered = useMemo(() => {
    let list = withEffective;
    if (statusFilter !== "all") list = list.filter((r) => r._effectiveStatus === statusFilter);
    if (typeFilter !== "all") list = list.filter((r) => r.request_type === typeFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (r) =>
          r.customers?.name?.toLowerCase().includes(q) ||
          r.title?.toLowerCase().includes(q) ||
          r.request_type?.toLowerCase().includes(q) ||
          r.locations?.address?.toLowerCase().includes(q)
      );
    }
    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "client": cmp = (a.customers?.name || "").localeCompare(b.customers?.name || ""); break;
        case "title": cmp = (a.title || "").localeCompare(b.title || ""); break;
        case "type": cmp = (a.request_type || "").localeCompare(b.request_type || ""); break;
        case "scheduled": cmp = (a.scheduled_date ? new Date(a.scheduled_date).getTime() : 0) - (b.scheduled_date ? new Date(b.scheduled_date).getTime() : 0); break;
        case "status": cmp = (a._effectiveStatus || "").localeCompare(b._effectiveStatus || ""); break;
      }
      return sortDir === "desc" ? -cmp : cmp;
    });
  }, [withEffective, statusFilter, typeFilter, search, sortKey, sortDir]);

  const { visibleItems: visibleRequests, hasMore: requestsHasMore, sentinelRef: requestsSentinel } = useInfiniteScroll(filtered);

  // Distinguishes "your filters hid everything" from "nothing has come in yet".
  const hasRequestFilters = search.trim() !== "" || statusFilter !== "all" || typeFilter !== "all";

  const allVisibleSelected =
    visibleRequests.length > 0 && visibleRequests.every((r: any) => selectedIds.has(r.id));

  const toggleSelectRequest = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const handleBulkArchive = async () => {
    if (bulkArchiving || selectedIds.size === 0) return;
    setBulkArchiving(true);
    const ids = Array.from(selectedIds);
    const { error } = await supabase
      .from("requests")
      .update({ status: "archived" })
      .in("id", ids);
    setBulkArchiving(false);
    queryClient.invalidateQueries({ queryKey: ["requests"] });
    if (error) {
      toast.error("Failed to archive work orders", { description: error.message });
      return;
    }
    setSelectedIds(new Set());
    toast.success(`${ids.length} work order(s) archived`);
  };

  // True when every selected work order is archived — the Archive button then
  // flips into a green "Make Active" button.
  const selectedAllArchived =
    selectedIds.size > 0 &&
    requests.filter((r) => selectedIds.has(r.id)).every((r) => r.status === "archived");

  const handleBulkActivate = async () => {
    if (bulkArchiving || selectedIds.size === 0) return;
    setBulkArchiving(true);
    const ids = Array.from(selectedIds);
    const { error } = await supabase
      .from("requests")
      .update({ status: "new" })
      .in("id", ids);
    setBulkArchiving(false);
    queryClient.invalidateQueries({ queryKey: ["requests"] });
    if (error) {
      toast.error("Failed to activate work orders", { description: error.message });
      return;
    }
    setSelectedIds(new Set());
    toast.success(`${ids.length} work order(s) reactivated`);
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const { error } = await supabase.from("requests").delete().in("id", ids);
    queryClient.invalidateQueries({ queryKey: ["requests"] });
    if (error) {
      toast.error("Failed to delete work orders", { description: error.message });
      return;
    }
    setDeleteOpen(false);
    setSelectedIds(new Set());
    toast.success(`${ids.length} work order(s) deleted`);
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("asc"); }
  };

  const SortIcon = ({ col }: { col: SortKey }) => (
    <span className="ml-1 text-muted-foreground text-xs">{sortKey === col ? (sortDir === "asc" ? "↑" : "↓") : "⇅"}</span>
  );

  const formatProperty = (loc: any) => {
    if (!loc) return "—";
    const parts = [loc.address, loc.city, loc.state, loc.zip].filter(Boolean);
    return parts.join(", ");
  };

  return (
    <div className="min-h-screen bg-background pb-20">
      <MobileHeader title="Work Orders" />

      <div className="p-4 md:p-6 space-y-6 max-w-[1400px] mx-auto">
        {/* Header */}
        <PageHeader
          title="Work Orders"
          subtitle="Incoming requests and quote-to-job pipeline"
          className="hidden md:flex mb-0"
          actions={<>
          <Button onClick={() => navigate("/requests/new")} className="gap-2 pool-gradient-gold text-gold-foreground font-bold shadow-md hover:opacity-90 transition-opacity">
            <Plus className="h-4 w-4" /> New Work Order
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="gap-1">
                <MoreHorizontal className="h-4 w-4" /> More Actions
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => {
                const rows = filtered.map((r) => ({
                  customer: r.customers?.name || "",
                  title: r.title || "",
                  type: r.request_type || "",
                  status: r._effectiveStatus || r.status || "",
                  requested_date: r.requested_date || "",
                  scheduled_date: r.scheduled_date || "",
                  property: formatProperty(r.locations),
                  phone: r.customers?.phone || "",
                  email: r.customers?.email || "",
                }));
                const headers = Object.keys(rows[0] || { customer: "", title: "", type: "", status: "", requested_date: "", scheduled_date: "", property: "", phone: "", email: "" });
                const escape = (v: any) => {
                  const s = String(v ?? "");
                  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
                };
                const csv = [headers.join(","), ...rows.map((r) => headers.map((h) => escape((r as any)[h])).join(","))].join("\n");
                const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `work-orders-${format(new Date(), "yyyy-MM-dd")}.csv`;
                a.click();
                URL.revokeObjectURL(url);
              }}>
                Export work orders
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </>}
        />

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-xl border border-border bg-card p-5 space-y-2">
          <h3 className="text-sm font-bold text-card-foreground mb-1">Overview</h3>
          <div className="space-y-1 text-sm">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-blue-500" />
              New ({stats.newCount})
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Assessment complete ({stats.assessmentCount})
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-destructive" />
              Overdue ({stats.overdueCount})
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              Unscheduled ({stats.unscheduledCount})
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold text-card-foreground mb-1">New work orders</h3>
          <p className="text-xs text-muted-foreground mb-3">Past 30 days</p>
          <span className="text-3xl font-extrabold text-foreground">{stats.past30Count}</span>
        </div>

        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-sm font-bold text-card-foreground mb-1">Conversion rate</h3>
          <p className="text-xs text-muted-foreground mb-3">Past 30 days</p>
          <span className="text-3xl font-extrabold text-foreground">{stats.conversionRate}%</span>
        </div>
      </div>

      {/* Filters row */}
      <GradientPanelHeader className="rounded-xl shadow-md flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="text-lg font-extrabold text-primary-foreground tracking-tight">
            All work orders <span className="text-primary-foreground/70 font-normal text-sm">({filtered.length} results)</span>
          </h2>

          <div className="flex items-center rounded-full border border-primary-foreground/20 bg-primary-foreground/10 overflow-hidden">
            <span className="px-3 py-1.5 text-xs font-semibold text-primary-foreground border-r border-primary-foreground/20 bg-primary-foreground/10">Status</span>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-primary-foreground focus:ring-primary-foreground/40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {Object.entries(statusConfig).map(([key, cfg]) => (
                  <SelectItem key={key} value={key}>{cfg.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center rounded-full border border-primary-foreground/20 bg-primary-foreground/10 overflow-hidden">
            <span className="px-3 py-1.5 text-xs font-semibold text-primary-foreground border-r border-primary-foreground/20 bg-primary-foreground/10">Type</span>
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-primary-foreground focus:ring-primary-foreground/40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {Object.entries(requestTypeConfig).map(([key, cfg]) => (
                  <SelectItem key={key} value={key}>{cfg.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="relative w-[220px]">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary-foreground/60" />
          <input
            type="text"
            placeholder="Search work orders..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-lg border border-primary-foreground/20 bg-primary-foreground/10 py-2 pl-9 pr-3 text-sm text-primary-foreground placeholder:text-primary-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary-foreground/40"
          />
        </div>
      </GradientPanelHeader>

      {/* Mobile card list */}
      <div className="md:hidden space-y-2">
        {isLoading ? (
          <div className="space-y-2">
            {[1,2,3].map(i => <div key={i} className="h-24 rounded-2xl bg-muted animate-pulse" />)}
          </div>
        ) : requestsFailed ? (
          <QueryErrorState
            title="Couldn't load work orders"
            error={requestsError}
            onRetry={refetchRequests}
          />
        ) : filtered.length === 0 ? (
          <div className="text-center py-16">
            <Inbox className="h-10 w-10 mx-auto text-muted-foreground/30 mb-3" />
            <p className="text-sm font-medium text-foreground">
              {hasRequestFilters ? "No work orders match your filters" : "No work orders yet"}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {hasRequestFilters
                ? "Try a different status, type, or search term."
                : "Create your first work order to get started."}
            </p>
            {!hasRequestFilters && (
              <Button variant="outline" className="mt-4 gap-2" onClick={() => navigate("/requests/new")}>
                <Plus className="h-4 w-4" /> New Work Order
              </Button>
            )}
          </div>
        ) : (
          visibleRequests.map((req) => {
              const cfg = statusConfig[req._effectiveStatus] || statusConfig[req.status] || statusConfig.new;
            const typeCfg = requestTypeConfig[req.request_type] || null;
            return (
              <div
                key={req.id}
                onClick={() => navigate(`/requests/${req.id}`)}
                className="bg-card rounded-2xl border border-border p-4 flex flex-col gap-2 active:scale-[0.99] transition-transform cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground text-sm truncate">{req.customers?.name || "—"}</p>
                    {typeCfg && (
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border mt-1 ${typeCfg.color}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${typeCfg.dot}`} />
                        {typeCfg.label}
                      </span>
                    )}
                  </div>
                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border shrink-0 ${cfg.color}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
                    {cfg.label}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="truncate">{formatProperty(req.locations)}</span>
                  <span className="shrink-0 ml-2">{req.scheduled_date ? format(new Date(req.scheduled_date), "MMM d, yyyy") : "—"}</span>
                </div>
              </div>
            );
          })
        )}
        <ScrollSentinel sentinelRef={requestsSentinel} hasMore={requestsHasMore} visibleCount={visibleRequests.length} totalCount={filtered.length} />
      </div>

      {/* Desktop table */}
      <div className="hidden md:block rounded-xl border border-border bg-card overflow-hidden">
        {canBulk && (
          <div className="flex items-center gap-3 border-b border-border px-3 py-2">
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              onClick={() =>
                setSelectedIds(
                  allVisibleSelected ? new Set() : new Set(visibleRequests.map((r: any) => r.id))
                )
              }
            >
              <CheckSquare className="mr-1 h-3.5 w-3.5" />
              {allVisibleSelected ? "Deselect All" : "Select All"}
            </Button>
            {selectedIds.size > 0 && (
              <div className="flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5">
                <span className="text-sm font-medium text-destructive">{selectedIds.size} selected</span>
                {selectedAllArchived ? (
                  <>
                    <Button
                      size="sm"
                      onClick={handleBulkActivate}
                      disabled={bulkArchiving}
                      className="bg-[hsl(var(--success))] text-white hover:bg-[hsl(var(--success))]/90"
                    >
                      {bulkArchiving
                        ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        : <RotateCcw className="mr-1 h-3.5 w-3.5" />}
                      Make Active
                    </Button>
                    <Button size="sm" variant="destructive" onClick={() => setDeleteOpen(true)}>
                      <Trash2 className="mr-1 h-3.5 w-3.5" />
                      Delete
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="destructive" onClick={handleBulkArchive} disabled={bulkArchiving}>
                    {bulkArchiving
                      ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      : <Archive className="mr-1 h-3.5 w-3.5" />}
                    Archive
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setSelectedIds(new Set())}>
                  Deselect All
                </Button>
              </div>
            )}
          </div>
        )}
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/30">
              {canBulk && (
                <TableHead className="w-10">
                  <Checkbox
                    checked={allVisibleSelected}
                    onCheckedChange={() =>
                      setSelectedIds(
                        allVisibleSelected ? new Set() : new Set(visibleRequests.map((r: any) => r.id))
                      )
                    }
                    aria-label="Select all work orders"
                  />
                </TableHead>
              )}
              <TableHead className="cursor-pointer select-none" onClick={() => toggleSort("client")}>
                Client <SortIcon col="client" />
              </TableHead>
              <TableHead className="cursor-pointer select-none" onClick={() => toggleSort("type")}>
                Type <SortIcon col="type" />
              </TableHead>
              <TableHead>Property</TableHead>
              <TableHead>Contact</TableHead>
              <TableHead className="cursor-pointer select-none" onClick={() => toggleSort("scheduled")}>
                Scheduled <SortIcon col="scheduled" />
              </TableHead>
              <TableHead className="cursor-pointer select-none text-right" onClick={() => toggleSort("status")}>
                Status <SortIcon col="status" />
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={canBulk ? 7 : 6} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>
            ) : requestsFailed ? (
              <TableRow><TableCell colSpan={canBulk ? 7 : 6} className="p-0">
                <QueryErrorState
                  variant="inline"
                  title="Couldn't load work orders"
                  error={requestsError}
                  onRetry={refetchRequests}
                />
              </TableCell></TableRow>
            ) : filtered.length === 0 ? (
              <TableRow><TableCell colSpan={canBulk ? 7 : 6} className="text-center py-10">
                <Inbox className="h-8 w-8 mx-auto text-muted-foreground/40 mb-2" />
                <p className="text-sm font-medium text-foreground">
                  {hasRequestFilters ? "No work orders match your filters" : "No work orders yet"}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {hasRequestFilters
                    ? "Try a different status, type, or search term."
                    : "Create your first work order to get started."}
                </p>
                {!hasRequestFilters && (
                  <Button variant="outline" className="mt-3 gap-2" onClick={() => navigate("/requests/new")}>
                    <Plus className="h-4 w-4" /> New Work Order
                  </Button>
                )}
              </TableCell></TableRow>
            ) : (
              visibleRequests.map((req) => {
                const cfg = statusConfig[req._effectiveStatus] || statusConfig[req.status] || statusConfig.new;
                const typeCfg = requestTypeConfig[req.request_type] || null;
                return (
                  <TableRow
                    key={req.id}
                    className="cursor-pointer hover:bg-muted/30 transition-colors"
                    onClick={() => navigate(`/requests/${req.id}`)}
                  >
                    {canBulk && (
                      <TableCell className="px-2" onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          checked={selectedIds.has(req.id)}
                          onCheckedChange={() => toggleSelectRequest(req.id)}
                          aria-label="Select work order"
                        />
                      </TableCell>
                    )}
                    <TableCell className="font-semibold text-card-foreground">{req.customers?.name || "—"}</TableCell>
                    <TableCell>
                      {typeCfg ? (
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${typeCfg.color}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${typeCfg.dot}`} />
                          {typeCfg.label}
                        </span>
                      ) : (
                        <p className="text-sm text-muted-foreground">{req.request_type || "—"}</p>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[250px] truncate">
                      {formatProperty(req.locations)}
                    </TableCell>
                    <TableCell className="text-sm">
                      <div>{req.customers?.phone || ""}</div>
                      <div className="text-muted-foreground">{req.customers?.email || ""}</div>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                      {req.scheduled_date ? format(new Date(req.scheduled_date), "MMMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${cfg.color}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
                        {cfg.label}
                      </span>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
            </TableBody>
          </Table>
          <ScrollSentinel sentinelRef={requestsSentinel} hasMore={requestsHasMore} visibleCount={visibleRequests.length} totalCount={filtered.length} />
        </div>
      </div>

      {/* Gold FAB */}
      <button
        onClick={() => navigate("/requests/new")}
        className="md:hidden fixed bottom-[calc(4rem+env(safe-area-inset-bottom)+0.75rem)] right-4 z-50 h-14 w-14 rounded-full pool-gradient-gold text-gold-foreground shadow-lg flex items-center justify-center active:scale-95 transition-transform"
        aria-label="New Work Order"
      >
        <Plus className="h-6 w-6" />
      </button>

      <DeleteConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${selectedIds.size} work order(s)`}
        description="This permanently removes the selected work orders."
        onConfirm={handleBulkDelete}
      />
    </div>
  );
}
