import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useTechNames } from "@/hooks/useTechNames";
import { VISIT_TYPE_LABELS, VISIT_FREQUENCY_LABELS } from "@/lib/pool-data";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, AlertTriangle, CopyPlus, Download, MapPin } from "lucide-react";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import RouteDropAlertsPanel from "./RouteDropAlertsPanel";
import RouteChangeLogPanel from "./RouteChangeLogPanel";
import TriggerRegressionPanel from "./TriggerRegressionPanel";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface StopRow {
  agent_id: string | null;
  day_of_week: number;
  route_order: number | null;
  visit_frequency: string;
}
interface LocRow {
  id: string;
  name: string;
  address: string;
  city: string | null;
  visit_frequency: string;
  monthly_service_client: boolean;
  customer: string;
  stops: StopRow[];
  /** Why a pool has no live stop: last route that expired, or never assigned. */
  lastEnded: { end_date: string; agent_id: string | null; day_of_week: number } | null;
}

/**
 * Route health: active monthly pools that are on nobody's route (0 stops),
 * and active pools that sit on 2+ route stops. Multiple stops are legitimate
 * for pools serviced more than once a week — the report flags them so a
 * manager can confirm they are intentional rather than duplicates.
 */
export default function RouteHealthTab() {
  const [search, setSearch] = useState("");
  const techNames = useTechNames();

  const { data, isLoading } = useQuery({
    queryKey: ["route-health-report"],
    staleTime: 60 * 1000,
    queryFn: async () => {
      const today = format(new Date(), "yyyy-MM-dd");
      const [locations, assignments] = await Promise.all([
        // `name` is not unique — 7 pool names are shared by 128 active pools —
        // so it cannot carry range paging on its own. Tie-break on the id.
        paginateAll<any>((from, to) =>
          supabase
            .from("locations")
            .select("id, name, address, city, visit_frequency, monthly_service_client, customers(name)")
            .eq("active", true)
            .order("name")
            .order("id")
            .range(from, to),
        ),
        // route_assignments keys pools by property_id; `location_id` is the
        // name this report uses for it, so alias rather than rename downstream.
        // Ordering by id is what makes the paging safe here — there is no
        // natural order to this read, and unordered range paging is "rows
        // 1001-2000 of whatever the planner chose", twice.
        paginateAll<any>((from, to) =>
          supabase
            .from("route_assignments")
            .select("location_id:property_id, agent_id, day_of_week, route_order, visit_frequency, end_date")
            .eq("active", true)
            .order("id")
            .range(from, to),
        ),
      ]);

      const byLoc = new Map<string, StopRow[]>();
      const expiredByLoc = new Map<string, LocRow["lastEnded"]>();
      for (const a of assignments) {
        // Only open or not-yet-expired assignments count as a live route stop.
        if (a.end_date && a.end_date < today) {
          const prev = expiredByLoc.get(a.location_id);
          if (!prev || a.end_date > prev.end_date) {
            expiredByLoc.set(a.location_id, { end_date: a.end_date, agent_id: a.agent_id, day_of_week: a.day_of_week });
          }
          continue;
        }
        const list = byLoc.get(a.location_id) || [];
        list.push(a);
        byLoc.set(a.location_id, list);
      }

      return locations.map<LocRow>((l) => ({
        id: l.id,
        name: l.name,
        address: l.address,
        city: l.city,
        visit_frequency: l.visit_frequency,
        monthly_service_client: l.monthly_service_client,
        customer: l.customers?.name || "—",
        stops: (byLoc.get(l.id) || []).sort((a, b) => a.day_of_week - b.day_of_week),
        lastEnded: expiredByLoc.get(l.id) || null,
      }));
    },
  });

  const { noStops, multiStops } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const match = (l: LocRow) =>
      !q || l.name.toLowerCase().includes(q) || l.customer.toLowerCase().includes(q) || (l.address || "").toLowerCase().includes(q);
    const rows = (data || []).filter(match);
    return {
      noStops: rows.filter((l) => l.monthly_service_client && l.stops.length === 0),
      multiStops: rows.filter((l) => l.stops.length >= 2),
    };
  }, [data, search]);

  const exportCsv = () => {
    const lines = [["Issue", "Customer", "Pool", "Address", "Visit Frequency", "Stops", "Days", "Techs", "Reason"].join(",")];
    const row = (issue: string, l: LocRow) =>
      [
        issue,
        l.customer,
        l.name,
        `${l.address}${l.city ? `, ${l.city}` : ""}`,
        VISIT_FREQUENCY_LABELS[l.visit_frequency] || l.visit_frequency,
        String(l.stops.length),
        l.stops.map((s) => DAY_NAMES[s.day_of_week]).join(" | "),
        l.stops.map((s) => (s.agent_id ? techNames[s.agent_id] || "Unknown" : "Unassigned")).join(" | "),
        l.stops.length
          ? ""
          : l.lastEnded
            ? `Route ended ${l.lastEnded.end_date} (${DAY_NAMES[l.lastEnded.day_of_week]} — ${l.lastEnded.agent_id ? techNames[l.lastEnded.agent_id] || "Unknown" : "Unassigned"})`
            : "Never assigned to a route",
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(",");
    noStops.forEach((l) => lines.push(row("No route stop", l)));
    multiStops.forEach((l) => lines.push(row("Multiple route stops", l)));
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `route-report-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading route report…
      </div>
    );
  }

  const Section = ({
    title,
    description,
    icon: Icon,
    tone,
    rows,
  }: {
    title: string;
    description: string;
    icon: React.ElementType;
    tone: "destructive" | "warning";
    rows: LocRow[];
  }) => (
    <div className="bg-card border border-border rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-border flex items-start gap-3">
        <div
          className={cn(
            "h-9 w-9 rounded-xl flex items-center justify-center shrink-0",
            tone === "destructive" ? "bg-destructive/10 text-destructive" : "bg-accent/15 text-accent-foreground",
          )}
        >
          <Icon className="h-4.5 w-4.5" strokeWidth={2.5} />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-sm">{title}</h3>
            <Badge variant={tone === "destructive" ? "destructive" : "secondary"}>{rows.length}</Badge>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">{description}</p>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground text-center">Nothing to review here.</p>
      ) : (
        <div className="divide-y divide-border">
          {rows.map((l) => (
            <Link
              key={l.id}
              to={`/location/${l.id}`}
              className="flex items-start justify-between gap-3 px-4 py-3 hover:bg-muted/50 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold truncate">{l.customer}</p>
                <p className="text-xs text-muted-foreground truncate">
                  {l.name} · {l.address}
                  {l.city ? `, ${l.city}` : ""}
                </p>
                {l.stops.length > 0 && (
                  <p className="text-xs text-muted-foreground mt-1">
                    {l.stops
                      .map(
                        (s) =>
                          `${DAY_NAMES[s.day_of_week]} — ${s.agent_id ? techNames[s.agent_id] || "Unknown tech" : "Unassigned"}`,
                      )
                      .join(" • ")}
                  </p>
                )}
                {l.stops.length === 0 && (
                  <p className="text-xs text-destructive mt-1">
                    {l.lastEnded
                      ? `Route ended ${format(new Date(`${l.lastEnded.end_date}T00:00:00`), "MMM d, yyyy")} · ${DAY_NAMES[l.lastEnded.day_of_week]} — ${l.lastEnded.agent_id ? techNames[l.lastEnded.agent_id] || "Unknown tech" : "Unassigned"}`
                      : "Never assigned to a route"}
                  </p>
                )}
              </div>
              <Badge variant="outline" className="shrink-0 whitespace-nowrap">
                {VISIT_FREQUENCY_LABELS[l.visit_frequency] || l.visit_frequency}
              </Badge>
            </Link>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <Input
          placeholder="Search customer, pool or address…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="sm:max-w-sm"
        />
        <Button variant="outline" size="sm" onClick={exportCsv} className="sm:ml-auto">
          <Download className="h-4 w-4 mr-1.5" strokeWidth={2.5} />
          Export CSV
        </Button>
      </div>

      <RouteDropAlertsPanel />

      <Section
        title="Monthly pools with no route stop"
        description="Active monthly-billed pools that are not on any technician's weekly route — they are being billed but never scheduled."
        icon={AlertTriangle}
        tone="destructive"
        rows={noStops}
      />

      <Section
        title="Pools with 2+ route stops"
        description="Active pools scheduled more than once. Expected for twice-weekly and daily commercial accounts — anything else is likely a duplicate."
        icon={CopyPlus}
        tone="warning"
        rows={multiStops}
      />

      <RouteChangeLogPanel />

      <TriggerRegressionPanel />

      <p className="text-xs text-muted-foreground px-1 flex items-start gap-1.5">
        <MapPin className="h-3.5 w-3.5 mt-0.5 shrink-0" strokeWidth={2.5} />
        Visit Frequency comes from the pool record and sets the gap between visits (weekly, bi-weekly, tri-weekly). Servicing a pool
        more than once a week is done by adding a route stop per service day, which is why commercial pools show multiple stops here.
      </p>
    </div>
  );
}
