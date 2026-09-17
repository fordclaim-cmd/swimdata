import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * DELETE-USERS AND INVITE-USER ASK BEFORE THEY REMOVE ANYONE (XC-08).
 *
 * Both functions run a batch of one-way cleanup writes and then delete an auth
 * user. None of those writes was checked, and a person with clocked hours
 * cannot be deleted at all (job_time_entries' foreign key to profiles is
 * RESTRICT), so the cleanup ran and the delete failed behind it. The checks
 * below read the handlers as text, sliced between exact anchor lines. A missing
 * anchor THROWS, so an edit that moves one turns this suite red rather than
 * quietly checking an empty string. Re-anchor it; do not delete it.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const DELETE_USERS = "supabase/functions/delete-users/index.ts";
const INVITE_USER = "supabase/functions/invite-user/index.ts";
const USERS_TABLE = "src/components/admin/AdminUsersTable.tsx";

/** The lines from the one starting with `start` up to (not including) the next one starting with `end`. */
function slice(src: string, start: string, end: string, where: string): string {
  const lines = src.split("\n");
  const from = lines.findIndex((l) => l.trim().startsWith(start));
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = lines.findIndex((l, i) => i > from && l.trim().startsWith(end));
  if (to < 0) throw new Error(`${where}: end anchor not found after ${start}: ${end}`);
  return lines.slice(from, to).join("\n");
}

/** Position of `needle` in `block`, failing loudly when it is absent. */
function at(block: string, needle: string, what: string): number {
  const i = block.indexOf(needle);
  expect(i, `${what}: \`${needle}\` not found`).toBeGreaterThanOrEqual(0);
  return i;
}

/** Compat views a cleanup write must not go through (see delete-users). */
const VIEW_WRITE = /\.from\("(chemical_readings|locations|location_photos)"\)\s*\.(update|delete|insert|upsert)\(/;

describe("delete-users", () => {
  const src = read(DELETE_USERS);
  const where = "delete-users";

  it("imports the shared rule", () => {
    expect(src).toContain('from "../_shared/staff-removal.ts"');
  });

  it("checks clocked hours and refuses with 409 before the first write", () => {
    const hours = at(src, '.from("job_time_entries")', where);
    const rule = at(src, "staffRemovalBlocker(", where);
    const refusal = at(src, "status: 409", where);
    const firstUpdate = at(src, ".update(", where);
    const firstDelete = at(src, ".delete()", where);
    const firstWrite = Math.min(firstUpdate, firstDelete);
    expect(hours, "hours are read after a write").toBeLessThan(firstWrite);
    expect(rule, "the rule is asked after a write").toBeLessThan(firstWrite);
    expect(refusal, "the refusal comes after a write").toBeLessThan(firstWrite);
    expect(hours).toBeLessThan(rule);
    expect(rule).toBeLessThan(refusal);
  });

  it("binds every Supabase result", () => {
    const bare = src.split("\n").filter((l) => /^\s*await adminClient\s*\.from\(/.test(l) || /^\s*await adminClient\s*$/.test(l));
    expect(bare, "a Supabase write whose result is thrown away").toEqual([]);
  });

  it("checks the visit cancel and the cleanup batch", () => {
    const cancel = slice(src, "const { error: cancelErr } = await adminClient", "if (cancelErr) {", where);
    at(cancel, '.from("visits")', "visit cancel");
    at(cancel, '"cancelled"', "visit cancel");
    expect(src).toMatch(/const cleanup = await Promise\.all\(\[/);
    expect(src).toMatch(/const cleanupErr = cleanup\.find\(\(r\) => r\.error\)\?\.error;/);
    expect(src).toMatch(/if \(cleanupErr\) \{/);
  });

  it("never writes through the compat views", () => {
    const hit = src.split("\n").find((l) => VIEW_WRITE.test(l));
    expect(hit, "a cleanup write goes through a compat view").toBeUndefined();
  });

  it("does not delete the auth user behind a profile that is still there", () => {
    const loop = slice(src, "for (const uid of ids) {", "if (failures.length > 0) {", where);
    const profile = at(loop, 'const { error: profileErr } = await adminClient.from("profiles").delete()', "per-user loop");
    const bail = loop.indexOf("continue;", profile);
    const auth = at(loop, "auth.admin.deleteUser(", "per-user loop");
    expect(bail, "no continue after a failed profile delete").toBeGreaterThan(profile);
    expect(bail, "the auth delete runs before the profile failure is handled").toBeLessThan(auth);
  });
});

describe("invite-user, resetting an unconfirmed invite", () => {
  const block = slice(read(INVITE_USER), "if (existingProfile) {", "const restageFailure", INVITE_USER);
  const where = "invite-user resend";

  it("checks clocked hours and refuses before the first write", () => {
    expect(read(INVITE_USER)).toContain('from "../_shared/staff-removal.ts"');
    const hours = at(block, '.from("job_time_entries")', where);
    const rule = at(block, "staffRemovalBlocker(", where);
    at(block, '"reinvite"', where);
    at(block, "status: 409", where);
    const firstWrite = at(block, ".update(", where);
    const authDelete = at(block, "auth.admin.deleteUser(", where);
    expect(hours).toBeLessThan(firstWrite);
    expect(rule).toBeLessThan(firstWrite);
    expect(firstWrite).toBeLessThan(authDelete);
  });

  it("checks the cleanup and never writes through a compat view", () => {
    const bare = block.split("\n").filter((l) => /^\s*await adminClient\s*\.from\(/.test(l));
    expect(bare, "a cleanup write whose result is thrown away").toEqual([]);
    expect(block).toMatch(/const cleanup = await Promise\.all\(\[/);
    expect(block).toMatch(/cleanup\.find\(\(r\) => r\.error\)/);
    const hit = block.split("\n").find((l) => VIEW_WRITE.test(l));
    expect(hit, "a cleanup write goes through a compat view").toBeUndefined();
  });
});

describe("the Team screen shows why a removal was refused", () => {
  const src = read(USERS_TABLE);

  it("reads the function's own message on a non-2xx answer", () => {
    expect(src).toMatch(/import \{ extractEdgeFunctionError \} from "@\/lib\/edge-errors"/);
    const del = slice(src, "const handleDeleteSelected = async", "const handleResendVerification = async", USERS_TABLE);
    at(del, "extractEdgeFunctionError(error, data)", "handleDeleteSelected");
    const resend = slice(src, "const handleResendVerification = async", "const handleSendPasswordReset = async", USERS_TABLE);
    at(resend, "extractEdgeFunctionError(error, data)", "handleResendVerification");
  });

  it("reloads the list after a failed delete too", () => {
    const del = slice(src, "const handleDeleteSelected = async", "const handleResendVerification = async", USERS_TABLE);
    const reloads = del.match(/loadUsers\(\)/g) ?? [];
    expect(reloads.length, "the failure branch does not reload").toBeGreaterThanOrEqual(2);
  });
});
