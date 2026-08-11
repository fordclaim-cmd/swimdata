import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { PERMISSION_KEYS } from "@/lib/permission-keys";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { format, subDays, addDays, isAfter, isBefore, startOfDay } from "date-fns";
import {
  Search, Plus, Wrench, DollarSign, Clock, AlertCircle, CheckCircle2,
  Pause, XCircle, CalendarDays, MapPin, User, ArrowDown, ArrowUp,
  CheckSquare, Trash2, Loader2, ArchiveRestore, Trash, Receipt, Check,
  SlidersHorizontal,
} from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import MobileHeader from "@/components/MobileHeader";
import PageHeader from "@/components/patterns/PageHeader";
import GradientPanelHeader from "@/components/patterns/GradientPanelHeader";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import React from "react";
import { fetchRouteTechs } from "@/lib/route-techs";
import { STATUS_BADGE, STATUS_DOT } from "@/lib/status-colors";

const EMPTY_JOB_ID_SET: ReadonlySet<string> = new Set<string>();

// Page through PostgREST results so nothing is silently truncated by a cap.
async function paginateAll<T = any>(
  build: (from: number, to: number) => any,
  pageSize = 1000,
): Promise<T[]> {
  const all: T[] = [];
  let from = 0;
  for (;;) {
    const to = from + pageSize - 1;
    const { data, error } = await build(from, to);
    if (error) throw error;
    const rows = (data as T[]) || [];
    all.push(...rows);
    if (rows.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

type Job = {
  id: string;
  title: string;
  description: string | null;
  customer_id: string | null;
  property_id: string | null;
  assigned_agent_id: string | null;
  job_type: string;
  status: string;
  priority: string;
  scheduled_date: string | null;
  scheduled_time: string | null;
  completed_at: string | null;
  estimated_cost: number | null;
  actual_cost: number | null;
  notes: string | null;
  created_at: string;
  customers?: { name: string } | null;
  locations?: { name: string; address: string } | null;
};

const statusConfig: Record<string, { label: string; color: string; dot: string; icon: any }> = {
  pending: { label: "Pending", color: STATUS_BADGE.warning, dot: STATUS_DOT.warning, icon: Clock },
  scheduled: { label: "Scheduled", color: STATUS_BADGE.info, dot: STATUS_DOT.info, icon: CalendarDays },
  in_progress: { label: "In Progress", color: STATUS_BADGE.primary, dot: STATUS_DOT.primary, icon: Wrench },
  completed: { label: "Completed", color: STATUS_BADGE.success, dot: STATUS_DOT.success, icon: CheckCircle2 },
  cancelled: { label: "Cancelled", color: STATUS_BADGE.neutral, dot: STATUS_DOT.neutral, icon: XCircle },
  on_hold: { label: "On Hold", color: STATUS_BADGE.neutral, dot: STATUS_DOT.neutral, icon: Pause },
};

const jobTypeLabels: Record<string, string> = {
  repair: "Repair",
  service_call: "Service Call",
  sales_call: "Sales Call",
  pool_startup: "Pool Startup",
  weekly_maintenance: "Maintenance",
  biweekly_maintenance: "Bi-Weekly",
  triweekly_maintenance: "Tri-Weekly",
};

type SortKey = "client" | "schedule" | "status" | "total";
type SortDir = "asc" | "desc";

async function fetchJobs(includeDeleted: boolean): Promise<Job[]> {
  return paginateAll<Job>((from, to) => {
    let q = supabase
      .from("jobs")
      .select("*, customers(name), locations(name, address)")
      .order("created_at", { ascending: false })
      .range(from, to);
    if (includeDeleted) q = q.not("deleted_at", "is", null);
    else q = q.is("deleted_at", null);
    return q;
  });
}

async function fetchFormData() {
  const agents = await fetchRouteTechs().then((rows) =>
    rows.map((r) => ({ user_id: r.user_id, full_name: r.full_name })),
  );
  return { agents };
}

const TIME_OPTIONS = Array.from({ length: 28 }, (_, i) => {
  const hour = Math.floor(i / 2) + 6;
  const min = i % 2 === 0 ? "00" : "30";
  const time24 = `${hour.toString().padStart(2, "0")}:${min}`;
  const ampm = hour >= 12 ? "PM" : "AM";
  const h12 = hour > 12 ? hour - 12 : hour === 0 ? 12 : hour;
  return { value: time24, label: `${h12}:${min} ${ampm}` };
});

const MOBILE_STATUS_TABS = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "scheduled", label: "Scheduled" },
  { key: "in_progress", label: "In Progress" },
  { key: "completed", label: "Completed" },
];

function getInitials(name: string) {
  return name
    .split(" ")
    .map((n) => n[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export default function Jobs() {
  const navigate = useNavigate();
  const { user, isAdmin, isManager } = useAuth();
  const { hasPermission } = usePermissions();
  const canCreateJob = hasPermission(PERMISSION_KEYS.JOBS_CREATE);
  const canEdit = isAdmin || isManager;
  // Mass/bulk actions (multi-select, select all) are admin-only.
  const canBulk = isAdmin;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [sortKey, setSortKey] = useState<SortKey>("schedule");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const [statusSearch, setStatusSearch] = useState("");
  const [showMobileSearch, setShowMobileSearch] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const {
    data: jobs = [],
    isLoading: loading,
    isError: jobsFailed,
    error: jobsError,
    refetch: refetchJobs,
  } = useQuery<Job[]>({
    queryKey: ["jobs", showTrash],
    queryFn: () => fetchJobs(showTrash),
    enabled: !!user,
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  // Set of job_id values that already have an invoice linked. Powers the
  // "requires_invoicing" derived status/count.
  const { data: invoicedJobIds, isLoading: invoicedLoading } = useQuery<Set<string>>({
    queryKey: ["jobs", "invoiced-job-ids"],
    queryFn: async () => {
      const rows = await paginateAll<{ job_id: string | null }>((from, to) =>
        supabase
          .from("invoices")
          .select("job_id")
          .not("job_id", "is", null)
          .range(from, to),
      );
      return new Set(rows.map((r) => r.job_id).filter(Boolean) as string[]);
    },
    enabled: !!user,
    staleTime: 60 * 1000,
  });
  const invoicedJobs = invoicedJobIds ?? EMPTY_JOB_ID_SET;

  const { data: formData } = useQuery({
    queryKey: ["jobs-form-data"],
    queryFn: fetchFormData,
    enabled: !!user,
    staleTime: 1000 * 60 * 5,
  });

  const agents = formData?.agents || [];

  // Anchor once per mount — recomputing on every keystroke invalidated the
  // dependent useMemos below.
  const dateAnchors = useMemo(() => {
    const now = new Date();
    const today = startOfDay(now);
    return { now, today, past30: subDays(now, 30), next30: addDays(now, 30) };
  }, []);
  const { today, past30, next30 } = dateAnchors;

  // Shared derived-status predicates so filtering and counting stay in sync.
  // Declared after `today` to avoid the earlier TDZ landmine.
  const isLateJob = useCallback((j: Job) =>
    !!j.scheduled_date &&
    isBefore(new Date(j.scheduled_date + "T23:59:59"), today) &&
    !["completed", "cancelled"].includes(j.status), [today]);
  const isActionRequiredJob = useCallback((j: Job) => ["pending", "on_hold"].includes(j.status), []);
  const isUnscheduledJob = useCallback((j: Job) =>
    !j.scheduled_date && !["completed", "cancelled"].includes(j.status), []);
  const isRequiresInvoicingJob = useCallback((j: Job) =>
    j.status === "completed" && !invoicedJobs.has(j.id), [invoicedJobs]);

  const overviewStats = useMemo(() => {
    return {
      late: jobs.filter(isLateJob).length,
      actionRequired: jobs.filter(isActionRequiredJob).length,
      unscheduled: jobs.filter(isUnscheduledJob).length,
    };
  }, [jobs, isLateJob, isActionRequiredJob, isUnscheduledJob]);

  const recentJobs = useMemo(() => jobs.filter(j => j.scheduled_date && isAfter(new Date(j.scheduled_date + "T00:00:00"), past30) && isBefore(new Date(j.scheduled_date + "T00:00:00"), today)), [jobs, past30, today]);
  const upcomingJobs = useMemo(() => jobs.filter(j => j.scheduled_date && isAfter(new Date(j.scheduled_date + "T00:00:00"), today) && isBefore(new Date(j.scheduled_date + "T00:00:00"), next30)), [jobs, today, next30]);

  const recentTotal = useMemo(() => recentJobs.reduce((s, j) => s + (j.estimated_cost || 0), 0), [recentJobs]);
  const upcomingTotal = useMemo(() => upcomingJobs.reduce((s, j) => s + (j.estimated_cost || 0), 0), [upcomingJobs]);

  // Pre-bucket lowercased search keys to skip N×4 toLowerCase() per keystroke.
  const searchableJobs = useMemo(() => {
    return jobs.map((j) => ({
      j,
      _title: j.title.toLowerCase(),
      _desc: j.description?.toLowerCase() ?? "",
      _cust: j.customers?.name?.toLowerCase() ?? "",
      _addr: j.locations?.address?.toLowerCase() ?? "",
    }));
  }, [jobs]);

  const sortedJobs = useMemo(() => {
    const q = search.toLowerCase();
    let result = searchableJobs.filter(({ j, _title, _desc, _cust, _addr }) => {
      const matchSearch = !q || _title.includes(q) || _desc.includes(q) || _cust.includes(q) || _addr.includes(q);
      let matchStatus: boolean;
      switch (statusFilter) {
        case "all": matchStatus = true; break;
        case "late": matchStatus = isLateJob(j); break;
        case "action_required": matchStatus = isActionRequiredJob(j); break;
        case "unscheduled": matchStatus = isUnscheduledJob(j); break;
        case "requires_invoicing": matchStatus = isRequiresInvoicingJob(j); break;
        default: matchStatus = j.status === statusFilter;
      }
      const matchType = typeFilter === "all" || j.job_type === typeFilter;
      return matchSearch && matchStatus && matchType;
    }).map((s) => s.j);

    result.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "client": cmp = (a.customers?.name || "").localeCompare(b.customers?.name || ""); break;
        case "schedule": cmp = (a.scheduled_date || "9999").localeCompare(b.scheduled_date || "9999"); break;
        case "status": cmp = a.status.localeCompare(b.status); break;
        case "total": cmp = (a.estimated_cost || 0) - (b.estimated_cost || 0); break;
      }
      return sortDir === "desc" ? -cmp : cmp;
    });

    return result;
  }, [searchableJobs, search, statusFilter, typeFilter, sortKey, sortDir, isLateJob, isActionRequiredJob, isUnscheduledJob, isRequiresInvoicingJob]);

  const { visibleItems: visibleJobs, hasMore: jobsHasMore, sentinelRef: jobsSentinel } = useInfiniteScroll(sortedJobs);

  // Distinguishes "your filters hid everything" from "no jobs have been created yet".
  const hasJobFilters = search.trim() !== "" || statusFilter !== "all" || typeFilter !== "all";

  const handleSort = useCallback((key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(key); setSortDir("asc"); }
  }, [sortKey]);

  const SortIcon = ({ col }: { col: SortKey }) => {
    if (sortKey !== col) return <ArrowUp className="h-3 w-3 ml-1 opacity-0 group-hover:opacity-30" />;
    return sortDir === "asc" ? <ArrowUp className="h-3 w-3 ml-1 text-primary" /> : <ArrowDown className="h-3 w-3 ml-1 text-primary" />;
  };

  const invalidateJobs = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["jobs"] });
  }, [queryClient]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    counts.late = jobs.filter(isLateJob).length;
    counts.action_required = jobs.filter(isActionRequiredJob).length;
    counts.unscheduled = jobs.filter(isUnscheduledJob).length;
    counts.requires_invoicing = jobs.filter(isRequiresInvoicingJob).length;
    Object.keys(statusConfig).forEach(k => {
      counts[k] = jobs.filter(j => j.status === k).length;
    });
    return counts;
  }, [jobs, isLateJob, isActionRequiredJob, isUnscheduledJob, isRequiresInvoicingJob]);


  const toggleSelectJob = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const allVisibleSelected = useMemo(
    () => sortedJobs.length > 0 && sortedJobs.every((j) => selectedIds.has(j.id)),
    [sortedJobs, selectedIds],
  );

  const toggleSelectAllJobs = useCallback(() => {
    const allSelected = allVisibleSelected;
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(sortedJobs.map(j => j.id)));
    }
  }, [allVisibleSelected, sortedJobs]);

  // Clear stale bulk selection when filters change so bulk actions can't hit
  // rows that are no longer visible.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [search, statusFilter, typeFilter, showTrash]);

  const handleBulkDeleteJobs = async () => {
    if (showTrash && deleteConfirmText.toLowerCase() !== "delete") return;
    setBulkDeleting(true);
    const ids = Array.from(selectedIds);
    if (showTrash) {
      // Collect linked location_photos storage paths before hard-deleting so we can
      // best-effort clean the storage bucket after the DB delete succeeds.
      const { data: linkedPhotos } = await supabase
        .from("location_photos")
        .select("photo_url")
        .in("job_id", ids);
      const { error } = await supabase.from("jobs").delete().in("id", ids);
      setBulkDeleting(false);
      if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
      const paths = (linkedPhotos || []).map((p: any) => p.photo_url).filter(Boolean);
      if (paths.length) {
        const { removeStoredPaths } = await import("@/lib/storage-utils");
        removeStoredPaths(paths).catch(() => {});
      }
      toast({ title: `${ids.length} job(s) permanently deleted` });
    } else {
      const { error } = await supabase.from("jobs").update({ deleted_at: new Date().toISOString() } as any).in("id", ids);
      setBulkDeleting(false);
      if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
      toast({ title: `${ids.length} job(s) moved to trash` });
    }
    setSelectedIds(new Set());
    setShowDeleteConfirm(false);
    setDeleteConfirmText("");
    invalidateJobs();
  };

  const handleRestoreJobs = async () => {
    if (restoring) return;
    const ids = Array.from(selectedIds);
    setRestoring(true);
    const { error } = await supabase.from("jobs").update({ deleted_at: null } as any).in("id", ids);
    setRestoring(false);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: `${ids.length} job(s) restored` });
    setSelectedIds(new Set());
    invalidateJobs();
  };

  const isLate = (job: Job) => job.scheduled_date && isBefore(new Date(job.scheduled_date + "T23:59:59"), today) && !["completed", "cancelled"].includes(job.status);

  // ─── Priority dot colors ───────────────────────────────────────
  const priorityDot: Record<string, string> = {
    urgent: "bg-destructive",
    high: "bg-amber-500",
    normal: "bg-muted-foreground",
    low: "bg-muted-foreground/50",
  };

  return (
    <div className="min-h-screen bg-background pb-20">

      {/* ── Mobile sticky header ─────────────────────────────────── */}
      <MobileHeader
        title="Jobs"
        rightActions={
          <div className="flex items-center gap-1">
            {/* count badge */}
            <span className="inline-flex items-center justify-center rounded-full bg-white/20 px-2 py-0.5 text-[11px] font-bold text-primary-foreground min-w-[22px]">
              {sortedJobs.length}
            </span>
            {/* search toggle */}
            <button
              aria-label="Search"
              onClick={() => setShowMobileSearch(v => !v)}
              className={`p-2 rounded-xl transition-colors ${showMobileSearch ? "bg-white/20" : "hover:bg-white/10 active:bg-white/20"}`}
            >
              <Search className="h-[18px] w-[18px] text-primary-foreground" strokeWidth={2.5} />
            </button>
            {/* filter popover */}
            <Popover open={statusPopoverOpen} onOpenChange={setStatusPopoverOpen}>
              <PopoverTrigger asChild>
                <button
                  aria-label="Filter"
                  className={`p-2 rounded-xl transition-colors relative hover:bg-white/10 active:bg-white/20 ${statusFilter !== "all" ? "bg-white/20" : ""}`}
                >
                  <SlidersHorizontal className="h-[18px] w-[18px] text-primary-foreground" strokeWidth={2.5} />
                  {statusFilter !== "all" && (
                    <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[hsl(var(--gold,45_93%_47%))]" />
                  )}
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-64 p-0" align="end">
                <div className="p-2 border-b border-border">
                  <Input
                    placeholder="Search statuses"
                    value={statusSearch}
                    onChange={(e) => setStatusSearch(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto py-1">
                  {[
                    { key: "late", label: "Late", dot: "bg-destructive" },
                    { key: "requires_invoicing", label: "Requires Invoicing", dot: "bg-amber-500" },
                    { key: "action_required", label: "Action Required", dot: "bg-amber-500" },
                    { key: "unscheduled", label: "Unscheduled", dot: "bg-amber-400" },
                    ...Object.entries(statusConfig).map(([k, v]) => ({ key: k, label: v.label, dot: v.dot })),
                  ]
                    .filter(s => s.label.toLowerCase().includes(statusSearch.toLowerCase()))
                    .map((s) => (
                      <button
                        key={s.key}
                        className="flex items-center justify-between w-full px-3 py-2.5 text-sm hover:bg-muted/50 transition-colors"
                        onClick={() => {
                          setStatusFilter(s.key === statusFilter ? "all" : s.key);
                          setStatusPopoverOpen(false);
                          setStatusSearch("");
                        }}
                      >
                        <span className="flex items-center gap-2">
                          <span className={`h-2 w-2 rounded-full ${s.dot}`} />
                          <span className="text-foreground">{s.label} ({statusCounts[s.key] || 0})</span>
                        </span>
                        {statusFilter === s.key && <Check className="h-4 w-4 text-foreground" />}
                      </button>
                    ))}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        }
      />

      {/* ── Mobile collapsible search bar ────────────────────────── */}
      {showMobileSearch && (
        <div className="md:hidden px-4 py-2 bg-background border-b border-border sticky top-[calc(2rem+env(safe-area-inset-top))] z-40">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              type="text"
              placeholder="Search jobs…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-10 rounded-xl text-sm"
            />
          </div>
        </div>
      )}

      {/* ── Mobile status tab chips ───────────────────────────────── */}
      <div className="md:hidden sticky z-30 bg-background border-b border-border"
           style={{ top: showMobileSearch ? "calc(2rem + env(safe-area-inset-top) + 52px)" : "calc(2rem + env(safe-area-inset-top))" }}>
        <div className="flex items-center gap-2 overflow-x-auto px-4 py-2 no-scrollbar">
          {MOBILE_STATUS_TABS.map((tab) => {
            // Use jobs.length as the "all" count so it matches the un-filtered
            // sibling tabs (which all reference statusCounts / jobs).
            const count = tab.key === "all" ? jobs.length : (statusCounts[tab.key] || 0);
            const active = statusFilter === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => setStatusFilter(tab.key)}
                className={`flex-shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors whitespace-nowrap min-h-[36px] ${
                  active
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-card text-muted-foreground border-border hover:bg-muted/50"
                }`}
              >
                {tab.label}
                <span className={`inline-flex items-center justify-center rounded-full text-[10px] font-bold min-w-[18px] h-[18px] px-1 ${
                  active ? "bg-white/20 text-primary-foreground" : "bg-muted text-muted-foreground"
                }`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Mobile card list ─────────────────────────────────────── */}
      <div className="md:hidden px-4 pt-3 pb-28 space-y-2">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-primary/40" />
            <p className="text-sm text-muted-foreground">Loading jobs…</p>
          </div>
        ) : jobsFailed ? (
          <QueryErrorState
            title={showTrash ? "Couldn't load deleted jobs" : "Couldn't load jobs"}
            error={jobsError}
            onRetry={refetchJobs}
          />
        ) : sortedJobs.length === 0 ? (
          /* Empty state */
          <div className="flex flex-col items-center justify-center py-16 gap-4 text-center">
            <div className="rounded-2xl bg-muted/50 p-5">
              <Wrench className="h-10 w-10 text-muted-foreground/40" strokeWidth={2.5} />
            </div>
            <div>
              <p className="text-base font-semibold text-foreground">
                {showTrash ? "Trash is empty" : hasJobFilters ? "No jobs match your filters" : "No jobs yet"}
              </p>
              <p className="text-sm text-muted-foreground mt-1">
                {showTrash
                  ? "Deleted jobs will appear here."
                  : hasJobFilters
                  ? "Try a different status, type, or search term."
                  : "Create your first job to get started."}
              </p>
            </div>
            {!showTrash && !hasJobFilters && canEdit && (
              <Button
                onClick={() => navigate("/jobs/new")}
                className="gap-2 rounded-xl h-11 px-6 bg-primary text-primary-foreground"
              >
                <Plus className="h-4 w-4" strokeWidth={2.5} />
                New Job
              </Button>
            )}
          </div>
        ) : (
          visibleJobs.map((job) => {
            const sc = statusConfig[job.status] || statusConfig.pending;
            const late = isLate(job);
            const assignedAgent = agents.find(a => a.user_id === job.assigned_agent_id);

            // Priority dot
            const pDot = priorityDot[job.priority] ?? priorityDot.normal;

            // Format time
            let timeLabel = "";
            if (job.scheduled_time) {
              const [h, m] = job.scheduled_time.split(":").map(Number);
              const ampm = h >= 12 ? "PM" : "AM";
              const h12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
              timeLabel = `${h12}:${m.toString().padStart(2, "0")} ${ampm}`;
            }

            return (
              <button
                key={job.id}
                onClick={() => navigate(`/jobs/${job.id}`)}
                className="w-full text-left rounded-2xl glass-panel p-4 active:bg-muted/40 transition-colors shadow-sm"
              >
                {/* Row 1: priority dot + title + status pill */}
                <div className="flex items-start gap-2.5">
                  {/* priority dot */}
                  <span className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${pDot}`} />
                  {/* title */}
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-card-foreground leading-snug truncate">{job.title}</p>
                  </div>
                  {/* status pill */}
                  <span className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                    late ? "bg-destructive/10 text-destructive border-destructive/30" : (
                      job.status === "completed"
                        ? "bg-[hsl(var(--success)/0.08)] text-[hsl(var(--success))] border-[hsl(var(--success)/0.2)]"
                        : sc.color
                    )
                  }`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${late ? "bg-destructive" : sc.dot}`} />
                    {late ? "Late" : sc.label}
                  </span>
                </div>

                {/* Row 2: customer / location */}
                <div className="mt-2 ml-4.5 space-y-1">
                  {job.customers?.name && (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <User className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} />
                      <span className="truncate">{job.customers.name}</span>
                    </div>
                  )}
                  {job.locations?.address && (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <MapPin className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} />
                      <span className="truncate">{job.locations.address}</span>
                    </div>
                  )}
                </div>

                {/* Row 3: date+time chip + tech avatar */}
                <div className="mt-3 ml-4.5 flex items-center justify-between">
                  {/* date + time chip */}
                  {job.scheduled_date ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-muted/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                      <CalendarDays className="h-3.5 w-3.5" strokeWidth={2.5} />
                      {format(new Date(job.scheduled_date + "T12:00:00"), "MMM d, yyyy")}
                      {timeLabel && <span className="text-foreground/70"> · {timeLabel}</span>}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-600 border border-amber-200">
                      <Clock className="h-3.5 w-3.5" strokeWidth={2.5} />
                      Unscheduled
                    </span>
                  )}

                  {/* assigned tech avatar */}
                  {assignedAgent && (
                    <div
                      className="h-7 w-7 rounded-full bg-primary/10 border-2 border-primary/20 flex items-center justify-center shrink-0"
                      title={assignedAgent.full_name}
                    >
                      <span className="text-[10px] font-bold text-primary">
                        {getInitials(assignedAgent.full_name || "?")}
                      </span>
                    </div>
                  )}
                </div>
              </button>
            );
          })
        )}
        {/* Infinite scroll sentinel */}
        {!loading && sortedJobs.length > 0 && (
          <ScrollSentinel sentinelRef={jobsSentinel} hasMore={jobsHasMore} visibleCount={visibleJobs.length} totalCount={sortedJobs.length} />
        )}
      </div>

      {/* ── Mobile FAB ───────────────────────────────────────────── */}
      {canEdit && (
        <button
          onClick={() => navigate("/jobs/new")}
          className="md:hidden fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-5 z-40 h-14 w-14 rounded-2xl pool-gradient-gold text-gold-foreground shadow-lg flex items-center justify-center active:scale-95 transition-transform"
          aria-label="New Job"
        >
          <Plus className="h-6 w-6" strokeWidth={2.5} />
        </button>
      )}

      {/* ══════════════════════════════════════════════════════════
          DESKTOP LAYOUT  (hidden on mobile)
         ══════════════════════════════════════════════════════════ */}
      <div className="hidden md:block p-6 space-y-6 max-w-[1400px] mx-auto">
        {/* Header */}
        <PageHeader
          title="Jobs"
          subtitle="Scheduled and unscheduled work"
          className="mb-0"
          actions={canEdit && canCreateJob ? (
            <Button onClick={() => navigate("/jobs/new")} variant="hero" className="gap-2">
              <Plus className="h-4 w-4" /> New Job
            </Button>
          ) : undefined}
        />

        {/* Summary Cards */}
        <div className="grid grid-cols-3 gap-4 mb-8">
          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-3">Overview</h3>
            <div className="space-y-1.5">
              {[
                { color: "bg-destructive", label: `Late (${overviewStats.late})` },
                { color: "bg-amber-500", label: `Action Required (${overviewStats.actionRequired})` },
                { color: "bg-amber-400", label: `Unscheduled (${overviewStats.unscheduled})` },
                {
                  color: "bg-emerald-500",
                  label: `Requires Invoicing (${invoicedLoading ? "—" : (statusCounts.requires_invoicing || 0)})`,
                },
              ].map((item) => (
                <div key={item.label} className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span className={`h-2 w-2 rounded-full ${item.color} shrink-0`} />
                  {item.label}
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-1">Recent Jobs</h3>
            <p className="text-xs text-muted-foreground mb-3">Past 30 days</p>
            <span className="text-3xl font-extrabold text-foreground">{recentJobs.length}</span>
            <p className="text-sm text-muted-foreground mt-1">${recentTotal.toLocaleString(undefined, { minimumFractionDigits: 0 })}</p>
          </div>

          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-1">Jobs Scheduled</h3>
            <p className="text-xs text-muted-foreground mb-3">Next 30 days</p>
            <span className="text-3xl font-extrabold text-foreground">{upcomingJobs.length}</span>
            <p className="text-sm text-muted-foreground mt-1">${upcomingTotal.toLocaleString(undefined, { minimumFractionDigits: 0 })}</p>
          </div>
        </div>

        <GradientPanelHeader className="rounded-xl shadow-md space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-extrabold text-primary-foreground tracking-tight">
              {showTrash ? "Trash" : "All jobs"} <span className="text-primary-foreground/70 font-normal text-sm">({sortedJobs.length} results)</span>
            </h2>
            {isAdmin && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => { setShowTrash(v => !v); setSelectedIds(new Set()); }}
                className="h-8 text-xs gap-1.5 border-primary-foreground/30 bg-primary-foreground/10 text-primary-foreground hover:bg-primary-foreground/20 hover:text-primary-foreground"
              >
                <Trash className="h-3.5 w-3.5" />
                {showTrash ? "Back to Jobs" : "Trash"}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Popover>
              <PopoverTrigger asChild>
                <div className="flex items-center rounded-full border border-primary-foreground/20 bg-primary-foreground/10 overflow-hidden cursor-pointer">
                  <span className="px-3 py-1.5 text-xs font-semibold text-primary-foreground border-r border-primary-foreground/20 bg-primary-foreground/10">Status</span>
                  <span className="px-3 py-1.5 text-xs font-medium text-primary-foreground">
                    {statusFilter === "all" ? "All" : (statusConfig[statusFilter]?.label || statusFilter)}
                  </span>
                </div>
              </PopoverTrigger>
              <PopoverContent className="w-64 p-0" align="start">
                <div className="p-2 border-b border-border">
                  <Input
                    placeholder="Search statuses"
                    value={statusSearch}
                    onChange={(e) => setStatusSearch(e.target.value)}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto py-1">
                  {[
                    { key: "late", label: "Late", dot: "bg-destructive" },
                    { key: "requires_invoicing", label: "Requires Invoicing", dot: "bg-amber-500" },
                    { key: "action_required", label: "Action Required", dot: "bg-amber-500" },
                    { key: "unscheduled", label: "Unscheduled", dot: "bg-amber-400" },
                    ...Object.entries(statusConfig).map(([k, v]) => ({ key: k, label: v.label, dot: v.dot })),
                  ]
                    .filter(s => s.label.toLowerCase().includes(statusSearch.toLowerCase()))
                    .map((s) => (
                      <button
                        key={s.key}
                        className="flex items-center justify-between w-full px-3 py-2 text-sm hover:bg-muted/50 transition-colors"
                        onClick={() => {
                          setStatusFilter(s.key === statusFilter ? "all" : s.key);
                          setStatusSearch("");
                        }}
                      >
                        <span className="flex items-center gap-2">
                          <span className={`h-2 w-2 rounded-full ${s.dot}`} />
                          <span className="text-foreground">{s.label} ({statusCounts[s.key] || 0})</span>
                        </span>
                        {statusFilter === s.key && <Check className="h-4 w-4 text-foreground" />}
                      </button>
                    ))}
                </div>
              </PopoverContent>
            </Popover>

            <div className="flex items-center rounded-full border border-primary-foreground/20 bg-primary-foreground/10 overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-primary-foreground border-r border-primary-foreground/20 bg-primary-foreground/10">Job Type</span>
              <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-primary-foreground focus:ring-primary-foreground/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  {Object.entries(jobTypeLabels).map(([k, v]) => (
                    <SelectItem key={k} value={k}>{v}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="relative ml-auto">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary-foreground/60" />
              <input
                type="text"
                placeholder="Search jobs..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-[220px] rounded-lg border border-primary-foreground/20 bg-primary-foreground/10 py-2 pl-9 pr-3 text-sm text-primary-foreground placeholder:text-primary-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary-foreground/40"
              />
            </div>
          </div>
        </GradientPanelHeader>

        {/* Selection bar */}
        {canBulk && (
          <div className="mb-3 flex items-center gap-3">
            <Button size="sm" variant="outline" onClick={toggleSelectAllJobs} className="h-8 text-xs">
              <CheckSquare className="mr-1 h-3.5 w-3.5" />
              {allVisibleSelected ? "Deselect All" : "Select All"}
            </Button>
            {selectedIds.size > 0 && (
              <div className="flex items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2">
                <span className="text-sm font-medium text-destructive">{selectedIds.size} selected</span>
                {showTrash && isAdmin && (
                  <Button size="sm" variant="default" onClick={handleRestoreJobs} disabled={restoring}>
                    {restoring
                      ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      : <ArchiveRestore className="mr-1 h-3.5 w-3.5" />}
                    Restore
                  </Button>
                )}
                {isAdmin && (
                  <Button size="sm" variant="destructive" onClick={() => setShowDeleteConfirm(true)}>
                    <Trash2 className="mr-1 h-3.5 w-3.5" /> {showTrash ? "Delete Forever" : "Delete"}
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setSelectedIds(new Set())}>
                  Deselect All
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Jobs Table */}
        <div className="rounded-xl glass-panel overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30">
                {canBulk && (
                  <TableHead className="w-10">
                    <Checkbox
                      checked={allVisibleSelected}
                      onCheckedChange={toggleSelectAllJobs}
                      aria-label="Select all jobs"
                    />
                  </TableHead>
                )}
                <TableHead
                  className="cursor-pointer select-none hover:text-foreground group"
                  onClick={() => handleSort("client")}
                  aria-sort={sortKey === "client" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button type="button" className="flex items-center" aria-label="Sort by client">
                    Client <SortIcon col="client" />
                  </button>
                </TableHead>
                <TableHead>Job</TableHead>
                <TableHead>Property</TableHead>
                <TableHead
                  className="cursor-pointer select-none hover:text-foreground group"
                  onClick={() => handleSort("schedule")}
                  aria-sort={sortKey === "schedule" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button type="button" className="flex items-center" aria-label="Sort by schedule">
                    Schedule <SortIcon col="schedule" />
                  </button>
                </TableHead>
                <TableHead
                  className="cursor-pointer select-none hover:text-foreground group"
                  onClick={() => handleSort("status")}
                  aria-sort={sortKey === "status" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button type="button" className="flex items-center" aria-label="Sort by status">
                    Status <SortIcon col="status" />
                  </button>
                </TableHead>
                <TableHead
                  className="cursor-pointer select-none hover:text-foreground group text-right"
                  onClick={() => handleSort("total")}
                  aria-sort={sortKey === "total" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button type="button" className="flex items-center justify-end w-full" aria-label="Sort by total">
                    Total <SortIcon col="total" />
                  </button>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={canBulk ? 7 : 6} className="text-center text-muted-foreground py-12">Loading...</TableCell></TableRow>
              ) : jobsFailed ? (
                <TableRow><TableCell colSpan={canBulk ? 7 : 6} className="p-0">
                  <QueryErrorState
                    variant="inline"
                    title={showTrash ? "Couldn't load deleted jobs" : "Couldn't load jobs"}
                    error={jobsError}
                    onRetry={refetchJobs}
                  />
                </TableCell></TableRow>
              ) : sortedJobs.length === 0 ? (
                <TableRow><TableCell colSpan={canBulk ? 7 : 6} className="text-center py-12">
                  <Wrench className="mx-auto h-8 w-8 text-muted-foreground/40 mb-2" />
                  <p className="text-sm font-medium text-foreground">
                    {showTrash ? "Trash is empty" : hasJobFilters ? "No jobs match your filters" : "No jobs yet"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {showTrash
                      ? "Deleted jobs will appear here."
                      : hasJobFilters
                      ? "Try a different status, type, or search term."
                      : "Create your first job to get started."}
                  </p>
                  {!showTrash && !hasJobFilters && canEdit && (
                    <Button variant="outline" className="mt-3" onClick={() => navigate("/jobs/new")}>Create First Job</Button>
                  )}
                </TableCell></TableRow>
              ) : (
                visibleJobs.map((job) => {
                  const sc = statusConfig[job.status] || statusConfig.pending;
                  const late = isLate(job);
                  return (
                    <TableRow
                      key={job.id}
                      className={`cursor-pointer hover:bg-muted/30 transition-colors ${selectedIds.has(job.id) ? "bg-accent/50" : ""}`}
                      onClick={() => navigate(`/jobs/${job.id}`)}
                    >
                      {canBulk && (
                        <TableCell className="px-2" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            checked={selectedIds.has(job.id)}
                            onCheckedChange={() => toggleSelectJob(job.id)}
                            aria-label={`Select job ${job.title}`}
                          />
                        </TableCell>
                      )}
                      <TableCell className="font-semibold text-card-foreground max-w-[180px]">
                        <span className="truncate block">{job.customers?.name || "—"}</span>
                      </TableCell>
                      <TableCell>
                        <div>
                          <p className="text-sm font-medium text-card-foreground">{job.title}</p>
                          <p className="text-xs text-muted-foreground">{jobTypeLabels[job.job_type] || job.job_type}</p>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground max-w-[200px]">
                        <span className="truncate block">{job.locations?.address || "—"}</span>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {job.scheduled_date
                          ? format(new Date(job.scheduled_date + "T12:00:00"), "MMMM d, yyyy")
                          : <span className="text-amber-500 text-xs font-medium">Unscheduled</span>}
                      </TableCell>
                      <TableCell>
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${late ? "bg-destructive/10 text-destructive border-destructive/30" : sc.color}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${late ? "bg-destructive" : sc.dot}`} />
                          {late ? "Late" : sc.label}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-medium text-card-foreground whitespace-nowrap">
                        ${(job.estimated_cost || 0).toFixed(2)}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
          <ScrollSentinel sentinelRef={jobsSentinel} hasMore={jobsHasMore} visibleCount={visibleJobs.length} totalCount={sortedJobs.length} />
        </div>
      </div>


      {/* Bulk Delete Confirmation Dialog */}
      <Dialog open={showDeleteConfirm} onOpenChange={(open) => { setShowDeleteConfirm(open); if (!open) setDeleteConfirmText(""); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-destructive">{showTrash ? "Permanently Delete" : "Delete"} {selectedIds.size} Job(s)</DialogTitle>
            <DialogDescription>
              {showTrash
                ? "This will permanently delete the selected job(s). This action cannot be undone."
                : "The selected job(s) will be moved to trash. You can restore them later from the Trash view."}
            </DialogDescription>
          </DialogHeader>
          {showTrash ? (
            <div className="py-2">
              <Label className="text-xs font-semibold text-muted-foreground">Type "delete" to confirm</Label>
              <Input
                className="mt-1.5"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder='Type "delete" here...'
                autoFocus
              />
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowDeleteConfirm(false); setDeleteConfirmText(""); }}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={handleBulkDeleteJobs}
              disabled={(showTrash && deleteConfirmText.toLowerCase() !== "delete") || bulkDeleting}
            >
              {bulkDeleting ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Trash2 className="h-4 w-4 mr-1" />}
              {showTrash ? "Delete Forever" : "Move to Trash"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
