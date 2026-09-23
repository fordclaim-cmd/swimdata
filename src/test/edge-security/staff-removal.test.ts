import { describe, expect, it } from "vitest";
import { staffRemovalBlocker } from "../../../supabase/functions/_shared/staff-removal";

/**
 * SOMEONE WITH CLOCKED HOURS IS REFUSED BEFORE ANYTHING IS REMOVED (XC-08).
 *
 * job_time_entries keeps a person's hours as payroll: its foreign key to
 * profiles is ON DELETE RESTRICT on purpose. delete-users found that out at the
 * profile delete, after it had already cancelled the person's visits,
 * unassigned their jobs and work orders and deleted their team spots and
 * activity history, and then told the owner "Could not fully delete".
 *
 * The decision now lives in _shared/staff-removal.ts and is asked before any
 * write. This file pins what it answers and what the owner is told;
 * staff-removal-wiring.test.ts pins that delete-users and invite-user ask it
 * first.
 */

const ann = { id: "11111111-1111-4111-8111-111111111111", name: "Ann Tech", hasTimeEntries: true };
const bob = { id: "22222222-2222-4222-8222-222222222222", name: "Bob Office", hasTimeEntries: false };
const cy = { id: "33333333-3333-4333-8333-333333333333", name: "Cy Helper", hasTimeEntries: true };

describe("staffRemovalBlocker", () => {
  it("lets everyone go when nobody has clocked hours", () => {
    expect(staffRemovalBlocker([bob])).toBeNull();
    expect(staffRemovalBlocker([bob, { ...ann, hasTimeEntries: false }])).toBeNull();
    expect(staffRemovalBlocker([])).toBeNull();
  });

  it("refuses one person with hours, names them, and says nothing was changed", () => {
    const b = staffRemovalBlocker([ann, bob]);
    expect(b?.code).toBe("has_time_entries");
    expect(b?.userIds).toEqual([ann.id]);
    expect(b?.message).toContain("Ann Tech");
    expect(b?.message).toMatch(/payroll/);
    expect(b?.message).toMatch(/can't be deleted/);
    expect(b?.message).toMatch(/Nothing was changed\.$/);
  });

  it("refuses several, with the count, their names, and what to do", () => {
    const b = staffRemovalBlocker([ann, bob, cy]);
    expect(b?.code).toBe("has_time_entries");
    expect(b?.userIds).toEqual([ann.id, cy.id]);
    expect(b?.message).toMatch(/^2 of the selected people have clocked hours/);
    expect(b?.message).toContain("Ann Tech");
    expect(b?.message).toContain("Cy Helper");
    expect(b?.message).not.toContain("Bob Office");
    expect(b?.message).toMatch(/Deselect them and try again/);
    expect(b?.message).toMatch(/Nothing was changed\.$/);
  });

  it("does not count the same person twice", () => {
    const b = staffRemovalBlocker([ann, ann]);
    expect(b?.userIds).toEqual([ann.id]);
    expect(b?.message).not.toMatch(/of the selected people/);
  });

  it("falls back to a readable name when the profile has none", () => {
    for (const name of [null, undefined, "", "   "]) {
      const b = staffRemovalBlocker([{ ...ann, name }]);
      expect(b?.message, String(name)).toMatch(/^This team member has clocked hours/);
    }
  });

  it("uses the reinvite wording for a pending invite that already has hours", () => {
    const b = staffRemovalBlocker([ann], "reinvite");
    expect(b?.code).toBe("has_time_entries");
    expect(b?.userIds).toEqual([ann.id]);
    expect(b?.message).toContain("Ann Tech");
    expect(b?.message).toMatch(/invite can't be reset/);
    expect(b?.message).toMatch(/Nothing was changed\.$/);
    expect(staffRemovalBlocker([{ ...ann, hasTimeEntries: false }], "reinvite")).toBeNull();
  });
});
