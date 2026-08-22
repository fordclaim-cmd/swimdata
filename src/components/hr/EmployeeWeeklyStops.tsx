import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CalendarCheck } from "lucide-react";
import { formatCents } from "@/lib/money";
import { parseDateOnly, toDateOnlyString } from "@/lib/date-only";
import { format, startOfWeek, endOfWeek, addWeeks, subWeeks } from "date-fns";
import { ChevronDown } from "lucide-react";

const WEEKS = 12;

type StopRow = { id: string; date: string; name: string; cost: number; counted: boolean };

export default function EmployeeWeeklyStops({ userId }: { userId: string | null }) {
  const [weeks, setWeeks] = useState<{ key: string; label: string; count: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [monthlyCost, setMonthlyCost] = useState(0);
  const [selectedWeek, setSelectedWeek] = useState<string | null>(null);
  const [stops, setStops] = useState<StopRow[]>([]);
  const [stopsLoading, setStopsLoading] = useState(false);

  useEffect(() => {
    if (!userId) { setLoading(false); return; }
    (async () => {
      setLoading(true);
      const start = startOfWeek(subWeeks(new Date(), WEEKS - 1), { weekStartsOn: 1 });
      const { data } = await supabase
        .from("visits")
        .select("scheduled_date, completed_at")
        .eq("agent_id", userId)
        .eq("status", "completed")
        .gte("scheduled_date", toDateOnlyString(start));

      const buckets: Record<string, number> = {};
      for (let i = 0; i < WEEKS; i++) {
        buckets[toDateOnlyString(addWeeks(start, i))] = 0;
      }
      (data || []).forEach((v: any) => {
        const d = v.scheduled_date ? parseDateOnly(v.scheduled_date) : new Date(v.completed_at);
        const k = toDateOnlyString(startOfWeek(d, { weekStartsOn: 1 }));
        if (k in buckets) buckets[k] += 1;
      });
      const { data: locs } = await supabase
        .from("locations")
        .select("service_cost")
        .eq("assigned_agent_id", userId)
        .eq("monthly_service_client", true);
      setMonthlyCost((locs || []).reduce((s: number, l: any) => s + (l.service_cost || 0), 0));

      const sorted = Object.entries(buckets)
        .map(([key, count]) => ({
          key,
          label: format(parseDateOnly(key), "MMM d"),
          count,
        }))
        .sort((a, b) => a.key.localeCompare(b.key));
      setWeeks(sorted);
      setSelectedWeek(sorted[sorted.length - 1]?.key || null);
      setLoading(false);
    })();
  }, [userId]);

  useEffect(() => {
    if (!userId || !selectedWeek) { setStops([]); return; }
    let cancelled = false;
    (async () => {
      setStopsLoading(true);
      const start = parseDateOnly(selectedWeek);
      const end = endOfWeek(start, { weekStartsOn: 1 });
      const { data } = await supabase
        .from("visits")
        .select("id, location_id, scheduled_date, completed_at, locations(name, service_cost)")
        .eq("agent_id", userId)
        .eq("status", "completed")
        .gte("scheduled_date", toDateOnlyString(start))
        .lte("scheduled_date", toDateOnlyString(end))
        .order("scheduled_date", { ascending: true });
      if (cancelled) return;
      const seen = new Set<string>();
      setStops(
        (data || []).map((v: any) => {
          const key = v.location_id || v.id;
          const first = !seen.has(key);
          if (first) seen.add(key);
          return {
            id: v.id,
            date: v.scheduled_date || (v.completed_at ? toDateOnlyString(new Date(v.completed_at)) : ""),
            name: v.locations?.name || "Unnamed pool",
            cost: first ? v.locations?.service_cost || 0 : 0,
            counted: first,
          };
        }),
      );
      setStopsLoading(false);
    })();
    return () => { cancelled = true; };
  }, [userId, selectedWeek]);

  const total = weeks.reduce((s, w) => s + w.count, 0);
  const avg = weeks.length ? total / weeks.length : 0;
  const max = Math.max(1, ...weeks.map(w => w.count));
  const weeklyValue = Math.round(monthlyCost / 4);
  const selected = weeks.find(w => w.key === selectedWeek);
  const stopsTotal = stops.reduce((s, r) => s + r.cost, 0);
  const uniquePools = stops.filter(s => s.counted).length;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarCheck className="h-5 w-5" strokeWidth={2.5} />
          Completed Stops by Week
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {!userId ? (
          <div className="text-sm text-muted-foreground">
            This employee isn't linked to an app login yet, so route activity can't be tracked.
          </div>
        ) : loading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <div className="rounded-xl glass-panel p-4">
                <div className="text-muted-foreground text-xs">Total ({WEEKS} wks)</div>
                <div className="text-2xl font-bold">{total}</div>
              </div>
              <div className="rounded-xl glass-panel p-4">
                <div className="text-muted-foreground text-xs">Avg / Week</div>
                <div className="text-2xl font-bold">{avg.toFixed(1)}</div>
              </div>
              <div className="rounded-xl glass-panel p-4">
                <div className="text-muted-foreground text-xs">Best Week</div>
                <div className="text-2xl font-bold">{Math.max(0, ...weeks.map(w => w.count))}</div>
              </div>
              <div className="rounded-xl glass-panel p-4">
                <div className="text-muted-foreground text-xs">Route / Month</div>
                <div className="text-2xl font-bold">{formatCents(monthlyCost)}</div>
              </div>
              <div className="rounded-xl glass-panel p-4">
                <div className="text-muted-foreground text-xs">Route / Week</div>
                <div className="text-2xl font-bold">{formatCents(Math.round(monthlyCost / 4))}</div>
              </div>
            </div>
            <div className="divide-y divide-border rounded-xl border border-border overflow-hidden">
              {weeks.slice().reverse().map(w => {
                const isSelected = selectedWeek === w.key;
                return (
                  <button
                    key={w.key}
                    type="button"
                    onClick={() => setSelectedWeek(w.key)}
                    className={`w-full flex items-center gap-3 px-3 py-2 text-left transition-colors ${
                      isSelected ? "bg-primary/10" : "hover:bg-muted/50"
                    }`}
                  >
                    <span className={`text-xs w-20 shrink-0 ${isSelected ? "text-primary font-medium" : "text-muted-foreground"}`}>
                      Wk of {w.label}
                    </span>
                    <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
                      <div className="h-full rounded-full pool-gradient" style={{ width: `${(w.count / max) * 100}%` }} />
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${isSelected ? "rotate-180" : ""}`}
                      strokeWidth={2.5}
                    />
                    <span className="text-sm font-bold w-8 text-right">{w.count}</span>
                  </button>
                );
              })}
            </div>

            {selected && (
              <div className="rounded-xl glass-panel p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold">Week of {selected.label}</h4>
                  <span className="text-xs text-muted-foreground">{selected.count} completed stops</span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg bg-card border border-border p-3">
                    <div className="text-muted-foreground text-xs">Stops</div>
                    <div className="text-xl font-bold">{selected.count}</div>
                  </div>
                  <div className="rounded-lg bg-card border border-border p-3">
                    <div className="text-muted-foreground text-xs">vs Avg</div>
                    <div className="text-xl font-bold">{avg > 0 ? `${Math.round((selected.count / avg) * 100)}%` : "—"}</div>
                  </div>
                  <div className="rounded-lg bg-card border border-border p-3">
                    <div className="text-muted-foreground text-xs">Est. Route Value</div>
                    <div className="text-xl font-bold">{formatCents(weeklyValue)}</div>
                  </div>
                  <div className="rounded-lg bg-card border border-border p-3">
                    <div className="text-muted-foreground text-xs">% of Best Week</div>
                    <div className="text-xl font-bold">{Math.max(...weeks.map(w => w.count)) > 0 ? `${Math.round((selected.count / Math.max(...weeks.map(w => w.count))) * 100)}%` : "—"}</div>
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-card overflow-hidden">
                  <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                    <span className="text-xs font-semibold">Stops this week</span>
                    <span className="text-xs text-muted-foreground">
                      {stops.length} stops · {uniquePools} pools · {formatCents(stopsTotal)}
                    </span>
                  </div>
                  {stopsLoading ? (
                    <div className="px-3 py-3 text-sm text-muted-foreground">Loading stops…</div>
                  ) : stops.length === 0 ? (
                    <div className="px-3 py-3 text-sm text-muted-foreground">No completed stops this week.</div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-border">
                      {stops.map(s => (
                        <div key={s.id} className="flex items-center gap-3 px-3 py-2">
                          <span className="text-xs text-muted-foreground w-14 shrink-0">
                            {s.date ? format(parseDateOnly(s.date), "EEE d") : "—"}
                          </span>
                          <span className="text-sm flex-1 min-w-0 truncate">{s.name}</span>
                          <span className={`text-sm shrink-0 ${s.counted ? "font-semibold" : "text-muted-foreground"}`}>
                            {s.counted ? formatCents(s.cost) : "Included"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
