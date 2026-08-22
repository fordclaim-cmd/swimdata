import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTechNames } from "@/hooks/useTechNames";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Loader2, ShieldAlert, Check, RefreshCw } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface AlertRow {
  id: string;
  agent_id: string;
  day_of_week: number;
  previous_count: number;
  current_count: number;
  stops_lost: number;
  drop_pct: number;
  severity: string;
  baseline_date: string;
  created_at: string;
}

/**
 * Surfaces automated route-shrink alerts: a tech/day whose active stops dropped
 * to zero (critical) or shrank by 25%+ (warning) versus the last daily snapshot.
 */
export default function RouteDropAlertsPanel() {
  const techNames = useTechNames();
  const qc = useQueryClient();

  const { data: alerts = [], isLoading, isFetching } = useQuery({
    queryKey: ["route-drop-alerts"],
    staleTime: 30 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("route_drop_alerts")
        .select("id, agent_id, day_of_week, previous_count, current_count, stops_lost, drop_pct, severity, baseline_date, created_at")
        .eq("acknowledged", false)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return (data || []) as AlertRow[];
    },
  });

  const runCheck = async () => {
    const { data, error } = await supabase.rpc("check_route_stop_drops");
    if (error) {
      toast.error("Route check failed", { description: error.message });
      return;
    }
    const count = Number(data ?? 0);
    toast.success(count > 0 ? `${count} new route alert${count === 1 ? "" : "s"}` : "No route drops detected");
    qc.invalidateQueries({ queryKey: ["route-drop-alerts"] });
  };

  const acknowledge = async (id: string) => {
    const { data: userRes } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("route_drop_alerts")
      .update({
        acknowledged: true,
        acknowledged_at: new Date().toISOString(),
        acknowledged_by: userRes?.user?.id ?? null,
      })
      .eq("id", id);
    if (error) {
      toast.error("Could not dismiss alert", { description: error.message });
      return;
    }
    qc.invalidateQueries({ queryKey: ["route-drop-alerts"] });
  };

  return (
    <div className="bg-card border border-border rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-border flex items-start gap-3">
        <div
          className={cn(
            "h-9 w-9 rounded-xl flex items-center justify-center shrink-0",
            alerts.length ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
          )}
        >
          <ShieldAlert className="h-4.5 w-4.5" strokeWidth={2.5} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-sm">Route drop alerts</h3>
            <Badge variant={alerts.length ? "destructive" : "secondary"}>{alerts.length}</Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Raised automatically each day when a technician's stops on a weekday fall to zero, or shrink by 25% or more (3+ stops)
            versus the previous snapshot.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={runCheck} disabled={isFetching}>
          <RefreshCw className={cn("h-4 w-4 mr-1.5", isFetching && "animate-spin")} strokeWidth={2.5} />
          Run check
        </Button>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-8 text-muted-foreground text-sm">
          <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading alerts…
        </div>
      ) : alerts.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">No unexpected route drops detected.</p>
      ) : (
        <div className="divide-y divide-border">
          {alerts.map((a) => (
            <div key={a.id} className="px-4 py-3 flex items-center gap-3">
              <Badge variant={a.severity === "critical" ? "destructive" : "secondary"} className="shrink-0">
                {a.severity === "critical" ? "Emptied" : "Shrank"}
              </Badge>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate">
                  {techNames[a.agent_id] || "Unknown tech"} — {DAY_NAMES[a.day_of_week]}
                </div>
                <div className="text-xs text-muted-foreground">
                  {a.previous_count} → {a.current_count} stops ({a.stops_lost} lost, {a.drop_pct}%) · baseline {a.baseline_date} ·{" "}
                  {formatDistanceToNow(new Date(a.created_at), { addSuffix: true })}
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={() => acknowledge(a.id)}>
                <Check className="h-4 w-4 mr-1.5" strokeWidth={2.5} />
                Dismiss
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
