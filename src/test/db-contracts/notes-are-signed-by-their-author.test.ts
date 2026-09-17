import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * NOTES ARE SIGNED AND REMOVED BY THEIR AUTHOR (WO-12).
 *
 * work_order_comments, customer_comments and photo_comments carried only the
 * default role fence: any staff member, a technician included, could delete or
 * rewrite a colleague's note, or post one signed with someone else's user_id.
 * The author-only policies from 20260817150351 went when 20260823152908
 * recreated work_order_comments, and 20260827120000 gave all three the default
 * fence. job_notes (20260828120316) already has the rule wanted here.
 *
 * The fix is a held migration that re-fences the three tables the job_notes
 * way; this file reads it as SQL text, and its header records the dry run
 * against production. The screens that delete or edit these notes also stop
 * reporting a refused write as success: a delete or update that RLS refuses
 * matches no rows and returns no error.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const MIGRATIONS_DIR = "supabase/migrations";
const MIGRATION = "20260917095000_notes_are_signed_and_removed_by_their_author.sql";

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

/** `--` comments dropped, lower case, whitespace collapsed. */
const code = (sql: string): string =>
  sql
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join(" ")
    .toLowerCase()
    .replace(/\s+/g, " ");

/** The lines from the one containing `start` up to (not including) the next one containing `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.includes(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.includes(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

const STAFF = "array['owner','dispatcher','office','tech']";
const SELF = "user_id = (select auth.uid())";
const OWNER_OR_SELF = "user_id = (select auth.uid()) or (select public.has_company_role(array['owner']))";

const TABLES: Array<{ table: string; updateExtra: string }> = [
  { table: "work_order_comments", updateExtra: SELF },
  // CustomerDetail and LocationReportsTab offer Edit to the owner on anyone's note.
  { table: "customer_comments", updateExtra: OWNER_OR_SELF },
  { table: "photo_comments", updateExtra: SELF },
];

describe("the held migration", () => {
  const present = existsSync(path.join(ROOT, MIGRATIONS_DIR, MIGRATION));
  const raw = present ? read(`${MIGRATIONS_DIR}/${MIGRATION}`) : "";
  const sql = code(raw);

  it("exists and says it is held", () => {
    expect(present, `${MIGRATION} is missing`).toBe(true);
    expect(raw).toMatch(/^-- HELD -- NOT YET APPLIED/);
  });

  it("adds no definer code and changes no grants", () => {
    expect(present).toBe(true);
    expect(sql).not.toContain("security definer");
    expect(sql).not.toMatch(/\b(grant|revoke) /);
  });

  describe.each(TABLES)("$table", ({ table, updateExtra }) => {
    /** role_fence(table, insert roles, update roles, delete roles, update extra, insert extra) */
    const call = (): { at: number; roles: string[]; updateExtra: string; insertExtra: string } => {
      const at = sql.indexOf(`select public.role_fence( '${table}',`);
      expect(at, `no role_fence call for ${table}`).toBeGreaterThanOrEqual(0);
      const end = sql.indexOf(");", at);
      const text = sql.slice(at, end);
      // The role arrays outside the $$-quoted extras, which may hold arrays of their own.
      const roles = text.replace(/\$\$.*?\$\$/g, "").match(/array\[[^\]]*\]/g) ?? [];
      const extras = [...text.matchAll(/\$\$(.*?)\$\$/g)].map((m) => m[1].trim());
      expect(extras, `${table}: role_fence needs an update and an insert extra`).toHaveLength(2);
      return { at, roles, updateExtra: extras[0], insertExtra: extras[1] };
    };

    it("lets staff insert only a note signed as themselves", () => {
      const c = call();
      expect(c.roles).toEqual([STAFF, STAFF, STAFF]);
      expect(c.insertExtra).toBe(SELF);
    });

    it("lets staff rewrite only what the screens offer", () => {
      expect(call().updateExtra).toBe(updateExtra);
    });

    it("replaces the delete fence with own-or-back-office, after role_fence installs its own", () => {
      const { at } = call();
      const drop = sql.indexOf(`drop policy if exists role_fence_delete on public.${table};`, at);
      expect(drop, `${table}: the generated delete policy is not dropped after role_fence`).toBeGreaterThan(at);
      const create = sql.indexOf(
        `create policy role_fence_delete on public.${table} as restrictive for delete to authenticated using (`,
        drop,
      );
      expect(create, `${table}: role_fence_delete is not recreated`).toBeGreaterThan(drop);
      const using = sql.slice(create, sql.indexOf(";", create)).replace(/\s/g, "");
      const want = (s: string) => s.replace(/\s/g, "");
      // The tenant term is restated so assertion 9 of tenant_isolation.sql holds.
      expect(using).toContain(want("company_id = (select public.auth_company_id())"));
      expect(using).toContain(want(`(select public.has_company_role(${STAFF}))`));
      expect(using).toContain(
        want("( user_id = (select auth.uid()) or (select public.has_company_role(array['owner','dispatcher','office'])) )"),
      );
    });
  });

  it("is not undone by a later migration", () => {
    const names = TABLES.map((t) => t.table).join("|");
    const later = readdirSync(path.join(ROOT, MIGRATIONS_DIR))
      .filter((n) => n.endsWith(".sql") && n > MIGRATION)
      .map((n) => [n, code(read(`${MIGRATIONS_DIR}/${n}`))] as const);
    for (const [n, text] of later) {
      expect(text, n).not.toMatch(new RegExp(`role_fence\\( ?'(${names})'`));
      expect(text, n).not.toMatch(
        new RegExp(`(drop|create) policy (if exists )?role_fence_(insert|update|delete) on public\\.(${names})\\b`),
      );
      // A sweep over every company_id table (step 2 of 20260827120000) would
      // put the default fence back on these three.
      expect(text, n).not.toMatch(/perform public\.role_fence\( ?[a-z_]+ ?,/);
    }
  });
});

describe("a refused note write is reported, not shown as done", () => {
  it("the customer's lead comments panel", () => {
    const src = read("src/components/LeadCommentsPanel.tsx");
    const block = slice(src, "async function remove(id: string)", "return (", "LeadCommentsPanel");
    expect(block).toContain('.from("customer_comments")');
    expect(block).toContain(".delete()");
    expect(block).toContain('.select("id")');
    expect(block).toMatch(/!data\?\.length/);
  });

  it("the customer page's note delete and edit", () => {
    const src = read("src/pages/CustomerDetail.tsx");
    const del = slice(src, 'if (!window.confirm("Delete this note?")) return;', 'toast({ title: "Note deleted" });', "CustomerDetail delete");
    expect(del).toContain('.from("customer_comments")');
    expect(del).toContain('.select("id")');
    expect(del).toMatch(/!data\?\.length/);
    const save = slice(src, "const { data, error } = editingNoteId", "setNoteOpen(false);", "CustomerDetail save");
    expect(save).toMatch(/\.update\(.*\)\s*\.eq\("id", editingNoteId\)\s*\.select\("id"\)/);
    expect(save).toMatch(/!data\?\.length/);
  });

  it("the location's notes tab delete and edit", () => {
    const src = read("src/components/LocationReportsTab.tsx");
    const del = slice(src, 'const table = item.kind === "note" ? "customer_comments" : "customer_reports";', "if (item.kind === \"note\") refetchNotes(); else refetchReports();", "LocationReportsTab delete");
    expect(del).toContain('.select("id")');
    expect(del).toMatch(/!data\?\.length/);
    const save = slice(src, "const { data, error } = editingNoteId", "setNoteOpen(false); setNoteBody(\"\"); setEditingNoteId(null); refetchNotes();", "LocationReportsTab save");
    expect(save).toMatch(/\.update\(.*\)\s*\.eq\("id", editingNoteId\)\s*\.select\("id"\)/);
    expect(save).toMatch(/!data\?\.length/);
  });

  it("the photo viewer's comment delete", () => {
    const src = read("src/components/PhotoLightbox.tsx");
    const block = slice(src, "async function deleteComment(id: string)", "async function deletePhoto()", "PhotoLightbox");
    expect(block).toContain('.from("photo_comments")');
    expect(block).toContain('.select("id")');
    expect(block).toMatch(/!data\?\.length/);
  });
});
