import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  AlertTriangle, Loader2, RefreshCw, ArrowLeftRight, Trash2, CheckCircle2,
} from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { parseDateOnly } from "@/lib/date-only";
import { logActivity } from "@/lib/activity-log";

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export type RouteSyncIssue = {
  location_id: string;
  location_name: string | null;
  customer_name: string | null;
  location_active: boolean;
  visit_agent_id: string | null;
  visit_agent_name: string | null;
  visit_count: number;
  visit_days: number[] | null;
  next_visit_date: string | null;
  assignment_id: string | null;
  assignment_agent_id: string | null;
  assignment_agent_name: string | null;
  assignment_day: number | null;
  reason: "inactive_pool" | "no_assignment" | "mixed_coverage" | "no_tech" | "different_tech";
};

const REASON_TEXT: Record<RouteSyncIssue["reason"], string> = {
  different_tech: "Runs with a different tech than the master route says",
  no_assignment: "On a tech's route but has no master route entry",
  no_tech: "Master route entry has no tech",
  mixed_coverage: "Upcoming stops are split between techs",
  inactive_pool: "Pool is inactive but still has upcoming stops",
};

export function useRouteSyncIssues(enabled: boolean) {
  return useQuery<RouteSyncIssue[]>({
    queryKey: ["route-builder", "sync-issues"],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("route_sync_issues");
      if (error) throw error;
      return (data ?? []) as RouteSyncIssue[];
    },
  });
}

export default function RouteSyncIssuesPanel({
  open, onOpenChange, onFixed,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onFixed?: () => void;
}) {
  const { data: issues = [], isFetching, refetch } = useRouteSyncIssues(open);
  const [busy, setBusy] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const g = new Map<string, RouteSyncIssue[]>();
    for (const i of issues) {
      const key = i.visit_agent_name || i.assignment_agent_name || "Unassigned";
      g.set(key, [...(g.get(key) || []), i]);
    }
    return Array.from(g.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [issues]);

  async function run(
    key: string,
    fn: () => Promise<{ error: any }>,
    successMsg: string,
    activity: { action: string; issue: RouteSyncIssue },
  ) {
    setBusy(key);
    const { error } = await fn();
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    toast.success(successMsg);
    logActivity({
      action: activity.action,
      entityType: "route",
      entityId: activity.issue.location_id,
      entityLabel: activity.issue.location_name || "Pool",
    });
    await refetch();
    onFixed?.();
  }

  const syncMasterFromVisits = (i: RouteSyncIssue) =>
    run(
      `visits:${i.location_id}`,
      () => (supabase as any).rpc("sync_assignment_from_visits", {
        _location_id: i.location_id,
        _agent_id: i.visit_agent_id,
        _day: i.visit_days?.[0] ?? i.assignment_day ?? 1,
      }),
      "Master route updated to match the stops",
      { action: "synced master route from stops", issue: i },
    );

  const syncStopsFromMaster = (i: RouteSyncIssue) =>
    run(
      `route:${i.location_id}`,
      () => (supabase as any).rpc("sync_visits_from_assignment", { _location_id: i.location_id }),
      "Upcoming stops moved back to the master route",
      { action: "synced stops from master route", issue: i },
    );

  const removeFromRoute = (i: RouteSyncIssue) =>
    run(
      `remove:${i.location_id}`,
      () => (supabase as any).rpc("remove_location_from_route", { _location_id: i.location_id }),
      "Pool removed from the route",
      { action: "removed pool from route", issue: i },
    );

  async function fixAll() {
    const fixable = issues.filter(
      (i) => i.location_active && i.visit_agent_id && i.reason !== "mixed_coverage",
    );
    if (!fixable.length) return;
    setBusy("all");
    let ok = 0;
    for (const i of fixable) {
      const { error } = await (supabase as any).rpc("sync_assignment_from_visits", {
        _location_id: i.location_id,
        _agent_id: i.visit_agent_id,
        _day: i.visit_days?.[0] ?? i.assignment_day ?? 1,
      });
      if (!error) ok++;
    }
    setBusy(null);
    toast.success(`Fixed ${ok} of ${fixable.length} pools`);
    await refetch();
    onFixed?.();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" strokeWidth={2.5} /> Route sync issues
          </DialogTitle>
          <DialogDescription>
            Pools whose upcoming stops disagree with the master route — these show on the Routes
            Dashboard but are missing (or listed under a different tech) in Route Builder and Route
            Assignments. One-off cover days this week are ignored.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            {isFetching ? "Checking…" : `${issues.length} pool${issues.length === 1 ? "" : "s"} out of sync`}
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching} className="gap-1.5">
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} strokeWidth={2.5} />
              Recheck
            </Button>
            <Button size="sm" onClick={fixAll} disabled={busy === "all" || !issues.length} className="gap-1.5">
              {busy === "all" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={2.5} />}
              Fix all
            </Button>
          </div>
        </div>

        {!isFetching && issues.length === 0 && (
          <div className="rounded-lg border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
            Every route stop matches its master route.
          </div>
        )}

        <div className="space-y-4">
          {grouped.map(([tech, rows]) => (
            <div key={tech} className="rounded-lg border">
              <div className="px-3 py-2 border-b bg-muted/40 text-sm font-semibold">
                {tech} <span className="text-muted-foreground font-normal">({rows.length})</span>
              </div>
              <div className="divide-y">
                {rows.map((i) => (
                  <div key={`${i.location_id}-${i.reason}`} className="px-3 py-2.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{i.location_name || "Unnamed pool"}</p>
                        <p className="text-xs text-muted-foreground truncate">{i.customer_name || "—"}</p>
                      </div>
                      <Badge variant={i.location_active ? "secondary" : "destructive"} className="shrink-0">
                        {REASON_TEXT[i.reason]}
                      </Badge>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-md bg-muted/40 p-2">
                        <p className="font-semibold text-muted-foreground">Stops say</p>
                        <p>{i.visit_agent_name || "No tech"}</p>
                        <p className="text-muted-foreground">
                          {(i.visit_days || []).map((d) => DAY_LABELS[d]).join(", ") || "—"} ·{" "}
                          {i.visit_count} stop{i.visit_count === 1 ? "" : "s"}
                          {i.next_visit_date ? ` · next ${format(parseDateOnly(i.next_visit_date), "MMM d")}` : ""}
                        </p>
                      </div>
                      <div className="rounded-md bg-muted/40 p-2">
                        <p className="font-semibold text-muted-foreground">Master route says</p>
                        <p>{i.assignment_id ? (i.assignment_agent_name || "No tech") : "No entry"}</p>
                        <p className="text-muted-foreground">
                          {typeof i.assignment_day === "number" ? DAY_LABELS[i.assignment_day] : "—"}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {i.location_active && i.visit_agent_id && i.reason !== "mixed_coverage" && (
                        <Button size="sm" variant="outline" className="gap-1.5"
                          onClick={() => syncMasterFromVisits(i)} disabled={busy === `visits:${i.location_id}`}>
                          {busy === `visits:${i.location_id}`
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            : <ArrowLeftRight className="h-3.5 w-3.5" strokeWidth={2.5} />}
                          Update master route
                        </Button>
                      )}
                      {i.assignment_id && (
                        <Button size="sm" variant="outline" className="gap-1.5"
                          onClick={() => syncStopsFromMaster(i)} disabled={busy === `route:${i.location_id}`}>
                          {busy === `route:${i.location_id}`
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            : <ArrowLeftRight className="h-3.5 w-3.5" strokeWidth={2.5} />}
                          Move stops back
                        </Button>
                      )}
                      {!i.location_active && (
                        <Button size="sm" variant="destructive" className="gap-1.5"
                          onClick={() => removeFromRoute(i)} disabled={busy === `remove:${i.location_id}`}>
                          {busy === `remove:${i.location_id}`
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            : <Trash2 className="h-3.5 w-3.5" strokeWidth={2.5} />}
                          Take off route
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Header button that surfaces the current out-of-sync count. */
export function SyncIssuesButton({ onClick }: { onClick: () => void }) {
  const { data: issues = [] } = useRouteSyncIssues(true);
  return (
    <Button size="sm" variant="outline" className="gap-1.5" onClick={onClick}>
      <AlertTriangle className="h-3.5 w-3.5" strokeWidth={2.5} />
      Sync issues
      {issues.length > 0 && (
        <Badge variant="destructive" className="ml-1 px-1.5 py-0 text-[10px]">{issues.length}</Badge>
      )}
    </Button>
  );
}
