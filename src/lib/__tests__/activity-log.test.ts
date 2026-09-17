import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * JB-08. logActivity used to drop every create and delete for a list of entity
 * types, on the belief that a database audit trigger wrote those rows. No such
 * trigger exists in production, so creating a job, client, invoice, quote or
 * request left no trace in the activity log. These tests pin that the app now
 * writes the row itself, and that a refused insert is reported rather than
 * swallowed.
 */

const h = vi.hoisted(() => ({
  inserts: [] as Array<{ table: string; rows: Array<Record<string, unknown>> }>,
  insertError: null as null | { message: string },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }),
    },
    from: (table: string) => ({
      insert: (rows: Array<Record<string, unknown>>) => {
        h.inserts.push({ table, rows });
        return Promise.resolve({ data: null, error: h.insertError });
      },
    }),
  },
}));

import { logActivity } from "../activity-log";

async function flush() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("logActivity", () => {
  beforeEach(() => {
    h.inserts.length = 0;
    h.insertError = null;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes a 'created' row for a job, naming the job", async () => {
    logActivity({ action: "created", entityType: "job", entityId: "j1", entityLabel: "Pump" });
    await flush();
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0].table).toBe("activity_log");
    expect(h.inserts[0].rows).toEqual([
      expect.objectContaining({ user_id: "user-1", action: "created", entity_type: "job", entity_id: "j1", entity_label: "Pump" }),
    ]);
  });

  it.each(["customer", "invoice", "quote", "request"])("writes a 'created' row for a %s", async (entityType) => {
    logActivity({ action: "created", entityType, entityId: `${entityType}-1` });
    await flush();
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0].rows[0]).toEqual(
      expect.objectContaining({ action: "created", entity_type: entityType, entity_id: `${entityType}-1` }),
    );
  });

  it("reports an insert the database refused", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    h.insertError = { message: "new row violates row-level security policy" };
    // "updated", so this fails on the swallowed error and not on the create skip.
    logActivity({ action: "updated", entityType: "job", entityId: "j2" });
    await flush();
    expect(consoleError).toHaveBeenCalledWith(expect.stringMatching(/Activity not logged/), h.insertError);
  });

  it("still writes a non-create action", async () => {
    logActivity({ action: "updated", entityType: "job", entityId: "j3" });
    await flush();
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0].rows[0]).toEqual(expect.objectContaining({ action: "updated", entity_id: "j3" }));
  });
});
