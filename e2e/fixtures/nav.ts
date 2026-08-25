import type { Page } from "@playwright/test";
import { settle } from "./network";

/**
 * Open the first row of a list page and return the id from the resulting URL.
 *
 * Every list in this app navigates with `onClick={() => navigate(...)}` on a
 * `<tr>` or a card div — there is not an `<a href>` among them. Specs that
 * looked for `a[href^="/customer/"]` therefore matched nothing and skipped
 * themselves, which is worse than failing: the conversion chain, the invoice
 * detail and the customer detail tests all reported green while never running.
 *
 * Returns null when the list is genuinely empty, so a caller can still skip for
 * the right reason.
 */
export async function openFirstRow(
  page: Page,
  listPath: string,
  detail: RegExp,
): Promise<string | null> {
  await page.goto(listPath);
  await settle(page);

  // Real links first — if a list is ever converted to anchors, this keeps
  // working and gets the cheaper path.
  const link = page.locator(`a[href]`).filter({ visible: true });
  const linkCount = await link.count();
  for (let i = 0; i < Math.min(linkCount, 20); i++) {
    const href = await link.nth(i).getAttribute("href");
    if (href && detail.test(href)) {
      await link.nth(i).click();
      await settle(page);
      return page.url().match(detail)?.[1] ?? null;
    }
  }

  // Otherwise click a row. Desktop renders a table, mobile renders cards, and
  // both carry the click handler, so try each in turn.
  //
  // Mobile cards are `<button class="w-full text-left …">` — no cursor-pointer,
  // since a real button already has the affordance. That is why the mobile runs
  // of these specs skipped while the desktop ones passed.
  //
  // Clicking a wrong candidate is harmless: the URL is checked against `detail`
  // and anything else is undone by returning to the list.
  const candidates = [
    page.locator("tbody tr"),
    page.locator('[class*="cursor-pointer"]'),
    page.locator('main button[class*="text-left"]'),
  ];

  for (const candidate of candidates) {
    const rows = candidate.filter({ visible: true });
    const n = await rows.count();
    for (let i = 0; i < Math.min(n, 5); i++) {
      const before = page.url();
      await rows.nth(i).click({ trial: false }).catch(() => {});
      await page.waitForURL(detail, { timeout: 4_000 }).catch(() => {});
      if (page.url() !== before) {
        const id = page.url().match(detail)?.[1] ?? null;
        if (id) {
          await settle(page);
          return id;
        }
        // Landed somewhere else (a nested control swallowed the click) — go
        // back and try the next row rather than reporting an empty list.
        await page.goto(listPath);
        await settle(page);
      }
    }
  }

  return null;
}

/** UUID capture for the usual `/thing/:id` detail route. */
export const detailUrl = (segment: string) =>
  new RegExp(`/${segment}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`, "i");
