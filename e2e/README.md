# End-to-end tests

Playwright drives the real app against the real Supabase project. These cover
what the 102 unit tests structurally cannot: a page querying a column that was
renamed, a storage bucket that does not exist, a status value missing from an
enum, an admin who can only ever see one technician. Every one of those has
actually happened here, and none of them were catchable without a browser.

```bash
npm run test:e2e        # headless
npm run test:e2e:ui     # watch it happen, good for debugging a failure
npm run test:all        # unit + e2e
```

## One-time setup

Two of the specs need a signed-in session. Without credentials they fail with
instructions rather than a timeout; the rest still run.

### 1. Create the test account

In **Supabase → Authentication → Users → Add user**:

- Email: `e2e@onepolerapp.com`
- Password: anything you like — **you set it, it is never stored in this repo**
- Tick *Auto Confirm User* so there is no email step

### 2. Put it in the demo tenant, not a real one

Run `e2e/provision-test-user.sql` in the SQL editor. It attaches the account to
**Swimdata Demo Co** with the `owner` role.

This matters more than it looks. The suite creates and deletes work orders,
quotes and invoices. Pointed at Florida's Best Pools it would be writing to a
live business's records.

### 3. Local credentials

```bash
cp .env.local.example .env.local
```

Fill in `E2E_PASSWORD`. `.env.local` is gitignored, the password is never
logged, and `maskCredential()` scrubs it from failure messages — a failing test's
output is the usual way a password reaches a CI log.

## Layout

| File | Tests | Covers |
|---|---|---|
| `auth.spec.ts` | 4 | Login, bad password, protected-route redirect, session survives reload |
| `routes.spec.ts` | 4 | The all-technicians view an admin could not reach |
| `smoke.spec.ts` | 14 | Every major page: no console errors, failed requests or schema mismatches |
| `crm.spec.ts` | 10 | Customers, pools, photos, schedule, tasks, expenses, route map |
| `invoices.spec.ts` | 5 | Invoice list/detail, write-off vs void, Connect gating on payments |
| `workflow.spec.ts` | 6 | work order → quote → job → invoice, and the link each conversion carries |
| `billing.spec.ts` | 7 | Settings → Billing and Settings → Payments, kept distinct |
| `fixtures/auth.ts` | — | `signedIn` fixture and credential masking |
| `fixtures/network.ts` | — | Request/response assertions, incl. `schemaFailures()` |

50 tests, run against desktop Chrome and a Pixel 7 profile — 100 total.

## Why these assert on the network, not the DOM

This app has one `data-testid`. Selector-based tests would break on every restyle
and get switched off within a month.

More importantly, the bugs here have not been visual. `visits.location_id`, the
`visit-photos` bucket, `v_route_map_stops`, `request_type` after the rename —
every one of them rendered a perfectly normal-looking empty screen while the
query 400'd underneath. `NetworkWatcher.schemaFailures()` catches that entire
class: any response whose body says a relation, column or bucket does not exist.

That is the check worth having. A page that looks right and asks for a column
that no longer exists is this project's single most repeated failure.

## Conventions

**Assert on behaviour, not on markup.** Role and text selectors survive a
restyle; CSS-class selectors do not, and a suite that breaks on every design
change gets switched off.

**Skip, don't fail, when a precondition is absent.** `routes.spec.ts` skips when
fewer than two technicians have stops that day, because the control under test is
deliberately hidden then. A test that fails for a legitimate data state teaches
people to ignore red.

**Serial, single worker.** These share one real database. Parallel workers would
have one spec's fixtures collide with another's.

## CI

`playwright.config.ts` already switches reporter, retries and `forbidOnly` on
`process.env.CI`. To run in GitHub Actions, add `E2E_EMAIL` and `E2E_PASSWORD` as
repository secrets and `npx playwright install --with-deps chromium` before the
test step.
