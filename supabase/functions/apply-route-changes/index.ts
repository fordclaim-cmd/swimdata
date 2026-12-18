import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { z } from "npm:zod@3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// ---------------------------------------------------------------------------
// THE FREQUENCY VOCABULARY, AND WHY THIS FUNCTION IS LENIENT ABOUT IT.
//
// This endpoint used to demand "weekly_maintenance" | "biweekly_maintenance" |
// "triweekly_maintenance". Those are the FLAT model's labels; nothing on either
// side of the wire has spoken them for a while. `route_assignments.visit_frequency`
// is the enum `visit_frequency` (weekly, twice_weekly, three_times_weekly,
// four_times_weekly, biweekly, monthly, custom) — the list below is that enum in
// full, and has to stay that way: three_times_weekly and four_times_weekly were
// added to the type for the Pool Class / frequency picker but not here, so every
// 3x and 4x pool answered a next-week edit with a 400 and could not be moved,
// reordered or taken off its day at all.
// And the Route Builder reads its stops from the `locations` compat view, whose
// visit_frequency column is literally `coalesce(sa.frequency, ra.visit_frequency,
// 'weekly')::text` — an enum value, every time. So every single next-week route
// edit arrived carrying "weekly" and was answered with a 400 and an enum dump.
// The screen had already toasted success, so the stop looked moved and was not.
//
// The enum is the canonical vocabulary: it is what the column stores and what
// the cadence arithmetic in materialize_route_visits / rebuild_route_day reads.
//
// Two other vocabularies are ACCEPTED and normalised rather than rejected:
//
//  * The legacy maintenance labels. They are still all over src/ (the importer
//    writes them, several dialogs default to them), so a stop row can still be
//    carrying one through no fault of the dispatcher pressing Save. Mapping
//    weekly_maintenance -> weekly and biweekly_maintenance -> biweekly is
//    lossless, so refusing would only turn somebody else's stale label into a
//    dead route edit.
//
//  * The `visit_type` words (recurring / one_off / callback). The next-week
//    panel builds each stop with `visit_frequency: row.visit_type`, which is a
//    different column entirely — it says HOW the visit was created, not how
//    often the pool is served. These are read as "the caller did not state a
//    frequency" and resolved from what the pool itself already records — see
//    frequencyOf below for the chain, and for what the last rung costs.
//    Guessing a constant here would be worse than the 400: mapping "recurring"
//    to "weekly" would silently double a biweekly pool's service, and because
//    the frequency is also the close-and-rebuild trigger below, it would churn
//    the assignment on every reorder.
//
// triweekly_maintenance is deliberately NOT mapped, and adding 3x/4x above does
// not change that. The enum still has no 21-day member, and all five cadence
// sites in the database (materialize_route_visits, materialize_my_route_visits,
// rebuild_route_day, move_route_day, assign_route_day_tech) read the same
// `case visit_frequency when 'biweekly' then 14 when 'monthly' then 28 else 7`,
// so any mapping — 'custom' included, and three_times_weekly especially, which
// only LOOKS like the nearest word — would quietly service a tri-weekly pool
// every week. That is a billing-visible lie; a readable refusal is better, and
// no live read path can produce the label anyway.
// ---------------------------------------------------------------------------
const VISIT_FREQUENCY = [
  "weekly",
  "twice_weekly",
  "three_times_weekly",
  "four_times_weekly",
  "biweekly",
  "monthly",
  "custom",
] as const;
type VisitFrequency = typeof VISIT_FREQUENCY[number];
const IS_FREQUENCY = new Set<string>(VISIT_FREQUENCY);

const LEGACY_FREQUENCY: Record<string, VisitFrequency> = {
  weekly_maintenance: "weekly",
  biweekly_maintenance: "biweekly",
  monthly_maintenance: "monthly",
};

/** `visits.visit_type` values: not a frequency at all — see the header. */
const VISIT_TYPE_WORDS = new Set(["recurring", "one_off", "callback"]);

type Normalised = { ok: true; value: VisitFrequency | null } | { ok: false; label: string };

function normaliseFrequency(raw: string): Normalised {
  const key = String(raw ?? "").trim().toLowerCase();
  if (IS_FREQUENCY.has(key)) return { ok: true, value: key as VisitFrequency };
  if (key in LEGACY_FREQUENCY) return { ok: true, value: LEGACY_FREQUENCY[key] };
  if (VISIT_TYPE_WORDS.has(key) || key === "") return { ok: true, value: null };
  return { ok: false, label: raw };
}

const BodySchema = z.object({
  tech_id: z.string().uuid(),
  day_of_week: z.number().int().min(0).max(6),
  boundary_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  stops: z.array(z.object({
    // Wire name. It has been `location_id` since the flat model and the Route
    // Builder still sends that key; the column it lands in is `property_id`.
    location_id: z.string().uuid(),
    route_order: z.number().int().min(0),
    agent_id: z.string().uuid(),
    // Validated by normaliseFrequency, not by z.enum: an enum here can only
    // produce "Expected 'a' | 'b' | 'c', received 'x'", which is exactly the
    // answer that broke every route edit and told nobody which stop it was.
    visit_frequency: z.string().optional().nullable(),
    end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })).min(0),
  default_stop_after: z.enum(["never", "3months", "6months", "1year"]).optional().default("never"),
});

/**
 * Must agree with the database, which is the other half of this schedule:
 * `case visit_frequency when 'biweekly' then 14 when 'monthly' then 28 else 7`.
 * monthly is 28 days, not a calendar month — if this said "add one month" the
 * materializer and this function would generate different dates for the same
 * assignment and fight over them forever.
 *
 * The multi-day labels are all 7: a 3x pool is three assignment ROWS on three
 * weekdays, each served weekly, not one row on a 2.33-day cadence. This function
 * only ever builds one weekday's series, so 7 is the right step for every one of
 * them.
 */
function intervalDays(freq: VisitFrequency): number {
  switch (freq) {
    case "biweekly": return 14;
    case "monthly": return 28;
    // weekly, twice_weekly, three_times_weekly, four_times_weekly, custom
    default: return 7;
  }
}

/**
 * The boundary the client sends is "last day of the current week" and is not
 * necessarily the weekday being edited. Adding a flat 7 days produced anchors
 * that fell on the WRONG weekday (e.g. a Thursday route anchored to a Friday),
 * which wiped this week's visit and regenerated the series off-cadence.
 * Snap forward to the next occurrence of the edited weekday instead.
 */
function nextWeekdayOnOrAfter(dateStr: string, dayOfWeek: number): string {
  const d = new Date(dateStr + "T12:00:00");
  const delta = (dayOfWeek - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + (delta === 0 ? 7 : delta));
  return d.toISOString().slice(0, 10);
}

function computeEndDate(anchor: string, stopAfter: string): string | null {
  if (stopAfter === "never") return null;
  const d = new Date(anchor + "T12:00:00");
  if (stopAfter === "3months") d.setMonth(d.getMonth() + 3);
  else if (stopAfter === "6months") d.setMonth(d.getMonth() + 6);
  else if (stopAfter === "1year") d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // Set once the edit lock is held, so every exit path releases it.
  let lock: { supabase: any; id: string; companyId: string } | null = null;

  try {
    // Resolve the caller's tenant. `supabase` below is the SERVICE ROLE client:
    // RLS (including tenant_fence) does not apply to it, so every statement in
    // this function has to carry company_id itself.
    const caller = await requireTenant(req);
    const supabase = caller.supabase;
    const userId = caller.userId;

    const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
      return json({ error: parsed.error.flatten() }, 400);
    }
    const { tech_id, day_of_week, boundary_date, stops: rawStops, default_stop_after } = parsed.data;

    // Authorization: admin or manager only
    if (!caller.isAdmin) {
      return json({ error: "Not authorized" }, 403);
    }

    // Frequency labels are reconciled here, before anything is written, so an
    // unusable one names the pool instead of dumping an enum.
    const stops: Array<{
      property_id: string;
      route_order: number;
      agent_id: string;
      frequency: VisitFrequency | null;
      end_date: string | null;
    }> = [];
    for (const s of rawStops) {
      const norm = normaliseFrequency(s.visit_frequency ?? "");
      if (!norm.ok) {
        const badLabel = "label" in norm ? norm.label : String(s.visit_frequency ?? "");
        return json({
          error:
            `Unsupported service frequency "${badLabel}". This schedule stores ` +
            `${VISIT_FREQUENCY.join(", ")}; set the pool's frequency to one of those and try again.`,
          location_id: s.location_id,
        }, 400);
      }
      stops.push({
        property_id: s.location_id,
        route_order: s.route_order,
        agent_id: s.agent_id,
        frequency: norm.value,
        end_date: s.end_date ?? null,
      });
    }

    // tech_id and every stops[].agent_id arrive in the body. Without this check
    // a manager of company A could name company B's technician and have the
    // service-role client rewrite that technician's schedule.
    const agentIds = [...new Set([tech_id, ...stops.map((s) => s.agent_id)])];
    const { data: agents, error: agentError } = await supabase
      .from("profiles")
      .select("id")
      .in("id", agentIds)
      .eq("company_id", caller.companyId);
    if (agentError || !agents || agents.length !== agentIds.length) {
      return json({ error: "Not authorized" }, 403);
    }

    // Validate the pools exist, are active, and belong to the caller's tenant.
    const propertyIds = [...new Set(stops.map((s) => s.property_id))];
    if (propertyIds.length > 0) {
      const { data: props, error: propError } = await supabase
        .from("properties")
        .select("id")
        .in("id", propertyIds)
        .eq("company_id", caller.companyId)
        .eq("active", true);
      if (propError || !props || props.length !== propertyIds.length) {
        return json({ error: "One or more locations are invalid or inactive" }, 400);
      }
    }

    // Two managers editing the same tech/day would interleave their closes and
    // inserts and trip the one-open-assignment-per-pool constraint. Advisory
    // locks can't span separate HTTP calls, so use a short-lived row lock.
    //
    // Taken here rather than through acquire_route_edit_lock / release_route_edit_lock.
    // Those are SECURITY DEFINER and derive the tenant from auth_company_id(),
    // i.e. from app_metadata.company_id on the caller's JWT — but the client
    // calling them is the SERVICE ROLE client, whose token carries no tenant.
    // auth_company_id() therefore came back null, acquire returned false, and
    // this endpoint answered every route edit with "Someone else is editing
    // this technician's day right now" while route_edit_locks sat empty. The
    // row lock itself is fine; it is the claim-derived tenant that this caller
    // cannot supply, so the tenant is passed explicitly instead. Same table,
    // same unique key (agent_id, day_of_week), same 30-second staleness rule.
    const lockStaleBefore = new Date(Date.now() - 30_000).toISOString();
    const { error: reapError } = await supabase
      .from("route_edit_locks")
      .delete()
      .eq("company_id", caller.companyId)
      .eq("agent_id", tech_id)
      .eq("day_of_week", day_of_week)
      .lt("locked_at", lockStaleBefore);
    if (reapError) throw reapError;

    const { data: lockRow, error: lockError } = await supabase
      .from("route_edit_locks")
      .insert({
        company_id: caller.companyId,
        agent_id: tech_id,
        day_of_week: day_of_week,
        locked_by: userId,
      })
      .select("id")
      .single();
    if (lockError) {
      if ((lockError as { code?: string }).code === "23505") {
        return json(
          { error: "Someone else is editing this technician's day right now. Try again in a few seconds." },
          409,
        );
      }
      throw lockError;
    }
    lock = { supabase, id: lockRow.id as string, companyId: caller.companyId };

    // Fetch existing active assignments for this tech/day
    const { data: existing, error: existingError } = await supabase
      .from("route_assignments")
      .select("id, property_id, agent_id, day_of_week, visit_frequency, route_order, end_date, anchor_date")
      .eq("company_id", caller.companyId)
      .eq("agent_id", tech_id)
      .eq("day_of_week", day_of_week)
      .eq("active", true)
      .order("route_order");
    if (existingError) throw existingError;

    // Every active assignment on this weekday for the pools in the payload,
    // whoever holds it. Serves two purposes: it is the set that has to be closed
    // before a replacement can be inserted (assignments_unique_active_day does
    // not care which technician holds the other row), and it is where an
    // unstated frequency is resolved from.
    let dayAssignments: Array<Record<string, any>> = [];
    if (propertyIds.length > 0) {
      const { data: sameDay, error: sameDayError } = await supabase
        .from("route_assignments")
        .select("id, property_id, agent_id, visit_frequency, route_order, end_date")
        .eq("company_id", caller.companyId)
        .eq("day_of_week", day_of_week)
        .eq("active", true)
        .in("property_id", propertyIds);
      if (sameDayError) throw sameDayError;
      dayAssignments = sameDay ?? [];
    }

    const existingByProperty = new Map((existing ?? []).map((e) => [e.property_id, e]));
    const anyByProperty = new Map(dayAssignments.map((a) => [a.property_id, a]));
    const nextWeekAnchor = nextWeekdayOnOrAfter(boundary_date, day_of_week);
    const defaultEndDate = computeEndDate(nextWeekAnchor, default_stop_after);

    // ------------------------------------------------------------------
    // WHERE AN UNSTATED FREQUENCY COMES FROM.
    //
    // The header explains why a visit_type word is read as "no frequency
    // stated" rather than mapped to a constant. What is left is the question of
    // where the real one comes from, and every answer has to be a FACT about
    // the pool. Ending the chain at "weekly" one rung below this weekday's own
    // row broke that: a pool being put on a weekday it does not hold yet — the
    // ordinary way a biweekly pool gains a second day, or a stop returns after
    // its row was closed — was written down as weekly and then materialised
    // weekly, which is the same silent doubling this file refuses to do at the
    // top. 463 of one tenant's 1420 active pools carry a non-weekly cadence
    // that this rung could have overwritten.
    //
    // The rungs below this weekday's row are the `locations` view's own, in the
    // view's order — it is literally `coalesce(sa.frequency, ra.visit_frequency,
    // 'weekly')`, earliest-created row of each — because that view is what the
    // Route Builder showed the dispatcher in the row they dragged.
    //
    // "weekly" survives only for a pool with no active agreement and no active
    // assignment anywhere. Nothing has ever recorded a cadence for it, so there
    // is no biweekly service to double; it is the column's own default, and it
    // is the value the screen was already displaying for that pool. That is a
    // fact about the pool too, just a thinner one.
    //
    // The two lookups cost a round trip each, so they are only made for the
    // pools that got that far. Chunked at 100 pools: a pool holds at most seven
    // assignment rows, and 100 x 7 stays clear of PostgREST's 1000-row cap
    // without paging.
    const fallbackFrequency = new Map<string, VisitFrequency>();
    const needsFallback = [...new Set(
      stops
        .filter((s) =>
          !s.frequency &&
          !existingByProperty.has(s.property_id) &&
          !anyByProperty.has(s.property_id))
        .map((s) => s.property_id),
    )];
    for (let i = 0; i < needsFallback.length; i += 100) {
      const chunk = needsFallback.slice(i, i + 100);
      const { data: agreements, error: agreementError } = await supabase
        .from("service_agreements")
        .select("property_id, frequency")
        .eq("company_id", caller.companyId)
        .eq("status", "active")
        .in("property_id", chunk)
        .order("created_at")
        .order("id");
      if (agreementError) throw agreementError;
      for (const row of agreements ?? []) {
        const freq = row.frequency as VisitFrequency | null;
        if (freq && !fallbackFrequency.has(row.property_id)) {
          fallbackFrequency.set(row.property_id as string, freq);
        }
      }

      const stillMissing = chunk.filter((id) => !fallbackFrequency.has(id));
      if (stillMissing.length === 0) continue;
      const { data: elsewhere, error: elsewhereError } = await supabase
        .from("route_assignments")
        .select("property_id, visit_frequency")
        .eq("company_id", caller.companyId)
        .eq("active", true)
        .in("property_id", stillMissing)
        .order("created_at")
        .order("id");
      if (elsewhereError) throw elsewhereError;
      for (const row of elsewhere ?? []) {
        const freq = row.visit_frequency as VisitFrequency | null;
        if (freq && !fallbackFrequency.has(row.property_id)) {
          fallbackFrequency.set(row.property_id as string, freq);
        }
      }
    }

    /**
     * Stated frequency, else this pool's row on this weekday, else its active
     * agreement, else any other assignment it holds, else weekly — see above.
     */
    const frequencyOf = (s: { property_id: string; frequency: VisitFrequency | null }): VisitFrequency =>
      s.frequency
        ?? (existingByProperty.get(s.property_id)?.visit_frequency as VisitFrequency | undefined)
        ?? (anyByProperty.get(s.property_id)?.visit_frequency as VisitFrequency | undefined)
        ?? fallbackFrequency.get(s.property_id)
        ?? "weekly";

    // Determine which assignments need to be closed:
    // any existing pool not in the desired stops, or any whose config differs.
    const toClose: string[] = [];
    const toKeep: string[] = [];
    // Order-only changes are applied in place — closing and rebuilding an
    // assignment for a drag is heavy and churns assignment ids every time.
    const toReorder: { id: string; route_order: number }[] = [];
    for (const old of existing ?? []) {
      const desired = stops.find((s) => s.property_id === old.property_id);
      if (!desired) {
        toClose.push(old.id);
      } else if (
        old.agent_id !== desired.agent_id ||
        old.visit_frequency !== frequencyOf(desired)
      ) {
        toClose.push(old.id);
      } else {
        if (old.route_order !== desired.route_order) {
          toReorder.push({ id: old.id, route_order: desired.route_order });
        }
        toKeep.push(old.id);
      }
    }

    /**
     * Close a stop. Stamping end_date alone was never enough: the slot in
     * assignments_unique_active_day (company_id, property_id, day_of_week)
     * WHERE active is held by `active`, not by the dates, so a "closed" row went
     * on blocking the replacement insert for the same pool on the same weekday
     * — which is the 23505 a dispatcher saw the moment they moved a stop between
     * technicians. end_date keeps the history readable; active=false is what
     * actually takes the row off the board and out of the index.
     *
     * end_date cannot simply BE the boundary, though. Every assignment this
     * function writes starts on nextWeekAnchor, which is boundary_date + 7 by
     * construction — so a dispatcher who plans next week and then changes their
     * mind inside the same week (drops the stop, hands it to another tech,
     * changes its frequency) is asking to close a row that has not started yet.
     * end_date = boundary_date is then a day or more BELOW start_date,
     * assignment_dates_ordered rejects the update outright, and because the
     * throw becomes a 500 the whole save is lost, not just that stop. A stop
     * that never ran closes on its own start date instead: one day of history,
     * zero services, active=false. Which rows those are is decided by Postgres
     * comparing its own start_date against the boundary in the same statement
     * that closes everything else.
     */
    const closeAssignments = async (ids: string[]) => {
      if (ids.length === 0) return;
      const closedAt = new Date().toISOString();
      const { data: ended, error } = await supabase
        .from("route_assignments")
        .update({ end_date: boundary_date, active: false, updated_at: closedAt })
        .eq("company_id", caller.companyId)
        .in("id", ids)
        .lte("start_date", boundary_date)
        .select("id");
      if (error) throw error;

      const endedIds = new Set((ended ?? []).map((r) => r.id as string));
      const notStarted = ids.filter((id) => !endedIds.has(id));
      if (notStarted.length > 0) {
        const { data: future, error: futureError } = await supabase
          .from("route_assignments")
          .select("id, start_date")
          .eq("company_id", caller.companyId)
          .in("id", notStarted);
        if (futureError) throw futureError;
        // Grouped by start_date so the usual case — one batch of rows a previous
        // edit anchored to the same next-week date — is a single statement.
        const byStartDate = new Map<string, string[]>();
        for (const row of future ?? []) {
          const key = row.start_date as string;
          const group = byStartDate.get(key);
          if (group) group.push(row.id as string);
          else byStartDate.set(key, [row.id as string]);
        }
        for (const [startDate, groupIds] of byStartDate) {
          const { error: futureCloseError } = await supabase
            .from("route_assignments")
            .update({ end_date: startDate, active: false, updated_at: closedAt })
            .eq("company_id", caller.companyId)
            .in("id", groupIds);
          if (futureCloseError) throw futureCloseError;
        }
      }

      // Everything a not-yet-started row generated is by definition after the
      // boundary, so this clears those too.
      const { error: deleteVisitsError } = await supabase
        .from("visits")
        .delete()
        .eq("company_id", caller.companyId)
        .in("route_assignment_id", ids)
        .gt("scheduled_date", boundary_date)
        .eq("status", "scheduled");
      if (deleteVisitsError) throw deleteVisitsError;
    };

    await closeAssignments(toClose);

    // Apply in-place reorders to the assignment and to already-generated
    // future visits so the tech app / map / dashboard all show the same order.
    if (toReorder.length > 0) {
      for (const r of toReorder) {
        const { error: raErr } = await supabase
          .from("route_assignments")
          .update({ route_order: r.route_order, updated_at: new Date().toISOString() })
          .eq("company_id", caller.companyId)
          .eq("id", r.id);
        if (raErr) throw raErr;

        const { error: vErr } = await supabase
          .from("visits")
          .update({ route_order: r.route_order })
          .eq("company_id", caller.companyId)
          .eq("route_assignment_id", r.id)
          .eq("status", "scheduled")
          .gt("scheduled_date", boundary_date);
        if (vErr) throw vErr;
      }
    }

    // Create new assignments for desired stops that are not kept exactly as-is
    const createdAssignments: { id: string; location_id: string; route_order: number }[] = [];
    const blocked: { location_id: string; scheduled_date: string; reason: string }[] = [];

    // A pool can only have ONE active assignment per weekday, whoever holds it.
    // Close every other active row for these pools on this weekday before
    // inserting. There is deliberately no end_date filter here: an already-ended
    // row is still `active` and therefore still in the index, and rows left in
    // exactly that state by the old code are what this now clears.
    const toInsert = stops.filter((s) => {
      const old = existingByProperty.get(s.property_id);
      return !(old && toKeep.includes(old.id));
    });
    if (toInsert.length > 0) {
      const insertPropertyIds = new Set(toInsert.map((s) => s.property_id));
      const conflictIds = dayAssignments
        .filter((a) => insertPropertyIds.has(a.property_id))
        .map((a) => a.id as string)
        .filter((id) => !toClose.includes(id));
      await closeAssignments(conflictIds);
    }

    for (const stop of stops) {
      const old = existingByProperty.get(stop.property_id);
      if (old && toKeep.includes(old.id)) {
        // Keep the existing assignment as-is; preserve its original end_date.
        createdAssignments.push({ id: old.id, location_id: old.property_id, route_order: stop.route_order });
        continue;
      }

      const frequency = frequencyOf(stop);
      const stopEndDate = stop.end_date ?? defaultEndDate;
      if (stopEndDate !== null && stopEndDate < nextWeekAnchor) {
        // assignment_dates_ordered would reject this as a raw check violation.
        return json({
          error: `This stop is set to end on ${stopEndDate}, before its first service date ${nextWeekAnchor}.`,
          location_id: stop.property_id,
        }, 400);
      }

      const { data: inserted, error: insertError } = await supabase
        .from("route_assignments")
        .insert({
          company_id: caller.companyId,
          property_id: stop.property_id,
          agent_id: stop.agent_id,
          day_of_week: day_of_week,
          visit_frequency: frequency,
          route_order: stop.route_order,
          active: true,
          anchor_date: nextWeekAnchor,
          start_date: nextWeekAnchor,
          end_date: stopEndDate,
        })
        .select("id")
        .single();
      if (insertError) throw insertError;

      const newId = inserted.id;
      createdAssignments.push({ id: newId, location_id: stop.property_id, route_order: stop.route_order });

      // Generate visits for the new assignment (52 occurrences out, or until end_date)
      const iv = intervalDays(frequency);
      const capDate = stopEndDate ? new Date(stopEndDate + "T12:00:00").getTime() : null;
      const start = new Date(nextWeekAnchor + "T12:00:00");
      const dates: string[] = [];
      for (let w = 0; w < 52; w++) {
        const d = new Date(start.getTime() + w * iv * 86400000);
        if (capDate !== null && d.getTime() > capDate) break;
        dates.push(d.toISOString().slice(0, 10));
      }
      if (dates.length === 0) continue;

      // Clear what the route engine itself put on those dates for this pool —
      // rows with a route_assignment_id — and nothing else. Scoping the delete
      // by agent_id (as this used to) missed the previous technician's copies,
      // which then sat in visits_one_live_per_property_date and rejected the
      // insert below. Hand-added visits (route_assignment_id IS NULL) and
      // anything already worked are deliberately out of reach.
      for (let i = 0; i < dates.length; i += 100) {
        const { error: clearErr } = await supabase
          .from("visits")
          .delete()
          .eq("company_id", caller.companyId)
          .eq("property_id", stop.property_id)
          .eq("status", "scheduled")
          .not("route_assignment_id", "is", null)
          .in("scheduled_date", dates.slice(i, i + 100));
        if (clearErr) throw clearErr;
      }

      // Whatever still holds the pool on one of those dates cannot be moved by a
      // route edit: a hand-added visit, completed work, a cancelled-but-live
      // exception. visits_one_live_per_property_date would reject the insert, so
      // skip the date and report it rather than failing the whole save.
      const occupied = new Set<string>();
      for (let i = 0; i < dates.length; i += 100) {
        const { data: held, error: heldErr } = await supabase
          .from("visits")
          .select("scheduled_date")
          .eq("company_id", caller.companyId)
          .eq("property_id", stop.property_id)
          .neq("status", "cancelled")
          .is("job_id", null)
          .in("scheduled_date", dates.slice(i, i + 100));
        if (heldErr) throw heldErr;
        for (const row of held ?? []) occupied.add(row.scheduled_date as string);
      }

      const inserts = dates
        .filter((d) => {
          if (!occupied.has(d)) return true;
          blocked.push({
            location_id: stop.property_id,
            scheduled_date: d,
            reason: "pool already has a live visit that day",
          });
          return false;
        })
        .map((d) => ({
          company_id: caller.companyId,
          route_assignment_id: newId,
          property_id: stop.property_id,
          agent_id: stop.agent_id,
          scheduled_date: d,
          // `visit_type` is the visit_type enum (recurring / one_off / callback):
          // how the visit came to exist. It used to be handed the frequency
          // label, which the enum rejects outright.
          visit_type: "recurring",
          route_order: stop.route_order,
          status: "scheduled",
          // Stamp the admin/manager who built this route: service-role writes have
          // no auth.uid(), so the DB actor trigger cannot infer it.
          created_by: userId,
        }));

      for (let i = 0; i < inserts.length; i += 50) {
        const { error: insErr } = await supabase.from("visits").insert(inserts.slice(i, i + 50));
        if (insErr) {
          console.error("[apply-route-changes] visit insert failed", insErr);
          throw new Error("Could not rebuild all visits for this stop. Please retry.");
        }
      }
    }

    return json({
      ok: true,
      closed: toClose.length,
      created: createdAssignments.length,
      assignments: createdAssignments,
      blocked,
    }, 200);
  } catch (err) {
    console.error("[apply-route-changes] error:", err);
    return json(
      { error: (err as Error)?.message || String(err) },
      err instanceof TenantAuthError ? err.status : 500,
    );
  } finally {
    if (lock) {
      // Released by row id, so a lock that was already reaped and retaken by
      // somebody else is not deleted out from under them.
      const { error: releaseError } = await lock.supabase
        .from("route_edit_locks")
        .delete()
        .eq("company_id", lock.companyId)
        .eq("id", lock.id);
      if (releaseError) console.error("[apply-route-changes] lock release failed", releaseError);
    }
  }
});
