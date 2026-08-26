/* Scratch driver: exercises src/lib/service-days.ts against the volume tenant.
   Run: npx vite-node tmp/v2-service-days-drive.ts   (TZ is set by the caller) */

// supabase/client.ts touches localStorage at module scope.
const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
};

const PROPERTY = "8cd5b0bc-ffbe-2b9b-d551-28048e44ab82";
const ORIGINAL_ASSIGNMENT = "0f9590f7-e7bf-5ccb-8714-8e7254d47091";
const TECH = "d3f014c9-247a-4f44-90f9-9bd4eeb632e1";
const COMPANY = "b3e9ffcb-5f2f-43bd-a2de-01b3b3698833";
const ORPHAN_MON = "2026-09-14"; // Monday
const ORPHAN_WED = "2026-09-16"; // Wednesday

const log = (...a: any[]) => console.log(...a);

async function main() {
  const { supabase } = await import("@/integrations/supabase/client");
  const { setServiceDays, fetchServiceDays } = await import("@/lib/service-days");
  const { toDateOnlyString } = await import("@/lib/date-only");

  log("browser-local today:", toDateOnlyString(new Date()), "TZ:", Intl.DateTimeFormat().resolvedOptions().timeZone);

  const { error: signInError } = await supabase.auth.signInWithPassword({
    email: "e2e@onepolerapp.com",
    password: "onepolerapp",
  });
  if (signInError) throw signInError;

  const rows = async () => {
    const { data, error } = await supabase
      .from("route_assignments")
      .select("id, day_of_week, route_order, active, start_date, end_date, visit_frequency, agent_id")
      .eq("property_id", PROPERTY)
      .order("day_of_week");
    if (error) throw error;
    return data!;
  };
  const dayStats = async (day: number) => {
    const { data, error } = await supabase
      .from("route_assignments")
      .select("route_order")
      .eq("agent_id", TECH).eq("day_of_week", day).eq("active", true)
      .order("route_order", { ascending: false });
    if (error) throw error;
    return { n: data!.length, max: data![0]?.route_order ?? 0, second: data![1]?.route_order ?? 0 };
  };
  const visitDates = async () => {
    const { data, error } = await supabase
      .from("visits")
      .select("id, scheduled_date, route_assignment_id, status")
      .eq("property_id", PROPERTY)
      .gte("scheduled_date", "2026-08-26")
      .order("scheduled_date");
    if (error) throw error;
    return data!;
  };

  log("\n== BASELINE ==");
  log("assignments:", JSON.stringify(await rows()));
  log("agent day1:", JSON.stringify(await dayStats(1)), "day3:", JSON.stringify(await dayStats(3)));
  log("future visits:", JSON.stringify(await visitDates()));

  // ---- 1. ADD a weekday -----------------------------------------------------
  log("\n== 1. ADD day 3 (Wednesday) ==");
  const day3Before = await dayStats(3);
  let r = await setServiceDays(PROPERTY, { days: [1, 3], frequency: "twice_weekly", agentId: TECH });
  if (r.error) throw r.error;
  log("result:", JSON.stringify(r.result));
  const added = (await rows()).find((x) => x.day_of_week === 3 && x.active)!;
  log(`new day-3 row: route_order=${added.route_order} (agent day-3 max was ${day3Before.max}, count ${day3Before.n}) start_date=${added.start_date} end_date=${added.end_date}`);

  // ---- 2. COUNTERFACTUAL: the browser-local end_date the old code wrote ------
  log("\n== 2. old code's close (end_date = browser-local today) ==");
  const localToday = toDateOnlyString(new Date());
  const { error: oldWay } = await supabase
    .from("route_assignments")
    .update({ active: false, end_date: localToday })
    .eq("id", added.id);
  log(`update end_date=${localToday} ->`, oldWay ? `${(oldWay as any).code}: ${oldWay.message}` : "accepted");
  if (!oldWay) {
    await supabase.from("route_assignments").update({ active: true, end_date: null }).eq("id", added.id);
    log("(counterfactual accepted — row put back so the drop below still has something to close)");
  }

  // ---- 3. seed unlinked visits, then DROP day 3 -----------------------------
  log("\n== 3. seed orphans, DROP day 3 ==");
  const { error: seedErr } = await supabase.from("visits").insert([
    { company_id: COMPANY, property_id: PROPERTY, scheduled_date: ORPHAN_MON, status: "scheduled", visit_type: "recurring", agent_id: TECH },
    { company_id: COMPANY, property_id: PROPERTY, scheduled_date: ORPHAN_WED, status: "scheduled", visit_type: "recurring", agent_id: TECH },
  ]);
  if (seedErr) throw seedErr;
  log("seeded unlinked visits on", ORPHAN_MON, "(Mon) and", ORPHAN_WED, "(Wed)");
  r = await setServiceDays(PROPERTY, { days: [1], frequency: "weekly" });
  if (r.error) throw r.error;
  log("result:", JSON.stringify(r.result));
  const closed = (await rows()).find((x) => x.id === added.id)!;
  log(`day-3 row now: active=${closed.active} end_date=${closed.end_date} (browser-local today is ${localToday})`);
  const after3 = await visitDates();
  log("future visits:", JSON.stringify(after3.map((v) => v.scheduled_date)));
  log(`orphan Mon ${ORPHAN_MON} survives: ${after3.some((v) => v.scheduled_date === ORPHAN_MON)}; orphan Wed ${ORPHAN_WED} survives: ${after3.some((v) => v.scheduled_date === ORPHAN_WED)}`);

  // ---- 4. end_date: future kept, past revived -------------------------------
  log("\n== 4. kept-row end_date ==");
  await supabase.from("route_assignments").update({ end_date: "2026-12-31" }).eq("id", ORIGINAL_ASSIGNMENT);
  r = await setServiceDays(PROPERTY, { days: [1], frequency: "weekly" });
  if (r.error) throw r.error;
  let keptRow = (await rows()).find((x) => x.id === ORIGINAL_ASSIGNMENT)!;
  log(`future end_date after save: ${keptRow.end_date} (expected 2026-12-31) changed=${r.result.changed}`);

  await supabase.from("route_assignments").update({ end_date: "2026-08-01" }).eq("id", ORIGINAL_ASSIGNMENT);
  r = await setServiceDays(PROPERTY, { days: [1], frequency: "weekly" });
  if (r.error) throw r.error;
  keptRow = (await rows()).find((x) => x.id === ORIGINAL_ASSIGNMENT)!;
  log(`lapsed end_date after save: ${keptRow.end_date} (expected null) changed=${r.result.changed}`);

  // ---- 5. DROP day 1 (route_order 40 of 192) --------------------------------
  log("\n== 5. DROP day 1 ==");
  r = await setServiceDays(PROPERTY, { days: [] });
  if (r.error) throw r.error;
  log("result:", JSON.stringify(r.result));
  const day1Gap = await dayStats(1);
  log(`agent day-1 now: count=${day1Gap.n} max=${day1Gap.max} -> count+1=${day1Gap.n + 1} (taken), max+1=${day1Gap.max + 1}`);
  const after5 = await visitDates();
  log("future visits:", JSON.stringify(after5.map((v) => v.scheduled_date)));
  log(`orphan Mon ${ORPHAN_MON} survives: ${after5.some((v) => v.scheduled_date === ORPHAN_MON)}`);

  // ---- 6. RE-ADD day 1 ------------------------------------------------------
  log("\n== 6. RE-ADD day 1 ==");
  r = await setServiceDays(PROPERTY, { days: [1], frequency: "weekly", agentId: TECH });
  if (r.error) throw r.error;
  const readded = (await rows()).find((x) => x.day_of_week === 1 && x.active)!;
  log(`new day-1 row: route_order=${readded.route_order} (max+1=${day1Gap.max + 1}, count+1=${day1Gap.n + 1})`);
  const { data: collide } = await supabase
    .from("route_assignments")
    .select("id, property_id, route_order")
    .eq("agent_id", TECH).eq("day_of_week", 1).eq("active", true).eq("route_order", day1Gap.n + 1);
  log(`stops already holding route_order ${day1Gap.n + 1}:`, JSON.stringify(collide));

  log("\n== FINAL STATE (pre-restore) ==");
  log("assignments:", JSON.stringify(await rows()));
  log("visits:", JSON.stringify((await visitDates()).map((v) => v.scheduled_date)));
  log("fetchServiceDays:", JSON.stringify(await fetchServiceDays(PROPERTY)));
}

main().then(() => process.exit(0)).catch((e) => { console.error("FAILED", e); process.exit(1); });
