import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTechNames } from "@/hooks/useTechNames";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { History, MapPin, UserCog, Repeat, Archive, CalendarDays, ShieldCheck } from "lucide-react";
import { parseDateOnly } from "@/lib/date-only";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FREQ_LABELS: Record<string, string> = {
  weekly_maintenance: "Weekly",
  biweekly_maintenance: "Bi-weekly",
  triweekly_maintenance: "Tri-weekly",
  repair: "Repair",
  service_call: "Service call",
  sales_call: "Sales call",
  pool_startup: "Pool startup",
};

type TimelineEvent = {
  id: string;
  at: string;
  icon: typeof MapPin;
  title: string;
  detail?: string;
  actorId?: string | null;
  tone?: "default" | "warning" | "destructive";
};

const dayName = (d: number | null | undefined) =>
  d === null || d === undefined || Number.isNaN(d) ? "no day" : DAYS[d] ?? `Day ${d}`;
const freqLabel = (f: string | null | undefined) => (f ? FREQ_LABELS[f] ?? f : "—");

export default function PoolTimeline({ locationId }: { locationId: string }) {
  const names = useTechNames();

  const { data, isLoading } = useQuery({
    queryKey: ["pool-timeline", locationId],
    queryFn: async () => {
      const [assignments, changes, service] = await Promise.all([
        supabase
          .from("route_assignments")
          .select("id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date, end_date, created_at")
          .eq("location_id", locationId)
          .order("created_at", { ascending: false }),
        supabase
          .from("route_change_log")
          .select("id, action, source, agent_id, previous_agent_id, day_of_week, previous_day_of_week, route_order, previous_route_order, actor_id, changed_at")
          .eq("location_id", locationId)
          .order("changed_at", { ascending: false })
          .limit(300),
        supabase
          .from("location_service_history")
          .select("id, field, previous_value, new_value, actor_id, changed_at")
          .eq("location_id", locationId)
          .order("changed_at", { ascending: false })
          .limit(300),
      ]);
      if (assignments.error) throw assignments.error;
      if (changes.error) throw changes.error;
      if (service.error) throw service.error;
      return {
        assignments: assignments.data ?? [],
        changes: changes.data ?? [],
        service: service.data ?? [],
      };
    },
  });

  const events = useMemo<TimelineEvent[]>(() => {
    if (!data) return [];
    const who = (id?: string | null) => (id ? names[id] || "Unknown tech" : "Unassigned");
    const list: TimelineEvent[] = [];

    for (const c of data.changes as any[]) {
      const movedTech = c.previous_agent_id && c.agent_id && c.previous_agent_id !== c.agent_id;
      const movedDay =
        c.previous_day_of_week !== null &&
        c.previous_day_of_week !== undefined &&
        c.previous_day_of_week !== c.day_of_week;
      let title: string;
      let tone: TimelineEvent["tone"] = "default";
      switch (c.action) {
        case "added":
          title = `Added to ${who(c.agent_id)}'s ${dayName(c.day_of_week)} route`;
          break;
        case "unassigned":
          title = `Removed from ${who(c.previous_agent_id ?? c.agent_id)}'s ${dayName(c.previous_day_of_week ?? c.day_of_week)} route`;
          tone = "destructive";
          break;
        case "reassigned":
          title = `Reassigned ${who(c.previous_agent_id)} → ${who(c.agent_id)}`;
          tone = "warning";
          break;
        case "reordered":
          title = `Stop order changed on ${who(c.agent_id)}'s ${dayName(c.day_of_week)} route`;
          break;
        default:
          title = movedTech
            ? `Route moved ${who(c.previous_agent_id)} → ${who(c.agent_id)}`
            : movedDay
              ? `Route day changed ${dayName(c.previous_day_of_week)} → ${dayName(c.day_of_week)}`
              : `Route ${String(c.action ?? "changed").replace(/_/g, " ")}`;
      }
      const bits: string[] = [];
      if (movedDay && c.action !== "reassigned") bits.push(`${dayName(c.previous_day_of_week)} → ${dayName(c.day_of_week)}`);
      if (
        c.previous_route_order !== null &&
        c.previous_route_order !== undefined &&
        c.previous_route_order !== c.route_order
      ) {
        bits.push(`stop #${c.previous_route_order + 1} → #${(c.route_order ?? 0) + 1}`);
      }
      if (c.source) bits.push(c.source === "cascade" ? "automatic cascade" : "direct edit");
      list.push({
        id: `chg-${c.id}`,
        at: c.changed_at,
        icon: c.action === "reassigned" ? UserCog : MapPin,
        title,
        detail: bits.join(" · ") || undefined,
        actorId: c.actor_id,
        tone,
      });
    }

    const serviceLabels: Record<
      string,
      { icon: typeof MapPin; label: (p: string | null, n: string | null) => string; tone?: TimelineEvent["tone"] }
    > = {
      assigned_agent_id: { icon: UserCog, label: (p, n) => `Technician changed ${who(p)} → ${who(n)}` },
      day_of_week: {
        icon: CalendarDays,
        label: (p, n) =>
          `Service day changed ${dayName(p === null ? null : Number(p))} → ${dayName(n === null ? null : Number(n))}`,
      },
      visit_frequency: { icon: Repeat, label: (p, n) => `Visit frequency changed ${freqLabel(p)} → ${freqLabel(n)}` },
      monthly_service_client: {
        icon: ShieldCheck,
        label: (_p, n) => (n === "true" ? "Marked Monthly service client" : "Marked Non-Monthly"),
      },
      monthly_override: {
        icon: ShieldCheck,
        label: (_p, n) =>
          n === null
            ? "Monthly admin override cleared (back to auto)"
            : `Monthly admin override set to ${n === "true" ? "Monthly" : "Non-Monthly"}`,
      },
      active: { icon: Archive, label: (_p, n) => (n === "true" ? "Pool reactivated" : "Pool archived"), tone: "warning" },
    };

    for (const s of data.service as any[]) {
      const cfg = serviceLabels[s.field];
      if (!cfg) continue;
      list.push({
        id: `svc-${s.id}`,
        at: s.changed_at,
        icon: cfg.icon,
        title: cfg.label(s.previous_value ?? null, s.new_value ?? null),
        actorId: s.actor_id,
        tone: cfg.tone,
      });
    }

    for (const a of data.assignments as any[]) {
      if (a.end_date) {
        list.push({
          id: `ra-end-${a.id}`,
          at: `${a.end_date}T23:59:00Z`,
          icon: MapPin,
          title: `Route stop closed on ${who(a.agent_id)}'s ${dayName(a.day_of_week)} route`,
          detail: `${freqLabel(a.visit_frequency)} · ended ${parseDateOnly(a.end_date).toLocaleDateString()}`,
          tone: "destructive",
        });
      }
      list.push({
        id: `ra-start-${a.id}`,
        at: a.anchor_date ? `${a.anchor_date}T00:00:00Z` : a.created_at,
        icon: MapPin,
        title: `Route stop created for ${who(a.agent_id)} — ${dayName(a.day_of_week)}`,
        detail: `${freqLabel(a.visit_frequency)} · stop #${(a.route_order ?? 0) + 1}${a.active === false ? " · closed" : ""}`,
      });
    }

    return list.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime());
  }, [data, names]);

  const activeStops = (data?.assignments ?? []).filter((a: any) => a.active !== false);

  return (
    <Card>
      <CardHeader className="space-y-1">
        <CardTitle className="text-base flex items-center gap-2">
          <History className="h-4 w-4" strokeWidth={2.5} />
          Service timeline
          <Badge variant="outline" className="ml-1 text-[10px]">Admin / Manager</Badge>
        </CardTitle>
        <CardDescription>
          Every route stop, technician change and visit-frequency change recorded for this pool, newest first.
          {activeStops.length > 0 &&
            ` Currently ${activeStops.length} active route stop${activeStops.length === 1 ? "" : "s"}.`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No route or service history recorded yet.</p>
        ) : (
          <ol className="relative border-l border-border pl-4 space-y-2">
            {events.map((e) => {
              const Icon = e.icon;
              return (
                <li key={e.id} className="relative">
                  <span
                    className={`absolute -left-[22px] top-1 flex h-4 w-4 items-center justify-center rounded-full ring-4 ring-background ${
                      e.tone === "destructive"
                        ? "bg-destructive/15"
                        : e.tone === "warning"
                          ? "bg-amber-500/15"
                          : "bg-primary/10"
                    }`}
                  >
                    <Icon
                      className={`h-2.5 w-2.5 ${
                        e.tone === "destructive"
                          ? "text-destructive"
                          : e.tone === "warning"
                            ? "text-amber-600"
                            : "text-primary"
                      }`}
                      strokeWidth={2.5}
                    />
                  </span>
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <p className="text-sm font-medium text-foreground">{e.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(e.at).toLocaleString()}
                      {e.detail ? ` · ${e.detail}` : ""}
                      {e.actorId ? ` · by ${names[e.actorId] || "system"}` : ""}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
