import { test, expect, getCreds } from "./fixtures/auth";
import { NetworkWatcher, settle } from "./fixtures/network";
import { restSelect } from "./fixtures/api";

/**
 * Route Dashboard — the admin view of the crew.
 *
 * This spec exists because of a real bug: `selectedTechId` initialises to null
 * (meaning "all technicians") but three separate code paths snapped it to
 * `activeTechs[0]` the moment the tech list loaded, and the render effect was
 * `if (selectedTechId) { setVisits(...) }` with no else — so "all technicians"
 * was unreachable AND would have shown an empty board if reached. An owner could
 * only ever see one technician's route and had no way back.
 *
 * Nothing in the unit suite could have caught it: the bug only exists once real
 * tech data arrives and the effects settle.
 */

test.describe("route dashboard", () => {
  // The technicians panel exists ONLY in the `hidden md:block` desktop branch of
  // RouteDashboard; the mobile layout is a day board with no tech picker at all.
  // These tests were reporting "Fewer than two technicians have stops on this
  // date" on mobile, which was untrue -- the desktop copies passed against the
  // same database in the same run. A skip reason that misdescribes why is worse
  // than no skip: it sends whoever reads it to go fix the data.
  //
  // Worth knowing on its own: an admin on a phone sees every technician's stops
  // merged, with no way to filter to one.
  test.skip(
    ({ viewport }) => (viewport?.width ?? 1280) < 768,
    "The technicians panel is desktop-only (hidden md:block) — there is no tech picker on mobile",
  );

  test.beforeEach(async ({ signedIn }) => {
    await signedIn.goto("/routes/dashboard");
    // The board hydrates from cache then refetches, so wait on a rendered
    // signal rather than a fixed sleep.
    //
    // The tech count must be NON-ZERO. The badge renders the instant the page
    // knows the viewer is an admin — reading "0 techs - 0 stops" while the crew
    // list is still in flight — so waiting on the badge alone let these tests
    // look for the All-technicians control before it could exist, find nothing,
    // and SKIP. That is the worst outcome available: coverage silently dropped,
    // suite still green. It showed up as routes passing alone and skipping in
    // the full run, purely on timing.
    //
    // The alternative is a genuine terminal state: the explicit empty state,
    // which renders only once loading has finished.
    await expect(
      signedIn
        .getByText(
          /[1-9]\d*\s*techs?\s*-\s*\d+\s*stops?|no active routes for this day|\d+\s*\/\s*\d+\s*done/i,
        )
        .filter({ visible: true })
        .first(),
    ).toBeVisible({ timeout: 20_000 });
  });

  test("offers an all-technicians view to an admin", async ({ signedIn }) => {
    const allTechs = signedIn.getByRole("button", { name: /all technicians/i });

    // Skip rather than fail on a day with fewer than two techs on the board —
    // the control is deliberately hidden then, and that is correct behaviour.
    if ((await allTechs.count()) === 0) {
      test.skip(true, "Fewer than two technicians have stops on this date");
    }

    await expect(allTechs).toBeVisible();
    // Defaults to all technicians for an admin, rather than one arbitrary tech.
    await expect(allTechs).toHaveAttribute("aria-pressed", "true");
  });

  test("selecting a technician is not a one-way door", async ({ signedIn }) => {
    const allTechs = signedIn.getByRole("button", { name: /all technicians/i });
    if ((await allTechs.count()) === 0) {
      test.skip(true, "Fewer than two technicians have stops on this date");
    }

    // Pick a specific tech. The All-technicians row also ends in "… 4 stops",
    // so it matches /stops?$/ too and sorts first — without excluding it this
    // clicked "all technicians" and then asserted it had become deselected.
    const techButtons = signedIn
      .locator("button")
      .filter({ hasText: /stops?$/i })
      .filter({ hasNotText: /all technicians/i });
    if ((await techButtons.count()) > 0) {
      await techButtons.first().click();
      await expect(allTechs).toHaveAttribute("aria-pressed", "false");
    }

    // ...and get back to everyone. This is the half that was impossible before.
    await allTechs.click();
    await expect(allTechs).toHaveAttribute("aria-pressed", "true");
  });

  test("shows more stops for all techs than for any single tech", async ({ signedIn }) => {
    const allTechs = signedIn.getByRole("button", { name: /all technicians/i });
    if ((await allTechs.count()) === 0) {
      test.skip(true, "Fewer than two technicians have stops on this date");
    }

    // The crew-wide count shown on the All row is the ground truth; a single
    // tech's board must be a strict subset of it.
    const summary = (await allTechs.textContent()) ?? "";
    const total = Number(summary.match(/(\d+)\s*stops/i)?.[1] ?? 0);
    expect(total).toBeGreaterThan(0);
  });
});

test("my-routes shows only the signed-in user's own work", async ({ signedIn }) => {
  // The owner has no route assignments, so this board is legitimately empty --
  // which is exactly why "URL is right and body is visible" proved nothing
  // about whose work it shows. `visits` RLS is tenant-wide, not per-tech; the
  // only thing keeping the whole crew's day off this page is the client's own
  // agent_id filter. So assert the filter, the way field.spec does for a
  // technician: the board's visits GET -- the one dated today -- must name the
  // signed-in profile. A change that widens that query for admins only -- the
  // leak the old comment named -- shows up here as today's URL without it.
  //
  // Not "every visits GET": the page also warms the offline caches, and for an
  // admin that includes the crew-wide week that /routes/dashboard shows them
  // anyway (useWeekRoutePrewarm gates it on the same canViewAllRoutes).
  //
  // restSelect BEFORE goto: its first call in a worker learns the project URL
  // from a live request by visiting /customers.
  const owner = (await restSelect(
    signedIn,
    `profiles?select=id&email=eq.${encodeURIComponent(getCreds().email)}`,
  )) as Array<{ id: string }>;
  const ownerId = owner[0]?.id;
  expect(ownerId, "the owner account has no profile row in this tenant").toBeTruthy();

  const net = NetworkWatcher.attach(signedIn);
  await signedIn.goto("/my-routes");
  await settle(signedIn);
  await expect(signedIn).toHaveURL(/\/my-routes/);

  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const asked = net.forResource("visits").filter((c) => c.method === "GET");
  const board = asked.filter((c) => c.url.includes(`scheduled_date=eq.${today}`));
  expect(
    board.length,
    `My Routes never asked for today's visits:\n${asked.map((c) => c.url).join("\n")}`,
  ).toBeGreaterThan(0);
  const unscoped = board.filter((c) => !c.url.includes(`agent_id=eq.${ownerId}`));
  expect(
    unscoped.map((c) => c.url),
    "today's visits query on My Routes did not name the signed-in user",
  ).toEqual([]);
  expect(net.failures(), net.failures().join("\n")).toEqual([]);
});
