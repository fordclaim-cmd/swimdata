import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Search as SearchIcon, Users, Inbox, FileText, Wrench, CircleDollarSign, Waves, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useTechNamesWithStatus } from "@/hooks/useTechNames";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import MobileHeader from "@/components/MobileHeader";
import { useAuth } from "@/hooks/useAuth";

type Category = "clients" | "requests" | "quotes" | "jobs" | "invoices" | "pools";

const categoryConfig: Record<Category, {
  label: string;
  icon: React.ElementType;
  color: string;
  iconBg: string;
  placeholder: string;
  subFilters: { key: string; label: string }[];
}> = {
  clients: {
    label: "Clients",
    icon: Users,
    color: "bg-primary text-primary-foreground",
    iconBg: "bg-primary/15 text-primary",
    placeholder: "Search clients",
    subFilters: [
      { key: "lead", label: "Lead" },
      { key: "active", label: "Active" },
      { key: "archived", label: "Archived" },
    ],
  },
  pools: {
    label: "Pools",
    icon: Waves,
    color: "bg-[hsl(200,70%,45%)] text-white",
    iconBg: "bg-[hsl(200,70%,45%)]/15 text-[hsl(200,70%,45%)]",
    placeholder: "Search pools",
    subFilters: [
      { key: "active", label: "Active" },
      { key: "inactive", label: "Inactive" },
    ],
  },
  requests: {
    label: "Work Orders",
    icon: Inbox,
    color: "bg-[hsl(25,80%,50%)] text-white",
    iconBg: "bg-[hsl(25,80%,50%)]/15 text-[hsl(25,80%,50%)]",
    placeholder: "Search work orders",
    subFilters: [
      { key: "new", label: "New" },
      { key: "unscheduled", label: "Unscheduled" },
      { key: "overdue", label: "Overdue" },
      { key: "assessment_complete", label: "Assessment completed" },
      { key: "converted", label: "Converted" },
      { key: "archived", label: "Archived" },
    ],
  },
  quotes: {
    label: "Quotes",
    icon: FileText,
    color: "bg-[hsl(345,40%,40%)] text-white",
    iconBg: "bg-[hsl(345,40%,40%)]/15 text-[hsl(345,40%,40%)]",
    placeholder: "Search quotes",
    subFilters: [
      { key: "draft", label: "Draft" },
      { key: "sent", label: "Awaiting response" },
      { key: "approved", label: "Approved" },
      { key: "rejected", label: "Changes requested" },
      { key: "converted", label: "Converted" },
      { key: "archived", label: "Archived" },
    ],
  },
  jobs: {
    label: "Jobs",
    icon: Wrench,
    color: "bg-[hsl(120,50%,35%)] text-white",
    iconBg: "bg-[hsl(120,50%,35%)]/15 text-[hsl(120,50%,35%)]",
    placeholder: "Search jobs",
    subFilters: [
      { key: "pending", label: "Action required" },
      { key: "scheduled", label: "Today" },
      { key: "in_progress", label: "Upcoming" },
      { key: "completed", label: "Archived" },
      { key: "requires_invoicing", label: "Requires invoicing" },
      { key: "on_hold", label: "Late" },
    ],
  },
  invoices: {
    label: "Invoices",
    icon: CircleDollarSign,
    color: "bg-[hsl(200,60%,35%)] text-white",
    iconBg: "bg-[hsl(200,60%,35%)]/15 text-[hsl(200,60%,35%)]",
    placeholder: "Search invoices",
    subFilters: [
      { key: "draft", label: "Draft" },
      { key: "awaiting_payment", label: "Awaiting payment" },
      { key: "past_due", label: "Past due" },
      { key: "paid", label: "Paid" },
      { key: "bad_debt", label: "Bad debt" },
    ],
  },
};

const categoryKeys: Category[] = ["pools", "requests", "quotes", "jobs", "invoices", "clients"];
// Quotes, Jobs and Invoices are owner and dispatcher lists (see the sidebar).
const sharedCategoryKeys: Category[] = ["pools", "requests", "clients"];

const statusDisplay: Record<string, { label: string; dot: string }> = {
  lead: { label: "Lead", dot: "bg-[hsl(45,80%,50%)]" },
  active: { label: "Active", dot: "bg-[hsl(145,60%,40%)]" },
  archived: { label: "Archived", dot: "bg-[hsl(210,10%,55%)]" },
  draft: { label: "Draft", dot: "bg-[hsl(210,15%,50%)]" },
  sent: { label: "Awaiting Response", dot: "bg-[hsl(45,80%,50%)]" },
  approved: { label: "Approved", dot: "bg-[hsl(145,60%,40%)]" },
  rejected: { label: "Rejected", dot: "bg-destructive" },
  converted: { label: "Converted", dot: "bg-[hsl(210,70%,55%)]" },
  pending: { label: "Action Required", dot: "bg-[hsl(45,80%,50%)]" },
  scheduled: { label: "Upcoming", dot: "bg-[hsl(210,70%,55%)]" },
  in_progress: { label: "In Progress", dot: "bg-[hsl(45,80%,50%)]" },
  completed: { label: "Completed", dot: "bg-[hsl(145,60%,40%)]" },
  cancelled: { label: "Cancelled", dot: "bg-[hsl(210,10%,55%)]" },
  on_hold: { label: "On Hold", dot: "bg-[hsl(210,10%,55%)]" },
  new: { label: "New", dot: "bg-[hsl(45,80%,50%)]" },
  awaiting_payment: { label: "Awaiting Payment", dot: "bg-[hsl(210,70%,55%)]" },
  paid: { label: "Paid", dot: "bg-[hsl(145,60%,40%)]" },
  overdue: { label: "Overdue", dot: "bg-destructive" },
  assessment_complete: { label: "Assessment Complete", dot: "bg-[hsl(145,60%,40%)]" },
  unscheduled: { label: "Unscheduled", dot: "bg-[hsl(45,80%,50%)]" },
};

interface SearchResult {
  id: string;
  type: Category;
  title: string;
  subtitle: string;
  meta?: string;
  status?: string;
  updatedAt: string;
}

// A tech's scope filter is an id list, and an id list travels in the query
// string. The gateway rejects the request outright once that URL gets long
// enough -- measured against this project: 600 uuids 200 OK, 700 Bad Request.
// A tech with 762 pools was over the line on both filters below, so the Clients
// and Work Orders halves of search failed with 400 rather than returning
// nothing, which is why this never showed up from an owner login. Same value
// AdminDuplicateCustomers already chunks at.
const ID_CHUNK = 200;

export default function Search() {
  const [searchParams] = useSearchParams();
  const { user, isAdmin, isManager, isOffice, isReporter } = useAuth();
  // Only a technician's search is fenced to their own route. Office and
  // read-only staff read the whole company, as their Clients and Pools lists
  // do; the old "not an owner or dispatcher" test left them searching the pools
  // assigned to them, which for office staff is none. A role that has not
  // resolved yet stays fenced. Quotes, Jobs and Invoices follow the sidebar,
  // which offers them to owners and dispatchers only.
  const isTech = !!user && !isAdmin && !isManager && !isOffice && !isReporter;
  const seesBackOffice = isAdmin || isManager;
  const [query, setQuery] = useState(searchParams.get("q") || "");
  const initialCategory = searchParams.get("category") as Category | null;
  const [activeCategory, setActiveCategory] = useState<Category | null>(initialCategory);

  useEffect(() => {
    const q = searchParams.get("q");
    if (q) setQuery(q);
    const cat = searchParams.get("category") as Category | null;
    if (cat && categoryKeys.includes(cat)) setActiveCategory(cat);
  }, [searchParams]);
  const [activeSubFilter, setActiveSubFilter] = useState<string | null>(null);
  const navigate = useNavigate();

  // Global search filters in the browser, so every row it is meant to find has
  // to actually arrive. PostgREST returns at most 1000 rows per request, so all
  // six datasets below are ranged rather than fetched in one shot. They sort by
  // id, not updated_at: ranging needs a unique key or pages overlap, and the
  // results list is re-sorted by updated_at client-side anyway.
  //
  // Every key below carries the signed-in user. The query cache outlives a
  // sign-out and the next sign-in does not reload the page, so a result cached
  // for one person must never be served to whoever signs in next on the same
  // device, possibly in another company.
  const { data: locations } = useQuery({
    queryKey: ["search-locations", user?.id ?? null, isTech ? "mine" : "all"],
    queryFn: async () => {
      if (isTech && user) {
        // Scoped on the embed, as fetchMyLocations does: the view's
        // assigned_agent_id is only the oldest active assignment's agent, so a
        // pool shared across days dropped out for every other tech. The pool's
        // own active flag is left alone so the Inactive pill still works, and a
        // failed read throws instead of reading as "no pools".
        return await paginateAll((from, to) =>
          supabase
            .from("locations")
            .select("id, name, address, active, customer_id, assigned_agent_id, day_of_week, customers(name), route_assignments!inner(agent_id, day_of_week, active, updated_at), updated_at")
            .eq("route_assignments.agent_id", user.id)
            .eq("route_assignments.active", true)
            .order("id")
            .range(from, to)
        );
      }
      const rows = await paginateAll<any>((from, to) =>
        supabase.from("locations").select("id, name, address, active, customer_id, assigned_agent_id, day_of_week, customers(name), route_assignments(agent_id, day_of_week, active, updated_at), updated_at").order("id").range(from, to) as any
      );
      return rows || [];
    },
  });

  const { names: techNames, isLoading: techNamesLoading } = useTechNamesWithStatus();

  // Null until a technician's pools have loaded, so the scoped queries below
  // wait for them instead of firing once with an empty list.
  const assignedPropertyIds = useMemo(
    () => (isTech && locations ? locations.map((l: any) => l.id) : null),
    [isTech, locations]
  );
  const assignedCustomerIds = useMemo(
    () => (isTech && locations ? Array.from(new Set(locations.map((l: any) => l.customer_id).filter(Boolean))) : null),
    [isTech, locations]
  );

  const { data: customers } = useQuery({
    queryKey: ["search-customers", user?.id ?? null, isTech ? assignedCustomerIds : "all"],
    enabled: !isTech || assignedCustomerIds !== null,
    queryFn: async () => {
      if (isTech && (!assignedCustomerIds || assignedCustomerIds.length === 0)) return [];
      // No locations(address) embed here: the pools query above already loads
      // every property, so the address fallback is a lookup, not a second join.
      // Measured on 1503 customers, that embed cost 1543ms vs 610ms without it.
      const cols = "id, name, email, phone, business_name, status, address, city, updated_at";
      if (isTech && assignedCustomerIds) {
        // Filtered on the primary key, so a chunk of ID_CHUNK ids can return at
        // most ID_CHUNK rows -- no ranging needed, and the chunks are disjoint.
        const rows: any[] = [];
        for (let i = 0; i < assignedCustomerIds.length; i += ID_CHUNK) {
          const { data, error } = await supabase
            .from("customers")
            .select(cols)
            .in("id", assignedCustomerIds.slice(i, i + ID_CHUNK) as string[]);
          if (error) throw error;
          rows.push(...(data || []));
        }
        return rows;
      }
      const rows = await paginateAll<any>((from, to) =>
        supabase.from("customers").select(cols).order("id").range(from, to) as any
      );
      return rows || [];
    },
  });

  // Fallback street address per customer, for clients with no address of their own.
  const addressByCustomer = useMemo(() => {
    const m = new Map<string, string>();
    (locations || []).forEach((l: any) => {
      if (l.customer_id && l.address && !m.has(l.customer_id)) m.set(l.customer_id, l.address);
    });
    return m;
  }, [locations]);

  const { data: requests } = useQuery({
    queryKey: ["search-requests", user?.id ?? null, isTech ? assignedPropertyIds : "all"],
    enabled: !isTech || assignedPropertyIds !== null,
    queryFn: async () => {
      const cols = "id, title, status, requested_date, updated_at, customers(name), locations(address)";
      if (isTech && user && assignedPropertyIds) {
        // Work assigned to them directly, pool or not. A work order at a lead's
        // or client's address has no property, so it matched no chunk below and
        // a technician with no pools never got this far at all.
        const assigned = await paginateAll((from, to) =>
          supabase.from("work_orders").select(cols).eq("assigned_to", user.id).order("id").range(from, to)
        );
        // Keyed by id: a work order assigned to them at one of their pools is
        // found by both reads.
        const byId = new Map(assigned.map((r) => [r.id, r]));
        // Unlike the customers query, one property can own many work orders, so
        // each chunk still has to page past the 1000-row cap on its own.
        for (let i = 0; i < assignedPropertyIds.length; i += ID_CHUNK) {
          const chunk = assignedPropertyIds.slice(i, i + ID_CHUNK) as string[];
          const page = await paginateAll<any>((from, to) =>
            supabase.from("work_orders").select(cols).in("property_id", chunk).order("id").range(from, to) as any
          );
          page.forEach((r) => byId.set(r.id, r));
        }
        return [...byId.values()];
      }
      const rows = await paginateAll<any>((from, to) =>
        supabase.from("work_orders").select(cols).order("id").range(from, to) as any
      );
      return rows || [];
    },
  });

  const { data: quotes } = useQuery({
    queryKey: ["search-quotes", user?.id ?? null],
    enabled: seesBackOffice,
    queryFn: async () => {
      return await paginateAll<any>((from, to) =>
        supabase.from("quotes").select("id, subject, status, amount_total, updated_at, customers(name), locations(address)").order("id").range(from, to)
      );
    },
  });

  const { data: jobs } = useQuery({
    queryKey: ["search-jobs", user?.id ?? null],
    enabled: seesBackOffice,
    queryFn: async () => {
      return await paginateAll<any>((from, to) =>
        supabase.from("jobs").select("id, title, status, estimated_cost, scheduled_date, updated_at, customers(name), locations(address)").is("deleted_at", null).order("id").range(from, to)
      );
    },
  });

  const { data: invoices } = useQuery({
    queryKey: ["search-invoices", user?.id ?? null],
    enabled: seesBackOffice,
    queryFn: async () => {
      // No locations(address) embed: invoices.property_id has no foreign key to
      // properties, so PostgREST rejects the join with PGRST200 and this whole
      // query was failing — the invoices category has been coming back empty,
      // not merely truncated. Measured 1051 invoices reachable once it is gone.
      return await paginateAll<any>((from, to) =>
        supabase.from("invoices").select("id, invoice_number, status, amount_due, description, updated_at, customers(name)").neq("status", "void").order("id").range(from, to)
      );
    },
  });

  const formatDate = (dateStr?: string | null) => {
    if (!dateStr) return "";
    const d = new Date(dateStr);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };

  const formatAmount = (cents?: number | null) => {
    if (!cents && cents !== 0) return "";
    const val = cents / 100;
    if (val >= 1000) return `$${(val / 1000).toFixed(1)}k`;
    return `$${val.toLocaleString()}`;
  };

  const buildSubtitle = (date: string | null, address: string | null) => {
    const parts = [formatDate(date), address].filter(Boolean);
    return parts.join(" | ") || "—";
  };

  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  const results = useMemo(() => {
    const all: SearchResult[] = [];
    const q = query.toLowerCase().trim();
    const cat = activeCategory;
    const sub = activeSubFilter;

    if (!cat || cat === "clients") {
      (customers || []).forEach((c: any) => {
        if (sub && c.status !== sub) return;
        const digits = q.replace(/\D/g, "");
        const phoneDigits = (c.phone || "").replace(/\D/g, "");
        if (
          !q ||
          c.name?.toLowerCase().includes(q) ||
          c.business_name?.toLowerCase().includes(q) ||
          c.email?.toLowerCase().includes(q) ||
          (digits.length >= 3 && phoneDigits.includes(digits)) ||
          c.address?.toLowerCase().includes(q) ||
          c.city?.toLowerCase().includes(q)
        ) {
          const custAddr = [c.address, c.city].filter(Boolean).join(", ");
          const locAddr = addressByCustomer.get(c.id) || null;
          all.push({ id: c.id, type: "clients", title: c.name, subtitle: buildSubtitle(c.updated_at, custAddr || locAddr), status: c.status, updatedAt: c.updated_at });
        }
      });
    }

    if (!cat || cat === "pools") {
      (locations || []).forEach((l: any) => {
        // Default to showing only active pools unless explicitly filtering
        if (sub === "inactive" && l.active) return;
        if (sub !== "inactive" && !l.active) return;
        if (!q || l.name?.toLowerCase().includes(q) || l.address?.toLowerCase().includes(q) || l.customers?.name?.toLowerCase().includes(q)) {
          const activeRoute = (l.route_assignments || [])
            .filter((route: any) => route.active !== false)
            .sort((a: any, b: any) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")))[0];
          // The active route is canonical. Location fields remain a fallback for older records.
          const assignedAgentId = activeRoute?.agent_id || l.assigned_agent_id || null;
          const serviceDay = activeRoute?.day_of_week ?? l.day_of_week;
          const assigned = !!assignedAgentId;
          const tech = assigned ? (techNames[assignedAgentId] || (techNamesLoading ? "\u2026" : "Assigned")) : "Unassigned";
          // day_of_week defaults to Monday in the DB, so it's only meaningful once a tech is set
          const day = assigned ? DAY_NAMES[serviceDay] || null : null;
          const meta = [tech, day].filter(Boolean).join(" · ");
          all.push({ id: l.id, type: "pools", title: l.customers?.name || l.name, subtitle: buildSubtitle(l.updated_at, l.address), meta, status: l.active ? "active" : "archived", updatedAt: l.updated_at });
        }
      });
    }

    if (!cat || cat === "requests") {
      (requests || []).forEach((r: any) => {
        if (sub && r.status !== sub) return;
        if (!q || r.title?.toLowerCase().includes(q) || r.customers?.name?.toLowerCase().includes(q)) {
          all.push({ id: r.id, type: "requests", title: r.customers?.name ? `${r.customers.name} — ${r.title}` : r.title, subtitle: buildSubtitle(r.updated_at, r.locations?.address || null), status: r.status, updatedAt: r.updated_at });
        }
      });
    }

    if ((!cat || cat === "quotes") && seesBackOffice) {
      (quotes || []).forEach((qt: any) => {
        if (sub && qt.status !== sub) return;
        if (!q || qt.subject?.toLowerCase().includes(q) || qt.customers?.name?.toLowerCase().includes(q)) {
          const amt = formatAmount(qt.amount_total);
          const title = [qt.customers?.name, amt].filter(Boolean).join(" — ") || "Quote";
          all.push({ id: qt.id, type: "quotes", title, subtitle: buildSubtitle(qt.updated_at, qt.locations?.address || null), status: qt.status, updatedAt: qt.updated_at });
        }
      });
    }

    if ((!cat || cat === "jobs") && seesBackOffice) {
      (jobs || []).forEach((j: any) => {
        if (sub && j.status !== sub) return;
        if (!q || j.title?.toLowerCase().includes(q) || j.customers?.name?.toLowerCase().includes(q)) {
          all.push({ id: j.id, type: "jobs", title: j.customers?.name ? `${j.customers.name} — ${j.title}` : j.title, subtitle: buildSubtitle(j.updated_at, j.locations?.address || null), status: j.status, updatedAt: j.updated_at });
        }
      });
    }

    if ((!cat || cat === "invoices") && seesBackOffice) {
      (invoices || []).forEach((inv: any) => {
        if (sub && inv.status !== sub) return;
        if (!q || inv.customers?.name?.toLowerCase().includes(q) || `#${inv.invoice_number}`.includes(q)) {
          const amt = formatAmount(inv.amount_due);
          const title = [inv.customers?.name, `#${inv.invoice_number}`, amt].filter(Boolean).join(" — ");
          // Date only: an invoice's own property address is not joinable (see the
          // query above), and the client's other properties are not a substitute
          // on a financial record.
          all.push({ id: inv.id, type: "invoices", title, subtitle: buildSubtitle(inv.updated_at, null), status: inv.status, updatedAt: inv.updated_at });
        }
      });
    }

    // Sort by most recently updated
    all.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

    return all;
  }, [query, activeCategory, activeSubFilter, customers, locations, requests, quotes, jobs, invoices, seesBackOffice, techNames, techNamesLoading]);

  const { visibleItems, hasMore, sentinelRef, totalCount } = useInfiniteScroll(results);

  const handleClick = (r: SearchResult) => {
    switch (r.type) {
      case "clients":
        if (r.status === "lead") { navigate(`/lead/${r.id}`); }
        else { navigate(`/customer/${r.id}`); }
        break;
      case "pools": navigate(`/location/${r.id}`); break;
      case "quotes": navigate(`/quotes/${r.id}`); break;
      case "invoices": navigate(`/invoices/${r.id}`); break;
      case "requests": navigate(`/requests/${r.id}`); break;
      case "jobs": navigate(`/jobs/${r.id}`); break;
      default: break;
    }
  };

  const activeCfg = activeCategory ? categoryConfig[activeCategory] : null;
  const ActiveIcon = activeCfg?.icon;
  const sectionLabel = activeCategory
    ? `Recent ${categoryConfig[activeCategory].label.toLowerCase()}`
    : query ? "Results" : "Recently active";

  const searchInputRef = useRef<HTMLInputElement>(null);

  const handleScroll = useCallback(() => {
    if (document.activeElement === searchInputRef.current) {
      searchInputRef.current?.blur();
    }
  }, []);

  return (
    <div className="min-h-screen bg-background pb-20" onScroll={handleScroll} onTouchMove={handleScroll}>
      <div className="sticky top-0 z-30 bg-background">
        <MobileHeader title="Search" />

        {/* Search input */}
        <div className="px-4 pt-4 pb-2">
          <div className="relative">
            <SearchIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4.5 w-4.5 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={activeCfg?.placeholder || "Search"}
              className="pl-10 bg-card border-border rounded-xl h-12 text-[15px]"
            />
          </div>
        </div>

        {/* Filter pills row */}
        <div className="flex gap-2 px-4 py-2 overflow-x-auto no-scrollbar">
          {activeCategory && activeCfg && ActiveIcon ? (
            <>
              {/* Active category dismiss pill */}
              <button
                onClick={() => { setActiveCategory(null); setActiveSubFilter(null); }}
                className={cn(
                  "flex items-center gap-1.5 pl-3 pr-2.5 py-2 rounded-full text-sm font-medium whitespace-nowrap shrink-0 transition-colors",
                  activeCfg.color
                )}
              >
                <ActiveIcon className="h-3.5 w-3.5" />
                <X className="h-3.5 w-3.5" />
              </button>
              {/* Sub-filter pills */}
              {activeCfg.subFilters.map((sf) => (
                <button
                  key={sf.key}
                  onClick={() => setActiveSubFilter(activeSubFilter === sf.key ? null : sf.key)}
                  className={cn(
                    "px-4 py-2 rounded-full text-sm font-medium whitespace-nowrap shrink-0 transition-colors",
                    activeSubFilter === sf.key
                      ? "bg-foreground/15 text-foreground"
                      : "bg-muted text-muted-foreground"
                  )}
                >
                  {sf.label}
                </button>
              ))}
            </>
          ) : (
            /* Category selector pills */
            (seesBackOffice ? categoryKeys : sharedCategoryKeys).map((key) => {
              const cfg = categoryConfig[key];
              const Icon = cfg.icon;
              return (
                <button
                  key={key}
                  onClick={() => { setActiveCategory(key); setActiveSubFilter(null); }}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-full text-sm font-medium whitespace-nowrap shrink-0 transition-colors bg-muted text-muted-foreground"
                >
                  <Icon className="h-3.5 w-3.5" />
                  {cfg.label}
                </button>
              );
            })
          )}
        </div>

        {/* Separator */}
        <div className="mx-4 border-t border-border" />

        {/* Section header */}
        <div className="px-4 pt-3 pb-1">
          <p className="text-sm font-semibold text-primary">{sectionLabel}</p>
        </div>
      </div>

      {/* Results list */}
      <div className="divide-y divide-border">
        {results.length === 0 && (
          <div className="px-4 py-12 text-center text-muted-foreground text-sm">No results found</div>
        )}
        {visibleItems.map((r) => {
          const cfg = categoryConfig[r.type];
          const Icon = cfg.icon;
          const badge = r.status ? statusDisplay[r.status] : null;
          return (
            <button
              key={`${r.type}-${r.id}`}
              onClick={() => handleClick(r)}
              className="w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-muted/60 transition-colors"
            >
              <Icon className={cn("h-5 w-5 shrink-0", cfg.iconBg.split(" ")[1] || "text-muted-foreground")} />
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-semibold text-foreground truncate">{r.title}</p>
                <p className="text-[13px] text-muted-foreground truncate">{r.subtitle}</p>
                {r.meta && (
                  <p className="text-[12px] font-medium text-primary/80 truncate">{r.meta}</p>
                )}
              </div>
              {badge && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[12px] font-medium text-muted-foreground whitespace-nowrap text-right leading-tight">
                    {badge.label}
                  </span>
                  <span className={cn("h-2.5 w-2.5 rounded-full shrink-0", badge.dot)} />
                </div>
              )}
            </button>
          );
        })}
        <ScrollSentinel sentinelRef={sentinelRef} hasMore={hasMore} visibleCount={visibleItems.length} totalCount={totalCount} />
      </div>
    </div>
  );
}
