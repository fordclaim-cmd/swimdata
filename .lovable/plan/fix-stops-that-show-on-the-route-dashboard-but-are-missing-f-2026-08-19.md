# Fix stops that show on the Route Dashboard but are missing from Route Builder / Assignments

## Why this happens

The two screens read different tables:

- **Routes Dashboard** reads `visits` (plus jobs and work orders) and uses `visits.agent_id`.
- **Route Builder / Route Assignments** read `route_assignments` (active only) joined to `locations` (active only).

When those two drift apart, a stop is on a tech's day in the dashboard but nowhere in the builder. Checked against live data for the last week + next two weeks (1,366 assigned visits), 72 visits across 64 pools are out of sync:

```text
53  visit reassigned to a different tech than its route assignment says
16  visit still tied to a route assignment that was deactivated
11  visit sits on a location marked inactive (builder filters active only)
 3  visit has no route_assignment_id at all
```

Plus, separately:
- 5 active pools have `locations.assigned_agent_id = NULL` while still holding a real assignment and visits — these count in the builder's "Unassigned" tile even though a tech services them.
- 4 active route assignments have no tech (`agent_id NULL`) — they land in the "unassigned" bucket on Assignments while their visits still show a tech on the dashboard.

Root cause: tech reassignment and day moves done at the visit level (drag on the dashboard, Reassign Tech dialog) update `visits.agent_id` but do not write back to the underlying `route_assignments` row, and deactivating an assignment does not always remove its already-generated visits.

## What will change

1. **Reconciliation report** — a "Route sync issues" panel in Route Builder listing every stop whose visit tech/day disagrees with its route assignment, grouped by tech, with the reason (reassigned, orphaned, inactive pool, no assignment).
2. **One-click repair per row** and a "Fix all" action:
   - Reassigned visit -> update the route assignment to the tech/day the visits actually use (or revert the visits to the assignment, user picks the direction).
   - Orphaned visit on an inactive assignment -> re-point to the active assignment, or drop the future scheduled visit.
   - Visit on an inactive pool -> flag the pool for reactivation or removal from the route.
   - Visit with no assignment -> create the matching recurring assignment.
3. **Stop the drift at the source** — visit-level tech/day changes also update the backing `route_assignments` row (agent, day, order) so the builder stays in step; deactivating an assignment removes its remaining future scheduled visits.
4. **Keep the unassigned tile honest** — resync `locations.assigned_agent_id` from the active assignment so pools with a tech stop showing as unassigned, and surface assignments with no tech as an explicit "Needs a tech" group instead of silently hiding them.
5. **Show inactive-pool stops** — Builder and Assignments get an "includes inactive pools" indicator so a stop can never be invisible on both screens at once.

## Technical details

- New security-definer function `public.route_sync_issues()` returning location, tech on the visit, tech on the assignment, day, reason; read by a new `RouteSyncIssuesPanel`.
- Repair actions run through new RPCs (`sync_assignment_from_visits`, `sync_visits_from_assignment`) so each fix is atomic and logged to `route_change_log`.
- Write-back added to the existing reassign/move paths (`ReassignTechDialog`, `BulkMoveStopsDialog`, dashboard drag) and to `unassignLocation` in `RouteAssignments.tsx`.
- One-time backfill migration for the 72 current mismatches, defaulting to "the visits are right" and logging every row it touches.
- `sync_route_assignment_to_location` trigger extended so `assigned_agent_id` is cleared/set whenever the active assignment changes.

## Verification

- Re-run the mismatch query after backfill; expect 0 rows.
- Reassign a tech from the dashboard, then confirm the stop moves in Route Builder without a reload.
- Deactivate an assignment and confirm its future visits disappear from the dashboard.
