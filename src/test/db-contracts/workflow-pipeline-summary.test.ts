import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * WHAT THE HOME PIPELINE COUNTS (XC-18, XC-19).
 *
 * public.workflow_pipeline_summary() feeds the pipeline header on Home. Two of
 * its numbers disagreed with every other screen:
 *
 *   - XC-18: a job's money was only its linked quote's amount_total, under a
 *     comment claiming a job carries no price of its own. It does:
 *     jobs.estimated_cost_cents, which jobs_reconcile_money keeps and every
 *     conversion copies the quote total into. Most jobs have no quote, so
 *     the pipeline read $0 for them.
 *   - XC-19: Overdue work orders were counted by due_date, which nothing in
 *     the app writes, against UTC's date. Home's Open items and the Work
 *     Orders page's Overdue tab count status 'new' past scheduled_date.
 *
 * The function is create-or-replace, so the definition that counts is the one
 * in the LAST migration that defines it. This file reads that migration as
 * SQL text; its header records the dry run against production. Another change
 * to the function (XC-17 will make one) must start from this body, and these
 * assertions are what it has to keep.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");

const readMigration = (name: string): string =>
  readFileSync(path.join(MIGRATIONS_DIR, name), "utf8").replace(/\r\n/g, "\n");

/** The last migration, by filename order, that defines the function. */
function lastDefinition(): { name: string; sql: string } {
  const names = readdirSync(MIGRATIONS_DIR)
    .filter((n) => n.endsWith(".sql"))
    .sort();
  const defining = names.filter((n) =>
    /create\s+or\s+replace\s+function\s+public\.workflow_pipeline_summary\s*\(/i.test(readMigration(n)),
  );
  expect(defining.length, "no migration defines workflow_pipeline_summary").toBeGreaterThan(0);
  const name = defining[defining.length - 1];
  return { name, sql: readMigration(name) };
}

/** `--` comments dropped, lower case, whitespace collapsed. */
const code = (sql: string): string =>
  sql
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join(" ")
    .toLowerCase()
    .replace(/\s+/g, " ");

/** The body of one CTE: from `name as (` to the next top-level CTE or the final select. */
function cte(body: string, name: string): string {
  const start = body.search(new RegExp(`\\b${name} as \\(`));
  expect(start, `CTE ${name} not found`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = body.indexOf("(", start); i < body.length; i++) {
    if (body[i] === "(") depth++;
    if (body[i] === ")") depth--;
    if (depth === 0) return body.slice(start, i + 1);
  }
  throw new Error(`CTE ${name} is not closed`);
}

describe("workflow_pipeline_summary", () => {
  const { name, sql } = lastDefinition();
  const body = code(sql);

  it("is held until applied, and says so", () => {
    expect(name > "20260828010258", "the pipeline is still the original definition").toBe(true);
    expect(sql).toMatch(/NOT YET APPLIED/);
  });

  it("counts a job's own price, and the quote's only when the job has none (XC-18)", () => {
    const j = cte(body, "j");
    const value = "coalesce(nullif(jb.estimated_cost_cents, 0), qt.amount_total, 0)";
    for (const [bucket, filter] of [
      ["requires_invoicing_cents", "where jb.status = 'complete'"],
      ["active_cents", "where jb.status in ('scheduled', 'in_progress')"],
      ["unscheduled_cents", "where jb.status = 'unscheduled'"],
    ]) {
      expect(j, bucket).toContain(`coalesce(sum(${value}) filter (${filter}), 0)::bigint as ${bucket}`);
    }
    expect(j).not.toMatch(/sum\(qt\.amount_total\)/);
    expect(j).toContain("left join public.quotes qt on qt.id = jb.quote_id and qt.company_id = jb.company_id");
    expect(j).toContain("where jb.deleted_at is null");
    expect(sql).not.toMatch(/carries no price of its own/);
  });

  it("counts Overdue the way Home and the Work Orders page do (XC-19)", () => {
    const wo = cte(body, "wo");
    expect(wo).not.toContain("due_date");
    expect(wo).toContain("count(*) filter (where w.status = 'new' and w.scheduled_date < t.today)::int as overdue");
  });

  it("takes today from the company's own time zone, directly (XC-19)", () => {
    const tenant = cte(body, "tenant");
    expect(tenant).toContain("(now() at time zone c.timezone)::date as today");
    expect(tenant).toContain("from public.companies c");
    expect(tenant).toContain("where c.id = auth_company_id()");
    // A lookup there scans every zone on every call: about 76ms on production,
    // six times the whole function. The comments may name it to say why not;
    // the code may not use it.
    expect(body).not.toMatch(/pg_timezone_names|pg_timezone_abbrevs/);
  });

  it("keeps the shape, the definer settings and the grants", () => {
    expect(body).toMatch(
      /create or replace function public\.workflow_pipeline_summary\(\) returns jsonb language sql stable security definer set search_path = public as \$\$/,
    );
    for (const key of ["'work_orders'", "'quotes'", "'jobs'", "'invoices'", "'overdue'", "'past_due_cents'"]) {
      expect(body).toContain(key);
    }
    expect(body).toContain("from wo, q, j, inv");
    expect(body).toContain("revoke all on function public.workflow_pipeline_summary() from public");
    expect(body).toContain("revoke execute on function public.workflow_pipeline_summary() from anon, authenticated");
    expect(body).toContain("grant execute on function public.workflow_pipeline_summary() to authenticated, service_role");
  });
});
