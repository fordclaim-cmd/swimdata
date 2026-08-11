import { useState, useMemo, useCallback } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import PhoneInput from "@/components/PhoneInput";
import { supabase } from "@/integrations/supabase/client";
import { fetchRouteTechs } from "@/lib/route-techs";
import { useAuth } from "@/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { PERMISSION_KEYS } from "@/lib/permission-keys";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Search, Plus, MapPin, ArrowUpDown, ArrowUp, ArrowDown, Filter,
  CheckSquare, ChevronDown, Loader2, Archive, MoreHorizontal, Phone, Mail,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import MobileHeader from "@/components/MobileHeader";
import PageHeader from "@/components/patterns/PageHeader";
import GradientPanelHeader from "@/components/patterns/GradientPanelHeader";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { format, formatDistanceToNow, isToday, isYesterday } from "date-fns";
import React from "react";

interface CustomerWithLocations {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  status: "lead" | "active" | "archived";
  customer_type?: string;
  business_name?: string | null;
  last_activity_at: string | null;
  created_at: string | null;
  locations: {
    id: string;
    name: string;
    address: string;
    city: string | null;
    state: string | null;
    zip: string | null;
    active: boolean;
    assigned_agent_id: string | null;
  }[];
}

type TechFilter = "all" | "assigned" | "unassigned" | string;

type SortKey = "name" | "address" | "email" | "phone" | "status" | "last_activity" | "created_at";
type SortDir = "asc" | "desc";

const statusConfig: Record<string, { label: string; color: string; dot: string }> = {
  lead: { label: "Lead", color: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500" },
  active: { label: "Active", color: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  archived: { label: "Archived", color: "bg-muted text-muted-foreground border-border", dot: "bg-muted-foreground" },
};

function formatLastActivity(dateStr: string | null) {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  if (isToday(d)) return format(d, "h:mm a");
  if (isYesterday(d)) return "Yesterday";
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000);
  if (diffDays < 7) return format(d, "EEE"); // e.g. "Mon"
  return format(d, "MMM d");
}

async function fetchCustomersData(): Promise<CustomerWithLocations[]> {
  const { data, error } = await supabase
    .from("customers")
    .select(
      "id, name, business_name, customer_type, email, phone, status, notes, last_activity_at, created_at, " +
      "locations(id, name, address, city, state, zip, active, assigned_agent_id)"
    )
    .order("name")
    .limit(1000);
  if (error) throw error;
  return (data || []) as unknown as CustomerWithLocations[];
}

const CustomerRow = React.memo(function CustomerRow({
  c, selectedIds, toggleSelect, navigate, techNameById, canBulk,
}: {
  c: CustomerWithLocations;
  selectedIds: Set<string>;
  toggleSelect: (id: string) => void;
  navigate: (path: string) => void;
  techNameById: Map<string, string>;
  canBulk: boolean;
}) {
  const cfg = statusConfig[c.status] || statusConfig.active;
  const streets = (c.locations || []).map((l) => l.address).filter(Boolean) as string[];

  const activeLocs = (c.locations || []).filter((l) => l.active !== false);
  const techIds = Array.from(new Set(activeLocs.map((l) => l.assigned_agent_id).filter(Boolean))) as string[];
  const hasUnassigned = activeLocs.some((l) => !l.assigned_agent_id);
  const techLabel =
    activeLocs.length === 0
      ? "—"
      : techIds.length === 0
      ? "Unassigned"
      : techIds.map((id) => techNameById.get(id) || "Unknown").join(", ") +
        (hasUnassigned ? " +unassigned" : "");
  const techColor =
    activeLocs.length === 0
      ? "bg-muted text-muted-foreground border-border"
      : techIds.length === 0
      ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300"
      : "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300";

  return (
    <TableRow
      className={cn(
        "cursor-pointer hover:bg-muted/40 transition-colors",
        selectedIds.has(c.id) && "bg-primary/5"
      )}
    >
      {canBulk && (
        <TableCell className="px-2 w-10" onClick={(e) => e.stopPropagation()}>
          <Checkbox
            checked={selectedIds.has(c.id)}
            onCheckedChange={() => toggleSelect(c.id)}
          />
        </TableCell>
      )}
      <TableCell className="py-3" onClick={() => navigate(`/customer/${c.id}`)}>
        <div>
          <p className="text-sm font-medium text-foreground">{c.name}</p>
          {c.notes && (
            <p className="text-xs text-muted-foreground truncate max-w-[200px]">{c.notes}</p>
          )}
        </div>
      </TableCell>
      <TableCell className="py-3 text-sm text-muted-foreground" onClick={() => navigate(`/customer/${c.id}`)}>
        {streets.length === 0 ? (
          "—"
        ) : (
          <div className="flex flex-col gap-0.5">
            {streets.map((a, i) => (
              <span key={i}>{a}</span>
            ))}
          </div>
        )}
      </TableCell>
      <TableCell className="py-3 text-sm text-muted-foreground" onClick={() => navigate(`/customer/${c.id}`)}>
        {c.email || "—"}
      </TableCell>
      <TableCell className="py-3 text-sm text-muted-foreground" onClick={() => navigate(`/customer/${c.id}`)}>
        {c.phone || "—"}
      </TableCell>
      <TableCell className="py-3" onClick={() => navigate(`/customer/${c.id}`)}>
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border max-w-[180px] truncate ${techColor}`}>
          {techLabel}
        </span>
      </TableCell>
      <TableCell className="py-3" onClick={() => navigate(`/customer/${c.id}`)}>
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${cfg.color}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
          {cfg.label}
        </span>
      </TableCell>
      <TableCell className="py-3 text-sm text-muted-foreground" onClick={() => navigate(`/customer/${c.id}`)}>
        {c.created_at ? format(new Date(c.created_at), "MMM d, yyyy") : "—"}
      </TableCell>
      <TableCell className="py-3 text-sm text-muted-foreground text-right" onClick={() => navigate(`/customer/${c.id}`)}>
        {formatLastActivity(c.last_activity_at)}
      </TableCell>
    </TableRow>
  );
});

export default function Customers() {
  const { user, isAdmin, isManager } = useAuth();
  const { hasPermission } = usePermissions();
  const canCreateClient = hasPermission(PERMISSION_KEYS.CUSTOMERS_CREATE);
  const canEdit = isAdmin || isManager;
  // Mass/bulk actions (multi-select, select all) are admin-only.
  const canBulk = isAdmin;
  const isTech = !isAdmin && !isManager;
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "lead" | "active" | "archived">("all");
  const [typeFilter, setTypeFilter] = useState<"all" | "residential" | "commercial">("all");
  const [techFilter, setTechFilter] = useState<TechFilter>("all");
  const [routeFilter, setRouteFilter] = useState<"all" | "with" | "without">("all");
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ first_name: "", last_name: "", email: "", phone: "", notes: "", status: "lead" as "lead" | "active" });
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);
  const [archiving, setArchiving] = useState(false);

  const {
    data: customers = [],
    isLoading: loading,
    isError: customersFailed,
    error: customersError,
    refetch: refetchCustomers,
  } = useQuery({
    queryKey: ["customers-with-locations"],
    queryFn: fetchCustomersData,
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const { data: techs = [] } = useQuery({
    queryKey: ["route-techs"],
    queryFn: async () => {
      const rows = await fetchRouteTechs();
      return rows as { user_id: string; full_name: string | null }[];
    },
    staleTime: 5 * 60 * 1000,
  });

  const techNameById = useMemo(() => {
    const m = new Map<string, string>();
    techs.forEach((t) => m.set(t.user_id, t.full_name || "Unknown"));
    return m;
  }, [techs]);

  const assignedTechIds = useMemo(() => {
    const s = new Set<string>();
    customers.forEach((c) =>
      c.locations?.forEach((l) => {
        if (l.active !== false && l.assigned_agent_id) s.add(l.assigned_agent_id);
      })
    );
    return s;
  }, [customers]);

  const { data: routeCustomerIds } = useQuery({
    queryKey: ["customers-with-active-route"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("route_assignments")
        .select("locations!inner(customer_id)")
        .is("end_date", null)
        .eq("active", true)
        .limit(5000);
      if (error) throw error;
      const s = new Set<string>();
      (data as any[] | null)?.forEach((r) => {
        const cid = r?.locations?.customer_id;
        if (cid) s.add(cid as string);
      });
      return s;
    },
    staleTime: 2 * 60 * 1000,
  });

  const { data: customerCounts } = useQuery({
    queryKey: ["customers-counts"],
    queryFn: async () => {
      const [totalRes, archivedRes] = await Promise.all([
        supabase.from("customers").select("id", { count: "exact", head: true }),
        supabase.from("customers").select("id", { count: "exact", head: true }).eq("status", "archived"),
      ]);
      const total = totalRes.count ?? 0;
      const archived = archivedRes.count ?? 0;
      return { total, archived, nonArchived: total - archived };
    },
    staleTime: 5 * 60 * 1000,
  });

  // Stats
  const stats = useMemo(() => {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400000);
    const past30 = customers.filter((c) => new Date(c.last_activity_at || c.notes || 0) >= thirtyDaysAgo || true);
    const newLeads = customers.filter((c) => c.status === "lead" && new Date(c.last_activity_at || 0) >= thirtyDaysAgo).length;
    const newClients = customers.filter((c) => c.status === "active" && new Date(c.last_activity_at || 0) >= thirtyDaysAgo).length;
    const totalClients = customers.filter((c) => c.status !== "archived").length;
    return { newLeads, newClients, totalClients };
  }, [customers]);

  const handleSort = useCallback((key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("asc"); }
  }, [sortKey]);

  const SortIcon = ({ col }: { col: SortKey }) => {
    if (sortKey !== col) return <ArrowUpDown className="h-3 w-3 ml-1 opacity-40" />;
    return sortDir === "asc"
      ? <ArrowUp className="h-3 w-3 ml-1 text-primary" />
      : <ArrowDown className="h-3 w-3 ml-1 text-primary" />;
  };

  // Pre-bucket lowercased search keys once per customers change.
  // Avoids 4× toLowerCase() per row per keystroke.
  const searchable = useMemo(() => {
    return customers.map((c) => ({
      c,
      _name: c.name.toLowerCase(),
      _email: c.email?.toLowerCase() ?? "",
      _phone: c.phone ?? "",
      _business: c.business_name?.toLowerCase() ?? "",
    }));
  }, [customers]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    let result = searchable.filter(({ c, _name, _email, _phone, _business }) => {
      // Techs only see clients with at least one location assigned to them
      if (isTech && user) {
        const hasAssigned = c.locations?.some((l) => l.assigned_agent_id === user.id);
        if (!hasAssigned) return false;
      }
      const matchesSearch = !q || _name.includes(q) || _email.includes(q) || _phone.includes(search) || _business.includes(q);
      const matchesStatus = statusFilter === "all" ? c.status !== "archived" : c.status === statusFilter;
      const matchesType = typeFilter === "all" || (c.customer_type || "residential") === typeFilter;


      let matchesTech = true;
      if (techFilter !== "all") {
        const activeLocs = (c.locations || []).filter((l) => l.active !== false);
        if (techFilter === "assigned") {
          matchesTech = activeLocs.some((l) => !!l.assigned_agent_id);
        } else if (techFilter === "unassigned") {
          matchesTech = activeLocs.length > 0 && activeLocs.some((l) => !l.assigned_agent_id);
        } else {
          matchesTech = activeLocs.some((l) => l.assigned_agent_id === techFilter);
        }
      }

      let matchesRoute = true;
      if (routeFilter !== "all") {
        const onRoute = routeCustomerIds?.has(c.id) ?? false;
        matchesRoute = routeFilter === "with" ? onRoute : !onRoute;
      }

      return matchesSearch && matchesStatus && matchesType && matchesTech && matchesRoute;
    }).map((s) => s.c);

    result = [...result].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name": cmp = a.name.localeCompare(b.name); break;
        case "address": {
          const aAddr = a.locations?.[0]?.address || "";
          const bAddr = b.locations?.[0]?.address || "";
          cmp = aAddr.localeCompare(bAddr);
          break;
        }
        case "email": cmp = (a.email || "").localeCompare(b.email || ""); break;
        case "phone": cmp = (a.phone || "").localeCompare(b.phone || ""); break;
        case "status": cmp = (a.status || "").localeCompare(b.status || ""); break;
        case "last_activity": cmp = new Date(a.last_activity_at || 0).getTime() - new Date(b.last_activity_at || 0).getTime(); break;
        case "created_at": cmp = new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime(); break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

    return result;
  }, [searchable, search, statusFilter, typeFilter, techFilter, routeFilter, routeCustomerIds, sortKey, sortDir, isTech, user]);

  // Distinguishes "your filters hid everything" from "this tenant has no clients yet".
  const hasActiveFilters =
    search.trim() !== "" ||
    statusFilter !== "all" ||
    typeFilter !== "all" ||
    techFilter !== "all" ||
    routeFilter !== "all";

  const { visibleItems: desktopItems, hasMore: desktopHasMore, sentinelRef: desktopSentinel } = useInfiniteScroll(filtered);
  const { visibleItems: mobileItems, hasMore: mobileHasMore, sentinelRef: mobileSentinel } = useInfiniteScroll(filtered);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    if (selectedIds.size === filtered.length && filtered.length > 0) setSelectedIds(new Set());
    else setSelectedIds(new Set(filtered.map((c) => c.id)));
  }, [selectedIds.size, filtered]);

  const handleAdd = async () => {
    const first = addForm.first_name.trim();
    const last = addForm.last_name.trim();
    if (!first && !last) { toast({ title: "First or Last Name required", variant: "destructive" }); return; }
    const { error } = await supabase.from("customers").insert({
      // `name` is auto-synced from first_name/last_name by a DB trigger,
      // but the column is NOT NULL so we still need to send something.
      name: `${first} ${last}`.trim(),
      first_name: first || null,
      last_name: last || null,
      email: addForm.email || null,
      phone: addForm.phone || null,
      notes: addForm.notes || null,
      status: addForm.status,
    } as any);
    if (error) { toast({ title: "Error", description: error.message, variant: "destructive" }); return; }
    toast({ title: "Client added" });
    setShowAdd(false);
    setAddForm({ first_name: "", last_name: "", email: "", phone: "", notes: "", status: "lead" });
    queryClient.invalidateQueries({ queryKey: ["customers-with-locations"] });
  };

  const handleArchiveSelected = async () => {
    setArchiving(true);
    const ids = Array.from(selectedIds);
    const { data: locs } = await supabase.from("locations").select("id").in("customer_id", ids).eq("active", true);
    const locIds = locs?.map((l) => l.id) || [];
    if (locIds.length > 0) {
      await supabase.from("locations").update({ active: false }).in("id", locIds);
      const today = new Date().toISOString().split("T")[0];
      await supabase.from("visits").delete().in("property_id", locIds).gte("scheduled_date", today).in("status", ["scheduled"]);
    }
    // Update customer status to archived
    await supabase.from("customers").update({ status: "archived" } as any).in("id", ids);
    setArchiving(false);
    toast({ title: `${ids.length} client(s) archived` });
    setSelectedIds(new Set());
    setShowArchiveConfirm(false);
    queryClient.invalidateQueries({ queryKey: ["customers-with-locations"] });
  };

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title={`Clients (${filtered.length})`}
        rightActions={canEdit ? (
          <button onClick={() => setShowAdd(true)} className="text-primary-foreground p-1.5 rounded-lg hover:bg-white/10 transition-colors">
            <Plus className="h-5 w-5" />
          </button>
        ) : undefined}
      />

      <div className="p-4 md:p-6 space-y-5 max-w-[1400px] mx-auto">
        {/* Header */}
        <PageHeader
          title="Clients"
          subtitle="Manage your client roster"
          actions={
            <>
              {canCreateClient && (
                <Button onClick={() => setShowAdd(true)} variant="hero" className="gap-2">
                  <Plus className="h-4 w-4" /> New Client
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" className="gap-1">
                    <MoreHorizontal className="h-4 w-4" /> More Actions
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => navigate("/import")}>Import clients</DropdownMenuItem>
                  <DropdownMenuItem>Export clients</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          }
          className="hidden md:flex mb-0"
        />

        {/* Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-1">New leads</h3>
            <p className="text-xs text-muted-foreground mb-3">Past 30 days</p>
            <span className="text-3xl font-extrabold text-foreground">{stats.newLeads}</span>
          </div>
          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-1">New clients</h3>
            <p className="text-xs text-muted-foreground mb-3">Past 30 days</p>
            <span className="text-3xl font-extrabold text-foreground">{stats.newClients}</span>
          </div>
          <div className="rounded-xl glass-panel p-5">
            <h3 className="text-sm font-bold text-card-foreground mb-1">Total new clients</h3>
            <p className="text-xs text-muted-foreground mb-3">Year to date</p>
            <span className="text-3xl font-extrabold text-foreground">{stats.totalClients}</span>
          </div>
        </div>

        {/* Filters row */}
        <GradientPanelHeader className="rounded-xl shadow-md flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-3 overflow-x-auto flex-wrap">
            <h2 className="text-lg font-extrabold text-primary-foreground tracking-tight hidden md:block">
              {statusFilter === "archived" ? "Archived clients" : "All clients"}{" "}
              <span className="text-primary-foreground/70 font-normal text-sm">
                ({filtered.length} {statusFilter === "archived" ? "archived" : "results"}
                {customerCounts && statusFilter !== "archived" ? ` · ${customerCounts.nonArchived} active` : ""})
              </span>
            </h2>

            <div className="flex items-center rounded-full border border-primary-foreground/20 bg-primary-foreground/10 overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-primary-foreground border-r border-primary-foreground/20 bg-primary-foreground/10">Status</span>
              <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-primary-foreground focus:ring-primary-foreground/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="lead">Leads</SelectItem>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="archived">Archived</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center rounded-full border border-primary-foreground/20 bg-primary-foreground/10 overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-primary-foreground border-r border-primary-foreground/20 bg-primary-foreground/10">Type</span>
              <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-primary-foreground focus:ring-primary-foreground/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="residential">Residential</SelectItem>
                  <SelectItem value="commercial">Commercial</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {canEdit && (
              <div className="flex items-center rounded-full border border-primary-foreground/20 bg-primary-foreground/10 overflow-hidden">
                <span className="px-3 py-1.5 text-xs font-semibold text-primary-foreground border-r border-primary-foreground/20 bg-primary-foreground/10">Tech</span>
                <Select value={techFilter} onValueChange={(v) => setTechFilter(v as TechFilter)}>
                  <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[80px] bg-transparent text-primary-foreground focus:ring-primary-foreground/40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="assigned">Assigned</SelectItem>
                    <SelectItem value="unassigned">Unassigned</SelectItem>
                    {techs
                      .filter((t) => assignedTechIds.has(t.user_id))
                      .map((t) => (
                        <SelectItem key={t.user_id} value={t.user_id}>
                          {t.full_name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="flex items-center rounded-full border border-primary-foreground/20 bg-primary-foreground/10 overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-primary-foreground border-r border-primary-foreground/20 bg-primary-foreground/10">Route</span>
              <Select value={routeFilter} onValueChange={(v) => setRouteFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[80px] bg-transparent text-primary-foreground focus:ring-primary-foreground/40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="with">On a route</SelectItem>
                  <SelectItem value="without">Not on a route</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="relative w-full md:w-[220px]">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary-foreground/60" />
            <input
              type="text"
              aria-label="Search clients"
              placeholder="Search clients..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-primary-foreground/20 bg-primary-foreground/10 py-2 pl-9 pr-3 text-sm text-primary-foreground placeholder:text-primary-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary-foreground/40"
            />
          </div>
        </GradientPanelHeader>

        {/* Bulk actions bar */}
        {canBulk && selectedIds.size > 0 && (
          <div className="bg-primary/10 border border-primary/20 rounded-lg px-4 py-2 flex items-center justify-between">
            <span className="text-sm font-medium text-primary">{selectedIds.size} client(s) selected</span>
            <div className="flex items-center gap-2">
              <Button variant="destructive" size="sm" className="text-xs gap-1.5" onClick={() => setShowArchiveConfirm(true)}>
                <Archive className="h-3.5 w-3.5" /> Archive
              </Button>
              <Button variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={() => setSelectedIds(new Set())}>
                Deselect All
              </Button>
            </div>
          </div>
        )}

        {/* Table — desktop */}
        <div className="hidden md:block rounded-xl glass-panel overflow-hidden">
          {loading ? (
            <div className="py-16 flex flex-col items-center gap-3">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Loading clients...</p>
            </div>
          ) : customersFailed ? (
            <QueryErrorState
              variant="inline"
              title="Couldn't load clients"
              error={customersError}
              onRetry={refetchCustomers}
            />
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center">
              <div className="h-16 w-16 rounded-full bg-muted/50 flex items-center justify-center mx-auto mb-3">
                <CheckSquare className="h-7 w-7 text-muted-foreground/40" />
              </div>
              <p className="text-sm font-medium text-muted-foreground">
                {hasActiveFilters ? "No clients match your filters" : "No clients yet"}
              </p>
              <p className="text-xs text-muted-foreground/70 mt-1">
                {hasActiveFilters
                  ? "Try adjusting your search or filters."
                  : "Add your first client to get started."}
              </p>
              {!hasActiveFilters && canCreateClient && (
                <Button onClick={() => setShowAdd(true)} className="mt-4 gap-2">
                  <Plus className="h-4 w-4" /> New Client
                </Button>
              )}
            </div>
          ) : (
            <>
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30">
                  {canBulk && (
                    <TableHead className="w-10 px-2">
                      <Checkbox
                        checked={filtered.length > 0 && selectedIds.size === filtered.length}
                        onCheckedChange={toggleSelectAll}
                      />
                    </TableHead>
                  )}
                  <TableHead className="cursor-pointer select-none" onClick={() => handleSort("name")}>
                    <span className="flex items-center">Name <SortIcon col="name" /></span>
                  </TableHead>
                  <TableHead className="cursor-pointer select-none" onClick={() => handleSort("address")}>
                    <span className="flex items-center">Address <SortIcon col="address" /></span>
                  </TableHead>
                  <TableHead className="cursor-pointer select-none" onClick={() => handleSort("email")}>
                    <span className="flex items-center">Email <SortIcon col="email" /></span>
                  </TableHead>
                  <TableHead className="cursor-pointer select-none" onClick={() => handleSort("phone")}>
                    <span className="flex items-center">Phone <SortIcon col="phone" /></span>
                  </TableHead>
                  <TableHead>Tech</TableHead>
                  <TableHead className="cursor-pointer select-none" onClick={() => handleSort("status")}>
                    <span className="flex items-center">Status <SortIcon col="status" /></span>
                  </TableHead>
                  <TableHead className="cursor-pointer select-none" onClick={() => handleSort("created_at")}>
                    <span className="flex items-center">Date Created <SortIcon col="created_at" /></span>
                  </TableHead>
                  <TableHead className="cursor-pointer select-none text-right" onClick={() => handleSort("last_activity")}>
                    <span className="flex items-center justify-end">Last Activity <SortIcon col="last_activity" /></span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {desktopItems.map((c) => (
                  <CustomerRow
                    key={c.id}
                    c={c}
                    selectedIds={selectedIds}
                    toggleSelect={toggleSelect}
                    navigate={navigate}
                    techNameById={techNameById}
                    canBulk={canBulk}
                  />
                ))}
              </TableBody>
            </Table>
            <ScrollSentinel sentinelRef={desktopSentinel} hasMore={desktopHasMore} visibleCount={desktopItems.length} totalCount={filtered.length} />
            </>
          )}
        </div>

        {/* Mobile card list */}
        <div className="md:hidden space-y-2">
          {loading ? (
            <>
              {[...Array(4)].map((_, i) => (
                <div key={i} className="rounded-2xl glass-panel p-4 animate-pulse">
                  <div className="flex items-start gap-3">
                    <div className="h-9 w-9 rounded-full bg-muted shrink-0" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 bg-muted rounded w-2/3" />
                      <div className="h-3 bg-muted rounded w-1/2" />
                    </div>
                  </div>
                </div>
              ))}
            </>
          ) : customersFailed ? (
            <QueryErrorState
              title="Couldn't load clients"
              error={customersError}
              onRetry={refetchCustomers}
            />
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center">
              <div className="h-16 w-16 rounded-full bg-muted/50 flex items-center justify-center mx-auto mb-3">
                <CheckSquare className="h-7 w-7 text-muted-foreground/40" />
              </div>
              <p className="text-sm font-medium text-muted-foreground">
                {hasActiveFilters ? "No clients match your filters" : "No clients yet"}
              </p>
              <p className="text-xs text-muted-foreground/70 mt-1">
                {hasActiveFilters
                  ? "Try adjusting your search or filters."
                  : "Add your first client to get started."}
              </p>
              {!hasActiveFilters && canCreateClient && (
                <button onClick={() => setShowAdd(true)} className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-primary text-primary-foreground text-sm font-medium">
                  <Plus className="h-4 w-4" /> Add Client
                </button>
              )}
            </div>
          ) : (
            <>
            {mobileItems.map((c) => {
              const cfg = statusConfig[c.status] || statusConfig.active;
              const streets = (c.locations || []).map((l) => l.address).filter(Boolean) as string[];
              const initials = c.name.split(" ").map((n: string) => n[0]).join("").slice(0, 2).toUpperCase();
              const activeLocs = (c.locations || []).filter((l) => l.active !== false);
              const techIds = Array.from(new Set(activeLocs.map((l) => l.assigned_agent_id).filter(Boolean))) as string[];
              const techShort =
                activeLocs.length === 0
                  ? null
                  : techIds.length === 0
                  ? "Unassigned"
                  : techIds.map((id) => techNameById.get(id) || "Unknown").join(", ");
              const techMobileColor =
                techIds.length === 0
                  ? "bg-amber-50 text-amber-700 border-amber-200"
                  : "bg-emerald-50 text-emerald-700 border-emerald-200";
              return (
                <button
                  key={c.id}
                  onClick={() => navigate(`/customer/${c.id}`)}
                  className="w-full text-left rounded-2xl glass-panel p-4 active:bg-muted/50 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="h-9 w-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
                        <span className="text-xs font-bold text-primary">{initials}</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-foreground leading-snug">{c.name}</p>
                        {c.business_name && <p className="text-xs text-muted-foreground truncate">{c.business_name}</p>}
                        {streets.map((a, i) => (
                          <p key={i} className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1 truncate">
                            <MapPin className="h-3 w-3 shrink-0" />{a}
                          </p>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${cfg.color}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
                        {cfg.label}
                      </span>
                      <p className="text-[10px] text-muted-foreground/60">Created {c.created_at ? format(new Date(c.created_at), "MMM d, yyyy") : "—"}</p>
                      <p className="text-[10px] text-muted-foreground/60">{formatLastActivity(c.last_activity_at)}</p>
                    </div>
                  </div>
                  {c.email && (
                    <p className="text-xs text-muted-foreground mt-2 ml-12 flex items-center gap-1 truncate">
                      <Mail className="h-3 w-3 shrink-0" />{c.email}
                    </p>
                  )}
                  {c.phone && (
                    <p className="text-xs text-muted-foreground mt-2 ml-12 flex items-center gap-1">
                      <Phone className="h-3 w-3 shrink-0" />{c.phone}
                    </p>
                  )}
                  {techShort && (
                    <p className="mt-2 ml-12">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${techMobileColor}`}>
                        {techShort}
                      </span>
                    </p>
                  )}
                </button>
              );
            })}
            <ScrollSentinel sentinelRef={mobileSentinel} hasMore={mobileHasMore} visibleCount={mobileItems.length} totalCount={filtered.length} />
            </>
          )}
        </div>
      </div>

      {/* Gold FAB — mobile only */}
      {canEdit && (
        <button
          onClick={() => setShowAdd(true)}
          className="md:hidden fixed bottom-20 right-4 h-14 w-14 rounded-full bg-amber-400 hover:bg-amber-500 active:scale-95 shadow-lg flex items-center justify-center z-40 transition-all"
          aria-label="Add new client"
        >
          <Plus className="h-6 w-6 text-white" />
        </button>
      )}

      {/* Add Client Dialog */}
      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New Client</DialogTitle>
            <DialogDescription>Create a new client record</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-semibold text-muted-foreground">First Name <span className="text-destructive">*</span></Label>
                <Input className="mt-1.5" value={addForm.first_name} onChange={(e) => setAddForm((f) => ({ ...f, first_name: e.target.value }))} placeholder="John" />
              </div>
              <div>
                <Label className="text-xs font-semibold text-muted-foreground">Last Name <span className="text-destructive">*</span></Label>
                <Input className="mt-1.5" value={addForm.last_name} onChange={(e) => setAddForm((f) => ({ ...f, last_name: e.target.value }))} placeholder="Smith" />
              </div>
            </div>
            <div>
              <Label className="text-xs font-semibold text-muted-foreground">Email</Label>
              <Input className="mt-1.5" type="email" value={addForm.email} onChange={(e) => setAddForm((f) => ({ ...f, email: e.target.value }))} placeholder="john@email.com" />
            </div>
            <div>
              <Label className="text-xs font-semibold text-muted-foreground">Phone</Label>
              <PhoneInput className="mt-1.5" value={addForm.phone} onChange={(v) => setAddForm((f) => ({ ...f, phone: v }))} />
            </div>
            <div>
              <Label className="text-xs font-semibold text-muted-foreground">Status</Label>
              <Select value={addForm.status} onValueChange={(v) => setAddForm((f) => ({ ...f, status: v as "lead" | "active" }))}>
                <SelectTrigger className="mt-1.5"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="lead">Lead</SelectItem>
                  <SelectItem value="active">Active</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs font-semibold text-muted-foreground">Notes</Label>
              <Input className="mt-1.5" value={addForm.notes} onChange={(e) => setAddForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Optional notes..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={handleAdd}>Add Client</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Archive Confirm Dialog */}
      <Dialog open={showArchiveConfirm} onOpenChange={setShowArchiveConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive {selectedIds.size} Client(s)</DialogTitle>
            <DialogDescription>
              This will archive the selected client(s) and deactivate all their locations, removing them from routes.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowArchiveConfirm(false)}>Cancel</Button>
            <Button variant="destructive" onClick={handleArchiveSelected} disabled={archiving}>
              {archiving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Archive className="h-4 w-4 mr-1" />}
              Archive
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
