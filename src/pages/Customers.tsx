import { useState, useMemo, useCallback } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import PhoneInput from "@/components/PhoneInput";
import { supabase } from "@/integrations/supabase/client";
// `locations` is a compat view writable only via an INSTEAD OF trigger, which the
// type generator does not model. See writable-views.ts for the proof.
import { supabaseWritableViews } from "@/integrations/supabase/writable-views";
import { paginateAll } from "@/lib/paginate";
import { fetchRouteTechs } from "@/lib/route-techs";
import { useAuth } from "@/hooks/useAuth";
import { usePermissions } from "@/hooks/usePermissions";
import { PERMISSION_KEYS } from "@/lib/permission-keys";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Search, Plus, MapPin, ArrowUpDown, ArrowUp, ArrowDown, Filter,
  CheckSquare, ChevronDown, Loader2, Archive, MoreHorizontal, Phone,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { csvCell } from "@/lib/csv";
import MobileHeader from "@/components/MobileHeader";
import ArchiveCustomerDialog from "@/components/ArchiveCustomerDialog";
import LeadCreatePanel from "@/components/LeadCreatePanel";
import { archiveCustomers } from "@/lib/archive-customer";
import PageHeader from "@/components/patterns/PageHeader";
import GradientPanelHeader from "@/components/patterns/GradientPanelHeader";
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
import { toDateOnlyString } from "@/lib/date-only";
import { coordsFor } from "@/lib/geocode";
import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { saveCsv } from "@/lib/save-file";
import QueryErrorState from "@/components/patterns/QueryErrorState";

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

type CustomerRecord = Omit<CustomerWithLocations, "locations">;
type PropertyRecord = CustomerWithLocations["locations"][number];

/** Shared empty array so a customer with no properties keeps a stable identity. */
const NO_PROPERTIES: PropertyRecord[] = [];

/**
 * The client list and its properties are fetched SIDE BY SIDE, not as one
 * embedded join, and the split is the whole performance story of this page.
 *
 * Measured against the 1503-client tenant: asking PostgREST for
 * `customers(..., locations(...))` costs 1419ms for a 1000-row page -- and
 * 731ms for a SIXTY-row page. The price is the embedding, not the row count,
 * so shrinking the page (server-side pagination) would have bought almost
 * nothing. The same rows as two narrow reads are 336ms for all 1503 clients
 * and 951ms for all 1483 properties, and the two run at the same time.
 *
 * Splitting them also decides when the table paints. Name, phone, status and
 * the two date columns come from the clients read alone, so the list is on
 * screen while the properties are still in flight, and the Address and Tech
 * cells fill in behind it -- rather than every column waiting on the slowest
 * join in the page.
 */
async function fetchCustomerRecords(): Promise<CustomerRecord[]> {
  const data = await paginateAll<any>((from, to) =>
    supabase
      .from("customers")
      .select(
        "id, name, business_name, customer_type, email, phone, status, notes, last_activity_at, created_at"
      )
      .order("name")
      // 292 of these names are shared with another customer, so name alone
      // cannot decide where one page ends and the next begins.
      .order("id")
      .range(from, to)
  );
  return data as unknown as CustomerRecord[];
}

async function fetchPropertiesByCustomer(): Promise<Map<string, PropertyRecord[]>> {
  const rows = await paginateAll<any>((from, to) =>
    supabase
      .from("locations")
      .select("id, name, address, city, state, zip, active, assigned_agent_id, customer_id")
      // The primary key is the only unique column here, and range paging needs
      // one -- the row order itself does not matter, the grouping below is
      // keyed by customer.
      .order("id")
      .range(from, to)
  );
  const byCustomer = new Map<string, PropertyRecord[]>();
  for (const { customer_id, ...loc } of rows) {
    if (!customer_id) continue;
    const list = byCustomer.get(customer_id);
    if (list) list.push(loc as PropertyRecord);
    else byCustomer.set(customer_id, [loc as PropertyRecord]);
  }
  return byCustomer;
}

const CustomerRow = React.memo(function CustomerRow({
  c, selectedIds, toggleSelect, navigate, techNameById, canBulk, propertiesLoaded,
}: {
  c: CustomerWithLocations;
  selectedIds: Set<string>;
  toggleSelect: (id: string) => void;
  navigate: (path: string) => void;
  techNameById: Map<string, string>;
  canBulk: boolean;
  /**
   * False while the properties read is still in flight. The two cells below are
   * the only ones that depend on it, and an em dash in them would claim "this
   * client has no property" -- which is a different statement from "we do not
   * know yet". They hold an ellipsis until the answer is real.
   */
  propertiesLoaded: boolean;
}) {
  const cfg = statusConfig[c.status] || statusConfig.active;
  const streets = (c.locations || []).map((l) => l.address).filter(Boolean) as string[];

  const activeLocs = (c.locations || []).filter((l) => l.active !== false);
  const techIds = Array.from(new Set(activeLocs.map((l) => l.assigned_agent_id).filter(Boolean))) as string[];
  const hasUnassigned = activeLocs.some((l) => !l.assigned_agent_id);
  const techLabel =
    !propertiesLoaded
      ? "…"
      : activeLocs.length === 0
      ? "—"
      : techIds.length === 0
      ? "Unassigned"
      : techIds.map((id) => techNameById.get(id) || "Unknown").join(", ") +
        (hasUnassigned ? " +unassigned" : "");
  const techColor =
    !propertiesLoaded || activeLocs.length === 0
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
        {!propertiesLoaded ? (
          "…"
        ) : streets.length === 0 ? (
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
  const { user, isAdmin, isManager, isOffice, isReporter } = useAuth();
  const { hasPermission } = usePermissions();
  const canCreateClient = hasPermission(PERMISSION_KEYS.CUSTOMERS_CREATE);
  const canEdit = isAdmin || isManager;
  // Mass/bulk actions (multi-select, select all) are admin-only.
  const canBulk = isAdmin;
  // Only technicians are limited to the clients on their route. Office and
  // read-only seats see the company's clients; they hold no route, so the
  // technician fence left them an empty list.
  const isTech = !isAdmin && !isManager && !isOffice && !isReporter;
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
  const [showNoTechWarn, setShowNoTechWarn] = useState(false);
  // Inline route assignment fields shown when the new client is saved as "active".
  const [addRoute, setAddRoute] = useState({ address: "", city: "", state: "FL", zip: "", day_of_week: 1, tech_id: "" });
  const [addSaving, setAddSaving] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showArchiveConfirm, setShowArchiveConfirm] = useState(false);
  const [archiving, setArchiving] = useState(false);

  // Both keys sit UNDER ["customers-with-locations"], which is what every
  // existing invalidateQueries call in the app -- here, and in
  // LeadCreatePanel -- already passes. react-query matches query keys by
  // prefix, so one invalidation still refreshes both halves.
  const { data: customerRecords = [], isLoading: recordsLoading, isError: recordsError, error: recordsErrorDetail, refetch: refetchRecords } = useQuery({
    queryKey: ["customers-with-locations", "records"],
    queryFn: fetchCustomerRecords,
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const { data: propertiesByCustomer } = useQuery({
    queryKey: ["customers-with-locations", "properties"],
    queryFn: fetchPropertiesByCustomer,
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  const propertiesLoaded = !!propertiesByCustomer;

  const customers = useMemo<CustomerWithLocations[]>(
    () =>
      customerRecords.map((c) => ({
        ...c,
        locations: propertiesByCustomer?.get(c.id) ?? NO_PROPERTIES,
      })),
    [customerRecords, propertiesByCustomer],
  );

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

  // The "on a route / not on a route" filter is only correct if this set is
  // complete: a customer missing from it reads as unrouted. PostgREST caps a
  // response at 1000 rows no matter what .limit() asks for, so this has to be
  // ranged. .order("id") is what makes the ranging stable — without a sort key
  // the pages can overlap or skip.
  //
  // It is also the second most expensive request this page ever makes: an
  // inner join from 1469 route_assignments into locations, MEASURED at 2464ms
  // and 2975ms for its two pages. The Route filter starts on "All", so on a
  // normal visit that cost bought nothing and simply queued behind the client
  // list. It now waits until someone actually picks the filter.
  const { data: routeCustomerIds } = useQuery({
    queryKey: ["customers-with-active-route"],
    enabled: routeFilter !== "all",
    queryFn: async () => {
      const rows = await paginateAll<any>((from, to) =>
        supabase
          .from("route_assignments")
          .select("locations!inner(customer_id)")
          .is("end_date", null)
          .eq("active", true)
          .order("id")
          .range(from, to)
      );
      const s = new Set<string>();
      rows.forEach((r) => {
        const cid = r?.locations?.customer_id;
        if (cid) s.add(cid as string);
      });
      return s;
    },
    staleTime: 2 * 60 * 1000,
  });

  // What "still loading" means depends on which filters are switched on. The
  // table paints from the client records alone, but a filter that reads a
  // property or a route assignment cannot be answered until its own read
  // lands, and answering it early would quietly show the wrong rows rather
  // than no rows.
  const needsProperties = isTech || techFilter !== "all";
  const loading =
    recordsLoading ||
    (needsProperties && !propertiesLoaded) ||
    (routeFilter !== "all" && !routeCustomerIds);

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

  // CSV export of the current (filtered) client list — was a dead menu item.
  //
  // The Properties column counts rows from the properties read, so exporting
  // before that read lands would write a file full of zeroes. The menu item
  // stays disabled until it is in.
  const handleExportClients = () => {
    if (!propertiesLoaded) return;
    const esc = (v: unknown) => csvCell(v);
    const rows = [
      ["Name", "Status", "Type", "Email", "Phone", "Business Name", "Properties"].map(esc).join(","),
      ...filtered.map((c) =>
        [c.name, c.status || "", c.customer_type || "residential", c.email || "", c.phone || "", c.business_name || "", (c.locations || []).length]
          .map(esc).join(",")
      ),
    ];
    // saveCsv, because the iOS app ignores a bare <a download>.
    void saveCsv(rows.join("\n"), `clients-${format(new Date(), "yyyy-MM-dd")}.csv`);
  };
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

  const handleAdd = async (forceLead = false) => {
    const first = addForm.first_name.trim();
    const last = addForm.last_name.trim();
    if (!first && !last) { toast({ title: "First or Last Name required", variant: "destructive" }); return; }
    const wantsActive = addForm.status === "active" && !forceLead;
    // Guard rail: an "active" client must have a property with an assigned technician.
    // The inline route fields let the user create one right here; if they leave the tech
    // blank we confirm they really meant a lead.
    if (wantsActive) {
      if (!addRoute.tech_id) { setShowNoTechWarn(true); return; }
      if (!addRoute.address.trim() || !addRoute.city.trim() || !addRoute.state.trim() || !addRoute.zip.trim()) {
        toast({ title: "Property address, city, state and zip are required", variant: "destructive" });
        return;
      }
      const addrError = validateAddressParts({ address: addRoute.address, state: addRoute.state, zip: addRoute.zip });
      if (addrError) { toast({ title: addrError, variant: "destructive" }); return; }
    }
    const status = forceLead ? "lead" : addForm.status;
    setAddSaving(true);
    const { data: created, error } = await supabase.from("customers").insert({
      // `name` is auto-synced from first_name/last_name by a DB trigger,
      // but the column is NOT NULL so we still need to send something.
      name: `${first} ${last}`.trim(),
      first_name: first || null,
      last_name: last || null,
      email: addForm.email || null,
      phone: addForm.phone || null,
      notes: addForm.notes || null,
      status,
    }).select("id").single();
    if (error || !created) {
      setAddSaving(false);
      toast({ title: "Error", description: error?.message, variant: "destructive" });
      return;
    }
    if (wantsActive) {
      const st = normalizeState(addRoute.state) || addRoute.state.trim();
      const { error: locErr } = await supabaseWritableViews.from("locations").insert({
        customer_id: created.id,
        assigned_agent_id: addRoute.tech_id,
        name: addRoute.address.trim(),
        address: addRoute.address.trim(),
        city: addRoute.city.trim(),
        state: st,
        zip: addRoute.zip.trim(),
        day_of_week: addRoute.day_of_week,
        ...(await coordsFor({ address: addRoute.address, city: addRoute.city, state: st, zip: addRoute.zip })),
      });
      if (locErr) {
        setAddSaving(false);
        toast({ title: "Client saved, but the property failed", description: locErr.message, variant: "destructive" });
        queryClient.invalidateQueries({ queryKey: ["customers-with-locations"] });
        return;
      }
    }
    setAddSaving(false);
    toast({ title: status === "lead" ? "Lead added" : "Client added with a route assignment" });
    setShowNoTechWarn(false);
    setShowAdd(false);
    setAddForm({ first_name: "", last_name: "", email: "", phone: "", notes: "", status: "lead" });
    setAddRoute({ address: "", city: "", state: "FL", zip: "", day_of_week: 1, tech_id: "" });
    queryClient.invalidateQueries({ queryKey: ["customers-with-locations"] });
  };

  const handleArchiveSelected = async (reason: string, notes: string) => {
    setArchiving(true);
    const ids = Array.from(selectedIds);
    try {
      await archiveCustomers(ids, reason, notes, user?.id);
      toast({ title: `${ids.length} client(s) archived` });
      setSelectedIds(new Set());
    } catch (err: any) {
      toast({ title: "Error", description: err?.message, variant: "destructive" });
    } finally {
      setArchiving(false);
      queryClient.invalidateQueries({ queryKey: ["customers-with-locations"] });
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title={`Clients (${filtered.length})`}
        rightActions={canEdit ? (
          <button onClick={() => setShowAdd(true)} className="text-foreground p-1.5 rounded-lg hover:bg-muted transition-colors">
            <Plus className="h-5 w-5" />
          </button>
        ) : undefined}
      />

      <div className="p-4 md:p-6 space-y-5 w-full">
        {/* Header */}
        <PageHeader
          title="Clients"
          subtitle="Manage your client roster"
          actions={
            <>
              {canCreateClient && (
                <Button onClick={() => setShowAdd(true)} className="gap-2">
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
                  <DropdownMenuItem onClick={handleExportClients} disabled={!propertiesLoaded}>Export clients</DropdownMenuItem>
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
            <h2 className="text-lg font-extrabold text-heading tracking-normal hidden md:block">
              {statusFilter === "archived" ? "Archived clients" : "All clients"}{" "}
              <span className="text-muted-foreground font-normal text-sm">
                ({filtered.length} {statusFilter === "archived" ? "archived" : "results"}
                {customerCounts && statusFilter !== "archived" ? ` · ${customerCounts.nonArchived} active` : ""})
              </span>
            </h2>

            <div className="flex items-center rounded-full bg-muted overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-white/60">Status</span>
              <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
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

            <div className="flex items-center rounded-full bg-muted overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-white/60">Type</span>
              <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[60px] bg-transparent text-foreground focus:ring-ring/40">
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
              <div className="flex items-center rounded-full bg-muted overflow-hidden">
                <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-white/60">Tech</span>
                <Select value={techFilter} onValueChange={(v) => setTechFilter(v as TechFilter)}>
                  <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[80px] bg-transparent text-foreground focus:ring-ring/40">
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

            <div className="flex items-center rounded-full bg-muted overflow-hidden">
              <span className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-r border-white/60">Route</span>
              <Select value={routeFilter} onValueChange={(v) => setRouteFilter(v as any)}>
                <SelectTrigger className="border-0 shadow-none h-auto py-1.5 px-3 text-xs font-medium min-w-[80px] bg-transparent text-foreground focus:ring-ring/40">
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
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              aria-label="Search clients"
              placeholder="Search clients..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-full border border-transparent bg-muted/70 py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/20"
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
          {recordsError ? (
            <QueryErrorState variant="inline" title="Couldn't load clients" error={recordsErrorDetail} onRetry={() => refetchRecords()} />
          ) : loading ? (
            <div className="py-16 flex flex-col items-center gap-3">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Loading clients...</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center">
              <p className="text-sm font-medium text-muted-foreground">No clients found</p>
              <p className="text-xs text-muted-foreground/70 mt-1">Try adjusting your search or filters</p>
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
                    propertiesLoaded={propertiesLoaded}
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
          {recordsError ? (
            <QueryErrorState title="Couldn't load clients" error={recordsErrorDetail} onRetry={() => refetchRecords()} />
          ) : loading ? (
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
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center">
              <div className="h-16 w-16 rounded-full bg-muted/50 flex items-center justify-center mx-auto mb-3">
                <CheckSquare className="h-7 w-7 text-muted-foreground/40" />
              </div>
              <p className="text-sm font-medium text-muted-foreground">No clients found</p>
              <p className="text-xs text-muted-foreground/70 mt-1">Try adjusting your search or filters</p>
              {canEdit && (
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

      {/* The global create button (MobileCreateFab) owns this corner on a phone,
          and the header's + already opens this panel. A second, gold button
          here sat underneath the blue one and could not be tapped. */}

      {/* Add Lead / Client side panel */}
      {showAdd && (
        <div className="fixed inset-y-0 right-0 z-50 w-full sm:w-[520px] max-w-full border-l border-border bg-[var(--rail-bg)] shadow-[var(--elevation-3)] flex flex-col animate-in slide-in-from-right duration-200">
          {/* safe center: a short form floats mid-panel; a tall one top-aligns and scrolls. */}
          <div className="flex flex-1 flex-col overflow-y-auto [justify-content:safe_center]">
            <LeadCreatePanel
              allowTypeSelect
              defaultType="lead"
              onClose={() => setShowAdd(false)}
              onCreated={() => {
                setShowAdd(false);
                queryClient.invalidateQueries({ queryKey: ["customers-with-locations"] });
              }}
            />
          </div>
        </div>
      )}

      {/* Guard rail: active client with no route assignment */}
      <AlertDialog open={showNoTechWarn} onOpenChange={setShowNoTechWarn}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>No route assignment</AlertDialogTitle>
            <AlertDialogDescription>
              An active client needs a property with an assigned technician, and no technician
              is selected. Did you mean to save this contact as a lead with no active route
              assignment? Go back to pick a technician instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction onClick={() => handleAdd(true)}>Save as lead</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Archive Confirm Dialog — reason + cascade confirmation */}
      <ArchiveCustomerDialog
        open={showArchiveConfirm}
        onOpenChange={setShowArchiveConfirm}
        count={selectedIds.size}
        onConfirm={handleArchiveSelected}
      />
    </div>
  );
}
