// Self-test for the schema audit.
//
// A guard nobody tested is theatre, and the failure mode of a static checker is
// silence: it keeps exiting 0 while a refactor quietly stops it matching
// anything. So CI runs the auditor against two fixtures on every PR --
// known-defects.ts, which must produce a specific finding for every `EXPECT:`
// line it declares, and clean.ts, which must produce nothing at all.

import path from "node:path";
import url from "node:url";
import fs from "node:fs";
import { runAudit } from "./audit.mjs";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures");

const { findings } = runAudit([FIXTURES]);
const byFile = (name) => findings.filter((f) => f.file.endsWith(name));

let failed = 0;
const fail = (msg) => {
  console.error(`  FAIL  ${msg}`);
  failed++;
};

/** Each fixture declares its expected findings as `// EXPECT <code> <detail>`. */
function checkFixture(name, label) {
  const src = fs.readFileSync(path.join(FIXTURES, name), "utf8");
  const expected = [...src.matchAll(/^\/\/ EXPECT (\S+) (\S+)$/gm)].map((m) => ({
    code: m[1],
    detail: m[2],
  }));
  if (expected.length === 0) {
    fail(`${name} declares no EXPECT lines -- the fixture went missing.`);
    return;
  }
  const got = byFile(name);
  const before = failed;
  for (const want of expected) {
    if (!got.find((f) => f.code === want.code && f.detail === want.detail))
      fail(`not caught: ${want.code} ${want.detail}`);
  }
  // Anything a fixture produces that it did not declare is also a problem: it
  // means the audit is reporting something nobody reviewed.
  const declared = new Set(expected.map((e) => `${e.code} ${e.detail}`));
  for (const f of got) {
    if (!declared.has(`${f.code} ${f.detail}`))
      fail(`undeclared finding in ${name}: ${f.code} ${f.detail} (line ${f.line})`);
  }
  console.log(`  ${expected.length - (failed - before)}/${expected.length} ${label}`);
}

// ── 1. every known-defect shape is caught ────────────────────────────────────
checkFixture("known-defects.ts", "declared defects caught");

// ── 2. every unresolvable query is reported as unchecked, not skipped ────────
checkFixture("unresolved.ts", "unresolvable queries reported");

// ── 3. one builder name, several tables, resolved per declaration ────────────
// These two carry both halves of the contract in one file: the correct branches
// must stay silent, and the wrong column in each branch must still be caught.
// A checker that keys builder variables by name alone fails them in both
// directions at once -- false positives on the correct branches, and the
// declared defects collapsing onto whichever table came last.
checkFixture("builder-scope-branches.ts", "branch-scoped builders resolved");
checkFixture("builder-scope-siblings.ts", "sibling-scoped builders resolved");

// ── 4. correct code produces nothing ─────────────────────────────────────────
const clean = byFile("clean.ts");
for (const f of clean) fail(`false positive on correct code: clean.ts:${f.line} ${f.code} ${f.message}`);
if (clean.length === 0) console.log("  clean.ts: 0 findings");

if (failed) {
  console.error(`\nschema-audit selftest: ${failed} failure(s). The guard is not working as specified.`);
  process.exit(1);
}
console.log("schema-audit selftest: OK");
