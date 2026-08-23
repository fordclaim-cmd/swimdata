import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  format, startOfWeek, endOfWeek, addWeeks, subWeeks, addDays, isSameDay, isToday,
} from "date-fns";
import { ChevronLeft, ChevronRight, RotateCcw, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";

/**
 * Week-at-a-glance route board for the Home screen.
 *
 * Home previously showed only today (TodaysOperationsPanel) plus a static
 * "N scheduled this week" count with no way to look forward or back.
 *
 * Cycling to a future week calls materialize_my_route_visits for that range
 * first, so a week nobody has opened yet fills itself in from the route
 * cadence. That is server-side and idempotent — the browser never builds visit
 * rows itself (the old Schedule page tried, and got the visit_type enum, the
 * conflict target and route_assignment_id all wrong).
 */

/** One cell of the board: how many stops a tech has on a day, and how many are done. */
type Cell = {
  agent_id: string | null;
  scheduled_date: string;
  total: number;
  completed: number;
};

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default function WeeklyRouteBoard() {
  const navigate = useNavigate();
  const { companyId } = useAuth();
  const [anchor, setAnchor] = useState(() => new Date());

  const weekStart = useMemo(() => startOfWeek(anchor, { weekStartsOn: 0 }), [anchor]);
  const weekEnd = useMemo(() => endOfWeek(anchor, { weekStartsOn: 0 }), [anchor]);
  const startStr = format(weekStart, "yyyy-MM-dd");
  const endStr = format(weekEnd, "yyyy-MM-dd");
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart],
  );

  const { data: techs = [] } = useQuery({
    queryKey: ["route-board-techs", companyId],
    enabled: !!companyId,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("id, full_name")
        .eq("company_id", companyId!)
        .order("full_name");
      if (error) throw error;
      return data ?? [];
    },
  });

  const { data: visits = [], isFetching } = useQuery({
    queryKey: ["route-board-week", companyId, startStr],
    enabled: !!companyId,
    staleTime: 60 * 1000,
    queryFn: async (): Promise<Cell[]> => {
      // Fill in any missing recurring visits for this week before reading it.
      // Idempotent, and scoped to the caller's tenant.
      const { error: genErr } = await supabase.rpc("materialize_my_route_visits", {
        _start: startStr,
        _end: endStr,
      });
      if (genErr) console.error("Visit generation failed:", genErr.message);

      // Counts come back pre-aggregated. Selecting the raw visit rows instead
      // would silently truncate at PostgREST's max-rows cap (1000 by default)
      // once a company runs ~200 stops/day -- the board would just render fewer
      // stops than exist, with no error to notice.
      const { data, error } = await supabase.rpc("route_board_week", {
        _start: startStr,
        _end: endStr,
      });
      if (error) throw error;
      return (data ?? []) as Cell[];
    },
  });

  const byTechDay = useMemo(() => {
    const m = new Map<string, Cell>();
    for (const c of visits) {
      m.set(`${c.agent_id ?? "unassigned"}::${c.scheduled_date}`, c);
    }
    return m;
  }, [visits]);

  // Only show techs who actually have work this week, plus any unassigned bucket.
  const activeTechs = useMemo(() => {
    const withWork = new Set(visits.map((c) => c.agent_id ?? "unassigned"));
    const rows = techs.filter((t) => withWork.has(t.id)).map((t) => ({ id: t.id, name: t.full_name || "Unnamed" }));
    if (withWork.has("unassigned")) rows.push({ id: "unassigned", name: "Unassigned" });
    return rows;
  }, [techs, visits]);

  const total = visits.reduce((n, c) => n + Number(c.total), 0);
  const done = visits.reduce((n, c) => n + Number(c.completed), 0);
  const isThisWeek = isSameDay(weekStart, startOfWeek(new Date(), { weekStartsOn: 0 }));

  return (
    <div className="glass-panel rounded-2xl p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-bold text-foreground">Weekly Route Board</p>
          <p className="text-[11px] text-muted-foreground mt-0.5 tabular-nums">
            {format(weekStart, "MMM d")} – {format(weekEnd, "MMM d, yyyy")}
            {total > 0 && <> · {done}/{total} done</>}
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {!isThisWeek && (
            <Button
              variant="ghost" size="sm"
              className="h-8 px-2 text-xs"
              onClick={() => setAnchor(new Date())}
              aria-label="Back to this week"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            variant="outline" size="icon" className="h-8 w-8"
            onClick={() => setAnchor((d) => subWeeks(d, 1))}
            aria-label="Previous week"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="outline" size="icon" className="h-8 w-8"
            onClick={() => setAnchor((d) => addWeeks(d, 1))}
            aria-label="Next week"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {isFetching && (
        <p className="mt-3 flex items-center gap-2 text-[11px] text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> Loading week…
        </p>
      )}

      {!isFetching && activeTechs.length === 0 ? (
        <p className="mt-4 text-xs text-muted-foreground">
          No stops scheduled this week.
        </p>
      ) : (
        // Wide grid scrolls inside itself so the page never scrolls sideways.
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[520px] border-separate border-spacing-0 text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 bg-card py-1.5 pr-2 text-left font-semibold text-muted-foreground">
                  Tech
                </th>
                {days.map((d) => (
                  <th
                    key={d.toISOString()}
                    className={
                      "px-1 py-1.5 text-center font-semibold " +
                      (isToday(d) ? "text-primary" : "text-muted-foreground")
                    }
                  >
                    <span className="block">{DOW[d.getDay()]}</span>
                    <span className="block text-[10px] font-normal tabular-nums">{format(d, "d")}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {activeTechs.map((t) => (
                <tr key={t.id}>
                  <td className="sticky left-0 z-10 max-w-[7.5rem] truncate bg-card py-1.5 pr-2 font-medium text-foreground">
                    {t.name}
                  </td>
                  {days.map((d) => {
                    const key = `${t.id}::${format(d, "yyyy-MM-dd")}`;
                    const cell = byTechDay.get(key);
                    const stops = Number(cell?.total ?? 0);
                    const complete = Number(cell?.completed ?? 0);
                    const all = stops > 0 && complete === stops;
                    return (
                      <td key={key} className="px-1 py-1.5 text-center">
                        {stops === 0 ? (
                          <span className="text-muted-foreground/30">·</span>
                        ) : (
                          <button
                            onClick={() =>
                              navigate(`/route/${t.id}/${format(d, "yyyy-MM-dd")}`)
                            }
                            className={
                              "inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-[11px] font-bold tabular-nums transition-colors " +
                              (all
                                ? "bg-primary/10 text-primary hover:bg-primary/20"
                                : "bg-muted text-foreground hover:bg-accent")
                            }
                            title={`${t.name} · ${format(d, "EEE d MMM")} · ${complete}/${stops} done`}
                          >
                            {stops}
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
