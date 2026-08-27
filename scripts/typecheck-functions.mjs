// GUARD 5 -- typecheck supabase/functions/**, which `npm run typecheck` did NOT
// cover at all until 2026-08-26.
//
// THE HOLE. `npm run typecheck` is `tsc -b`, which builds tsconfig.app.json
// (include: ["src"]) and tsconfig.node.json (include: ["vite.config.ts"]).
// Neither names supabase/functions. PROVEN by inserting
//
//     const DELIBERATE_TYPE_ERROR: number = "not a number";
//
// into supabase/functions/send-visit-report/index.ts: `npm run typecheck` exited
// 0 with no diagnostic. The identical line in src/lib/route-changes.ts exited 2.
// So stripe-webhook, manage-invoices, client-portal and collect-deposit -- every
// money path in this product -- had ZERO type coverage, and `npm run
// schema:audit` was the only guard that reached them at all.
//
// WHY NOT `deno check`. Deno is not installed on this machine and is not a
// dependency of this repo. A guard that only runs where a particular binary
// happens to exist is a guard nobody runs before pushing, and that is how the
// numbers diverge until somebody deletes the job. This uses the TypeScript
// already in node_modules, with the Deno global and the remote URL specifiers
// declared in scripts/typecheck/deno-shims.d.ts.
//
// WHAT IT FOUND ON ITS FIRST RUN, which is the answer to "was this worth doing":
//   supabase/functions/stripe-webhook/index.ts -- FOUR uses of a bare `stripe`
//   identifier that DOES NOT EXIST in that module (lines 253, 577, 580, 753).
//   The file builds its client lazily as `_stripe` behind `getStripe()`. Line
//   753 is in the `charge.dispute.created` handler and is NOT inside a
//   try/catch, so that event throws ReferenceError, the webhook 500s, and
//   Stripe retries it forever. Live, in a money path, invisible for as long as
//   typecheck did not reach this directory.
//
// ── THE STANDING LIST ────────────────────────────────────────────────────────
// The edge functions do not typecheck clean today, and the files are not this
// guard's to fix. So the standing diagnostics are pinned PER FILE PER TS CODE
// WITH A COUNT (scripts/typecheck-functions-baseline.json) using the same
// ratchet as lint -- growth fails, shrinking never does, `--update` is
// shrink-only. Two properties matter and are deliberate:
//
//   1. They are PRINTED ON EVERY RUN, pass or fail. A baseline that is only
//      visible when it breaks is a list nobody reads, and "nobody looks again"
//      is the failure this whole session is about.
//   2. A count keyed per file+code means a NEW error of an EXISTING kind in an
//      ALREADY-LISTED file still fails. That was the exact hole in the schema
//      audit's old baseline.
//
// ONE SUPPRESSION, and it is not a baseline entry: TS2688 for the type-reference
// directive `npm:@types/react@18.3.1`. Deno resolves
// `/// <reference types="npm:@types/react@18.3.1" />`; tsc cannot, and it cannot
// be mapped to a directory either, because `npm:@types` is not a legal path
// segment on Windows. It is a resolver limitation with no code defect behind it,
// it is identical in all 12 files that carry the directive, and pinning it per
// file would churn every time a template is added. Any OTHER TS2688 still fails.

import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import { spawnSync } from "node:child_process";
import { compare, relKey, renderRegressions, sortCounts, tally, updateIsSafe } from "./ratchet.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PROJECT = path.join(ROOT, "tsconfig.functions.json");
const BASELINE = path.join(ROOT, "scripts", "typecheck-functions-baseline.json");
const TSC = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");

const argv = process.argv.slice(2);
const update = argv.includes("--update");
const allowGrowth = argv.includes("--allow-growth");

/** The single documented resolver limitation. See the header. */
const SUPPRESS = [
  {
    code: "TS2688",
    match: /npm:@types\/react@/,
    why: "Deno type-reference directive; tsc cannot resolve it and `npm:@types` is not a legal path segment on Windows.",
  },
];

if (!fs.existsSync(TSC)) {
  console.error(`typecheck-functions: typescript not installed at ${path.relative(ROOT, TSC)}.`);
  process.exit(2);
}
if (!fs.existsSync(PROJECT)) {
  console.error(`typecheck-functions: missing ${path.relative(ROOT, PROJECT)}.`);
  process.exit(2);
}

const res = spawnSync(process.execPath, [TSC, "-p", PROJECT, "--pretty", "false"], {
  cwd: ROOT,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
if (res.error) {
  console.error(`typecheck-functions: could not run tsc: ${res.error.message}`);
  process.exit(2);
}

// tsc exits 2 when it reports errors, 0 when clean. Anything else (or output on
// stderr with no diagnostics) means the tool itself failed, and a broken tool
// must NOT read as "no errors" -- that is how `tsc -p` on a `"files": []` config
// reported success for a whole session while compiling zero files.
const raw = `${res.stdout ?? ""}${res.stderr ?? ""}`;
const DIAG = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/;
const diagnostics = [];
for (const line of raw.split(/\r?\n/)) {
  const m = DIAG.exec(line);
  if (!m) continue; // continuation lines of a multi-line diagnostic
  const [, file, lineNo, col, severity, code, message] = m;
  diagnostics.push({ file: relKey(path.resolve(ROOT, file), ROOT), line: +lineNo, col: +col, severity, code, message });
}
if (res.status !== 0 && res.status !== 2 && diagnostics.length === 0) {
  console.error(`typecheck-functions: tsc exited ${res.status} with no parseable diagnostics.`);
  console.error(raw.slice(0, 4000));
  process.exit(2);
}
if (res.status === 0 && diagnostics.length === 0 && !raw.trim()) {
  // Clean is clean, but say so with the file count so "0 errors" can never
  // again mean "0 files looked at".
  const listed = spawnSync(process.execPath, [TSC, "-p", PROJECT, "--listFiles", "--noEmit"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const n = (listed.stdout ?? "").split(/\r?\n/).filter((l) => l.includes("supabase/functions")).length;
  console.log(`typecheck-functions: OK -- 0 errors across ${n} file(s) under supabase/functions/.`);
  process.exit(0);
}

const suppressed = [];
const kept = [];
for (const d of diagnostics) {
  const rule = SUPPRESS.find((s) => s.code === d.code && s.match.test(d.message));
  (rule ? suppressed : kept).push(d);
}

const current = sortCounts(tally(kept.map((d) => ({ bucket: d.file, kind: d.code }))));

// ── update ───────────────────────────────────────────────────────────────────
if (update) {
  const existing = fs.existsSync(BASELINE) ? (JSON.parse(fs.readFileSync(BASELINE, "utf8")).counts ?? {}) : {};
  const { ok, growth } = updateIsSafe(current, existing, allowGrowth);
  if (!ok) {
    console.error(
      `typecheck-functions: REFUSING to update -- ${growth.length} key(s) would GROW.\n\n${renderRegressions(growth)}\n\n` +
        `These are type errors in edge functions, and the money paths live there. Fix them, or\n` +
        `re-run with --allow-growth if pinning them is really the decision.\n` +
        `(Creating this baseline for the FIRST time is all "growth" by definition -- that run is\n` +
        ` the one legitimate --allow-growth, and it prints every error it is about to pin.)`,
    );
    process.exit(1);
  }
  fs.writeFileSync(
    BASELINE,
    `${JSON.stringify(
      {
        _comment:
          "Standing TypeScript errors under supabase/functions/, per file per TS code. These are REAL type errors, not accepted noise: read the list `npm run typecheck:functions` prints on every run. A key going UP fails; a key going DOWN never does. Regenerate with `npm run typecheck:functions -- --update` (shrink-only; --allow-growth to pin new ones).",
        _sites: kept
          .slice()
          .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
          .map((d) => `${d.file}:${d.line}:${d.col}  ${d.code}  ${d.message}`),
        counts: current,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  console.log(`typecheck-functions: baseline written -- ${kept.length} standing error(s) across ${Object.keys(current).length} file/code key(s).`);
  process.exit(0);
}

// ── check ────────────────────────────────────────────────────────────────────
if (!fs.existsSync(BASELINE)) {
  console.error(
    `typecheck-functions: no baseline at ${path.relative(ROOT, BASELINE)}.\n` +
      `Run \`npm run typecheck:functions -- --update\` and commit it.`,
  );
  process.exit(2);
}
const base = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
if (!base || typeof base.counts !== "object" || base.counts === null) {
  console.error(`typecheck-functions: baseline has no "counts" map. Regenerate it.`);
  process.exit(2);
}

const { regressions, improvements } = compare(current, base.counts);

// ALWAYS print the standing list. A pinned defect that is only visible on
// failure is a defect nobody ever reads again.
console.log(
  `typecheck-functions: ${kept.length} standing type error(s) under supabase/functions/ ` +
    `(pinned in ${path.relative(ROOT, BASELINE).replace(/\\/g, "/")}).\n` +
    `  These are REAL. tsc reaching this directory at all is new as of 2026-08-26.`,
);
for (const d of kept.slice().sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) {
  console.log(`  ${d.file}:${d.line}:${d.col}  ${d.code}  ${d.message}`);
}
if (suppressed.length) {
  console.log(
    `  (+ ${suppressed.length} suppressed: ${SUPPRESS.map((s) => `${s.code} ${s.why}`).join("; ")})`,
  );
}

if (regressions.length) {
  console.error(
    `\ntypecheck-functions: FAIL -- ${regressions.length} file/code key(s) grew.\n\n${renderRegressions(regressions)}\n\n` +
      `A new type error in an edge function. The money paths are in here and nothing else\n` +
      `typechecks them. Fix it; raising the baseline is not the fix.`,
  );
  process.exit(1);
}

console.log(`\ntypecheck-functions: OK -- no new type errors under supabase/functions/.`);
if (improvements.length) {
  console.log(
    `  ${improvements.length} key(s) improved. This does NOT fail the build; run\n` +
      `  \`npm run typecheck:functions -- --update\` when convenient to bring the ceiling down.`,
  );
}
