import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { format, startOfWeek, endOfWeek, addWeeks } from "date-fns";
import { Loader2, ChevronLeft, ChevronRight, MapPin, CheckCircle2, AlertTriangle, HelpCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Weekly route GPS report, by technician.
 *
 * GPS is captured silently at check-in — technicians are never warned or
 * blocked. This is the only place the data surfaces (admin-only Reports page).
 */
export default function RouteGpsTab() {
  const [weekOffset, setWeekOffset] = useState(0);

  const { weekStart, weekEnd } = useMemo(() => {
    const base = addWeeks(new Date(), weekOffset);
    return {
      weekStart: startOfWeek(base, { weekStartsOn: 1 }),
      weekEnd: endOfWeek(base, { weekStartsOn: 1 }),
    };
  }, [weekOffset]);

  const startStr = format(weekStart, "yyyy-MM-dd");
  const endStr = format(weekEnd, "yyyy-MM-dd");

  const { data, isLoading } = useQuery({
    queryKey: ["route-gps-report", startStr, endStr],
    queryFn: async () => {
      // A week is ~1215 visits here, and one unpaged read returned PostgREST's
      // first 1000 of them: a compliance report that quietly covered four days
      // out of seven. Rather than page the joined select, ask two questions.
      //
      // Every row in the table below has been checked in (546 of the 1215), so
      // the pool join only has to travel for those. The denominator — stops
      // assigned, checked in or not — is one column wide and pages cheaply.
      const [checkedIn, scheduled, profilesRes] = await Promise.all([
        paginateAll<any>((from, to) =>
          supabase
            .from("visits")
            .select("id, scheduled_date, agent_id, status, started_at, gps_verified, gps_distance_meters, gps_checked_at, locations(name, address)")
            .gte("scheduled_date", startStr)
            .lte("scheduled_date", endStr)
            .not("started_at", "is", null)
            .order("scheduled_date")
            .order("id")
            .range(from, to),
        ),
        paginateAll<{ agent_id: string | null }>((from, to) =>
          supabase
            .from("visits")
            .select("agent_id")
            .gte("scheduled_date", startStr)
            .lte("scheduled_date", endStr)
            .order("id")
            .range(from, to),
        ),
        supabase.from("profiles").select("user_id, full_name"),
      ]);
      const names = new Map<string, string>();
      for (const p of (profilesRes.data as any[]) || []) names.set(p.user_id, p.full_name);
      const scheduledByTech = new Map<string, number>();
      for (const v of scheduled) {
        const key = v.agent_id || "unassigned";
        scheduledByTech.set(key, (scheduledByTech.get(key) || 0) + 1);
      }
      return { checkedIn, scheduledByTech, names };
    },
  });

  const byTech = useMemo(() => {
    if (!data) return [];
    // Techs come from the scheduled set, so someone who checked in nowhere all
    // week still shows up as 0/n rather than vanishing off the report.
    const groups = new Map<string, any[]>();
    for (const key of data.scheduledByTech.keys()) groups.set(key, []);
    for (const v of data.checkedIn) {
      const key = v.agent_id || "unassigned";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(v);
    }
    return Array.from(groups.entries())
      .map(([agentId, checkedIn]) => {
        const verified = checkedIn.filter((v) => v.gps_verified === true);
        const outOfRange = checkedIn.filter((v) => v.gps_verified === false);
        const noGps = checkedIn.filter((v) => v.gps_verified === null || v.gps_verified === undefined);
        const dists = checkedIn
          .map((v) => (v.gps_distance_meters == null ? null : Number(v.gps_distance_meters)))
          .filter((d): d is number => d != null);
        return {
          agentId,
          name: data.names.get(agentId) || "Unassigned",
          total: data.scheduledByTech.get(agentId) || checkedIn.length,
          checkedIn: checkedIn.length,
          verified: verified.length,
          outOfRange: outOfRange.length,
          noGps: noGps.length,
          avgDistance: dists.length ? Math.round(dists.reduce((a, b) => a + b, 0) / dists.length) : null,
          rows: checkedIn,
        };
      })
      .sort((a, b) => b.total - a.total);
  }, [data]);

  const fmtDist = (m: number | null | undefined) =>
    m == null ? "—" : m < 1000 ? `${Math.round(m)}m` : `${(m / 1000).toFixed(1)}km`;

  return (
    <div className="space-y-4">
      {/* Week selector */}
      <div className="flex items-center justify-between bg-card border border-border rounded-xl px-3 py-2">
        <Button variant="ghost" size="sm" onClick={() => setWeekOffset((w) => w - 1)}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="text-center">
          <p className="text-sm font-bold text-foreground">
            {format(weekStart, "MMM d")} – {format(weekEnd, "MMM d, yyyy")}
          </p>
          <p className="text-[11px] text-muted-foreground">
            Silent GPS monitoring · technicians are never notified
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setWeekOffset((w) => w + 1)} disabled={weekOffset >= 0}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : byTech.length === 0 ? (
        <div className="text-center py-12 text-sm text-muted-foreground">No visits this week.</div>
      ) : (
        byTech.map((t) => (
          <div key={t.agentId} className="bg-card border border-border rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-3 justify-between">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-primary" />
                <span className="font-bold text-foreground">{t.name}</span>
                <span className="text-xs text-muted-foreground">
                  {t.checkedIn}/{t.total} stops checked in
                </span>
              </div>
              <div className="flex items-center gap-3 text-[11px] font-semibold">
                <span className="inline-flex items-center gap-1 text-[hsl(var(--success))]">
                  <CheckCircle2 className="h-3.5 w-3.5" /> {t.verified} on site
                </span>
                <span className="inline-flex items-center gap-1 text-amber-600">
                  <AlertTriangle className="h-3.5 w-3.5" /> {t.outOfRange} out of range
                </span>
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <HelpCircle className="h-3.5 w-3.5" /> {t.noGps} no GPS
                </span>
                <span className="text-muted-foreground">Avg {fmtDist(t.avgDistance)}</span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-[11px] uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left px-4 py-2 font-semibold">Date</th>
                    <th className="text-left px-4 py-2 font-semibold">Pool</th>
                    <th className="text-left px-4 py-2 font-semibold">Checked in</th>
                    <th className="text-left px-4 py-2 font-semibold">Distance</th>
                    <th className="text-left px-4 py-2 font-semibold">GPS</th>
                  </tr>
                </thead>
                <tbody>
                  {t.rows.map((v: any) => (
                    <tr key={v.id} className="border-t border-border">
                      <td className="px-4 py-2 whitespace-nowrap text-muted-foreground">
                        {v.scheduled_date ? format(new Date(`${v.scheduled_date}T12:00:00`), "EEE MMM d") : "—"}
                      </td>
                      <td className="px-4 py-2">
                        <p className="font-medium text-foreground">{v.locations?.name || "—"}</p>
                        <p className="text-[11px] text-muted-foreground truncate max-w-[280px]">{v.locations?.address}</p>
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap text-muted-foreground">
                        {v.started_at ? format(new Date(v.started_at), "h:mm a") : "—"}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap">{fmtDist(v.gps_distance_meters)}</td>
                      <td className="px-4 py-2 whitespace-nowrap">
                        <span
                          className={cn(
                            "inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold border",
                            v.gps_verified === true
                              ? "bg-[hsl(var(--success))]/10 text-[hsl(var(--success))] border-[hsl(var(--success))]/20"
                              : v.gps_verified === false
                              ? "bg-amber-50 text-amber-700 border-amber-200"
                              : "bg-muted text-muted-foreground border-border"
                          )}
                        >
                          {v.gps_verified === true ? "On site" : v.gps_verified === false ? "Out of range" : "No GPS"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
