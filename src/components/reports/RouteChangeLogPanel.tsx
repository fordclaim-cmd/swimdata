import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useTechNames } from "@/hooks/useTechNames";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { History, Loader2, Download } from "lucide-react";
import { format } from "date-fns";
import { cn } from "@/lib/utils";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const ACTION_LABELS: Record<string, string> = {
  added: "Added to route",
  reassigned: "Reassigned",
  moved_day: "Moved day",
  reordered: "Reordered",
  unassigned: "Unassigned",
  restored: "Restored",
  deleted: "Deleted",
  frequency_changed: "Frequency changed",
};

const DESTRUCTIVE = new Set(["unassigned", "deleted"]);

interface LogRow {
  id: string;
  property_id: string | null;
  /** Derived from the embedded property — route_change_log stores no label. */
  location_label: string | null;
  action: string;
  source: string;
  agent_id: string | null;
  previous_agent_id: string | null;
  day_of_week: number | null;
  previous_day_of_week: number | null;
  route_order: number | null;
  previous_route_order: number | null;
  actor_id: string | null;
  changed_at: string;
}

/**
 * Route change audit log — who or what changed a route stop and when.
 * "Automatic" entries are side-effects of another change (e.g. clearing the
 * technician on a pool cascading into its route stop), not a direct route edit.
 */
export default function RouteChangeLogPanel() {
  const names = useTechNames();
  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState("all");
  const [days, setDays] = useState("7");

  const { data = [], isLoading } = useQuery({
    queryKey: ["route-change-log", actionFilter, days],
    staleTime: 30 * 1000,
    queryFn: async () => {
      const since = new Date();
      since.setDate(since.getDate() - Number(days));
      let q = supabase
        .from("route_change_log")
        .select(
          "id, property_id, action, source, agent_id, previous_agent_id, day_of_week, previous_day_of_week, route_order, previous_route_order, actor_id, changed_at, locations(name)",
        )
        .gte("changed_at", since.toISOString())
        .order("changed_at", { ascending: false })
        .limit(500);
      if (actionFilter !== "all") q = q.eq("action", actionFilter);
      const { data, error } = await q;
      if (error) throw error;
      // The table has no label column — the pool name comes from the property.
      return (data || []).map(({ locations, ...r }): LogRow => ({
        ...r,
        location_label: locations?.name ?? null,
      }));
    },
  });

  const nameOf = (id: string | null | undefined) => (id ? names[id] || "Unknown user" : "Unassigned");

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return data;
    return data.filter((r) =>
      [r.location_label, nameOf(r.agent_id), nameOf(r.previous_agent_id), nameOf(r.actor_id), ACTION_LABELS[r.action]]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(term)),
    );
  }, [data, search, names]);

  const describe = (r: LogRow) => {
    switch (r.action) {
      case "reassigned":
        return `${nameOf(r.previous_agent_id)} → ${nameOf(r.agent_id)}`;
      case "moved_day":
        return `${DAY_NAMES[r.previous_day_of_week ?? 0]} → ${DAY_NAMES[r.day_of_week ?? 0]}`;
      case "reordered":
        return `Stop #${r.previous_route_order ?? "—"} → #${r.route_order ?? "—"} · ${nameOf(r.agent_id)}, ${DAY_NAMES[r.day_of_week ?? 0]}`;
      case "unassigned":
      case "deleted":
        return `Was ${nameOf(r.previous_agent_id ?? r.agent_id)}, ${DAY_NAMES[r.previous_day_of_week ?? r.day_of_week ?? 0]} stop #${r.previous_route_order ?? r.route_order ?? "—"}`;
      default:
        return `${nameOf(r.agent_id)}, ${DAY_NAMES[r.day_of_week ?? 0]} stop #${r.route_order ?? "—"}`;
    }
  };

  const exportCsv = () => {
    const lines = [["When", "Pool", "Change", "Details", "Changed by", "Type"].join(",")];
    rows.forEach((r) =>
      lines.push(
        [
          format(new Date(r.changed_at), "yyyy-MM-dd HH:mm"),
          r.location_label || "",
          ACTION_LABELS[r.action] || r.action,
          describe(r),
          nameOf(r.actor_id),
          r.source === "cascade" ? "Automatic" : "Direct edit",
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(","),
      ),
    );
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `route-change-log-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-card border border-border rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-border flex items-start gap-3">
        <div className="h-9 w-9 rounded-xl flex items-center justify-center shrink-0 bg-primary/10 text-primary">
          <History className="h-4.5 w-4.5" strokeWidth={2.5} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-sm">Route change log</h3>
            <Badge variant="secondary">{rows.length}</Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Every route stop added, reassigned, moved, reordered or unassigned — including bulk rebuilds — with who made the change
            and whether it was a direct edit or an automatic side-effect.
          </p>
        </div>
      </div>

      <div className="px-4 py-2.5 border-b border-border flex flex-col sm:flex-row gap-2">
        <Input
          placeholder="Search pool, tech or person…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="sm:max-w-xs"
        />
        <Select value={actionFilter} onValueChange={setActionFilter}>
          <SelectTrigger className="sm:w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All changes</SelectItem>
            {Object.entries(ACTION_LABELS).map(([k, v]) => (
              <SelectItem key={k} value={k}>{v}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="sm:w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="1">Last 24 hours</SelectItem>
            <SelectItem value="7">Last 7 days</SelectItem>
            <SelectItem value="30">Last 30 days</SelectItem>
            <SelectItem value="90">Last 90 days</SelectItem>
          </SelectContent>
        </Select>
        <Button variant="outline" size="sm" onClick={exportCsv} className="sm:ml-auto">
          <Download className="h-4 w-4 mr-1.5" strokeWidth={2.5} />
          Export CSV
        </Button>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-8 text-muted-foreground text-sm">
          <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading history…
        </div>
      ) : rows.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">No route changes in this period.</p>
      ) : (
        <div className="divide-y divide-border max-h-[32rem] overflow-y-auto">
          {rows.map((r) => (
            <div key={r.id} className="px-4 py-2.5 flex items-start gap-3">
              <Badge
                variant={DESTRUCTIVE.has(r.action) ? "destructive" : "secondary"}
                className="shrink-0 mt-0.5"
              >
                {ACTION_LABELS[r.action] || r.action}
              </Badge>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium truncate">
                  {r.property_id ? (
                    <Link to={`/location/${r.property_id}`} className="hover:underline">
                      {r.location_label || "Pool"}
                    </Link>
                  ) : (
                    r.location_label || "Pool"
                  )}
                </div>
                <div className="text-xs text-muted-foreground">{describe(r)}</div>
              </div>
              <div className="text-right shrink-0">
                <div className={cn("text-xs font-medium", r.source === "cascade" && "text-muted-foreground italic")}>
                  {r.source === "cascade" ? "Automatic" : nameOf(r.actor_id)}
                </div>
                <div className="text-xs text-muted-foreground">
                  {format(new Date(r.changed_at), "MMM d, h:mm a")}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
