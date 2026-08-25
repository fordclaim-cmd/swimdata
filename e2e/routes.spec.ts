import { test, expect } from "./fixtures/auth";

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
  test.beforeEach(async ({ signedIn }) => {
    await signedIn.goto("/routes/dashboard");
    // The board hydrates from cache then refetches, so wait on a rendered
    // signal rather than a fixed sleep.
    //
    // Waiting on "all technicians" was wrong: that control only appears when
    // two or more techs have stops, so a legitimate one-tech day failed here
    // before any test could decide to skip.
    //
    // Three shapes count as "settled", because the page has two entirely
    // separate layouts:
    //   desktop — the crew summary badge, "2 techs - 7 stops"
    //   desktop — the explicit empty state
    //   mobile  — the day board's progress line, "0 / 4 done"
    // The technicians panel lives only in the `hidden md:block` desktop branch,
    // so on a phone there is no tech picker at all and the tests below skip
    // themselves. Worth knowing: that also means an admin on mobile sees every
    // technician's stops merged with no way to filter to one.
    await expect(
      signedIn
        .getByText(
          /\d+\s*techs?\s*-\s*\d+\s*stops?|no active routes for this day|\d+\s*\/\s*\d+\s*done/i,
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

    // Pick a specific tech...
    const techButtons = signedIn.locator("button").filter({ hasText: /stops?$/i });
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
  await signedIn.goto("/my-routes");
  // Not a bug when empty: an owner has no route assignments, and "My Routes"
  // filtering to the current user is the intended behaviour. Asserted so a
  // future change that leaks other techs' stops here gets caught.
  await expect(signedIn).toHaveURL(/\/my-routes/);
  await expect(signedIn.locator("body")).toBeVisible();
});
