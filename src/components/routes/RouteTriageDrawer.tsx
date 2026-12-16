import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { format, parseISO } from "date-fns";
import {
  AlertTriangle,
  CalendarClock,
  ClipboardCheck,
  ExternalLink,
  Hammer,
  Loader2,
  MapPinOff,
  RefreshCw,
} from "lucide-react";
import { useTechNames } from "@/hooks/useTechNames";
import {
  TRIAGE_LOOKBACK_DAYS,
  useRouteTriageData,
  type MissedStopItem,
} from "@/hooks/useRouteTriageData";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function RouteTriageDrawer({
  open,
  onOpenChange,
  defaultTab = "unrouted",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?: "unrouted" | "missed";
}) {
  const navigate = useNavigate();
  const techNames = useTechNames();
  const [tab, setTab] = useState<"unrouted" | "missed">(defaultTab);
  const { data, isLoading, isFetching, isError, refetch } = useRouteTriageData(open);

  const unrouted = data?.unrouted ?? [];
  const missed = useMemo(() => data?.missed ?? [], [data?.missed]);
  const reassignedCount = data?.reassignedCount ?? 0;

  const missedByDate = useMemo(() => {
    const grouped = new Map<string, MissedStopItem[]>();
    for (const item of missed) {
      const list = grouped.get(item.scheduledDate) ?? [];
      list.push(item);
      grouped.set(item.scheduledDate, list);
    }
    return [...grouped.entries()];
  }, [missed]);

  const go = (href: string) => {
    onOpenChange(false);
    navigate(href);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-lg flex flex-col overflow-hidden p-0">
        <SheetHeader className="px-5 pt-5 pb-3 border-b border-border">
          <div className="flex items-center justify-between gap-2 pr-6">
            <div>
              <SheetTitle className="text-base font-bold">Route Triage</SheetTitle>
              <SheetDescription className="text-xs">
                Unrouted monthly pools &amp; missed scheduled visits needing recovery.
              </SheetDescription>
            </div>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="h-8 w-8 shrink-0"
              onClick={() => refetch()}
              disabled={isFetching}
              title="Refresh triage list"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </SheetHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as "unrouted" | "missed")}
          className="flex-1 flex flex-col min-h-0"
        >
          <div className="px-5 pt-3">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="unrouted" className="gap-1.5 text-xs">
                <MapPinOff className="h-3.5 w-3.5" />
                Unrouted
                <Badge variant={unrouted.length ? "destructive" : "secondary"} className="h-5 px-1.5 text-[10px]">
                  {isLoading ? "–" : unrouted.length}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="missed" className="gap-1.5 text-xs">
                <AlertTriangle className="h-3.5 w-3.5" />
                Missed ({TRIAGE_LOOKBACK_DAYS}d)
                <Badge variant={missed.length ? "destructive" : "secondary"} className="h-5 px-1.5 text-[10px]">
                  {isLoading ? "–" : missed.length}
                </Badge>
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="unrouted" className="flex-1 overflow-y-auto px-5 py-3 space-y-2 mt-0">
            {isLoading ? (
              <div className="flex items-center justify-center py-12 text-muted-foreground text-xs gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading unrouted pools...
              </div>
            ) : isError ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-center space-y-2">
                <p className="text-xs text-destructive font-medium">Couldn&apos;t load route triage data.</p>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => refetch()}>
                  Retry
                </Button>
              </div>
            ) : unrouted.length === 0 ? (
              <div className="rounded-xl border border-border bg-muted/30 p-6 text-center text-xs text-muted-foreground">
                Every active monthly pool is on a route.
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 pb-1">
                  <p className="text-[11px] text-muted-foreground">
                    Assign through Route Builder or Assignments to keep recurring schedules in sync.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs shrink-0"
                    onClick={() => go("/routes/assignments?tech=unassigned")}
                  >
                    View all
                  </Button>
                </div>
                {unrouted.map((item) => {
                  const lastTechName = item.lastTechId ? techNames[item.lastTechId] : null;
                  const lastDayLabel = item.lastDay != null && DAY_NAMES[item.lastDay] ? DAY_NAMES[item.lastDay] : null;
                  const builderParams = new URLSearchParams();
                  if (item.lastTechId) builderParams.set("tech", item.lastTechId);
                  if (item.lastDay != null && item.lastDay >= 0 && item.lastDay <= 6) {
                    builderParams.set("day", String(item.lastDay));
                  }
                  const builderHref = `/routes/builder${builderParams.toString() ? `?${builderParams.toString()}` : ""}`;
                  return (
                    <div
                      key={item.locationId}
                      className="rounded-xl border border-border bg-card p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-foreground truncate">{item.customerName}</p>
                          <p className="text-xs text-muted-foreground truncate">{item.address || item.poolName}</p>
                        </div>
                        <Badge
                          variant="outline"
                          className="shrink-0 text-[10px] border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
                        >
                          No route
                        </Badge>
                      </div>
                      {(lastTechName || lastDayLabel) && (
                        <p className="text-[11px] text-muted-foreground">
                          Last on: {[lastTechName, lastDayLabel].filter(Boolean).join(" · ")}
                        </p>
                      )}
                      <div className="flex items-center gap-2 pt-0.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="h-7 text-xs gap-1"
                          onClick={() => go(builderHref)}
                        >
                          <Hammer className="h-3 w-3" /> Open in Builder
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 text-xs gap-1 text-muted-foreground"
                          onClick={() => go(`/location/${item.locationId}`)}
                        >
                          <ExternalLink className="h-3 w-3" /> Pool
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </TabsContent>

          <TabsContent value="missed" className="flex-1 overflow-y-auto px-5 py-3 space-y-3 mt-0">
            {isLoading ? (
              <div className="flex items-center justify-center py-12 text-muted-foreground text-xs gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading missed stops...
              </div>
            ) : isError ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-center space-y-2">
                <p className="text-xs text-destructive font-medium">Couldn&apos;t load missed stops.</p>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => refetch()}>
                  Retry
                </Button>
              </div>
            ) : missed.length === 0 ? (
              <div className="rounded-xl border border-border bg-muted/30 p-6 text-center text-xs text-muted-foreground">
                No unrecovered missed stops in the last {TRIAGE_LOOKBACK_DAYS} days.
                {reassignedCount > 0 && (
                  <p className="mt-1 text-[11px]">
                    ({reassignedCount} earlier miss{reassignedCount === 1 ? "" : "es"} already made up later in the same week.)
                  </p>
                )}
              </div>
            ) : (
              <>
                <p className="text-[11px] text-muted-foreground">
                  Mon–Sun week rule: stops re-booked later in the same week are excluded
                  {reassignedCount > 0 ? ` (${reassignedCount} made up).` : "."}
                </p>
                {missedByDate.map(([dateStr, items]) => (
                  <div key={dateStr} className="space-y-1.5">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-xs font-bold text-foreground">
                        {format(parseISO(dateStr), "EEE, MMM d")}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {items.length} stop{items.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    {items.map((item) => {
                      const techName = (item.agentId && techNames[item.agentId]) || "Unassigned";
                      const dashParams = new URLSearchParams({ date: item.scheduledDate });
                      if (item.agentId) dashParams.set("tech", item.agentId);
                      return (
                        <div
                          key={item.id}
                          className="rounded-xl border border-border bg-card p-3 space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-foreground truncate">{item.customerName}</p>
                              <p className="text-xs text-muted-foreground truncate">{item.address || item.poolName}</p>
                            </div>
                            <span className="text-[11px] font-medium text-muted-foreground shrink-0">
                              {techName}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 pt-0.5 flex-wrap">
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              className="h-7 text-xs gap-1"
                              onClick={() => go(`/visit/${item.id}`)}
                            >
                              <ClipboardCheck className="h-3 w-3" /> Visit
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs gap-1"
                              onClick={() => go(`/routes/dashboard?${dashParams.toString()}`)}
                            >
                              <CalendarClock className="h-3 w-3" /> Open Day
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 text-xs gap-1 text-muted-foreground"
                              onClick={() => go(`/location/${item.locationId}`)}
                            >
                              <ExternalLink className="h-3 w-3" /> Pool
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </>
            )}
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
