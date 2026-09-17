import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * NO TWO MIGRATIONS SHARE A VERSION.
 *
 * The Supabase CLI records a migration in supabase_migrations.schema_migrations
 * by the digits before the first underscore of its file name, not by the whole
 * name. Two files on one version therefore cannot both be applied: `supabase db
 * push` either fails on the duplicate key or treats the second file as already
 * applied and skips it, and the owner is told nothing.
 *
 * Lanes write held migrations in parallel and each picks its own number, so a
 * collision cannot be seen inside one worktree. It appears only once two lanes
 * are merged, which is when this suite must turn red. That happened once:
 * fix/invoices-ui and fix/roles-db both committed 20260917090000, and review
 * caught it before either was merged.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");

/** The versions that more than one `.sql` name carries, in sorted order. */
function duplicateVersions(names: string[]): string[] {
  const seen = new Map<string, number>();
  for (const name of names) {
    if (!name.endsWith(".sql")) continue;
    const version = name.split("_")[0];
    seen.set(version, (seen.get(version) ?? 0) + 1);
  }
  return [...seen.entries()]
    .filter(([, count]) => count > 1)
    .map(([version]) => version)
    .sort();
}

describe("migration versions", () => {
  it("reports a version two files share", () => {
    expect(
      duplicateVersions([
        "20260916210000_openphone_keys_are_readable_only_by_the_service_role.sql",
        "20260917090000_home_pipeline_counts_a_jobs_own_price_and_scheduled_overdue.sql",
        "20260917090000_invoices_internal_notes_and_contract_text.sql",
        "README.md",
      ]),
    ).toEqual(["20260917090000"]);
    expect(duplicateVersions(["20260917093000_a.sql", "20260917094000_b.sql"])).toEqual([]);
  });

  it("are unique in this tree", () => {
    const names = readdirSync(MIGRATIONS_DIR);
    const dupes = duplicateVersions(names);
    const clashing = names.filter((n) => dupes.includes(n.split("_")[0]));
    expect(dupes, `migrations sharing a version (rename one): ${clashing.join(", ")}`).toEqual([]);
  });
});
