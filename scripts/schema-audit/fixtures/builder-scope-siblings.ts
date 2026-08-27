/* eslint-disable */
// Fixture: several builders called `q`, each for a DIFFERENT table, in sibling
// arrow functions inside one enclosing block -- the shape Schedule.tsx uses to
// page three feeds in parallel.
//
// Same defect as builder-scope-branches.ts, different scope topology: there the
// `let q` declarations nest inside branches of one callback, here they sit in
// three separate function bodies that share a parent. Both misresolved under
// name-keyed lookup, so both are pinned; fixing one shape without the other is
// how this regresses.
//
// EXPECT E_FILTER_COLUMN visits.assigned_agent_id
// EXPECT E_FILTER_COLUMN jobs.agent_id
// EXPECT E_FILTER_COLUMN work_orders.agent_id

const supabase: any = null;
const paginateAll = (fn: any): any => fn(0, 999);
const isAdmin = false;
const userId = "00000000-0000-0000-0000-000000000000";

// ── correct: each feed filters on the column its own table actually has ──────
// Silence is the assertion.
export function loadSchedule() {
  const visitsPromise = paginateAll((from: number, to: number) => {
    let q = supabase
      .from("visits")
      .select("id, agent_id, scheduled_date, status")
      .order("id", { ascending: true })
      .range(from, to);
    if (!isAdmin) q = q.eq("agent_id", userId);
    return q;
  });

  const jobsPromise = paginateAll((from: number, to: number) => {
    let q = supabase
      .from("jobs")
      .select("id, assigned_agent_id, scheduled_date, status")
      .order("id", { ascending: true })
      .range(from, to);
    if (!isAdmin) q = q.eq("assigned_agent_id", userId);
    return q;
  });

  const requestsPromise = paginateAll((from: number, to: number) => {
    let q = supabase
      .from("work_orders")
      .select("id, assigned_to, scheduled_date, status")
      .order("id", { ascending: true })
      .range(from, to);
    if (!isAdmin) q = q.eq("assigned_to", userId);
    return q;
  });

  return [visitsPromise, jobsPromise, requestsPromise];
}

// ── wrong: the same shape, but each feed names a column its table lacks ──────
export function loadScheduleWrong() {
  const visitsPromise = paginateAll((from: number, to: number) => {
    let q = supabase.from("visits").select("id").range(from, to);
    if (!isAdmin) q = q.eq("assigned_agent_id", userId);
    return q;
  });

  const jobsPromise = paginateAll((from: number, to: number) => {
    let q = supabase.from("jobs").select("id").range(from, to);
    if (!isAdmin) q = q.eq("agent_id", userId);
    return q;
  });

  const requestsPromise = paginateAll((from: number, to: number) => {
    let q = supabase.from("work_orders").select("id").range(from, to);
    if (!isAdmin) q = q.eq("agent_id", userId);
    return q;
  });

  return [visitsPromise, jobsPromise, requestsPromise];
}
