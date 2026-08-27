// Parses a PostgREST `select=` string into a tree of columns and embeds.
//
// This is the piece TypeScript structurally cannot do: to tsc a select string is
// an opaque `string`, so a query naming a column that does not exist typechecks
// cleanly and 42703s only in production. Everything this file understands is a
// shape that has actually appeared in this repo.

/** Split on commas that sit at paren depth 0. */
function splitTopLevel(s) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/**
 * Strip the decorations PostgREST allows on a bare column reference:
 *   alias:column   column::cast   column->>json   column->a->>b
 * Returns null for things that name no column at all (`*`, `count`, aggregates).
 */
export function bareColumn(token) {
  let t = token.trim();
  if (!t) return null;
  if (t === "*") return null;

  // alias:target -- the alias is client-side only, the target is the column.
  const alias = /^[A-Za-z_][A-Za-z0-9_]*\s*:\s*(.+)$/s.exec(t);
  if (alias) t = alias[1].trim();

  // `...table(...)` spread embeds never reach here (they contain parens).
  t = t.split("::")[0].trim();
  t = t.split("->")[0].trim();

  // `amount.sum()` style aggregates: the column is the head.
  if (t.includes(".")) t = t.split(".")[0].trim();

  if (!t || t === "*" || t === "count") return null;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) return null;
  return t;
}

/**
 * @typedef {Object} SelectNode
 * @property {string[]} columns              plain columns requested at this level
 * @property {Array<{name:string, hint:string|null, node:SelectNode}>} embeds
 */

/**
 * @param {string} sel
 * @returns {SelectNode}
 */
export function parseSelect(sel) {
  /** @type {SelectNode} */
  const node = { columns: [], embeds: [] };
  for (const raw of splitTopLevel(sel)) {
    const token = raw.trim();
    if (!token) continue;

    const open = token.indexOf("(");
    if (open === -1) {
      const col = bareColumn(token);
      if (col) node.columns.push(col);
      continue;
    }

    // Embedded resource. Find the matching close paren for `open`.
    let depth = 0;
    let close = -1;
    for (let i = open; i < token.length; i++) {
      if (token[i] === "(") depth++;
      else if (token[i] === ")") {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close === -1) continue; // unbalanced; the caller reports the raw string

    let head = token.slice(0, open).trim();
    const body = token.slice(open + 1, close);

    // `...table(col)` spreads the embed's columns into the parent row. Same
    // validation either way.
    if (head.startsWith("...")) head = head.slice(3).trim();

    // alias:target!hint
    const alias = /^[A-Za-z_][A-Za-z0-9_]*\s*:\s*(.+)$/s.exec(head);
    if (alias) head = alias[1].trim();

    let hint = null;
    if (head.includes("!")) {
      const bits = head.split("!").map((b) => b.trim());
      head = bits[0];
      // `!inner` / `!left` are join modifiers, anything else is a disambiguation
      // hint naming an FK constraint or column.
      const extra = bits.slice(1).filter((b) => b !== "inner" && b !== "left");
      hint = extra.length ? extra[0] : null;
    }

    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(head)) continue;
    node.embeds.push({ name: head, hint, node: parseSelect(body) });
  }
  return node;
}

/**
 * Normalise a filter column reference. Returns the path segments, where every
 * segment but the last is an embedded resource.
 *
 * `.eq("customers.status", ...)` filters through an embed;
 * `.eq("lead_details->>x", ...)` reaches into JSON and only the head is a column.
 */
export function filterPath(ref) {
  let t = String(ref).trim();
  if (!t) return null;
  t = t.split("->")[0].trim();
  t = t.split("::")[0].trim();
  const parts = t.split(".").map((p) => p.trim());
  if (parts.some((p) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p))) return null;
  return parts;
}

/**
 * Pull column references out of an `.or()` / `.and()` filter string.
 * `"name.ilike.%x%,customers.email.eq.a"` -> ["name", "customers.email"]
 * Nested `or(...)` groups are flattened.
 */
export function orFilterColumns(s) {
  const out = [];
  const walk = (str) => {
    for (const part of splitTopLevel(str)) {
      const t = part.trim();
      if (!t) continue;
      const g = /^(?:and|or|not\.and|not\.or)\((.*)\)$/s.exec(t);
      if (g) {
        walk(g[1]);
        continue;
      }
      // column.op.value -- the operator is the first segment that looks like one.
      const segs = t.split(".");
      if (segs.length < 2) continue;
      const OPS = new Set([
        "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "match", "imatch",
        "in", "is", "isdistinct", "fts", "plfts", "phfts", "wfts", "cs", "cd",
        "ov", "sl", "sr", "nxr", "nxl", "adj", "not",
      ]);
      let opIdx = -1;
      for (let i = 0; i < segs.length; i++) {
        if (OPS.has(segs[i])) {
          opIdx = i;
          break;
        }
      }
      if (opIdx <= 0) continue;
      out.push(segs.slice(0, opIdx).join("."));
    }
  };
  walk(s);
  return out;
}
