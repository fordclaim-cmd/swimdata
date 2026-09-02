// GUARD 4 -- lint as a RATCHET rather than an all-or-nothing gate.
//
// `npm run lint` reports 146 errors and 1447 warnings on this branch. Making
// that blocking would leave CI permanently red, and a permanently red job is one
// nobody reads -- the same failure that let 21 typecheck errors pile up behind a
// `tsc` invocation that compiled zero files. Making it non-blocking is the other
// half of that failure: nothing stops the count going up.
//
// ── WHY THIS FILE WAS REWRITTEN ON 2026-08-26 ────────────────────────────────
//
// The previous version pinned TWO BARE TOTALS in scripts/lint-baseline.json and
// failed only when a total grew. An adversarial check proved it could not see
// the one thing it exists to see. All three of these were MEASURED:
//
//   * 16 `swimdata/no-unchecked-supabase-error` violations stood in the tree --
//     PhotoLightbox, useNewLeadToast, useUnreadLeads, pool-data, CustomerReports,
//     Index, RouteDashboard, Schedule -- and `npm run verify` said OK.
//   * The count was FUNGIBLE ACROSS RULES. Of the 146 errors, 110 were
//     `no-explicit-any`. Adding a new unchecked Supabase result and deleting one
//     unrelated `any` left the total at 146: gate green, money bug live.
//   * It also failed when the count SHRANK, forcing frequent baseline rewrites.
//     Each rewrite re-pinned whatever mix existed at that instant, so a rewrite
//     done on a branch that had just introduced a violation absorbed it forever.
//
// The fix is in scripts/ratchet.mjs, and the header there explains the shape.
// In one line: counts are kept PER FILE PER RULE, growth of any single key
// fails, shrinking never fails, `--update` is shrink-only unless you say
// otherwise out loud, and the money rule has a hard floor of zero rather than a
// baseline entry.
//
//   node scripts/lint-ratchet.mjs                     check against the baseline
//   node scripts/lint-ratchet.mjs --update            rewrite it (SHRINK ONLY)
//   node scripts/lint-ratchet.mjs --update --allow-growth
//                                                     pin new violations, loudly
//
// WHAT THIS STILL CANNOT SEE: eslint rules are syntactic. It has no idea whether
// a query names a real column (that is `npm run schema:audit`) and no idea
// whether a type is honest (that is `npm run typecheck`). Its one load-bearing
// rule here is the local ban on destructuring a Supabase result without binding
// `error`, which is the shape behind nearly every silent failure in this
// codebase -- and which is why that rule is FLOORED, not baselined.

import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import { spawnSync } from "node:child_process";
import { compare, relKey, renderRegressions, sortCounts, tally, updateIsSafe } from "./ratchet.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const BASELINE = path.join(ROOT, "scripts", "lint-baseline.json");

// ── the floor ────────────────────────────────────────────────────────────────
// Rules listed here are allowed EXACTLY ZERO violations. They are never written
// into the baseline, so there is nothing a baseline rewrite could absorb, and no
// amount of unrelated cleanup anywhere else buys a single one of them.
//
// `swimdata/no-unchecked-supabase-error` is the money rule. A Supabase result
// destructured without `error` turns a failed query into `data: null`, `?? []`
// turns that into an empty array, and an empty array is indistinguishable from
// "this tenant has no rows" -- after which something subtracts from it, deletes
// based on it, or prices from it. That is not a backlog to be paid down at
// leisure; it is the defect class this repository keeps paying for.
//
// `swimdata/no-unfenced-soft-deleted-read` (GUARD 5) IS here now.
// It was switched on 2026-08-28 with 61 pre-existing violations across 31
// files -- every one a query that could serve, clock against, cache, or
// rewrite a trashed row -- and was baselined per file rather than floored,
// because a permanently red lint:ci is how a guard stops being read and then
// gets deleted. That note said: when the count reaches zero, move it into
// this set. The count reached zero the same day, so it moved.
//
// The distinction is not academic. A baseline of 0 still lets the next
// `--allow-growth` rewrite PIN a fresh regression as the new normal; a floor
// cannot be re-pinned. Those 31 files are exactly the ones that had the bug,
// so leaving them headroom to regain it is the one thing this guard exists to
// prevent.
const ZERO_TOLERANCE = new Set([
  "swimdata/no-unchecked-supabase-error",
  "swimdata/no-unfenced-soft-deleted-read",
]);

const argv = process.argv.slice(2);
const update = argv.includes("--update");
const allowGrowth = argv.includes("--allow-growth");

// Run eslint's own JS entry point under this Node, NOT through `npx`. Since the
// April 2024 CVE fix, Node refuses to spawn a `.cmd` shim without `shell: true`,
// so `npx.cmd` fails outright on Windows -- and a guard that only works on the CI
// runner is a guard nobody runs before pushing.
const ESLINT_BIN = path.join(ROOT, "node_modules", "eslint", "bin", "eslint.js");
if (!fs.existsSync(ESLINT_BIN)) {
  console.error(`lint-ratchet: eslint not installed at ${path.relative(ROOT, ESLINT_BIN)}.`);
  process.exit(2);
}
const res = spawnSync(process.execPath, [ESLINT_BIN, ".", "--format", "json"], {
  cwd: ROOT,
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
});

// eslint exits 1 when it reports errors, which is expected here. Only a crash
// (no parseable JSON on stdout) is a real failure of the tool itself.
if (!res.stdout || !res.stdout.trim().startsWith("[")) {
  console.error("lint-ratchet: eslint did not produce JSON output.");
  if (res.stderr) console.error(res.stderr.slice(0, 4000));
  process.exit(2);
}

let report;
try {
  report = JSON.parse(res.stdout);
} catch (e) {
  console.error(`lint-ratchet: could not parse eslint output: ${e.message}`);
  process.exit(2);
}

// ── collect ──────────────────────────────────────────────────────────────────
// One occurrence per message, keyed (file, "severity rule"). Severity is part of
// the kind on purpose: a rule that is a warning in src/ and an error in
// src/marketing/ must not have its two populations pooled, or downgrading a
// config could hide errors behind a warning count.
let totalErrors = 0;
let totalWarnings = 0;
const occurrences = [];
/** For the floor message: exact file:line:col of every floored violation. */
const flooredHits = [];

for (const file of report) {
  totalErrors += file.errorCount;
  totalWarnings += file.warningCount;
  if (!file.messages.length) continue;
  const bucket = relKey(file.filePath, ROOT);
  for (const m of file.messages) {
    // ruleId is null for two very different things: a genuine parse error (m.fatal)
    // and an "Unused eslint-disable directive" notice. They used to share one
    // label, which read as "this file does not parse" on files that parse fine.
    const rule = m.ruleId ?? (m.fatal ? "(parse error)" : "(unused-directive)");
    if (ZERO_TOLERANCE.has(rule)) {
      flooredHits.push(`  ${bucket}:${m.line}:${m.column}  ${rule}`);
      continue; // never baselined, never tallied
    }
    occurrences.push({ bucket, kind: `${m.severity === 2 ? "error" : "warn"} ${rule}` });
  }
}

const current = sortCounts(tally(occurrences));

// ── update ───────────────────────────────────────────────────────────────────
if (update) {
  const existing = fs.existsSync(BASELINE) ? (JSON.parse(fs.readFileSync(BASELINE, "utf8")).counts ?? {}) : {};
  const { ok, growth } = updateIsSafe(current, existing, allowGrowth);
  if (!ok) {
    console.error(
      `lint-ratchet: REFUSING to update -- ${growth.length} key(s) would GROW.\n\n` +
        `${renderRegressions(growth)}\n\n` +
        `A baseline rewrite that pins a violation introduced on the same branch is exactly how\n` +
        `the old two-totals baseline absorbed live defects. Fix them, or re-run with\n` +
        `--allow-growth if pinning them really is the decision.`,
    );
    process.exit(1);
  }
  if (growth.length) {
    console.error(`lint-ratchet: --allow-growth: PINNING ${growth.length} new violation(s):\n${renderRegressions(growth)}\n`);
  }
  fs.writeFileSync(
    BASELINE,
    `${JSON.stringify(
      {
        _comment:
          "Per-file, per-rule violation counts. A key going UP fails `npm run lint:ci`; a key going DOWN never does, so nobody is forced to rewrite this file (each rewrite of the old totals-only baseline could absorb a live defect). Keys carry no line numbers on purpose: line keys would flag every edit above a violation as a regression. Rules in ZERO_TOLERANCE (see scripts/lint-ratchet.mjs) are NEVER listed here -- their floor is 0. Regenerate with `npm run lint:baseline` (shrink-only; add --allow-growth to pin new ones, which prints them).",
        _totals: { errors: totalErrors, warnings: totalWarnings, keys: Object.keys(current).length },
        counts: current,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  console.log(
    `lint-ratchet: baseline written -- ${Object.keys(current).length} file/rule keys, ` +
      `errors=${totalErrors} warnings=${totalWarnings}.`,
  );
  process.exit(0);
}

// ── check ────────────────────────────────────────────────────────────────────
if (!fs.existsSync(BASELINE)) {
  console.error(
    `lint-ratchet: no baseline at ${path.relative(ROOT, BASELINE)}.\n` +
      `Run \`npm run lint:baseline\` and commit it.`,
  );
  process.exit(2);
}

let base;
try {
  base = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
} catch (e) {
  console.error(`lint-ratchet: baseline is unreadable (${e.message}). Regenerate it.`);
  process.exit(2);
}
if (!base || typeof base.counts !== "object" || base.counts === null) {
  // The old format was `{ "errors": n, "warnings": n }`. Refuse to run against
  // it rather than silently ratcheting on totals again -- reporting OK on the
  // strength of a baseline shape that cannot see a regression is the whole bug.
  console.error(
    `lint-ratchet: baseline is in the OLD totals-only format (no "counts" key).\n` +
      `That format cannot see a per-rule regression -- it is why this script was rewritten.\n` +
      `Run \`npm run lint:baseline\` to regenerate it.`,
  );
  process.exit(2);
}

const { regressions, improvements, total, baseTotal } = compare(current, base.counts);

let failed = false;

// The floor is checked FIRST and reported FIRST: it is the finding that matters.
if (flooredHits.length) {
  failed = true;
  console.error(
    `lint-ratchet: FAIL -- ${flooredHits.length} violation(s) of a ZERO-TOLERANCE rule.\n\n` +
      `${flooredHits.join("\n")}\n\n` +
      `These rules have a hard floor of 0 and are never baselined. Binding \`error\` is the fix;\n` +
      `there is no count to raise and nothing elsewhere in the tree that can pay for one.\n` +
      `If a single site is genuinely fine, justify it inline with an eslint-disable-next-line\n` +
      `AND a comment saying what makes a failed query safe there -- so the exemption is visible\n` +
      `at the call site instead of buried in a JSON file nobody opens.`,
  );
}

if (regressions.length) {
  failed = true;
  console.error(
    `${flooredHits.length ? "\n" : ""}lint-ratchet: FAIL -- ${regressions.length} file/rule key(s) grew.\n\n` +
      `${renderRegressions(regressions)}\n\n` +
      `Totals moved ${baseTotal} -> ${total}, but totals are not the gate: each file/rule pair is\n` +
      `ratcheted on its own, so cleaning up an unrelated rule cannot pay for a new violation here.\n` +
      `Fix the new findings. Raising the baseline is not the fix.\n` +
      `(A file RENAME shows up here as new keys. That case is the one legitimate reason to run\n` +
      ` \`npm run lint:baseline -- --allow-growth\`, and it prints exactly what it pins.)`,
  );
}

if (failed) process.exit(1);

const improvedBy = improvements.reduce((n, r) => n + (r.base - r.now), 0);
console.log(
  `lint-ratchet: OK -- ${Object.keys(current).length} file/rule keys at or below baseline ` +
    `(errors=${totalErrors} warnings=${totalWarnings}).\n` +
    `  zero-tolerance rules at floor: ${[...ZERO_TOLERANCE].join(", ")} = 0 violations.`,
);
if (improvements.length) {
  console.log(
    `  ${improvements.length} key(s) improved by ${improvedBy} violation(s). This does NOT fail the build.\n` +
      `  Run \`npm run lint:baseline\` when convenient to bring the ceiling down with it.`,
  );
}
