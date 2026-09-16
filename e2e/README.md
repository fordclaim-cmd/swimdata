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

### 2. Put it in a test tenant, not a real one

This matters more than it looks. The suite creates and deletes work orders,
quotes and invoices. Pointed at **Florida's Best Pools** — 232 real customers —
it would be writing to a live business's records.

The account is currently in **My Pool Company**, which signup provisioned for it
automatically, and which holds nothing but seeded fixtures. Nothing to do.

Only run `e2e/provision-test-user.sql` if the account has no tenant at all. It
attaches to *Swimdata Demo Co* and **reassigns an already-provisioned account**
(`on conflict … set company_id = excluded.company_id`), so running it now would
move the suite off the tenant its fixtures live in.

Whichever tenant it ends up in, check it before a run:

```sql
select c.name, count(cu.id) as customers
from public.profiles p
join public.companies c on c.id = p.company_id
left join public.customers cu on cu.company_id = c.id
where lower(p.email) = 'e2e@onepolerapp.com'
group by c.name;
```

### 2b. The technician and manager accounts

Role is the thing most worth testing and the thing least fakeable: the app asks
the server for it (`useServerVerifiedPrivilege` reads the `user_roles` view), so
"a technician cannot open Import" only means something when a real technician
session asks.

Create both in **Supabase -> Authentication -> Users -> Add user**, ticking
*Auto Confirm User*, and set each password there:

| Account | Email | company_role | App sees |
|---|---|---|---|
| Technician | `e2e-tech@onepolerapp.com` | `tech` | `agent` |
| Manager | `e2e-manager@onepolerapp.com` | `dispatcher` | `manager` |

There is no `manager` value in the `company_role` enum -- **dispatcher is the
manager seat**. The `user_roles` view maps owner->admin, dispatcher->manager,
office->office, tech->agent, read_only->reporter.

Then run **`e2e/provision-test-staff.sql`**. It gives both accounts a profile in
the same tenant as the owner, sets the roles above, and splits today's visits
between the owner and the technician -- which also switches on three route
tests that skip below two technicians.

The script refuses to run against a tenant with more than 50 customers, so it
cannot scramble a real crew's schedule.

Until those accounts exist, `roles.spec.ts` skips with instructions rather than
failing.

### 2c. The un-onboarded tenant (`money.spec.ts` depends on this)

The three accounts above differ by role and share one tenant. This fourth one
differs by **tenant**, and it exists to keep one specific assertion alive: that
a pool company with no Stripe Connect account **cannot charge a homeowner's
card**.

That assertion is the most important thing this suite checks, and it went
missing once already. `_shared/stripe-connect.ts` refuses to build a Stripe
client for a tenant with no connected account, so every charge endpoint answers
409. On 2026-08-27 somebody completed Connect onboarding for the shared test
tenant, the gate moved into its third state -- charges enabled, money moves --
and six tests in `money.spec.ts` skipped themselves rather than open real
Checkout sessions against a live account. The run stayed green while nothing
proved the fail-closed path worked. A precondition the suite depends on cannot
be a checkbox in the Stripe dashboard, so it gets its own company.

Create it in **Supabase -> Authentication -> Users -> Add user**, ticking
*Auto Confirm User*:

| Account | Email | Tenant | company_role |
|---|---|---|---|
| Fail-closed owner | `e2e-noconnect@onepolerapp.com` | its own, never onboarded | `owner` |

Signup gives every new account a brand-new company of its own, which is exactly
what is wanted here. Then run **`e2e/provision-test-no-connect.sql`**. It adopts
that company, renames it `E2E No Connect Co` so nobody onboards it by accident
from the companies list, and seeds the one customer and one open invoice the
money tests need something to refuse against.

The script **refuses** to run against a tenant that already has a Connect
account, and never clears `stripe_connect_account_id` on anything -- blanking
that column would orphan a real Stripe account while the tests pretended it did
not exist, which is green for the wrong reason.

Owner, not technician: `connect-onboarding` pins `roles:['owner']`, so a lesser
role would be refused by authorization before it ever reached the Connect gate
these tests are about.

Until this account exists, `money.spec.ts` **fails** one named test --
"the suite still has a tenant that cannot charge a card" -- rather than skipping
quietly. That is deliberate. A skip is how the coverage disappeared the first
time.

### 3. Local credentials

```bash
cp .env.local.example .env.local
```

Fill in all four passwords. `.env.local` is gitignored, no password is ever
logged, and `maskCredential()` scrubs **every** configured password from failure
messages — a failing test's output is the usual way a password reaches a CI log.

```
E2E_EMAIL=e2e@onepolerapp.com                      E2E_PASSWORD=...
E2E_TECH_EMAIL=e2e-tech@onepolerapp.com            E2E_TECH_PASSWORD=...
E2E_MANAGER_EMAIL=e2e-manager@onepolerapp.com      E2E_MANAGER_PASSWORD=...
E2E_NOCONNECT_EMAIL=e2e-noconnect@onepolerapp.com  E2E_NOCONNECT_PASSWORD=...
```

`.env.local.example` is itself gitignored (`.gitignore` matches `.env*`), so it
exists only in the main checkout and not in a `git worktree`. The block above is
the authoritative list.

## Layout

| File | Tests | Covers |
|---|---|---|
| `auth.spec.ts` | 4 | Login, bad password, protected-route redirect, session survives reload |
| `routes.spec.ts` | 4 | The all-technicians view an admin could not reach |
| `smoke.spec.ts` | 14 | Every major page: no console errors, failed requests or schema mismatches |
| `crm.spec.ts` | 10 | Customers, pools, photos, schedule, tasks, expenses, route map |
| `invoices.spec.ts` | 6 | Invoice list/detail, **create**, write-off vs void, Connect gating |
| `workflow.spec.ts` | 6 | work order → quote → job → invoice, and the link each conversion carries |
| `billing.spec.ts` | 7 | Settings → Billing and Settings → Payments, kept distinct |
| `roles.spec.ts` | 13 | What owner / manager / technician can each actually reach |
| `money.spec.ts` | 22 | Who can take a homeowner's card and where it lands: the fail-closed Connect gate, platform billing, webhook signatures, manual refunds |
| `ios-shell.spec.ts` | 8 | The iOS app shell only (`ios` project): login-only entry, no signup or purchase anywhere, the tech tab bar, the paywall's sign-out, no sideways scroll at 375px, offline banner, Stripe links through the in-app browser |
| `email-confirmation.spec.ts` | 10 | The Confirm-your-email link and the staff invite link: verify on press only, legacy links, email-change halves |
| `work-orders.spec.ts` | 30 | Work order list, export, bulk actions, create, edit, status, notes, photos, custom fields, portal requests |
| `quote-builder.spec.ts` | 30 | Quote create and edit: lines, catalog, deposits, schedules, contract, statuses, print, delete |
| `quote-delivery-deposits-portal.spec.ts` | 13 | Sending quotes by email and text, Collect Deposit, and the homeowner's quote portal |
| `jobs-office.spec.ts` | 18 | Job list, create, edit, assignment, statuses, invoicing from a job, time and costs |
| `jobs-field-schedule-photos.spec.ts` | 11 | Schedule Visit, the Schedule calendar, route reorder, job notes and photos, what a technician can do |
| `invoices-office.spec.ts` | 23 | Invoice create and edit, tax and discount, send, void, write-off, delete, Charge Card, refunds |
| `payments-and-invoice-portal.spec.ts` | 26 | Payments list, receipts, Stripe sync, and paying from the homeowner's invoice portal |
| `chain-conversions-money.spec.ts` | 10 | Work order to quote to job to invoice with deposits, tax and optional lines carried through |
| `roles-shell-dashboards-search.spec.ts` | 20 | Office and read-only seats, permission keys, Home and pipeline by role, global search, report exports, iOS print and download |
| `fixtures/auth.ts` | — | `signedIn` / `signedInWithoutConnect` fixtures and credential masking |
| `fixtures/network.ts` | — | Request/response assertions, incl. `schemaFailures()` |
| `fixtures/nav.ts` | — | `openFirstRow()` — opens a list row that has no `<a href>` |
| `fixtures/api.ts` | — | `invokeFunction()` — calls an edge function with the session |
| `provision-test-staff.sql` | — | Profiles + roles + route stops for tech and manager |
| `provision-test-no-connect.sql` | — | The second, never-onboarded tenant the fail-closed money tests run against |

64 tests, run against desktop Chrome and a Pixel 7 profile — 128 total, before the specs added on 2026-09-16.

The nine work order, quote, job and invoice specs added on 2026-09-16 assert what a correct
product does. Where the app is wrong today, the test opens with
`test.fail(<projects>, "Known bug <claim id>: …")`, so a run stays green while the bug is
still recorded. The bugs, with evidence and fix sketches, are in
[`docs/e2e-known-bugs-2026-09-16.md`](../docs/e2e-known-bugs-2026-09-16.md). A test that reports
"expected to fail, but passed" means its bug was fixed: remove the marker.

## When the test tenant's trial runs out

*My Pool Company* is a trialing tenant. When `trial_ends_at` passes, PlanGate
replaces the whole app with the paywall and nearly every spec fails on it. The
real fix is to push the trial out (or comp the tenant) in the Supabase SQL
editor:

```sql
update public.companies set trial_ends_at = now() + interval '10 years'
 where name = 'My Pool Company' and status = 'trialing' and stripe_subscription_id is null;
```

Until that is done, `E2E_EXTEND_EXPIRED_TRIAL=1` runs the suite anyway. It
rewrites the tenant's `companies` row **in the test browser only** (PlanGate is a
client-side gate; no RLS policy reads trial state), so nothing in the database
changes. It is off by default on purpose: a run without it still fails loudly on
the paywall. A spec that opens its own page outside the fixtures opts in with
`extendExpiredTrial(page.context())`, as `lifecycle.spec.ts` does.

## The iOS project

`ios` runs `ios-shell.spec.ts` in WebKit on an iPhone 15 profile, with
`window.CapacitorCustomPlatform = { name: "ios" }` set before the app loads.
Capacitor then reports the iOS platform, so every `isNative()` branch takes its
iOS side while plugins fall back to their web implementations. It proves what the
shell shows and where it routes; it cannot prove a camera, a background upload
or a push token on a device. One-time setup: `npx playwright install webkit`.

## Two things worth knowing about the fixtures

**Lists have no links.** Every list in this app navigates with
`onClick={() => navigate(...)}` on a `<tr>` or a card `<button>`; there is not an
`<a href>` among them. Specs that looked for `a[href^="/customer/"]` matched
nothing and skipped themselves — worse than failing, because the customer
detail, invoice detail and the whole conversion chain reported green while never
running. `openFirstRow()` drives the row the way a person does. Use it rather
than adding another href selector.

**"Not configured" is not a failure.** An endpoint answering 503 with
`configured: false` — Google Maps with no key, say — is a normal state for a
fresh install, so `failures()` and `serverErrors()` exclude it while
`unconfigured()` reports it. The run prints a `note -` line rather than staying
silent, because a never-configured integration and a broken one look identical
from the user's side of the screen.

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

**...except where the missing precondition IS the finding.** `money.spec.ts`
fails, loudly and by name, when no un-onboarded tenant is configured. The rule
above assumes a skip is visible to somebody. It is not: the Connect gate's
fail-closed coverage was skipped for days after the test tenant was onboarded,
and the only thing that reported it was a test written to go red on purpose. If
a skip would mean "the thing this suite exists to prove is no longer being
proved", make it a failure and say so in the message.

**Serial, single worker.** These share one real database. Parallel workers would
have one spec's fixtures collide with another's.

## CI

`playwright.config.ts` already switches reporter, retries and `forbidOnly` on
`process.env.CI`. To run in GitHub Actions, add `E2E_EMAIL` and `E2E_PASSWORD` as
repository secrets and `npx playwright install --with-deps chromium` before the
test step.

Add `E2E_NOCONNECT_EMAIL` / `E2E_NOCONNECT_PASSWORD` too. Without them CI runs
`money.spec.ts` with its fail-closed half skipped, which is the state this
whole arrangement exists to make impossible to miss.
