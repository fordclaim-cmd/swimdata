// The ratchet, done so it can actually see a regression.
//
// WHAT WAS WRONG BEFORE. scripts/lint-baseline.json used to be two bare totals:
//
//     { "errors": 146, "warnings": 1447 }
//
// and lint-ratchet.mjs failed only when a TOTAL grew. Three failures came out of
// that shape, all measured on 2026-08-26:
//
//   1. FUNGIBILITY. 146 errors was 110 `no-explicit-any` plus 16
//      `no-unchecked-supabase-error` plus a tail. Introduce a new unchecked
//      Supabase result -- the defining bug class of this codebase -- delete one
//      unrelated `any`, and the total is unchanged. Gate green, money bug live.
//   2. NO LOCATION. A violation moving from a leaf component into a payment path
//      is invisible; the number is the same.
//   3. SHRINKING FAILED TOO, so the baseline had to be rewritten often, and each
//      rewrite re-pinned whatever mix existed at that instant. A rewrite done on
//      a branch that had just added a violation absorbed it permanently.
//
// THE SHAPE THAT FIXES IT. Count occurrences per (bucket, kind) pair -- for lint
// that is (file, rule); for the edge-function typecheck it is (file, TS code +
// message). Compare per key:
//
//   * a key going UP fails, and the message names the file and the rule;
//   * a key going DOWN never fails -- nobody is forced to rewrite the baseline,
//     so the "rewrite absorbs a live defect" path closes;
//   * a key that is not in the baseline at all starts at 0, so a violation in a
//     new file fails;
//   * FLOORS: a kind can be declared zero-tolerance. It is never written to the
//     baseline and any occurrence anywhere fails. That is for rules where a
//     backlog is not acceptable at all.
//
// DELIBERATELY NO LINE NUMBERS in the keys. Line numbers would make every
// unrelated edit above a violation look like a regression, and a guard that
// cries wolf on every diff gets switched off within a week. Counts per file are
// enough: a new violation raises a count, wherever in the file it lands.
//
// `--update` IS SHRINK-ONLY. This is the important one. A plain `--update` will
// REFUSE to write a baseline where any key went up; that is what lets a rewrite
// silently absorb a newly introduced defect, and it is the reason the old
// baseline could not be trusted. Growth needs `--allow-growth`, which prints
// every key it is about to pin. Fixing the violation is the fix; pinning it is
// an explicit, visible act.

/**
 * @typedef {{ bucket: string, kind: string }} Occurrence
 *   bucket = repo-relative file path (forward slashes, so Windows and the CI
 *   runner produce identical keys). kind = rule id / diagnostic identity.
 */

/** Key used in the baseline file. `::` because neither half can contain it. */
export const keyOf = (bucket, kind) => `${bucket}::${kind}`;

/** Split a key back into its halves for printing. */
export const splitKey = (key) => {
  const i = key.indexOf("::");
  return i < 0 ? { bucket: key, kind: "" } : { bucket: key.slice(0, i), kind: key.slice(i + 2) };
};

/**
 * Normalise a path to a repo-relative, forward-slashed key component.
 * Windows backslashes and an absolute prefix both have to go, or the same
 * violation keys differently on a laptop than it does on the runner -- which is
 * how a guard ends up reporting regressions nobody caused and then gets ignored.
 */
export function relKey(absPath, root) {
  const norm = (p) => p.replace(/\\/g, "/");
  const a = norm(absPath);
  const r = norm(root).replace(/\/+$/, "");
  return a.startsWith(`${r}/`) ? a.slice(r.length + 1) : a;
}

/**
 * Tally occurrences into a { [key]: count } map.
 * @param {Iterable<Occurrence>} occurrences
 */
export function tally(occurrences) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const { bucket, kind } of occurrences) {
    const k = keyOf(bucket, kind);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

/** Sort a counts map so the baseline file has a stable, reviewable diff. */
export function sortCounts(counts) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const k of Object.keys(counts).sort()) out[k] = counts[k];
  return out;
}

/**
 * Compare current counts against the baseline.
 * @param {Record<string, number>} current
 * @param {Record<string, number>} baseline
 * @returns {{
 *   regressions: Array<{key: string, base: number, now: number}>,
 *   improvements: Array<{key: string, base: number, now: number}>,
 *   total: number, baseTotal: number,
 * }}
 */
export function compare(current, baseline) {
  const regressions = [];
  const improvements = [];
  const keys = new Set([...Object.keys(current), ...Object.keys(baseline)]);
  for (const key of [...keys].sort()) {
    const now = current[key] ?? 0;
    const base = baseline[key] ?? 0;
    if (now > base) regressions.push({ key, base, now });
    else if (now < base) improvements.push({ key, base, now });
  }
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  return { regressions, improvements, total: sum(current), baseTotal: sum(baseline) };
}

/**
 * Occurrences of a zero-tolerance kind. These never appear in a baseline, so
 * there is nothing for a baseline rewrite to absorb: the floor is 0, always.
 * @param {Iterable<Occurrence & {where?: string}>} occurrences
 * @param {(kind: string) => boolean} isFloored
 */
export function flooredViolations(occurrences, isFloored) {
  return [...occurrences].filter((o) => isFloored(o.kind));
}

/**
 * Decide whether a `--update` is allowed to write, given shrink-only semantics.
 * @returns {{ ok: boolean, growth: Array<{key: string, base: number, now: number}> }}
 */
export function updateIsSafe(current, baseline, allowGrowth) {
  const { regressions } = compare(current, baseline);
  return { ok: allowGrowth || regressions.length === 0, growth: regressions };
}

/** Render a regression list the way a human reads it: worst first, file named. */
export function renderRegressions(rows, limit = 40) {
  return rows
    .slice()
    .sort((a, b) => b.now - b.base - (a.now - a.base) || a.key.localeCompare(b.key))
    .slice(0, limit)
    .map(({ key, base, now }) => {
      const { bucket, kind } = splitKey(key);
      return `  +${now - base}  ${bucket}\n         ${kind}   (${base} -> ${now})`;
    })
    .join("\n");
}
