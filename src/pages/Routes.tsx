import { useState, type ElementType } from "react";
import { Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { LayoutDashboard, Hammer, ClipboardList, Map as MapIcon, Inbox } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useRouteTriageData } from "@/hooks/useRouteTriageData";
import { buildRoutesTabUrl, parseRouteDateParam, type RouteTab } from "@/lib/routes-url";
import { RouteTriageDrawer } from "@/components/routes/RouteTriageDrawer";
import { cn } from "@/lib/utils";

const TABS: {
  key: RouteTab;
  path: string;
  label: string;
  shortLabel: string;
  icon: ElementType;
  managerOnly?: boolean;
}[] = [
  { key: "dashboard", path: "/routes/dashboard", label: "Dashboard", shortLabel: "Dashboard", icon: LayoutDashboard },
  { key: "builder", path: "/routes/builder", label: "Builder", shortLabel: "Builder", icon: Hammer, managerOnly: true },
  { key: "assignments", path: "/routes/assignments", label: "Assignments", shortLabel: "Assignments", icon: ClipboardList, managerOnly: true },
];

export default function Routes() {
  const { isAdmin, isManager } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const canManageRoutes = isAdmin || isManager;
  const [triageOpen, setTriageOpen] = useState(false);

  const visibleTabs = TABS.filter((t) => !t.managerOnly || canManageRoutes);
  const showBar = visibleTabs.length > 1;

  // Lightweight cached triage count for admins/managers on /routes.
  const { data: triageData } = useRouteTriageData(canManageRoutes);
  const triageCount = (triageData?.unrouted.length ?? 0) + (triageData?.missed.length ?? 0);

  const openFleetMap = () => {
    const next = new URLSearchParams();
    const dateRaw = searchParams.get("date");
    if (dateRaw && parseRouteDateParam(dateRaw)) next.set("date", dateRaw);
    next.set("tech", "all");
    navigate(`/map?${next.toString()}`);
  };

  return (
    <div className="flex flex-col min-h-full w-full">
      {showBar && (
        <div className="sticky top-0 z-20 print:hidden">
          {/* Compact mobile switcher + Triage/Map access for admins & managers */}
          <div className="flex md:hidden items-center justify-between gap-2 px-3 py-2 border-b border-border/60 bg-card/95 backdrop-blur shrink-0">
            <nav aria-label="Routes sections mobile" className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {visibleTabs.map((tab) => {
                const active = location.pathname === tab.path;
                return (
                  <button
                    key={`m-${tab.key}`}
                    type="button"
                    onClick={() => {
                      if (active) return;
                      navigate(buildRoutesTabUrl(tab.key, searchParams));
                    }}
                    className={cn(
                      "shrink-0 inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors",
                      active
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "bg-muted/60 text-muted-foreground hover:text-foreground",
                    )}
                    aria-current={active ? "page" : undefined}
                  >
                    <tab.icon className="h-3 w-3" strokeWidth={2.5} />
                    {tab.shortLabel}
                  </button>
                );
              })}
            </nav>
            {canManageRoutes && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setTriageOpen(true)}
                  className="relative inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-[11px] font-semibold text-foreground"
                  aria-label="Open Route Triage"
                >
                  <Inbox className="h-3.5 w-3.5 text-primary" strokeWidth={2.5} />
                  {triageCount > 0 && (
                    <span className="inline-flex items-center justify-center rounded-full bg-destructive text-destructive-foreground px-1 min-w-[16px] h-[16px] text-[9px] font-bold">
                      {triageCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={openFleetMap}
                  className="inline-flex items-center justify-center rounded-lg border border-border bg-background p-1.5 text-foreground"
                  aria-label="Open Fleet Map"
                  title="Fleet Map"
                >
                  <MapIcon className="h-3.5 w-3.5 text-primary" strokeWidth={2.5} />
                </button>
              </div>
            )}
          </div>

          {/* Desktop sticky segmented tab bar */}
          <div className="hidden md:flex items-center justify-between gap-3 px-4 py-2 border-b border-border/60 bg-card/90 backdrop-blur shrink-0">
            <nav aria-label="Routes sections" className="inline-flex items-center gap-1 rounded-xl bg-muted/60 p-1">
              {visibleTabs.map((tab) => {
                const active = location.pathname === tab.path;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      if (active) return;
                      navigate(buildRoutesTabUrl(tab.key, searchParams));
                    }}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all",
                      active
                        ? "bg-card text-primary shadow-sm"
                        : "text-muted-foreground hover:text-foreground hover:bg-card/50",
                    )}
                    aria-current={active ? "page" : undefined}
                  >
                    <tab.icon className="h-3.5 w-3.5" strokeWidth={2.5} />
                    {tab.label}
                  </button>
                );
              })}
            </nav>

            {canManageRoutes && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTriageOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted/60 transition-colors"
                  title="Inspect unrouted monthly pools and unrecovered missed stops"
                >
                  <Inbox className="h-3.5 w-3.5 text-primary" strokeWidth={2.5} />
                  Triage
                  {triageCount > 0 && (
                    <span className="ml-0.5 inline-flex items-center justify-center rounded-full bg-destructive text-destructive-foreground px-1.5 min-w-[18px] h-[18px] text-[10px] font-bold">
                      {triageCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={openFleetMap}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted/60 transition-colors"
                  title="Open Fleet Map"
                >
                  <MapIcon className="h-3.5 w-3.5 text-primary" strokeWidth={2.5} />
                  Fleet Map
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      <div className="flex-1 min-w-0">
        <Outlet />
      </div>
      {canManageRoutes && (
        <RouteTriageDrawer open={triageOpen} onOpenChange={setTriageOpen} />
      )}
    </div>
  );
}
