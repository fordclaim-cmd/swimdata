import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Search as SearchIcon, Users, Inbox, FileText, Wrench, CircleDollarSign, Waves, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import MobileHeader from "@/components/MobileHeader";
import QueryErrorState from "@/components/patterns/QueryErrorState";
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
const techCategoryKeys: Category[] = ["pools", "requests", "clients"];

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
  status?: string;
  updatedAt: string;
}

export default function Search() {
  const [searchParams] = useSearchParams();
  const { user, isAdmin, isManager } = useAuth();
  const isTech = !!user && !isAdmin && !isManager;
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

  const {
    data: locations,
    isLoading: locationsLoading,
    isError: locationsFailed,
    error: locationsError,
    refetch: refetchLocations,
  } = useQuery({
    queryKey: ["search-locations", isTech ? user?.id : "all"],
    queryFn: async () => {
      let q = supabase.from("locations").select("id, name, address, active, customer_id, assigned_agent_id, customers(name), updated_at").order("updated_at", { ascending: false });
      if (isTech && user) q = q.eq("assigned_agent_id", user.id);
      // Errors have to surface here — the page can't tell "no matches" from
      // "the request failed" if the query silently resolves to [].
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    },
  });

  const assignedLocationIds = useMemo(
    () => (isTech ? (locations || []).map((l: any) => l.id) : null),
    [isTech, locations]
  );
  const assignedCustomerIds = useMemo(
    () => (isTech ? Array.from(new Set((locations || []).map((l: any) => l.customer_id).filter(Boolean))) : null),
    [isTech, locations]
  );

  const {
    data: customers,
    isLoading: customersLoading,
    isError: customersFailed,
    error: customersError,
    refetch: refetchCustomers,
  } = useQuery({
    queryKey: ["search-customers", isTech ? assignedCustomerIds : "all"],
    enabled: !isTech || !!assignedCustomerIds,
    queryFn: async () => {
      if (isTech) {
        if (!assignedCustomerIds || assignedCustomerIds.length === 0) return [];
        const { data, error } = await supabase.from("customers").select("id, name, email, phone, business_name, status, address, city, updated_at, locations(address)").in("id", assignedCustomerIds).order("updated_at", { ascending: false });
        if (error) throw error;
        return data || [];
      }
      const { data, error } = await supabase.from("customers").select("id, name, email, phone, business_name, status, address, city, updated_at, locations(address)").order("updated_at", { ascending: false }).limit(5000);
      if (error) throw error;
      return data || [];
    },
  });

  const {
    data: requests,
    isLoading: requestsLoading,
    isError: requestsFailed,
    error: requestsError,
    refetch: refetchRequests,
  } = useQuery({
    queryKey: ["search-requests", isTech ? assignedLocationIds : "all"],
    enabled: !isTech || !!assignedLocationIds,
    queryFn: async () => {
      if (isTech) {
        if (!assignedLocationIds || assignedLocationIds.length === 0) return [];
        const { data, error } = await supabase.from("requests").select("id, title, status, requested_date, updated_at, customers(name), locations(address)").in("property_id", assignedLocationIds).order("updated_at", { ascending: false });
        if (error) throw error;
        return data || [];
      }
      const { data, error } = await supabase.from("requests").select("id, title, status, requested_date, updated_at, customers(name), locations(address)").order("updated_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const {
    data: quotes,
    isLoading: quotesLoading,
    isError: quotesFailed,
    error: quotesError,
    refetch: refetchQuotes,
  } = useQuery({
    queryKey: ["search-quotes"],
    enabled: !isTech,
    queryFn: async () => {
      const { data, error } = await supabase.from("quotes").select("id, subject, status, amount_total, updated_at, customers(name), locations(address)").order("updated_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const {
    data: jobs,
    isLoading: jobsLoading,
    isError: jobsFailed,
    error: jobsError,
    refetch: refetchJobs,
  } = useQuery({
    queryKey: ["search-jobs"],
    enabled: !isTech,
    queryFn: async () => {
      const { data, error } = await supabase.from("jobs").select("id, title, status, estimated_cost, scheduled_date, updated_at, customers(name), locations(address)").is("deleted_at", null).order("updated_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const {
    data: invoices,
    isLoading: invoicesLoading,
    isError: invoicesFailed,
    error: invoicesError,
    refetch: refetchInvoices,
  } = useQuery({
    queryKey: ["search-invoices"],
    enabled: !isTech,
    queryFn: async () => {
      const { data, error } = await supabase.from("invoices").select("id, invoice_number, status, amount_due, description, updated_at, customers(name), invoice_locations(locations(address))").neq("status", "void").order("updated_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  // Every source that can feed the result list. Kept as one list so the page can
  // tell "still fetching" from "fetched, and there genuinely is nothing".
  type ResultSource = {
    category: Category;
    enabled: boolean;
    data: unknown;
    isLoading: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => void;
  };

  const sources: ResultSource[] = [
    { category: "clients", enabled: true, data: customers, isLoading: customersLoading, isError: customersFailed, error: customersError, refetch: refetchCustomers },
    { category: "pools", enabled: true, data: locations, isLoading: locationsLoading, isError: locationsFailed, error: locationsError, refetch: refetchLocations },
    { category: "requests", enabled: true, data: requests, isLoading: requestsLoading, isError: requestsFailed, error: requestsError, refetch: refetchRequests },
    { category: "quotes", enabled: !isTech, data: quotes, isLoading: quotesLoading, isError: quotesFailed, error: quotesError, refetch: refetchQuotes },
    { category: "jobs", enabled: !isTech, data: jobs, isLoading: jobsLoading, isError: jobsFailed, error: jobsError, refetch: refetchJobs },
    { category: "invoices", enabled: !isTech, data: invoices, isLoading: invoicesLoading, isError: invoicesFailed, error: invoicesError, refetch: refetchInvoices },
  ];

  // A tech's client and work-order scopes are derived from `locations`, so that
  // query gates every category for them regardless of which pill is active.
  const relevantSources = sources.filter(
    (s) => s.enabled && (!activeCategory || s.category === activeCategory || (isTech && s.category === "pools"))
  );

  const failedSources = relevantSources.filter((s) => s.isError);
  const failedLabel = failedSources.map((s) => categoryConfig[s.category].label.toLowerCase()).join(", ");
  const retryFailed = () => failedSources.forEach((s) => s.refetch());

  // `isLoading` is false for a query that is enabled but hasn't started its first
  // fetch yet (customers/requests wait on `locations`), so also require data.
  const sourcesPending =
    failedSources.length === 0 &&
    relevantSources.some((s) => s.isLoading || s.data === undefined);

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
          const locAddr = c.locations?.[0]?.address || null;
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
          all.push({ id: l.id, type: "pools", title: l.customers?.name || l.name, subtitle: buildSubtitle(l.updated_at, l.address), status: l.active ? "active" : "archived", updatedAt: l.updated_at });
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

    if ((!cat || cat === "quotes") && !isTech) {
      (quotes || []).forEach((qt: any) => {
        if (sub && qt.status !== sub) return;
        if (!q || qt.subject?.toLowerCase().includes(q) || qt.customers?.name?.toLowerCase().includes(q)) {
          const amt = formatAmount(qt.amount_total);
          const title = [qt.customers?.name, amt].filter(Boolean).join(" — ") || "Quote";
          all.push({ id: qt.id, type: "quotes", title, subtitle: buildSubtitle(qt.updated_at, qt.locations?.address || null), status: qt.status, updatedAt: qt.updated_at });
        }
      });
    }

    if ((!cat || cat === "jobs") && !isTech) {
      (jobs || []).forEach((j: any) => {
        if (sub && j.status !== sub) return;
        if (!q || j.title?.toLowerCase().includes(q) || j.customers?.name?.toLowerCase().includes(q)) {
          all.push({ id: j.id, type: "jobs", title: j.customers?.name ? `${j.customers.name} — ${j.title}` : j.title, subtitle: buildSubtitle(j.updated_at, j.locations?.address || null), status: j.status, updatedAt: j.updated_at });
        }
      });
    }

    if ((!cat || cat === "invoices") && !isTech) {
      (invoices || []).forEach((inv: any) => {
        if (sub && inv.status !== sub) return;
        if (!q || inv.customers?.name?.toLowerCase().includes(q) || `#${inv.invoice_number}`.includes(q)) {
          const amt = formatAmount(inv.amount_due);
          const title = [inv.customers?.name, `#${inv.invoice_number}`, amt].filter(Boolean).join(" — ");
          all.push({ id: inv.id, type: "invoices", title, subtitle: buildSubtitle(inv.updated_at, inv.invoice_locations?.[0]?.locations?.address || null), status: inv.status, updatedAt: inv.updated_at });
        }
      });
    }

    // Sort by most recently updated
    all.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

    return all;
  }, [query, activeCategory, activeSubFilter, customers, locations, requests, quotes, jobs, invoices, isTech]);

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
            (isTech ? techCategoryKeys : categoryKeys).map((key) => {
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
        {failedSources.length > 0 ? (
          <QueryErrorState
            variant="inline"
            title={`Couldn't load ${failedLabel}`}
            error={failedSources[0].error}
            onRetry={retryFailed}
          />
        ) : sourcesPending ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : results.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm font-medium text-foreground">
              {query.trim() || activeSubFilter ? "No results found" : "Nothing here yet"}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {query.trim() || activeSubFilter
                ? "Try a different search term or filter."
                : "Records show up here as soon as they're created."}
            </p>
          </div>
        ) : null}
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
