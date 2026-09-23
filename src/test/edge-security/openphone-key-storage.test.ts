import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * WHO CAN READ A COMPANY'S OWN OPENPHONE KEY.
 *
 * IP-03 made tenant_integrations.config.api_key the place each company's own
 * OpenPhone key lives. That key opens the whole workspace: every call
 * transcript and text, and sending as the business. The table's only SELECT
 * policy lets any signed-in member of the company read the row through
 * PostgREST, technicians and read-only users included, which gets around the
 * office-and-up gate quo-comms and send-document-sms enforce. The compat view
 * public.integrations reads config the same way.
 *
 * The migration below closes config to everyone but the service role. It is
 * held, so no company's own key may be stored until it is applied, and
 * _shared/openphone.ts says so where the key is read. This file reads SQL
 * text, not a database; the migration's header records the dry run that
 * proved it against production.
 *
 * openphone-credential-wiring.test.ts rule 7 is the other half: every function
 * that reads the key does so with a service-role client, so nothing breaks
 * when the migration lands.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const MIGRATIONS_DIR = "supabase/migrations";
const KEY_FENCE = "20260916210000_openphone_keys_are_readable_only_by_the_service_role.sql";
const SHARED_MODULE = "supabase/functions/_shared/openphone.ts";

// Every column of public.tenant_integrations but config
// (baseline_05_supporting_retry). A new column is closed until it is added here
// and to the grant on purpose.
const OPEN_COLUMNS = ["active", "company_id", "created_at", "external_id", "id", "provider"];

// CRLF normalised: a checkout with core.autocrlf=true ends each line in \r,
// which `--.*$` cannot match past, so the comments stay glued to the statements
// and the migration's revoke and grant are never found.
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

/** Lower case, `--` comments dropped, whitespace collapsed; one string per statement. */
function statements(sql: string): string[] {
  return sql
    // A CRLF checkout leaves \r on every line, and `.` stops short of it, so a
    // comment would survive into the `;` split below.
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ""))
    .join(" ")
    .toLowerCase()
    .split(";")
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const APP_ROLES = /\b(anon|authenticated|public)\b/;

/** Why a statement could make config readable again, or null. */
function reopens(statement: string): string | null {
  const grant = statement.match(/^grant (.+?) on (?:table )?(?:public\.)?(tenant_integrations|integrations) to (.+)$/);
  if (grant && APP_ROLES.test(grant[3])) {
    const [, privileges, relation] = grant;
    const columns = privileges.match(/^select \(([^)]*)\)$/);
    const closed = relation === "tenant_integrations" && columns && !/\bconfig\b/.test(columns[1]);
    return closed ? null : `grants ${privileges} on ${relation} to ${grant[3]}`;
  }
  if (/^grant .+ on all tables in schema public to /.test(statement) && APP_ROLES.test(statement)) {
    return "grants on every table in public";
  }
  if (/^(create|drop) (or replace )?(table|view) (if (not )?exists )?(public\.)?(tenant_integrations|integrations)\b/.test(statement)) {
    return "recreates the relation, which resets or changes its grants";
  }
  return null;
}

describe("a company's own OpenPhone key", () => {
  const migration = statements(read(`${MIGRATIONS_DIR}/${KEY_FENCE}`));

  it("may not be stored until the migration that closes it is applied, and the shared module says so", () => {
    expect(existsSync(path.join(ROOT, MIGRATIONS_DIR, KEY_FENCE))).toBe(true);
    const shared = read(SHARED_MODULE);
    expect(shared).toContain(KEY_FENCE);
    expect(shared).toMatch(/NOT YET APPLIED/);
  });

  it("is readable only by the service role once that migration is applied", () => {
    expect(migration).toContain("revoke select on public.tenant_integrations from anon, authenticated");
    expect(migration).toContain("revoke select (config) on public.tenant_integrations from anon, authenticated");
    const grants = migration
      .map((statement) => statement.match(/^grant select \(([^)]*)\) on public\.tenant_integrations to authenticated$/))
      .filter((match): match is RegExpMatchArray => match !== null);
    expect(grants).toHaveLength(1);
    expect(grants[0][1].split(",").map((column) => column.trim()).sort()).toEqual(OPEN_COLUMNS);
  });

  it("is not readable through the compat view public.integrations either", () => {
    expect(migration).toContain("revoke select on public.integrations from anon, authenticated");
  });

  it("is one active row per company, so the functions' limit(1) never chooses between two keys", () => {
    expect(migration).toContain(
      "create unique index if not exists tenant_integrations_one_active_openphone_key " +
        "on public.tenant_integrations (company_id) where active and provider = 'openphone'",
    );
  });

  it("is not opened again by any later migration", () => {
    const later = readdirSync(path.join(ROOT, MIGRATIONS_DIR))
      .filter((name) => name.endsWith(".sql") && name > KEY_FENCE)
      .sort();
    const found = later.flatMap((name) =>
      statements(read(`${MIGRATIONS_DIR}/${name}`))
        .map((statement) => reopens(statement))
        .filter((why): why is string => why !== null)
        .map((why) => `${name}: ${why}`),
    );
    // A hit here is not necessarily wrong. Check config is still closed to
    // anon and authenticated after it, then teach this test the new statement.
    expect(found).toEqual([]);
  });

  it("the later-migration check notices the ways config comes back", () => {
    expect(reopens("grant select on public.tenant_integrations to authenticated")).not.toBeNull();
    expect(reopens("grant select (id, config) on public.tenant_integrations to authenticated")).not.toBeNull();
    expect(reopens("grant all on table tenant_integrations to anon, authenticated")).not.toBeNull();
    expect(reopens("grant select on public.integrations to authenticated")).not.toBeNull();
    expect(reopens("grant select on all tables in schema public to authenticated")).not.toBeNull();
    expect(reopens("create or replace view public.integrations with (security_invoker = on) as select 1")).not.toBeNull();
    expect(reopens("grant select (id, company_id) on public.tenant_integrations to authenticated")).toBeNull();
    expect(reopens("grant select on public.tenant_integrations to service_role")).toBeNull();
  });
});
