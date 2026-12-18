import { NavLink } from "@/components/NavLink";
import { useLocation } from "react-router-dom";
import {
  Home, Wrench, Map, Users, Calendar, Settings,
  Hammer, ClipboardList, LayoutDashboard, ChevronRight, FileText,
  BarChart3, ListTodo, Camera, Waves, Inbox,
  CreditCard, CircleDollarSign, UserPlus, Mail,
  WalletCards, User as UserIcon, Phone,
  Gauge, PanelLeftClose, PanelLeftOpen,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { useIsMobile } from "@/hooks/use-mobile";
import { Separator } from "@/components/ui/separator";
import { useUnreadLeads } from "@/hooks/useUnreadLeads";
import { usePlatformAdmin } from "@/hooks/usePlatformAdmin";
import { prefetchRoute } from "@/lib/route-prefetch";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSignedUrl } from "@/hooks/useSignedUrl";
import { useCompanyIdentity, PRODUCT_NAME } from "@/lib/company";

type SidebarRole = "admin" | "manager" | "agent";

const SIDEBAR_COLLAPSED_KEY = "onepoler.sidebar-collapsed";

/**
 * The tenant's rail colour is applied to :root as --rail-bg. It comes from
 * company_settings, which is a network round trip away on every load, so the
 * last value seen is cached here and re-applied before React renders. Without
 * this the rail painted the product default for a beat and then snapped to the
 * tenant's colour, which read as "my setting did not save".
 */
const RAIL_CACHE_KEY = "onepoler.rail-bg";

function applyRailColor(color: string | null | undefined) {
  const root = document.documentElement;
  if (color) root.style.setProperty("--rail-bg", color);
  else root.style.removeProperty("--rail-bg");
  try {
    if (color) localStorage.setItem(RAIL_CACHE_KEY, color);
    else localStorage.removeItem(RAIL_CACHE_KEY);
  } catch {
    /* private mode or blocked storage: the live query still applies it */
  }
}

// Module scope on purpose: runs once at import, before the first render.
try {
  const cached = localStorage.getItem(RAIL_CACHE_KEY);
  if (cached) document.documentElement.style.setProperty("--rail-bg", cached);
} catch {
  /* see above */
}

interface NavItem {
  path: string;
  label: string;
  icon: React.ElementType;
  separator?: boolean;
  isCreate?: boolean;
  /** If set, only these roles can see this item */
  roles?: SidebarRole[];
  children?: { path: string; label: string; icon: React.ElementType; roles?: SidebarRole[] }[];
}

// "Create" moved out of the rail and into the top bar's "+" (see
// DesktopTopBar and lib/create-actions.ts), next to the search it belongs with.
const navItems: NavItem[] = [
  { path: "/home", label: "Home", icon: Home },
  { path: "/schedule", label: "Schedule", icon: Calendar, separator: true },
  {
    path: "/contacts",
    label: "Contacts",
    icon: Users,
    children: [
      { path: "/leads", label: "Leads", icon: UserPlus, roles: ["admin", "manager"] },
      { path: "/customers", label: "Clients", icon: Users },
      { path: "/pools", label: "Pools", icon: Waves },
    ],
  },
  { path: "/requests", label: "Work Orders", icon: Inbox },
  { path: "/quotes", label: "Quotes", icon: FileText, roles: ["admin", "manager"] },
  { path: "/jobs", label: "Jobs", icon: Wrench, roles: ["admin", "manager"] },
  { path: "/invoices", label: "Invoices", icon: CircleDollarSign, roles: ["admin", "manager"] },
  { path: "/payments", label: "Payments", icon: CreditCard, roles: ["admin", "manager"] },
  { path: "/my-routes", label: "My Routes", icon: Map, roles: ["agent"] },
  {
    path: "/routes",
    label: "Routes",
    icon: Map,
    roles: ["admin", "manager"],
    children: [
      { path: "/routes/builder", label: "Route Builder", icon: Hammer, roles: ["admin", "manager"] },
      { path: "/routes/assignments", label: "Route Assignments", icon: ClipboardList, roles: ["admin", "manager"] },
      { path: "/routes/dashboard", label: "Route Dashboard", icon: LayoutDashboard },
    ],
  },
  { path: "/tasks", label: "Tasks", icon: ListTodo },
  { path: "/photos", label: "Photos", icon: Camera },
  {
    path: "/reports",
    label: "Reports",
    icon: BarChart3,
    roles: ["admin"],
    children: [
      { path: "/reports", label: "Reports", icon: BarChart3, roles: ["admin"] },
      { path: "/reports/comms", label: "Comms", icon: Phone, roles: ["admin"] },
      { path: "/reports/customer-reports", label: "Customer Reports", icon: Mail, roles: ["admin"] },
    ],
  },
  { path: "/expenses", label: "Expenses", icon: WalletCards },
  { path: "/profile", label: "Profile", icon: UserIcon, roles: ["agent"] },
  { path: "/settings", label: "Settings", icon: Settings, roles: ["admin", "manager"] },
];

export default function AppSidebar() {
  const isMobile = useIsMobile();
  if (isMobile) return null;
  return <AppSidebarInner />;
}

function AppSidebarInner() {
  const location = useLocation();
  const { role } = useAuth();
  const userRole: SidebarRole = (role || "agent") as SidebarRole;
  const { count: unreadLeadCount } = useUnreadLeads();
  // Platform operator, NOT a company role. `role` above answers "owner of this
  // tenant"; this answers "operator of OnePolerApp", which no tenant role implies.
  const { isPlatformAdmin } = usePlatformAdmin();
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        /* storage blocked */
      }
      return next;
    });
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        const el = e.target as HTMLElement | null;
        if (
          el &&
          (el.tagName === "INPUT" ||
            el.tagName === "TEXTAREA" ||
            el.tagName === "SELECT" ||
            el.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        toggleCollapsed();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    new Set(navItems.filter((n) => n.children && (location.pathname.startsWith(n.path) || n.children.some((c) => location.pathname.startsWith(c.path)))).map((n) => n.path))
  );
  const hoverTimerRef = useRef<number | null>(null);

  const scheduleHoverPrefetch = (path: string) => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      prefetchRoute(path);
      hoverTimerRef.current = null;
    }, 150);
  };
  const cancelHoverPrefetch = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };
  useEffect(() => () => cancelHoverPrefetch(), []);

  const { data: brand } = useQuery({
    queryKey: ["sidebar-brand"],
    queryFn: async () => {
      const { data, error: companySettingsError } = await supabase
        .from("company_settings")
        .select("company_name, logo_path, sidebar_color")
        .limit(1)
        .maybeSingle();
      if (companySettingsError) throw companySettingsError;
      return data;
    },
    staleTime: 5 * 60 * 1000,
  });
  const brandLogoUrl = useSignedUrl(brand?.logo_path ?? null);
  // The rail's colour is one CSS variable shared with every side panel, so a
  // tenant's override from Settings > Appearance lands on all of them at once.
  // Only acts once the settings row has actually loaded: `brand` is undefined
  // while the query is in flight, and clearing the cached colour on that
  // would bring the flash back.
  useEffect(() => {
    if (brand === undefined) return;
    applyRailColor(brand?.sidebar_color ?? null);
  }, [brand]);
  // The name in the sidebar is the TENANT's, resolved settings -> companies.
  // The query above is left to fetch `logo_path`; its `company_name` is not
  // used for the label because it is unscoped (`.limit(1)`) and returns
  // nothing at all for the 23 of 26 tenants with no company_settings row.
  const { name: tenantName } = useCompanyIdentity();

  const toggleGroup = (path: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const isActive = (path: string) => {
    if (path === "/home") return location.pathname === "/home";
    const item = navItems.find((n) => n.path === path);
    if (item?.children) {
      return item.children.some((c) => location.pathname.startsWith(c.path));
    }
    return location.pathname.startsWith(path);
  };

  const visibleItems = navItems.filter(
    (item) => !item.isCreate && (!item.roles || item.roles.includes(userRole)),
  );

  const sidebarContent = (
    <>
      {/* Logo / Brand */}
      <div className="flex items-center gap-2 px-4 py-4">
        {brandLogoUrl ? (
          <img
            src={brandLogoUrl}
            alt={`${tenantName || "Company"} logo`}
            className="h-8 w-8 rounded-lg object-contain shrink-0"
          />
        ) : (
          <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center shrink-0">
            <Waves className="h-4 w-4 text-white" strokeWidth={2.5} />
          </div>
        )}
        <span className="font-display text-[15px] font-bold text-heading tracking-normal truncate">
          {tenantName || PRODUCT_NAME}
        </span>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
        {visibleItems.map((item) => {
          const active = isActive(item.path);
          const hasChildren = !!item.children;
          const isExpanded = expandedGroups.has(item.path);

          if (hasChildren) {
            return (
              <div key={item.path}>
                <button
                  onClick={() => toggleGroup(item.path)}
                  className={cn(
                    "w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150",
                    active
                      ? "bg-muted text-heading"
                      : "text-foreground hover:bg-muted/60"
                  )}
                >
                  <item.icon className={cn("h-4 w-4 shrink-0", active ? "text-heading" : "text-muted-foreground")} strokeWidth={2} />
                  <span className="flex-1 text-left">{item.label}</span>
                  {!isExpanded && item.path === "/contacts" && unreadLeadCount > 0 && (
                    <span className="inline-flex items-center justify-center min-w-[20px] h-5 rounded-full bg-destructive text-white text-[11px] font-bold px-1.5 mr-1">
                      {unreadLeadCount > 99 ? "99+" : unreadLeadCount}
                    </span>
                  )}
                  <ChevronRight
                    className={cn(
                      "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
                      isExpanded && "rotate-90"
                    )}
                  />
                </button>
                <div
                  className={cn(
                    "grid transition-[grid-template-rows] duration-200 ease-out",
                    isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
                  )}
                >
                  <div className="overflow-hidden">
                    <div className="ml-4 pl-3 border-l border-border space-y-0.5 mt-0.5 mb-1">
                      {item.children!.filter((child) => !child.roles || child.roles.includes(userRole)).map((child) => {
                      const badgeCount = child.path === "/leads" ? unreadLeadCount : 0;
                      return (
                        <NavLink
                          key={child.path}
                          to={child.path}
                          className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-muted/60 hover:text-foreground"
                          activeClassName="bg-muted text-heading hover:bg-muted"
                          onMouseEnter={() => scheduleHoverPrefetch(child.path)}
                          onMouseLeave={cancelHoverPrefetch}
                          onFocus={() => prefetchRoute(child.path)}
                          onPointerDown={() => prefetchRoute(child.path)}
                        >
                          <child.icon className="h-4 w-4 shrink-0" strokeWidth={2} />
                          <span className="flex-1">{child.label}</span>
                          {badgeCount > 0 && (
                            <span className="inline-flex items-center justify-center min-w-[20px] h-5 rounded-full bg-destructive text-white text-[11px] font-bold px-1.5">
                              {badgeCount > 99 ? "99+" : badgeCount}
                            </span>
                          )}
                        </NavLink>
                      );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            );
          }

          return (
            <div key={item.path}>
              {item.separator && <Separator className="my-2 mx-3" />}
              <NavLink
                to={item.path}
                end={item.path === "/home"}
                className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-muted/60 hover:text-foreground"
                activeClassName="bg-muted text-heading hover:bg-muted [&_svg]:text-heading"
                onMouseEnter={() => scheduleHoverPrefetch(item.path)}
                onMouseLeave={cancelHoverPrefetch}
                onFocus={() => prefetchRoute(item.path)}
                onPointerDown={() => prefetchRoute(item.path)}
              >
                <item.icon className="h-4 w-4 shrink-0" strokeWidth={2} />
                <span>{item.label}</span>
              </NavLink>
            </div>
          );
        })}
      </nav>

      {/* PLATFORM CONSOLE — deliberately its own box, below Settings.
          It is a different KIND of thing from everything above it: those rows
          are this company's tools, this one is the OnePolerApp platform's own
          books. Rendered only for a member of the platform_admins allow-list,
          and INVISIBLE rather than disabled to everyone else — a greyed-out
          row would announce that the screen exists. Visibility is not the
          control: /platform refuses on its own, and so does the edge function
          behind it. */}
      {isPlatformAdmin && (
        <div className="px-2 pb-3 pt-1 shrink-0">
          <Separator className="mb-2.5 mx-1" />
          <NavLink
            to="/platform"
            className="block rounded-xl border border-primary/25 bg-primary/[0.06] px-3 py-2.5 transition-colors duration-150 hover:bg-primary/[0.1]"
            activeClassName="bg-primary/15 border-primary/40"
            onMouseEnter={() => scheduleHoverPrefetch("/platform")}
            onMouseLeave={cancelHoverPrefetch}
            onFocus={() => prefetchRoute("/platform")}
            onPointerDown={() => prefetchRoute("/platform")}
          >
            <span className="flex items-center gap-2">
              <Gauge className="h-4 w-4 shrink-0 text-primary" strokeWidth={2} />
              <span className="text-sm font-semibold text-heading">Platform</span>
            </span>
            <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
              Sign-ups, trials &amp; paying customers
            </span>
          </NavLink>
        </div>
      )}
    </>
  );

  return (
    <>
      {/* Desktop Sidebar only — mobile uses MobileTabBar */}
      {/* Painted with --rail-bg: the product default, or the tenant's colour
          once the effect above has set it. */}
      <aside
        className={cn(
          "hidden md:flex print:hidden flex-col bg-[var(--rail-bg)] shrink-0 h-screen sticky top-0 relative transition-[width] duration-200",
          collapsed ? "w-[3.5rem]" : "w-56",
        )}
      >
        {collapsed ? (
          <>
            <div className="flex items-center justify-center py-4">
              {brandLogoUrl ? (
                <img
                  src={brandLogoUrl}
                  alt={`${tenantName || "Company"} logo`}
                  title={tenantName || PRODUCT_NAME}
                  className="h-8 w-8 rounded-lg object-contain shrink-0"
                />
              ) : (
                <div
                  title={tenantName || PRODUCT_NAME}
                  className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center shrink-0"
                >
                  <Waves className="h-4 w-4 text-white" strokeWidth={2.5} />
                </div>
              )}
            </div>
            <nav className="flex-1 overflow-y-auto overflow-x-hidden px-1.5 pb-3 space-y-1 flex flex-col items-center">
              {visibleItems.map((item) => {
                const firstAllowedChild = item.children?.find(
                  (c) => !c.roles || c.roles.includes(userRole),
                );
                const target = firstAllowedChild?.path ?? item.path;
                const active = isActive(item.path);
                return (
                  <NavLink
                    key={item.path}
                    to={target}
                    end={target === "/home"}
                    title={item.label}
                    aria-label={item.label}
                    className={cn(
                      "relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors",
                      active
                        ? "bg-muted text-heading"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                    onMouseEnter={() => scheduleHoverPrefetch(target)}
                    onMouseLeave={cancelHoverPrefetch}
                    onFocus={() => prefetchRoute(target)}
                    onPointerDown={() => prefetchRoute(target)}
                  >
                    <item.icon className="h-4 w-4" strokeWidth={2} />
                    {item.path === "/contacts" && unreadLeadCount > 0 && (
                      <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-destructive" />
                    )}
                  </NavLink>
                );
              })}
              {isPlatformAdmin && (
                <NavLink
                  to="/platform"
                  title="Platform"
                  aria-label="Platform"
                  className={cn(
                    "flex h-9 w-9 items-center justify-center rounded-lg transition-colors",
                    isActive("/platform")
                      ? "bg-primary/15 text-primary"
                      : "text-primary hover:bg-primary/10",
                  )}
                  onMouseEnter={() => scheduleHoverPrefetch("/platform")}
                  onMouseLeave={cancelHoverPrefetch}
                  onFocus={() => prefetchRoute("/platform")}
                  onPointerDown={() => prefetchRoute("/platform")}
                >
                  <Gauge className="h-4 w-4" strokeWidth={2} />
                </NavLink>
              )}
            </nav>
          </>
        ) : (
          sidebarContent
        )}
        <div className="border-t border-border/50 p-2 flex justify-end shrink-0">
          <button
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? "Expand sidebar (⌘B)" : "Collapse sidebar (⌘B)"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted/60 hover:text-foreground transition-colors"
          >
            {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
        </div>
      </aside>
    </>
  );
}
