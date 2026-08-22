# Make route data instant and resilient

## What will change
- Remove the Route Dashboard's duplicate live role lookup, which can block all route loading when service is weak; use the already cached app role instead.
- Change route reads to stale-while-revalidate: show the last saved route immediately, then refresh it in the background when connectivity allows.
- Keep current-week route caches usable for seven days instead of rejecting them after five minutes when the phone incorrectly reports “online” on a weak connection.
- Cache today's jobs and work orders alongside visits so the offline route matches the full live route.
- Add bounded timeouts/fallbacks to remaining route requests so no route screen can spin forever.

## Technical details
- Reuse the existing `v7` route cache keys and user scoping; no database/schema changes.
- Continue refreshing on app open, resume, reconnect, pull-to-refresh, and live updates.
- Preserve prior cached data whenever a refresh times out or fails rather than replacing it with an empty route.

## Verification
- Test cached route rendering with the browser forced offline.
- Test a slow/failed request while `navigator.onLine` still reports online.
- Confirm visits, jobs, and work orders retain their order and open the correct detail screens.
