/* eslint-disable */
// Fixture: several builders called `q`, each for a DIFFERENT table, inside one
// callback -- the shape RouteMap.tsx uses to reorder a mixed route.
//
// The audit used to key builder variables by name alone, so the last `.from()`
// in the file won and every filter in the earlier branches was resolved against
// the wrong table. That reported `visits has no column assigned_agent_id` for a
// query that reads `.from("jobs")`, and the only way to quiet it was to rename
// the variables at the call site -- a workaround in the app, not a fix in the
// guard. So this fixture pins both halves of the contract: the correct branches
// below must produce NOTHING, and the wrong column in each branch must still be
// caught.
//
// The three tables carry mutually exclusive agent columns, which is what makes
// this a real test -- any misresolution is guaranteed to surface as a finding:
//   jobs.assigned_agent_id, work_orders.assigned_to, visits.agent_id
//
// EXPECT E_FILTER_COLUMN jobs.agent_id
// EXPECT E_FILTER_COLUMN work_orders.assigned_agent_id
// EXPECT E_FILTER_COLUMN visits.assigned_to

const supabase: any = null;
const agentFilter: string | null = null;
const stops: any[] = [];

// ── correct: each branch filters on the column its own table actually has ────
// Every `let q` here shadows the previous one in a sibling scope. Silence is
// the assertion; any finding from this block is a false positive.
export function reorder() {
  return stops.map((s: any, i: number) => {
    if (s.kind === "job") {
      let q = supabase.from("jobs").update({ route_order: i }).eq("id", s.id);
      if (agentFilter) q = q.eq("assigned_agent_id", agentFilter);
      return q.select("id");
    }
    if (s.kind === "request") {
      let q = supabase.from("work_orders").update({ route_order: i }).eq("id", s.id);
      if (agentFilter) q = q.eq("assigned_to", agentFilter);
      return q.select("id");
    }
    let q = supabase.from("visits").update({ route_order: i }).eq("id", s.id);
    if (agentFilter) q = q.eq("agent_id", agentFilter);
    return q.select("id");
  });
}

// ── wrong: the same shape, but each branch names a column its table lacks ────
// One finding per branch. If the resolution ever regresses to last-write-wins
// these three collapse onto whichever table came last, and the EXPECT lines
// above stop matching.
export function reorderWrong() {
  return stops.map((s: any, i: number) => {
    if (s.kind === "job") {
      let q = supabase.from("jobs").update({ route_order: i }).eq("id", s.id);
      if (agentFilter) q = q.eq("agent_id", agentFilter);
      return q.select("id");
    }
    if (s.kind === "request") {
      let q = supabase.from("work_orders").update({ route_order: i }).eq("id", s.id);
      if (agentFilter) q = q.eq("assigned_agent_id", agentFilter);
      return q.select("id");
    }
    let q = supabase.from("visits").update({ route_order: i }).eq("id", s.id);
    if (agentFilter) q = q.eq("assigned_to", agentFilter);
    return q.select("id");
  });
}
