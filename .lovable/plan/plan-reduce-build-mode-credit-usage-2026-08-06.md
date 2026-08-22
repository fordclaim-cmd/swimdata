# Plan: Reduce Build-Mode Credit Usage

## Problem
- Build-mode messages are consuming ~97% of the monthly credit budget (770.5 / 790.9 credits).
- Lovable Cloud storage/compute costs are minor (~20 credits, ~2.4%).
- Database size and health are normal; the cost issue is not a storage or backend problem.

## Goal
Cut future build-mode credit burn without slowing down delivery.

## Strategy

### 1. Route large features through plan mode
- Any change that touches more than 2-3 files or adds a new module should start in plan mode.
- Plan mode costs 1 credit per message; we can scope the work before building once.
- This avoids expensive live iteration and rebuilds.

### 2. Batch small tweaks and fixes
- Combine multiple small requests into one message (e.g., "Fix X, Y, and Z" rather than three separate messages).
- Group related UI polish, copy changes, or bug fixes into a single build session.

### 3. Stop "try this" iteration loops
- Before each build, agree on the exact approach and scope.
- Use the plan or discussion first instead of building a first draft and revising it repeatedly.
- Avoid messages like "try a different layout" or "change this again" as standalone builds.

### 4. Do more research/debugging before building
- Use codebase search, logs, and previews to diagnose issues before writing code.
- Fewer speculative fixes means fewer rebuilds.

### 5. Set a credit limit alert
- Add a workspace-level notification when build-mode credits hit a chosen threshold so we can switch to plan mode or pause before overspending.

## Expected Outcome
- Reduce build-mode credits by 30-50% next billing period.
- Keep the same output velocity by front-loading planning and batching work.

## Next Step
- Set a monthly build-mode credit alert (e.g., at 60% of budget) so we get warned early and can switch to plan mode.
