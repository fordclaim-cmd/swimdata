import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  format, startOfWeek, endOfWeek, addWeeks, subWeeks, addDays, isSameDay, isToday,
} from "date-fns";
import { ChevronDown, ChevronLeft, ChevronRight, RotateCcw, Loader2, Waves } from "lucide-react";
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
 *
 * ── WHY A DAY COLUMN IS ITSELF A BUTTON ─────────────────────────────────────
 *
 * The board and the operations panel under it used to be unrelated: the board
 * showed seven days, the panel showed today, and the only way to see Tuesday's
 * work was to click one tech's Tuesday cell and leave Home entirely. Selecting
 * a column now drives the panel below, so the two read as one instrument —
 * pick a day up top, see that day's operations underneath.
 *
 * The cells stay separate targets on purpose. A column selects a DAY; a cell
 * opens ONE TECH's route for that day. Collapsing them would cost the only way
 * to reach a single tech's stop list from Home.
 */

/** One cell of the board: how many stops a tech has on a day, and how many are done. */
type Cell = {
  agent_id: string | null;
  scheduled_date: string;
  total: number;
  completed: number;
};

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface WeeklyRouteBoardProps {
  /** Day the board is highlighting. Uncontrolled when omitted. */
  selectedDate?: Date;
  /** Fired when a day column is picked. */
  onSelectDay?: (d: Date) => void;
}

export default function WeeklyRouteBoard({ selectedDate, onSelectDay }: WeeklyRouteBoardProps = {}) {
  const navigate = useNavigate();
  const { companyId } = useAuth();
  // The anchor follows the selected day, so picking a day and then paging weeks
  // never leaves the highlight on a column that is no longer on screen.
  const [anchor, setAnchor] = useState(() => selectedDate ?? new Date());
  // Closed by default: the day headers carry the tally, and that is what the
  // office wants at a glance. The per-tech rows open on demand.
  const [showTechs, setShowTechs] = useState(false);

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

  /** Column totals, so a day header can say what picking it will show. */
  const byDay = useMemo(() => {
    const m = new Map<string, { total: number; completed: number }>();
    for (const c of visits) {
      const prev = m.get(c.scheduled_date) ?? { total: 0, completed: 0 };
      m.set(c.scheduled_date, {
        total: prev.total + Number(c.total),
        completed: prev.completed + Number(c.completed),
      });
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

  const pickDay = (d: Date) => {
    setAnchor(d);
    onSelectDay?.(d);
  };

  /** Paging keeps the selection on the same weekday rather than dropping it. */
  const page = (delta: number) => {
    setAnchor((prev) => {
      const next = delta > 0 ? addWeeks(prev, 1) : subWeeks(prev, 1);
      onSelectDay?.(next);
      return next;
    });
  };

  return (
    <div className="glass-panel overflow-hidden rounded-2xl">
      {/* Water-line header: the one place the pool motif earns its keep, and it
          doubles as the visual seam between the week and the day below it. */}
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-[linear-gradient(180deg,hsl(var(--aqua)/0.10),transparent)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[hsl(var(--aqua)/0.14)] text-[hsl(var(--aqua))]"
            aria-hidden="true"
          >
            <Waves className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-bold text-foreground">Weekly Route Board</p>
            <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
              {format(weekStart, "MMM d")} – {format(weekEnd, "MMM d, yyyy")}
              {total > 0 && <> · {done}/{total} done</>}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {activeTechs.length > 0 && (
            <Button
              variant="ghost" size="sm"
              className="h-8 gap-1 px-2 text-xs text-muted-foreground"
              onClick={() => setShowTechs((o) => !o)}
              aria-expanded={showTechs}
              aria-controls="route-board-techs"
            >
              {activeTechs.length} {activeTechs.length === 1 ? "tech" : "techs"}
              <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-200 ${showTechs ? "rotate-180" : ""}`} />
            </Button>
          )}
          {!isThisWeek && (
            <Button
              variant="ghost" size="sm"
              className="h-8 px-2 text-xs"
              onClick={() => pickDay(new Date())}
              aria-label="Back to this week"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            variant="outline" size="icon" className="h-8 w-8 rounded-lg"
            onClick={() => page(-1)}
            aria-label="Previous week"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            variant="outline" size="icon" className="h-8 w-8 rounded-lg"
            onClick={() => page(1)}
            aria-label="Next week"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="p-4">
        {isFetching && (
          <p className="mb-3 flex items-center gap-2 text-[11px] text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Loading week…
          </p>
        )}

        {!isFetching && activeTechs.length === 0 ? (
          <p className="text-xs text-muted-foreground">No stops scheduled this week.</p>
        ) : (
          // Wide grid scrolls inside itself so the page never scrolls sideways.
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-separate border-spacing-0 text-xs">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 bg-card py-1.5 pr-2 text-left font-semibold text-muted-foreground">
                    Tech
                  </th>
                  {days.map((d) => {
                    const key = format(d, "yyyy-MM-dd");
                    const sums = byDay.get(key);
                    const picked = !!selectedDate && isSameDay(d, selectedDate);
                    return (
                      <th key={key} className="px-1 pb-1 align-bottom">
                        <button
                          type="button"
                          onClick={() => pickDay(d)}
                          aria-pressed={picked}
                          aria-label={`Show operations for ${format(d, "EEEE, MMMM d")}`}
                          className={
                            "w-full rounded-xl px-1 py-1.5 transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 " +
                            (picked
                              ? "bg-[hsl(var(--aqua))] text-[hsl(var(--aqua-foreground))] shadow-sm"
                              : "hover:bg-[hsl(var(--aqua)/0.10)]")
                          }
                        >
                          <span
                            className={
                              "block font-semibold " +
                              (picked
                                ? ""
                                : isToday(d)
                                  ? "text-[hsl(var(--aqua))]"
                                  : "text-muted-foreground")
                            }
                          >
                            {DOW[d.getDay()]}
                          </span>
                          <span
                            className={
                              "block text-[10px] font-normal tabular-nums " +
                              (picked ? "opacity-90" : "text-muted-foreground")
                            }
                          >
                            {format(d, "d")}
                          </span>
                          {/* The column total is what makes a day header worth
                              aiming at: you can see which day is heavy before
                              committing to open it. */}
                          <span
                            className={
                              "mt-0.5 block text-[9px] font-bold tabular-nums " +
                              (picked
                                ? "opacity-90"
                                : sums
                                  ? "text-muted-foreground/70"
                                  : "text-transparent")
                            }
                          >
                            {sums ? sums.total : "0"}
                          </span>
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              {/* Tech rows: hidden until asked for. The day headers above stay
                  clickable either way, so collapsing costs nothing. */}
              <tbody id="route-board-techs" hidden={!showTechs}>
                {activeTechs.map((t) => (
                  <tr key={t.id}>
                    <td className="sticky left-0 z-10 max-w-[7.5rem] truncate bg-card py-1.5 pr-2 font-medium text-foreground">
                      {t.name}
                    </td>
                    {days.map((d) => {
                      const dayStr = format(d, "yyyy-MM-dd");
                      const key = `${t.id}::${dayStr}`;
                      const cell = byTechDay.get(key);
                      const stops = Number(cell?.total ?? 0);
                      const complete = Number(cell?.completed ?? 0);
                      const all = stops > 0 && complete === stops;
                      const picked = !!selectedDate && isSameDay(d, selectedDate);
                      return (
                        <td
                          key={key}
                          className={
                            "px-1 py-1.5 text-center transition-colors duration-200 " +
                            (picked ? "bg-[hsl(var(--aqua)/0.07)]" : "")
                          }
                        >
                          {stops === 0 ? (
                            <span className="text-muted-foreground/30">·</span>
                          ) : (
                            <button
                              onClick={() => navigate(`/route/${t.id}/${dayStr}`)}
                              className={
                                "inline-flex h-6 min-w-6 items-center justify-center rounded-lg px-1.5 text-[11px] font-bold tabular-nums transition-all duration-200 hover:scale-105 active:scale-95 " +
                                (all
                                  ? "bg-[hsl(var(--aqua)/0.16)] text-[hsl(var(--aqua))] hover:bg-[hsl(var(--aqua)/0.26)]"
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
    </div>
  );
}
