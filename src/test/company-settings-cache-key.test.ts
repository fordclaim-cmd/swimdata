/**
 * React Query keeps ONE cache entry per key and does not refetch it while it
 * is fresh. The pages that take money (Collect Deposit, Collect Payment) and
 * the invoice pages read the whole company_settings row under the exact key
 * ["company-settings"]; if any other component stores a narrower select under
 * that same key, those pages are handed the narrow row and lose
 * cc_surcharge_pct (the card fee) or the invoice email template (QT-21).
 *
 * So every query on exactly ["company-settings"] must select "*". A narrow
 * reader takes a longer key under the same prefix, which the Settings tabs'
 * prefix invalidations still refresh.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "test") continue;
      out.push(...sourceFiles(full));
    } else if (/\.(tsx?|jsx?)$/.test(name) && !/\.test\./.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("the shared company-settings cache key", () => {
  it('is only ever filled with the whole row (select("*"))', () => {
    const offenders: string[] = [];
    let readers = 0;
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      const re = /queryKey:\s*\[\s*"company-settings"\s*\]/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        // The queryFn follows the key; its first select is the one that fills
        // the cache entry. A key with no queryFn after it is an invalidation,
        // which reads nothing.
        const after = text.slice(m.index, m.index + 600);
        if (!/^queryKey:[^\n]*\n\s*queryFn/.test(after)) continue;
        readers++;
        const select = /\.select\(\s*"([^"]*)"/.exec(after);
        if (!select || select[1].trim() !== "*") {
          const line = text.slice(0, m.index).split("\n").length;
          offenders.push(`${path.relative(SRC, file).replace(/\\/g, "/")}:${line} selects ${select ? `"${select[1]}"` : "nothing"}`);
        }
      }
    }
    expect(readers).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
