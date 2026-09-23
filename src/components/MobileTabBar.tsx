import { useState, useRef, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Home, Filter, MapPin, Search, EllipsisVertical, Settings, Bell, User as UserIcon, GraduationCap, Map, Users, Waves, FileText, ClipboardList, Receipt, CreditCard, Briefcase, Image, BarChart3, CheckSquare, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";
import { useUnreadLeads } from "@/hooks/useUnreadLeads";
import { useAuth } from "@/hooks/useAuth";
import { prefetchRoute } from "@/lib/route-prefetch";

const baseTabs = [
  { path: "/home", label: "Home", icon: Home, managerOnly: true },
  { path: "/search", label: "Search", icon: Search },
  { path: "/my-routes", label: "Route", icon: MapPin },
  { path: "/map", label: "Map", icon: Map },
  { path: "/photos", label: "Photos", icon: Image, managerOnly: true },
  // Notifications.tsx sends every role except admin and manager to /home, so
  // offering the tab to a tech was a dead end.
  { path: "/notifications", label: "Alerts", icon: Bell, managerOnly: true },
];

const moreOptions = [
  { path: "/customers", label: "Clients", icon: Users, managerOnly: true },
  { path: "/pools", label: "Pools", icon: Waves, managerOnly: true },
  { path: "/requests", label: "Work Orders", icon: ClipboardList },
  { path: "/jobs", label: "Jobs", icon: Briefcase },
  { path: "/tasks", label: "Tasks", icon: CheckSquare },
  { path: "/leads", label: "Pipeline", icon: Filter, managerOnly: true },
  { path: "/quotes", label: "Quotes", icon: FileText, managerOnly: true },
  { path: "/invoices", label: "Invoices", icon: Receipt, managerOnly: true },
  { path: "/payments", label: "Payments", icon: CreditCard, managerOnly: true },
  { path: "/expenses", label: "Expenses", icon: Wallet },
  { path: "/reports", label: "Reports", icon: BarChart3, adminOnly: true },
  { path: "/profile", label: "Profile", icon: UserIcon },
  { path: "/settings", label: "Settings", icon: Settings, managerOnly: true },
];


const hiddenRoutes = [
  "/requests/new",
  "/tasks/new",
  "/invoices/new",
  "/quotes/new",
  "/jobs/new",
];

// Routes where we hide the tab bar because the page has its own sticky action bar
const hiddenPrefixes = [
  "/visit/",
  "/request/",
];

export default function MobileTabBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const [showMore, setShowMore] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { count: unreadLeadCount } = useUnreadLeads();
  const { isAdmin, isManager } = useAuth();
  const tabs = baseTabs.filter((t: any) => !t.managerOnly || isAdmin || isManager);

  // Warm caches for the primary mobile tabs once on mount so that
  // switching between Home / Search / Route / Map / Photos is instant.
  useEffect(() => {
    const warm = () => {
      ["/home", "/search", "/my-routes", "/map", "/photos"].forEach((p) => prefetchRoute(p));
    };
    const win = window as any;
    const id = typeof win.requestIdleCallback === "function"
      ? win.requestIdleCallback(warm, { timeout: 3000 })
      : (setTimeout(warm, 1200) as unknown as number);
    return () => {
      if (typeof win.cancelIdleCallback === "function") {
        try { win.cancelIdleCallback(id); } catch { /* noop */ }
      } else {
        clearTimeout(id);
      }
    };
  }, []);

  const isActive = (path: string) => {
    if (path === "/my-routes") return location.pathname.startsWith("/my-routes") || location.pathname.startsWith("/route/");
    if (path === "/home") return location.pathname === "/home";
    if (path === "/map") return location.pathname === "/map";
    return location.pathname.startsWith(path);
  };

  const isMoreActive = moreOptions.some(o => isActive(o.path));

  // Close menu on outside tap (mousedown + touchstart for iOS)
  useEffect(() => {
    if (!showMore) return;
    const handler = (e: MouseEvent | TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setShowMore(false);
      }
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("touchstart", handler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("touchstart", handler);
    };
  }, [showMore]);

  // Hide tab bar on creation screens and visit detail (has its own sticky action bar)
  if (
    hiddenRoutes.some(r => location.pathname === r || location.pathname.startsWith(r + "?")) ||
    hiddenPrefixes.some(p => location.pathname.startsWith(p)) ||
    /^\/requests\/(?!new)[^/]+/.test(location.pathname)
  ) {
    return null;
  }

  return (
    <nav className="md:hidden print:hidden fixed bottom-0 left-0 right-0 z-40 bg-card border-t border-border flex items-center justify-around pb-[env(safe-area-inset-bottom)] min-h-[4.25rem]" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 0.25rem)' }}>
      {tabs.map((tab) => {
        const active = isActive(tab.path);
        return (
          <button
            key={tab.path}
            onClick={() => {
              setShowMore(false);
              navigate(tab.path);
            }}
            onTouchStart={() => {
              prefetchRoute(tab.path);
            }}
            onMouseEnter={() => {
              prefetchRoute(tab.path);
            }}
            className={cn(
              "relative flex flex-col items-center justify-center gap-0.5 flex-1 py-2 transition-[transform,color] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] active:scale-[0.92]",
              active ? "text-primary" : "text-muted-foreground active:text-primary/60"
            )}
          >
            {active && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 h-[3px] w-8 rounded-b-full bg-primary animate-in fade-in slide-in-from-top-1 duration-200" />
            )}
            <div className={cn(
              "p-1 rounded-lg transition-[background-color,transform] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] relative",
              active && "bg-primary/10"
            )}>
              <tab.icon className={cn("h-5 w-5", active && "stroke-[2.5]")} />
              {tab.path === "/photos" && unreadLeadCount > 0 && (
                <span className="absolute -top-1 -right-1 inline-flex items-center justify-center min-w-[16px] h-4 rounded-full bg-destructive text-destructive-foreground text-[10px] font-bold px-1">
                  {unreadLeadCount > 99 ? "99+" : unreadLeadCount}
                </span>
              )}
            </div>
            <span className={cn(
              "text-[10px] font-semibold",
              active ? "text-primary" : "text-muted-foreground"
            )}>{tab.label}</span>
          </button>
        );
      })}

      {/* More (triple dot) button */}
      <div className="relative flex-1" ref={menuRef}>
        {/* Popup menu */}
        {showMore && (
          <div className="absolute bottom-full mb-2 right-0 bg-card rounded-lg border border-border shadow-high overflow-y-auto overscroll-contain min-w-[190px] max-h-[60vh] animate-in fade-in slide-in-from-bottom-2 duration-150 ease-out">
          {moreOptions.filter((o: any) => (!o.managerOnly || isAdmin || isManager) && (!o.adminOnly || isAdmin)).map((opt) => {
              const active = isActive(opt.path);
              const badgeCount = opt.path === "/leads" ? unreadLeadCount : 0;
              return (
                <button
                  key={opt.path}
                  onClick={() => { setShowMore(false); navigate(opt.path); }}
                  onTouchStart={() => prefetchRoute(opt.path)}
                  onMouseEnter={() => prefetchRoute(opt.path)}
                  className={cn(
                    "w-full flex items-center gap-3 px-4 py-3 text-left transition-colors duration-150",
                    active
                      ? "bg-primary/10 text-primary"
                      : "text-foreground hover:bg-muted/50 active:bg-muted"
                  )}
                >
                  <opt.icon className={cn("h-5 w-5", active && "stroke-[2.5]")} />
                  <span className="text-sm font-medium">{opt.label}</span>
                  {badgeCount > 0 && (
                    <span className="inline-flex items-center justify-center min-w-[20px] h-5 rounded-full bg-destructive text-destructive-foreground text-[11px] font-bold px-1.5">
                      {badgeCount > 99 ? "99+" : badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <button
          onClick={() => setShowMore(prev => !prev)}
          className={cn(
            "relative flex flex-col items-center justify-center gap-0.5 w-full py-2 transition-[transform,color] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] active:scale-[0.92]",
            isMoreActive || showMore ? "text-primary" : "text-muted-foreground active:text-primary/60"
          )}
        >
          {(isMoreActive || showMore) && (
            <span className="absolute top-0 left-1/2 -translate-x-1/2 h-[3px] w-8 rounded-b-full bg-primary animate-in fade-in slide-in-from-top-1 duration-200" />
          )}
          <div className={cn(
            "p-1 rounded-lg transition-[background-color,transform] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)]",
            (isMoreActive || showMore) && "bg-primary/10"
          )}>
            <EllipsisVertical className={cn("h-5 w-5", (isMoreActive || showMore) && "stroke-[2.5]")} />
          </div>
          <span className={cn(
            "text-[10px] font-semibold",
            isMoreActive || showMore ? "text-primary" : "text-muted-foreground"
          )}>More</span>
        </button>
      </div>
    </nav>
  );
}
