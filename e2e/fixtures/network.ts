import type { Page, Response } from "@playwright/test";

/**
 * Assert on the requests a page makes, not on its markup.
 *
 * This app has exactly one data-testid, so selector-based tests would break on
 * every restyle and get switched off. The network layer is the stable contract:
 * what a screen asks the database for, and what comes back. It is also where
 * this project's real bugs have lived — a renamed column, a view that was never
 * created, a bucket that does not exist. All of those are invisible in the DOM
 * (the page just renders empty) and obvious in the response.
 */

export interface CapturedCall {
  method: string;
  /** Table, view, RPC or function name, e.g. "invoices" or "rpc/enqueue_email". */
  resource: string;
  status: number;
  url: string;
  body?: string;
}

export class NetworkWatcher {
  readonly calls: CapturedCall[] = [];

  private constructor(private page: Page) {}

  static attach(page: Page): NetworkWatcher {
    const w = new NetworkWatcher(page);
    page.on("response", async (res: Response) => {
      const url = res.url();
      const m = url.match(/\/(?:rest|storage|functions)\/v1\/([^?/]+(?:\/[^?/]+)?)/);
      if (!m) return;
      const call: CapturedCall = {
        method: res.request().method(),
        resource: m[1],
        status: res.status(),
        url,
      };
      // Only read bodies for failures. Draining every response body slows the
      // run noticeably and we never assert on the happy-path payload here.
      if (res.status() >= 400) {
        call.body = await res.text().catch(() => "");
      }
      w.calls.push(call);
    });
    return w;
  }

  /** Every call the page made to a given table/view/function. */
  forResource(name: string): CapturedCall[] {
    return this.calls.filter((c) => c.resource === name);
  }

  /**
   * A deliberate "this integration is not set up" answer: 503 with
   * `configured: false`. Distinct from a fault. An install with no Google Maps
   * key is a normal, shippable state, so this must not fail the suite — but it
   * is surfaced by `unconfigured()` rather than swallowed, because "nobody ever
   * pasted the key" and "the page is broken" look identical to a user.
   */
  private static isUnconfigured(c: CapturedCall): boolean {
    return c.status === 503 && /"configured"\s*:\s*false/.test(c.body ?? "");
  }

  /** Integrations that answered "not configured yet". Reported, not failed. */
  unconfigured(): string[] {
    return this.calls
      .filter(NetworkWatcher.isUnconfigured)
      .map((c) => `${c.resource}: ${(c.body ?? "").slice(0, 120)}`);
  }

  /** Anything that came back 4xx/5xx, formatted for an assertion message. */
  failures(): string[] {
    return this.calls
      .filter((c) => c.status >= 400)
      .filter((c) => !NetworkWatcher.isUnconfigured(c))
      .map((c) => `${c.status} ${c.method} ${c.resource} — ${(c.body ?? "").slice(0, 200)}`);
  }

  /** 5xx responses, excluding the deliberate not-configured signal. */
  serverErrors(): CapturedCall[] {
    return this.calls.filter((c) => c.status >= 500 && !NetworkWatcher.isUnconfigured(c));
  }

  /**
   * Failures that indicate the client and the database disagree about the
   * schema: a renamed column, a dropped table, a view or bucket that is not
   * there. Called out separately because they are silent in the UI.
   */
  schemaFailures(): string[] {
    return this.calls
      .filter((c) => c.status >= 400)
      .filter((c) =>
        /does not exist|could not find|column .* of relation|Bucket not found|schema cache|relation .* does not exist/i.test(
          c.body ?? "",
        ),
      )
      .map((c) => `${c.resource}: ${(c.body ?? "").slice(0, 200)}`);
  }

  reset(): void {
    this.calls.length = 0;
  }
}

/** Waits for the page's queries to settle without failing if some keep polling. */
export async function settle(page: Page, ms = 15_000): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: ms }).catch(() => {});
}
