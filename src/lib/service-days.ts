import { supabase } from "@/integrations/supabase/client";
import { parseDateOnly } from "@/lib/date-only";
import { paginateAll } from "@/lib/paginate";
import type { Database } from "@/integrations/supabase/types";

export type VisitFrequency = Database["public"]["Enums"]["visit_frequency"];

/**
 * Service days are ROWS, not a field.
 *
 * A Mon/Wed/Fri pool is three `route_assignments` rows — same property, same
 * frequency label, one row per weekday — and
 * `assignments_unique_active_day (company_id, property_id, day_of_week) WHERE active`
 * is what stops the same pool being booked onto a weekday twice.
 *
 * The frequency label says how MANY weekdays to expect; the rows say WHICH
 * ones. The materializers only ever read an interval off the label
 * (biweekly => 14, monthly => 28, everything else => 7), so "Weekly 3x" is
 * three weekly rows, not a 2.33-day cadence.
 *
 * Adding and removing a stop goes through the same steps Route Assignments
 * uses (insert / deactivate + end_date, then clear the visits that stop had
 * already generated) so a pool edited from the property page and a pool edited
 * from the route screens end up in exactly the same state.
 */

export const SERVICE_FREQUENCY_OPTIONS: { value: VisitFrequency; label: string }[] = [
  { value: "weekly", label: "Weekly" },
  { value: "twice_weekly", label: "Weekly 2x" },
  { value: "three_times_weekly", label: "Weekly 3x" },
  { value: "four_times_weekly", label: "Weekly 4x" },
  { value: "biweekly", label: "Biweekly" },
  { value: "monthly", label: "Monthly" },
];

/**
 * How many weekday rows the label promises. `custom` promises nothing, so it
 * is the one frequency that never disagrees with the day picker.
 */
export function expectedDayCount(frequency: VisitFrequency | null | undefined): number | null {
  switch (frequency) {
    case "twice_weekly": return 2;
    case "three_times_weekly": return 3;
    case "four_times_weekly": return 4;
    case "weekly":
    case "biweekly":
    case "monthly": return 1;
    default: return null;
  }
}

/**
 * The disagreement, said plainly. Returning a sentence rather than a boolean
 * keeps the wording identical wherever the pair of controls is shown.
 */
export function dayCountMismatch(
  frequency: VisitFrequency | null | undefined,
  dayCount: number,
): string | null {
  // No days at all is not a disagreement, it is a decision: the pool is off the
  // route. Treating it as an error would leave no way to take a pool off.
  if (dayCount === 0) return null;
  const expected = expectedDayCount(frequency);
  if (expected == null || expected === dayCount) return null;
  const label = SERVICE_FREQUENCY_OPTIONS.find((o) => o.value === frequency)?.label ?? frequency;
  const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  return `${label} means ${days(expected)} a week — ${days(dayCount)} selected.`;
}

/**
 * Postgres' own date, spelled the one way PostgREST will carry it: the date
 * input parser resolves the literal "today" to CURRENT_DATE server-side, both
 * when it is written into a date column and when it is the right-hand side of a
 * filter. Every date here has to agree with `route_assignments.start_date`,
 * whose default is CURRENT_DATE in the database's timezone (UTC), and the
 * browser's calendar date agrees with that only part of the day: west of UTC it
 * runs a day behind all evening, east of UTC a day ahead all morning. Either
 * skew is enough to stamp an end_date below start_date and trip the
 * `assignment_dates_ordered` check on an edit that should just work, so no date
 * below is derived from the browser's clock — the ones written come from the
 * database or from the row itself, and the comparisons are made by Postgres.
 */
const DB_TODAY = "today";

export type ServiceDayRow = {
  id: string;
  day_of_week: number;
  agent_id: string | null;
  visit_frequency: VisitFrequency;
  start_date: string;
  end_date: string | null;
};

/**
 * Every row the unique index considers live. Rows whose end_date has passed are
 * still `active` and still hold their weekday, so they have to be reconciled
 * rather than ignored — leaving them out would make a re-tick of that day
 * collide with a row nobody can see.
 */
export async function fetchServiceDays(propertyId: string): Promise<ServiceDayRow[]> {
  const { data, error } = await supabase
    .from("route_assignments")
    .select("id, day_of_week, agent_id, visit_frequency, start_date, end_date")
    .eq("property_id", propertyId)
    .eq("active", true)
    .order("day_of_week");
  if (error) throw error;
  return (data ?? []) as ServiceDayRow[];
}

export type SetServiceDaysResult = {
  added: number[];
  removed: number[];
  /** True when anything the route materializer cares about actually moved. */
  changed: boolean;
};

/**
 * Reconciles the property's active weekday rows against `days`.
 *
 * `agentId` is deliberately three-valued: `undefined` leaves each row's
 * technician alone (a pool can legitimately be split between two techs across
 * its days — that is edited on the route screens), while `null` clears it.
 */
export async function setServiceDays(
  propertyId: string,
  opts: {
    days: number[];
    frequency?: VisitFrequency | null;
    agentId?: string | null;
  },
): Promise<{ error: Error | null; result: SetServiceDaysResult }> {
  const empty: SetServiceDaysResult = { added: [], removed: [], changed: false };
  const wanted = [...new Set(opts.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);

  let current: ServiceDayRow[];
  try {
    current = await fetchServiceDays(propertyId);
  } catch (e: any) {
    return { error: e, result: empty };
  }

  const currentDays = new Set(current.map((r) => r.day_of_week));
  const keep = current.filter((r) => wanted.includes(r.day_of_week));
  const drop = current.filter((r) => !wanted.includes(r.day_of_week));
  const add = wanted.filter((d) => !currentDays.has(d));

  // The technician for brand-new days: whatever the caller asked for, else
  // whoever already runs this pool, so a fourth day does not land unassigned.
  const inheritedAgent = current.find((r) => r.agent_id)?.agent_id ?? null;
  const agentForNew = opts.agentId !== undefined ? opts.agentId : inheritedAgent;

  // Kept rows: carry the new label and adopt the technician only when one was
  // chosen. end_date is deliberately absent from this patch — see the revive.
  // Typed to the table's own Update shape, not `Record<string, unknown>`.
  // A `Record<string, unknown>` is assignable to nothing PostgREST checks: it
  // erases the column names, so a typo'd or renamed key here would compile
  // cleanly and fail at runtime as PGRST204 — the exact shape of failure this
  // module is meant to avoid.
  const keepPatch: Database["public"]["Tables"]["route_assignments"]["Update"] = {};
  if (opts.frequency) keepPatch.visit_frequency = opts.frequency;
  if (opts.agentId !== undefined) keepPatch.agent_id = opts.agentId;
  const patchIds = keep
    .filter((r) =>
      (opts.frequency && r.visit_frequency !== opts.frequency) ||
      (opts.agentId !== undefined && r.agent_id !== opts.agentId))
    .map((r) => r.id);
  if (patchIds.length && Object.keys(keepPatch).length) {
    const { error } = await supabase
      .from("route_assignments")
      .update(keepPatch)
      .in("id", patchIds);
    if (error) return { error, result: empty };
  }

  // Un-expire only a kept day whose end_date has ALREADY run out: re-ticking a
  // lapsed day is how a pool goes back on the route. A row that is still
  // running, or that is set to stop on a future date, is left exactly as it is
  // — that date is somebody's decision ("stop serving after the season"), and
  // clearing it on an unrelated save silently un-cancels the stop. The
  // comparison is made by Postgres against its own CURRENT_DATE, so an evening
  // save west of UTC does not read a day early and revive a row ending today.
  const keepIds = keep.filter((r) => r.end_date != null).map((r) => r.id);
  let revived = 0;
  if (keepIds.length) {
    const { data, error } = await supabase
      .from("route_assignments")
      .update({ end_date: null })
      .in("id", keepIds)
      .lt("end_date", DB_TODAY)
      .select("id");
    if (error) return { error, result: empty };
    revived = data?.length ?? 0;
  }

  // Removing a day: close the row the way Route Assignments does, then drop the
  // visits it had already generated. A closed row whose visits survive keeps
  // showing on the Routes Dashboard — the exact drift the route repair tools fix.
  if (drop.length) {
    const ids = drop.map((r) => r.id);
    // A row that has not started yet cannot end before its own start:
    // assignment_dates_ordered (end_date >= start_date) refuses that close
    // outright. Next week's rows — the ones apply-route-changes writes with
    // start_date on next week's anchor — are exactly that case.
    //
    // Which rows those are is asked of Postgres in the same statement that
    // closes the rest, so both sides of the comparison are the database's: the
    // browser's date decided this before, and it is wrong in one direction or
    // the other for part of every day.
    const { data: closedToday, error: closeError } = await supabase
      .from("route_assignments")
      .update({ active: false, end_date: DB_TODAY })
      .in("id", ids)
      .lte("start_date", DB_TODAY)
      .select("id");
    if (closeError) return { error: closeError, result: empty };

    // What the database left alone has not started. Close it on its own
    // start_date — a plan cancelled before it ever ran, kept in the history as
    // the single day it was going to occupy. Grouped by date so the usual case
    // (one batch of next-week rows) is one statement.
    const closedIds = new Set((closedToday ?? []).map((r) => r.id));
    const byStartDate = new Map<string, string[]>();
    for (const row of drop) {
      if (closedIds.has(row.id)) continue;
      const group = byStartDate.get(row.start_date);
      if (group) group.push(row.id);
      else byStartDate.set(row.start_date, [row.id]);
    }
    for (const [startDate, groupIds] of byStartDate) {
      const { error } = await supabase
        .from("route_assignments")
        .update({ active: false, end_date: startDate })
        .in("id", groupIds);
      if (error) return { error, result: empty };
    }

    const { error: visitError } = await supabase
      .from("visits")
      .delete()
      .in("route_assignment_id", ids)
      .eq("status", "scheduled")
      .gte("scheduled_date", DB_TODAY);
    if (visitError) return { error: visitError, result: empty };

    // Visits generated before route_assignment_id existed carry no link back, so
    // they have to be swept by property — but ONLY on the weekdays that were
    // just dropped. The unscoped version of this delete took every unlinked
    // future visit the pool had, which on a Mon/Wed/Fri pool meant un-ticking
    // Friday also erased its Monday and Wednesday work. Postgres and JS agree
    // that 0 is Sunday, so the weekday is read off the date here rather than
    // asked for in the filter, which PostgREST cannot express. Never touch
    // job-backed visits. Paged on (scheduled_date, id): a pool's future visits
    // share a handful of dates, and offset paging over a key that ties has no
    // fixed order between requests — page 2 would re-list rows page 1 already
    // returned and skip others entirely, leaving live visits behind on a day
    // the dispatcher just dropped.
    const droppedDays = new Set(drop.map((r) => r.day_of_week));
    let orphans: { id: string; scheduled_date: string }[];
    try {
      orphans = await paginateAll<{ id: string; scheduled_date: string }>((from, to) =>
        supabase
          .from("visits")
          .select("id, scheduled_date")
          .eq("property_id", propertyId)
          .is("route_assignment_id", null)
          .is("job_id", null)
          .eq("status", "scheduled")
          .gte("scheduled_date", DB_TODAY)
          .order("scheduled_date")
          .order("id")
          .range(from, to));
    } catch (e: any) {
      return { error: e, result: empty };
    }
    const orphanIds = orphans
      .filter((v) => droppedDays.has(parseDateOnly(v.scheduled_date).getDay()))
      .map((v) => v.id);
    for (let i = 0; i < orphanIds.length; i += 100) {
      const { error: orphanError } = await supabase
        .from("visits")
        .delete()
        .in("id", orphanIds.slice(i, i + 100));
      if (orphanError) return { error: orphanError, result: empty };
    }
  }

  if (add.length) {
    // route_order is per technician per day, matching how the route screens
    // number a newly dropped stop: last in line. It has to be MAX + 1, not
    // COUNT + 1 — a route whose orders start at 1 and skip a number (any tech
    // whose stops were reordered, or whose list ever lost a stop) hands the new
    // day a number an existing stop already holds, and two stops sharing an
    // order is exactly the ambiguity the drag-and-drop reorder cannot resolve.
    // One small query per added weekday, so the answer is the true maximum
    // rather than the maximum of PostgREST's first 1000 rows.
    const tail: Record<number, number> = {};
    if (agentForNew) {
      for (const day of add) {
        const { data: last, error } = await supabase
          .from("route_assignments")
          .select("route_order")
          .eq("agent_id", agentForNew)
          .eq("day_of_week", day)
          .eq("active", true)
          .order("route_order", { ascending: false })
          .limit(1);
        if (error) return { error, result: empty };
        tail[day] = last?.[0]?.route_order ?? 0;
      }
    }
    const { error } = await supabase.from("route_assignments").insert(
      add.map((day) => ({
        property_id: propertyId,
        agent_id: agentForNew,
        day_of_week: day,
        visit_frequency: opts.frequency ?? "weekly",
        route_order: (tail[day] ?? 0) + 1,
        active: true,
      })),
    );
    if (error) return { error, result: empty };
  }

  return {
    error: null,
    result: {
      added: add,
      removed: drop.map((r) => r.day_of_week),
      changed: add.length > 0 || drop.length > 0 || patchIds.length > 0 || revived > 0,
    },
  };
}
