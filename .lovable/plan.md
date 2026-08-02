## Future Route Editing (next week → new master route)

Goal: let managers/admins plan next week’s route in the left panel without changing this week’s route. Any change made in the "Next week" context becomes the master route from next week onward; this week’s visits stay exactly as they are.

----

### What will change

1. **Database unique rule on `route_assignments`**
   - Currently only one active row per `(location_id, day_of_week)` is allowed.
   - We will relax it so a location/day can have:
     - one **open-ended** active assignment, and
     - any number of **closed-ended** active assignments (with an `end_date`).
   - This lets us keep the old assignment active with `end_date = this week`, while creating a new active assignment starting next week.

2. **New backend edge function: `apply-route-changes`**
   - Accepts: `tech_id`, `day_of_week`, `boundary_date`, and the desired list of stops for next week (`location_id`, `route_order`, `agent_id`, `visit_frequency`).
   - Atomically:
     - Closes existing assignments at `boundary_date` (sets `end_date`, deletes only future **scheduled** visits tied to them).
     - Creates new assignments anchored at `boundary_date + 7` (next week) with the desired order.
     - Generates the new assignment’s future visits (respecting cadence and optional stop-after).
   - Returns the new assignment IDs so the UI can update optimistically.

3. **RouteBuilder UI changes**
   - Left panel already has a "This week / Next week" toggle.
   - In "Next week" mode, the list will render the planned route for that week (visits generated for that date).
   - Add / Remove / Reorder / Reassign / Remove All / Assign All will detect the active week view.
   - In "This week" mode, behavior stays exactly as it is today.
   - In "Next week" mode, edits are routed through `apply-route-changes` so they only affect next week onward.
   - The "Add Route Assignment" form will default its start date to the week currently being planned.

4. **Visit materializer compatibility**
   - The existing `materialize_route_visits` function already honors `end_date` and `anchor_date`, so no changes are needed there.
   - The edge function will generate the first batch of visits immediately; the nightly cron will backfill any gaps.

----

### Technical details

- **Migration**: drop `uniq_active_assignment_per_location_day`, replace with a partial unique index that only enforces uniqueness on rows without an `end_date`.
- **Edge function path**: `supabase/functions/apply-route-changes/index.ts`
- **Client wiring**: `src/pages/RouteBuilder.tsx` will use `supabase.functions.invoke('apply-route-changes')` when `weekView === "next"`.
- **Validation**: edge function validates admin/manager role, valid day of week, and that all location IDs exist and are active.

----

### Out of scope
n
- One-week-only overrides (the user chose "new master route from next week").
- Bulk import/export of future routes.
- Historical route editing for past weeks.

----

### Result for the user

You can flip the left panel to "Next week", add/reorder/remove stops, and know that this week’s route and visits are untouched. The new configuration becomes the route going forward.