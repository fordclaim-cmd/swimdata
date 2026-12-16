#!/usr/bin/env node
// Edge-function auth guard for OnePolerApp.
//
// Every directory in supabase/functions (except _shared and other "_" folders)
// must either call a known authorization guard or be listed in ALLOWLIST below
// with a one-line reason. Leftover debug/QA functions (tmp-*, *introspect*, qa-*)
// always fail.
//
// The check is static and heuristic: it reads index.ts plus local files imported
// from inside its own function directory (not _shared), with comments stripped,
// and looks for guard calls. Plain Node, no dependencies.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FUNCTIONS_DIR = join(ROOT, "supabase", "functions");

// Names that must never be deployed: leftover debug/introspection/QA helpers.
const FORBIDDEN_NAME = /^tmp-|introspect|qa-/i;

// Known guards. Each test runs on comment-stripped source of the function's own files.
const GUARDS = [
  { name: "requireTenant", test: (s) => /\brequireTenant\s*\(/.test(s) },
  { name: "isServiceRoleCaller", test: (s) => /\bisServiceRoleCaller\s*\(/.test(s) },
  { name: "stripe-signature", test: (s) => /\.constructEvent(Async)?\s*\(/.test(s) },
  { name: "standard-webhooks", test: (s) => /\bverifyStandardWebhook\s*\(/.test(s) },
  {
    name: "openphone-signature",
    test: (s) => /headers\.get\(\s*["'`]openphone-signature["'`]\s*\)/i.test(s) && /\bverifySignature\s*\(/.test(s),
  },
  {
    name: "shared-secret-header",
    test: (s) =>
      /headers\.get\(\s*["'`](x-webhook-secret|x-cron-secret|x-intake-secret|x-signature|x-trigger-secret|x-email-secret)["'`]\s*\)/i.test(s),
  },
  {
    name: "preview-secret",
    test: (s) => /\bEMAIL_PREVIEW_SECRET\b/.test(s) && /\bconstantTimeEqual\s*\(/.test(s),
  },
  {
    // Public token endpoint: reads a high-entropy token and looks it up in a token table.
    name: "token-endpoint",
    test: (s) =>
      (/\.from\(\s*["'`](client_portal_tokens|visit_report_tokens|email_unsubscribe_tokens)["'`]\s*\)/.test(s)) &&
      (/\.eq\(\s*["'`]token["'`]\s*,/.test(s)),
  },
];

// Explicit allowlist for functions whose authorization mechanism is bespoke or
// public by design. Keep this list minimal and audit every entry.
const ALLOWLIST = {
  "maps-api": "JWT getClaims() verification + DB-backed enforceRateLimits per user",
  "platform-console": "verify_jwt=true + GoTrue verification + public.platform_admins allowlist RPC",
  "process-email-queue": "verify_jwt=true + explicit service_role JWT claim check",
  "resolve-username": "public password-reset helper: DB-backed enforceRateLimits + uniform 200 anti-enumeration",
};

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

// index.ts plus every file it (transitively) imports from inside its own directory.
function collectSources(fnDir) {
  const seen = new Set();
  const queue = [join(fnDir, "index.ts")];
  const sources = [];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file) || !existsSync(file) || !statSync(file).isFile()) continue;
    seen.add(file);
    const raw = readFileSync(file, "utf8");
    sources.push(stripComments(raw));
    const specs = raw.matchAll(/(?:import|export)\s[^;]*?from\s*["'`]([^"'`]+)["'`]|import\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g);
    for (const m of specs) {
      const spec = m[1] ?? m[2];
      if (!spec || !spec.startsWith(".")) continue;
      const target = resolve(dirname(file), spec);
      if (!(target + sep).startsWith(fnDir + sep) && target !== fnDir) continue;
      if (/[._]test\.ts$/.test(target)) continue;
      queue.push(target);
    }
  }
  return sources.join("\n");
}

function main() {
  if (!existsSync(FUNCTIONS_DIR)) {
    console.error(`check-edge-auth: ${relative(ROOT, FUNCTIONS_DIR)} not found`);
    process.exit(1);
  }
  const dirs = readdirSync(FUNCTIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
    .map((d) => d.name)
    .sort();

  const rows = [];
  const failures = [];
  const warnings = [];

  for (const name of dirs) {
    const fnDir = join(FUNCTIONS_DIR, name);
    if (FORBIDDEN_NAME.test(name)) {
      failures.push(`${name}: forbidden function name (tmp-*, *introspect*, qa-*): delete it and undeploy it`);
      rows.push([name, "FORBIDDEN", ""]);
      continue;
    }
    if (!existsSync(join(fnDir, "index.ts"))) {
      failures.push(`${name}: no index.ts, so its auth cannot be checked`);
      rows.push([name, "FAIL", "missing index.ts"]);
      continue;
    }
    const src = collectSources(fnDir);
    const guards = GUARDS.filter((g) => g.test(src)).map((g) => g.name);
    const allow = ALLOWLIST[name];
    if (guards.length) {
      rows.push([name, "guard", guards.join(", ")]);
      if (allow) warnings.push(`${name}: allow-listed but now calls ${guards.join(", ")}; remove its ALLOWLIST entry`);
    } else if (allow) {
      rows.push([name, "allowlist", allow]);
    } else {
      rows.push([name, "FAIL", "no known guard"]);
      failures.push(
        `${name}: calls no known guard (requireTenant, isServiceRoleCaller, Stripe/Svix/OpenPhone signature, ` +
          `shared-secret header, preview-secret, or token-endpoint) and is not in ALLOWLIST`,
      );
    }
  }

  for (const name of Object.keys(ALLOWLIST)) {
    if (!dirs.includes(name)) {
      failures.push(`${name}: ALLOWLIST entry has no function directory; remove the entry`);
    }
  }

  const w = Math.max(...rows.map((r) => r[0].length), 8);
  console.log(`Edge function auth check: ${dirs.length} functions in ${relative(ROOT, FUNCTIONS_DIR)}`);
  console.log("");
  for (const [name, status, detail] of rows) {
    console.log(`  ${name.padEnd(w)}  ${status.padEnd(9)}  ${detail}`);
  }
  const count = (s) => rows.filter((r) => r[1] === s).length;
  console.log("");
  console.log(`  guarded: ${count("guard")}  allow-listed: ${count("allowlist")}  failing: ${failures.length}`);

  if (warnings.length) {
    console.log("\nWarnings:");
    for (const m of warnings) console.log(`  - ${m}`);
  }
  if (failures.length) {
    console.error("\nFailures:");
    for (const m of failures) console.error(`  - ${m}`);
    console.error("\nAdd a guard (prefer requireTenant / isServiceRoleCaller from _shared) or, if the function");
    console.error("is protected another way, add it to ALLOWLIST in scripts/check-edge-auth.mjs with a reason.");
    process.exit(1);
  }
  console.log("\nOK: every edge function has a known guard or an allow-list reason.");
}

main();
