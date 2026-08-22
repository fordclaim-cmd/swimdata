# Fix CI lint failure: Rules of Hooks errors in RouteSyncIssuesPanel

## Problem
GitHub CI `lint:ci` fails with 2 `react-hooks/rules-of-hooks` errors. The errors are in `src/components/routes/RouteSyncIssuesPanel.tsx`, not `LessonResources.tsx`.

- Line 223: `useVisits(i)` called inside an `onClick` callback.
- Line 232: `useAssignment(i)` called inside an `onClick` callback.

Root cause: two local action helpers are named `useVisits` and `useAssignment`. Because they start with `use`, ESLint interprets them as React Hooks and enforces the Rules of Hooks, which forbids calling Hooks inside callbacks.

## Fix
Rename the two helpers so they no longer start with `use`, and update the two call sites.

```text
useVisits    -> syncMasterFromVisits
useAssignment -> syncStopsFromMaster
```

Also rename `removeFromRoute` only for consistency if desired; it does not trigger the rule because its name does not start with `use`.

## Files to change
- `src/components/routes/RouteSyncIssuesPanel.tsx`
  - Lines 97-107: rename `useVisits` to `syncMasterFromVisits`.
  - Lines 109-115: rename `useAssignment` to `syncStopsFromMaster`.
  - Line 223: update `onClick={() => syncMasterFromVisits(i)}`.
  - Line 232: update `onClick={() => syncStopsFromMaster(i)}`.

## Verification
- Run `bun run lint:ci` locally.
- Confirm the two `react-hooks/rules-of-hooks` errors are gone.
- Confirm the CI job exits with code 0.

## Notes
- The 1,676 warnings are baselined and do not fail CI; only the 2 errors matter here.
- `useRouteSyncIssues` (line 44) is a legitimate custom Hook and must keep the `use` prefix.
