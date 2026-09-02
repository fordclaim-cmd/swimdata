// The three database-side gates, run by one command instead of by memory.
//
// `npm run verify` never opens a database connection: every check in it reads
// the tree. But the role fence, the tenant fence and the SECURITY DEFINER
// surface are facts that exist only in Postgres, and until this script the
// files that assert them (supabase/tests/*.sql) were run by hand -- which is to
// say, enforced by whoever remembered. A migration that added a permissive
// policy on invoices for the tech role would have shipped through a green CI.
//
// Needs DATABASE_URL, a Postgres connection string, and psql on PATH. Each file
// opens a transaction and rolls back, but role_fence and tenant_isolation
// CREATE companies and act as tenants while they run: point this at a branch
// or staging database, not at production out of habit.
//
// Exit codes: 0 all gates passed; 1 a gate failed; 2 DATABASE_URL unset (a
// skip, reported loudly so it is never mistaken for a pass); 3 psql not found.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Order matters only for readability of the output. role_fence.sql ends with
// `\i supabase/tests/definer_surface.sql`, which resolves against the working
// directory -- hence cwd: ROOT below -- so definer_surface runs twice. That is
// cheap, and listing it keeps this file honest about what the gates are.
const GATES = [
  "supabase/tests/role_fence.sql",
  "supabase/tests/tenant_isolation.sql",
  "supabase/tests/definer_surface.sql",
];

const url = process.env.DATABASE_URL;
if (!url) {
  console.error(
    "db:gates: DATABASE_URL is not set -- the database gates did NOT run.\n" +
      "          This is a skip, not a pass. Set DATABASE_URL to a branch or staging database and re-run.",
  );
  process.exit(2);
}

for (const file of GATES) {
  console.log(`\ndb:gates: ${file}`);
  const r = spawnSync("psql", [url, "-v", "ON_ERROR_STOP=1", "-f", file], {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (r.error) {
    console.error(`db:gates: could not start psql (${r.error.message}). Install postgresql-client.`);
    process.exit(3);
  }
  if (r.status !== 0) {
    console.error(`db:gates: ${file} FAILED (psql exit ${r.status}). Read the FAIL rows above.`);
    process.exit(1);
  }
  console.log(`db:gates: ${file} passed`);
}

console.log("\ndb:gates: all database gates passed.");
