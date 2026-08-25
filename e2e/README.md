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

### 3. Local credentials

```bash
cp .env.local.example .env.local
```

Fill in all three passwords. `.env.local` is gitignored, no password is ever
logged, and `maskCredential()` scrubs **every** configured password from failure
messages — a failing test's output is the usual way a password reaches a CI log.

```
E2E_EMAIL=e2e@onepolerapp.com                  E2E_PASSWORD=...
E2E_TECH_EMAIL=e2e-tech@onepolerapp.com        E2E_TECH_PASSWORD=...
E2E_MANAGER_EMAIL=e2e-manager@onepolerapp.com  E2E_MANAGER_PASSWORD=...
```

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
| `fixtures/auth.ts` | — | `signedIn` fixture and credential masking |
| `fixtures/network.ts` | — | Request/response assertions, incl. `schemaFailures()` |
| `fixtures/nav.ts` | — | `openFirstRow()` — opens a list row that has no `<a href>` |
| `fixtures/api.ts` | — | `invokeFunction()` — calls an edge function with the session |
| `provision-test-staff.sql` | — | Profiles + roles + route stops for tech and manager |

64 tests, run against desktop Chrome and a Pixel 7 profile — 128 total.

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

**Serial, single worker.** These share one real database. Parallel workers would
have one spec's fixtures collide with another's.

## CI

`playwright.config.ts` already switches reporter, retries and `forbidOnly` on
`process.env.CI`. To run in GitHub Actions, add `E2E_EMAIL` and `E2E_PASSWORD` as
repository secrets and `npx playwright install --with-deps chromium` before the
test step.
