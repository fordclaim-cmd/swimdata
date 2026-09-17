import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A TRASHED JOB TAKES ITS VISITS OFF THE ROUTE (JB-09).
 *
 * Trashing a job set only jobs.deleted_at, from three writers (the job page,
 * the Jobs list's bulk action, and a plain REST PATCH). Its booked visits
 * stayed scheduled, and My Routes, which reads a technician's visits by agent
 * and date with no look at the job, kept them on the tech's day. Delete
 * Forever removed the job and left its visits pointing at a job id that no
 * longer existed: visits.job_id had no foreign key since baseline_09.
 *
 * The fix is one rule in the database, so every writer gets it: a trigger on
 * jobs cancels the job's still-scheduled visits when it is trashed, tagged so
 * a restore puts back exactly those, and cancels them before a hard delete,
 * whose restored foreign key then unlinks them. The migration is held; this
 * file reads it as SQL text, and its header records the dry run against
 * production. My Routes (and its offline copy) also stop listing cancelled
 * visits as stops, as the office's route screens already do.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const MIGRATIONS_DIR = "supabase/migrations";
const MIGRATION = "20260917094000_a_trashed_job_takes_its_visits_off_the_route.sql";

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

/** `--` comments dropped, lower case, whitespace collapsed. */
const code = (sql: string): string =>
  sql
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join(" ")
    .toLowerCase()
    .replace(/\s+/g, " ");

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

describe("the held migration", () => {
  it("exists and says it is held", () => {
    expect(existsSync(path.join(ROOT, MIGRATIONS_DIR, MIGRATION))).toBe(true);
    const sql = read(`${MIGRATIONS_DIR}/${MIGRATION}`);
    expect(sql).toMatch(/^-- HELD -- NOT YET APPLIED/);
  });

  const sql = existsSync(path.join(ROOT, MIGRATIONS_DIR, MIGRATION)) ? code(read(`${MIGRATIONS_DIR}/${MIGRATION}`)) : "";

  /** The trigger function's body. */
  const fn = (): string => {
    const start = sql.indexOf("create or replace function public.jobs_trash_reaches_visits()");
    expect(start, "the trigger function is not defined").toBeGreaterThanOrEqual(0);
    const bodyStart = sql.indexOf("$$", start);
    const bodyEnd = sql.indexOf("$$", bodyStart + 2);
    expect(bodyStart).toBeGreaterThan(start);
    expect(bodyEnd).toBeGreaterThan(bodyStart);
    return sql.slice(start, bodyEnd + 2);
  };

  it("runs the function as definer, with an empty search path, and only for triggers", () => {
    const f = fn();
    expect(f).toContain("returns trigger");
    expect(f).toContain("security definer");
    expect(f).toContain("set search_path = ''");
    expect(sql).toContain("revoke all on function public.jobs_trash_reaches_visits() from public, anon, authenticated");
  });

  it("fires when deleted_at changes, and before a job is deleted", () => {
    expect(sql).toMatch(
      /create trigger jobs_trash_reaches_visits after update of deleted_at on public\.jobs for each row when \(old\.deleted_at is distinct from new\.deleted_at\) execute function public\.jobs_trash_reaches_visits\(\)/,
    );
    expect(sql).toMatch(
      /create trigger jobs_delete_reaches_visits before delete on public\.jobs for each row execute function public\.jobs_trash_reaches_visits\(\)/,
    );
  });

  it("cancels only the job's scheduled visits, and restores only the ones it tagged", () => {
    const updates = fn().match(/update public\.visits v set [^;]*;/g) ?? [];
    const cancels = updates.filter((u) => /set status = 'cancelled'::public\.visit_status/.test(u));
    const restores = updates.filter((u) => /set status = 'scheduled'::public\.visit_status/.test(u));
    expect(cancels.length, "trash and delete each cancel").toBe(2);
    expect(restores.length, "restore puts visits back once").toBe(1);
    expect(updates.length).toBe(3);

    for (const [u, row] of [
      [cancels[0], "old"],
      [cancels[1], "new"],
    ]) {
      expect(u).toContain(`v.company_id = ${row}.company_id`);
      expect(u).toContain(`v.job_id = ${row}.id`);
      expect(u).toContain("v.status = 'scheduled'::public.visit_status");
      expect(u).toContain("skip_reason = c_tag || coalesce(v.skip_reason, '')");
    }
    const [restore] = restores;
    expect(restore).toContain("v.company_id = new.company_id");
    expect(restore).toContain("v.job_id = new.id");
    expect(restore).toContain("v.status = 'cancelled'::public.visit_status");
    expect(restore).toContain("left(v.skip_reason, length(c_tag)) = c_tag");
    expect(fn()).toContain("c_tag constant text := '[job-trash] '");
  });

  it("takes the visits of jobs already in the trash off the route when applied", () => {
    // The trigger fires only when deleted_at changes, and Schedule Visit links
    // new visits to their job, so a job trashed before this is applied would
    // keep its scheduled visits on the route for good without this backfill.
    const backfill =
      "update public.visits v set status = 'cancelled'::public.visit_status, skip_reason = '[job-trash] ' || coalesce(v.skip_reason, '') from public.jobs j where j.company_id = v.company_id and j.id = v.job_id and j.deleted_at is not null and v.status = 'scheduled'::public.visit_status;";
    const at = sql.indexOf(backfill);
    expect(at, "the trashed-job backfill is missing").toBeGreaterThanOrEqual(0);
    const fk = sql.indexOf("add constraint visits_job_same_tenant");
    expect(fk).toBeGreaterThanOrEqual(0);
    expect(at, "the backfill runs before the foreign key is added").toBeLessThan(fk);
    // Tagged exactly as the trigger tags, so a later Restore puts these back.
    expect(fn()).toContain("c_tag constant text := '[job-trash] '");
  });

  it("restores the foreign key, unlinking a visit when its job is deleted", () => {
    expect(sql).toContain(
      "alter table public.visits add constraint visits_job_same_tenant foreign key (company_id, job_id) references public.jobs(company_id, id) on delete set null (job_id) not valid",
    );
    expect(sql).toContain("alter table public.visits validate constraint visits_job_same_tenant");
  });

  it("is not undone by a later migration", () => {
    const later = readdirSync(path.join(ROOT, MIGRATIONS_DIR))
      .filter((n) => n.endsWith(".sql") && n > MIGRATION)
      .map((n) => [n, code(read(`${MIGRATIONS_DIR}/${n}`))] as const);
    for (const [n, text] of later) {
      expect(text, n).not.toMatch(/drop trigger (if exists )?jobs_(trash|delete)_reaches_visits/);
      expect(text, n).not.toMatch(/drop constraint (if exists )?visits_job_same_tenant/);
      expect(text, n).not.toMatch(/drop function (if exists )?public\.jobs_trash_reaches_visits/);
    }
  });
});

describe("the technician's route does not list cancelled visits", () => {
  it("My Routes reads today's visits without cancelled ones", () => {
    const src = read("src/pages/MyRoutes.tsx");
    const block = slice(src, 'queryKey: ["my-routes-today-visits"', "if ((raced as any).__timeout", "MyRoutes");
    expect(block).toContain('.from("visits")');
    expect(block).toContain('.neq("status", "cancelled")');
  });

  it("the offline copy My Routes reads matches it", () => {
    const src = read("src/lib/week-route-prefetch.ts");
    const block = slice(src, "`my-routes-today-visits-${today}`,", "techId,", "week-route-prefetch");
    expect(block).toContain('v.status !== "cancelled"');
  });

  it("Delete Forever explains the one refusal the foreign key can cause", () => {
    const src = read("src/pages/Jobs.tsx");
    const block = slice(src, "const { data: deletedRows, error } = await supabase", "const deletedIds = new Set(", "Jobs purge");
    expect(block).toContain('"23505"');
    expect(block).toContain("visits_one_live_per_property_date");
  });
});
