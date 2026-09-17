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
import { format } from "date-fns";
import { STATUS_BADGE, STATUS_DOT } from "@/lib/status-colors";
import {
  inAllWorkOrdersView,
  workOrderListBadge,
  workOrderStatusFilterOptions,
} from "@/lib/work-order-list-status";
import { parseDateOnly } from "@/lib/date-only";
import { invalidateWorkOrderRelated } from "@/lib/query-keys";
import { formatPhoneNumber } from "@/components/PhoneInput";
import { paginateAll } from "@/lib/paginate";
import { csvCell } from "@/lib/csv";

type WorkOrderComment = {
  work_order_id: string;
  body: string | null;
  created_at: string | null;
  user_id: string | null;
};

// What a refused bulk write says. RLS refuses with a zero-row success, not an
// error, so the rows are read back and this is shown when none came back.
const NOTHING_CHANGED = "You may not have permission, or they were already changed.";

// Ids per comments read in the export. The ids travel in the URL, and the
// gateway accepts 600 uuids but refuses 700 (measured, see
// src/lib/archive-customer.ts), so a long list is read in the same chunks of
// 200 that file uses.
const COMMENT_ID_CHUNK = 200;

// Display helper: only pretty-print values that are actually a single US
// number. Junk values (two numbers pasted together, international, etc.) are
// shown as stored instead of being mangled into a wrong-looking number.
const displayPhone = (raw?: string | null) => {
  if (!raw) return "";
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10 || (digits.length === 11 && digits.startsWith("1"))) {
    return formatPhoneNumber(raw);
  }
  return raw;
};

const requestTypeConfig: Record<string, { label: string; color: string; dot: string }> = {
  "Service Call": { label: "Service Call", color: STATUS_BADGE.info, dot: STATUS_DOT.info },
  "New Client Pool Inspection": { label: "New Client Pool Inspection", color: STATUS_BADGE.success, dot: STATUS_DOT.success },
  "Paid Pool Inspection": { label: "Paid Pool Inspection", color: STATUS_BADGE.success, dot: STATUS_DOT.success },
  "Plaster and Tile Inspection": { label: "Plaster and Tile Inspection", color: STATUS_BADGE.purple, dot: STATUS_DOT.purple },
  "Repair": { label: "Repair", color: STATUS_BADGE.warning, dot: STATUS_DOT.warning },
  "Pool Startup": { label: "Pool Startup", color: STATUS_BADGE.purple, dot: STATUS_DOT.purple },
  "Filter Clean": { label: "Filter Clean", color: STATUS_BADGE.cyan, dot: STATUS_DOT.cyan },
};

type SortKey = "client" | "title" | "scheduled" | "status" | "type";
type SortDir = "asc" | "desc";

export default function Requests() {
  const navigate = useNavigate();
  const { user, isAdmin, isReporter } = useAuth();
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

  // Every work order, paged past PostgREST's 1000-row cap. The counts, the
  // filters, search and the export are all worked out from this list in the
  // browser, so the .limit(500) this replaced silently dropped the oldest open
  // work orders from every one of them once a company passed 500. id breaks
  // created_at ties so no row repeats or goes missing across a page boundary
  // (see src/lib/paginate.ts). route-data-prefetch.ts fills the same key the
  // same way.
  const { data: requests = [], isLoading } = useQuery({
    queryKey: ["requests"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase
          .from("work_orders")
          .select("*, customers(name, email, phone, address, city, state, zip), locations(name, address, city, state, zip)")
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to)
      ),
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ["profiles", "map"],
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("user_id, full_name");
      if (error) throw error;
      return data as any[];
    },
  });

  const profileMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of profiles) {
      if (p.user_id) map.set(p.user_id, p.full_name || "—");
    }
    return map;
  }, [profiles]);



  // Compute an effective status client-side -- mirrors the Invoices page
  // pattern. All six work_order_status values occur in stored data, but only
  // 'new' is split by date into overdue / today / upcoming / unscheduled. A
  // 'scheduled' work order keeps its own badge and is not counted in those
  // cards (see src/lib/work-order-list-status.ts).
  const withEffective = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();
    return requests.map((r) => {
      let eff = r.status as string;
      if (r.status === "new") {
        if (!r.scheduled_date) {
          eff = "unscheduled";
        } else {
          const d = parseDateOnly(r.scheduled_date);
          d.setHours(0, 0, 0, 0);
          // Overdue only once the scheduled day has fully passed.
          if (d.getTime() < todayMs) eff = "overdue";
          else if (d.getTime() === todayMs) eff = "today";
          else eff = "upcoming";
        }
      }
      return { ...r, _effectiveStatus: eff };
    });
  }, [requests]);

  // Stats
  const stats = useMemo(() => {
    const newCount = withEffective.filter((r) => r._effectiveStatus === "new").length;
    const assessmentCount = withEffective.filter((r) => r._effectiveStatus === "triaged").length;
    const overdueCount = withEffective.filter((r) => r._effectiveStatus === "overdue").length;
    const todayCount = withEffective.filter((r) => r._effectiveStatus === "today").length;
    const upcomingCount = withEffective.filter((r) => r._effectiveStatus === "upcoming").length;
    const unscheduledCount = withEffective.filter((r) => r._effectiveStatus === "unscheduled").length;
    const convertedCount = withEffective.filter((r) => r._effectiveStatus === "converted").length;
    const past30 = requests.filter((r) => {
      if (!r.requested_date) return false;
      const d = parseDateOnly(r.requested_date);
      if (Number.isNaN(d.getTime())) return false;
      return d >= new Date(Date.now() - 30 * 86400000);
    });
    const conversionRate = past30.length > 0
      ? Math.round((past30.filter((r) => r.status === "converted").length / past30.length) * 100)
      : 0;
    return { newCount, assessmentCount, overdueCount, todayCount, upcomingCount, unscheduledCount, convertedCount, past30Count: past30.length, conversionRate };
  }, [requests, withEffective]);

  // Filter & sort
  const filtered = useMemo(() => {
    let list = withEffective;
    if (statusFilter !== "all") list = list.filter((r) => r._effectiveStatus === statusFilter);
    else list = list.filter((r) => inAllWorkOrdersView(r._effectiveStatus));
    if (typeFilter !== "all") list = list.filter((r) => r.work_order_type === typeFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (r) =>
          r.customers?.name?.toLowerCase().includes(q) ||
          r.title?.toLowerCase().includes(q) ||
          r.work_order_type?.toLowerCase().includes(q) ||
          r.locations?.address?.toLowerCase().includes(q)
      );
    }
    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "client": cmp = (a.customers?.name || "").localeCompare(b.customers?.name || ""); break;
        case "title": cmp = (a.title || "").localeCompare(b.title || ""); break;
        case "type": cmp = (a.work_order_type || "").localeCompare(b.work_order_type || ""); break;
        case "scheduled": cmp = (a.scheduled_date ? parseDateOnly(a.scheduled_date).getTime() : 0) - (b.scheduled_date ? parseDateOnly(b.scheduled_date).getTime() : 0); break;
        case "status": cmp = (a._effectiveStatus || "").localeCompare(b._effectiveStatus || ""); break;
      }
      return sortDir === "desc" ? -cmp : cmp;
    });
  }, [withEffective, statusFilter, typeFilter, search, sortKey, sortDir]);

  const { visibleItems: visibleRequests, hasMore: requestsHasMore, sentinelRef: requestsSentinel } = useInfiniteScroll(filtered);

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
    // .select("id"): a refused update is a zero-row success, so the count
    // reported is the rows that actually changed, not the rows ticked.
    const { data: changed, error } = await supabase
      .from("work_orders")
      .update({ status: "closed" })
      .in("id", ids)
      .select("id");
    setBulkArchiving(false);
    invalidateWorkOrderRelated(queryClient);
    if (error) {
      toast.error("Failed to archive work orders", { description: error.message });
      return;
    }
    if (!changed || changed.length === 0) {
      toast.error("No work orders were archived", { description: NOTHING_CHANGED });
      return;
    }
    setSelectedIds(new Set());
    toast.success(`${changed.length} work order(s) archived`);
  };

  // True when every selected work order is archived — the Archive button then
  // flips into a green "Make Active" button.
  const selectedAllArchived =
    selectedIds.size > 0 &&
    requests.filter((r) => selectedIds.has(r.id)).every((r) => r.status === "closed");

  const handleBulkActivate = async () => {
    if (bulkArchiving || selectedIds.size === 0) return;
    setBulkArchiving(true);
    const ids = Array.from(selectedIds);
    const { data: changed, error } = await supabase
      .from("work_orders")
      .update({ status: "new" })
      .in("id", ids)
      .select("id");
    setBulkArchiving(false);
    invalidateWorkOrderRelated(queryClient);
    if (error) {
      toast.error("Failed to activate work orders", { description: error.message });
      return;
    }
    if (!changed || changed.length === 0) {
      toast.error("No work orders were reactivated", { description: NOTHING_CHANGED });
      return;
    }
    setSelectedIds(new Set());
    toast.success(`${changed.length} work order(s) reactivated`);
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const { data: deleted, error } = await supabase.from("work_orders").delete().in("id", ids).select("id");
    invalidateWorkOrderRelated(queryClient);
    if (error) {
      toast.error("Failed to delete work orders", { description: error.message });
      return;
    }
    if (!deleted || deleted.length === 0) {
      toast.error("No work orders were deleted", { description: NOTHING_CHANGED });
      return;
    }
    setDeleteOpen(false);
    setSelectedIds(new Set());
    toast.success(`${deleted.length} work order(s) deleted`);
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

  /**
   * Address hierarchy for a work order:
   * manual override → linked property → the customer/lead's own address.
   */
  const resolveProperty = (req: any) => {
    const ov = req?.location_override;
    if (ov && (ov.address || ov.name)) return ov;
    if (req?.locations) return req.locations;
    const c = req?.customers;
    if (c?.address) return { address: c.address, city: c.city, state: c.state, zip: c.zip };
    return null;
  };

  return (
    <div className="min-h-screen bg-background pb-20">
      <MobileHeader title="Work Orders" />

      <div className="p-4 md:p-6 space-y-6 w-full">
        {/* Header */}
        <PageHeader
          title="Work Orders"
          subtitle="Incoming requests and quote-to-job pipeline"
          className="hidden md:flex mb-0"
          actions={<>
          {/* A read-only seat can create nothing; the database refuses it. */}
          {!isReporter && (
            <Button onClick={() => navigate("/requests/new")} className="gap-2">
              <Plus className="h-4 w-4" /> New Work Order
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="gap-1">
                <MoreHorizontal className="h-4 w-4" /> More Actions
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={async () => {
                const ids = filtered.map((r) => r.id);
                const commentsByRequest = new Map<string, string>();
                if (ids.length) {
                  // One read per chunk of ids, each paged: a single .in() over
                  // every listed work order outgrew the URL the gateway accepts,
                  // and one request stops at PostgREST's 1000-row cap, which
                  // silently cut long threads out of the file. A chunk holds
                  // whole work orders, so each thread stays in created_at order.
                  const comments: WorkOrderComment[] = [];
                  try {
                    for (let i = 0; i < ids.length; i += COMMENT_ID_CHUNK) {
                      const chunk = ids.slice(i, i + COMMENT_ID_CHUNK);
                      comments.push(
                        ...(await paginateAll<WorkOrderComment>((from, to) =>
                          supabase
                            .from("work_order_comments")
                            .select("work_order_id, body, created_at, user_id")
                            .in("work_order_id", chunk)
                            .order("created_at", { ascending: true })
                            .order("id", { ascending: true })
                            .range(from, to)
                        )),
                      );
                    }
                  } catch (commentsError) {
                    // A CSV that quietly omits a column reads as "there were no
                    // comments", and it leaves the app for a spreadsheet where
                    // nobody can tell the difference. Stop rather than export it.
                    console.error("Couldn't read work_order_comments", commentsError);
                    const message = (commentsError as { message?: string } | null)?.message ?? "Please try again.";
                    toast.error("Export cancelled", { description: `Couldn't load request comments: ${message}` });
                    return;
                  }
                  for (const c of comments) {
                    const author = (c.user_id && profileMap.get(c.user_id)) || "Unknown";
                    const when = c.created_at ? format(new Date(c.created_at), "yyyy-MM-dd HH:mm") : "";
                    const line = `[${when}] ${author}: ${c.body || ""}`;
                    const prev = commentsByRequest.get(c.work_order_id);
                    commentsByRequest.set(c.work_order_id, prev ? `${prev}\n${line}` : line);
                  }
                }
                const rows = filtered.map((r) => ({
                  customer: r.customers?.name || "",
                  title: r.title || "",
                  type: r.work_order_type || "",
                  status: r._effectiveStatus || r.status || "",
                  requested_date: r.requested_date || "",
                  scheduled_date: r.scheduled_date || "",
                  scheduled_time: r.scheduled_time || "",
                  assigned_tech: profileMap.get(r.assigned_to) || "",
                  property: formatProperty(resolveProperty(r)),
                  phone: displayPhone(r.customers?.phone),
                  email: r.customers?.email || "",
                  description: r.description || "",
                  original_note: r.notes || "",
                  notes: commentsByRequest.get(r.id) || "",
                  notes_count: commentsByRequest.has(r.id) ? commentsByRequest.get(r.id)!.split("\n").length : 0,
                  created_at: r.created_at ? format(new Date(r.created_at), "yyyy-MM-dd HH:mm") : "",
                  updated_at: r.updated_at ? format(new Date(r.updated_at), "yyyy-MM-dd HH:mm") : "",
                  created_by: profileMap.get(r.created_by) || "",
                  work_order_id: r.id,
                }));
                if (!rows.length) {
                  toast.error("No work orders to export");
                  return;
                }
                const headers = Object.keys(rows[0]) as Array<keyof (typeof rows)[number]>;

                // csvCell also stops a customer name or title that starts with
                // = + - or @ from running as a formula in the spreadsheet; some
                // of this text arrives from the public lead form and the portal.
                const csv = [
                  headers.map(csvCell).join(","),
                  ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(",")),
                ].join("\n");
                const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `work-orders-${format(new Date(), "yyyy-MM-dd")}.csv`;
                a.click();
                URL.revokeObjectURL(url);
                toast.success(`Exported ${rows.length} work orders`);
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
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Triaged ({stats.assessmentCount})
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-destructive" />
              Overdue ({stats.overdueCount})
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              Today ({stats.todayCount})
            </div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-blue-400" />
              Upcoming ({stats.upcomingCount})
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
          <h2 className="text-lg font-extrabold text-heading tracking-normal">
            All work orders <span className="text-muted-foreground font-normal text-sm">({filtered.length} results)</span>
          </h2>

          <div className="flex items-center rounded-full bg-muted overflow-hidden">
            <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-white/60">Status</span>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {workOrderStatusFilterOptions().map(({ value, label }) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center rounded-full bg-muted overflow-hidden">
            <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-white/60">Type</span>
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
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
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search work orders..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-full border border-transparent bg-muted/70 py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/20"
          />
        </div>
      </GradientPanelHeader>

      {/* Mobile card list */}
      <div className="md:hidden space-y-2">
        {isLoading ? (
          <div className="space-y-2">
            {[1,2,3].map(i => <div key={i} className="h-24 rounded-2xl bg-muted animate-pulse" />)}
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-16">
            <Inbox className="h-10 w-10 mx-auto text-muted-foreground/30 mb-3" />
            <p className="text-muted-foreground text-sm">No requests found</p>
          </div>
        ) : (
          visibleRequests.map((req) => {
            const cfg = workOrderListBadge(req._effectiveStatus, req.status);
            const typeCfg = requestTypeConfig[req.work_order_type] || null;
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
                  <span className="truncate">
                    {resolveProperty(req)
                      ? formatProperty(resolveProperty(req))
                      : <span className="text-destructive font-medium">No property linked</span>}
                  </span>
                  <span className="shrink-0 ml-2">{req.scheduled_date ? format(parseDateOnly(req.scheduled_date), "MMM d, yyyy") : "—"}</span>
                </div>
                <div className="text-xs text-muted-foreground">
                  Assigned: {profileMap.get(req.assigned_to) || "—"}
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
              <TableHead className="text-right">Assigned to</TableHead>
              <TableHead className="cursor-pointer select-none text-right" onClick={() => toggleSort("status")}>
                Status <SortIcon col="status" />
              </TableHead>

            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={canBulk ? 8 : 7} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>
            ) : filtered.length === 0 ? (
              <TableRow><TableCell colSpan={canBulk ? 8 : 7} className="text-center py-8 text-muted-foreground">No requests found</TableCell></TableRow>
            ) : (

              visibleRequests.map((req) => {
                const cfg = workOrderListBadge(req._effectiveStatus, req.status);
                const typeCfg = requestTypeConfig[req.work_order_type] || null;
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
                        <p className="text-sm text-muted-foreground">{req.work_order_type || "—"}</p>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[250px] truncate">
                      {resolveProperty(req)
                        ? formatProperty(resolveProperty(req))
                        : <span className="text-destructive font-medium">No property linked</span>}
                    </TableCell>
                    <TableCell className="text-sm">
                      <div>{displayPhone(req.customers?.phone)}</div>
                      <div className="text-muted-foreground">{req.customers?.email || ""}</div>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                      {req.scheduled_date ? format(parseDateOnly(req.scheduled_date), "MMMM d, yyyy") : "—"}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground whitespace-nowrap text-right">
                      {profileMap.get(req.assigned_to) || "—"}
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
