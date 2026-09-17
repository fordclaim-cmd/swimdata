import { describe, it, expect } from "vitest";
import { PERMISSION_GROUPS, PERMISSION_KEYS } from "@/lib/permission-keys";

/**
 * XC-20. Manage Team offered six per-person switches and said each was
 * enforced in the database. None is: no RLS policy reads user_grants. Four of
 * them could not change anything for anyone, because quotes.create,
 * jobs.create, invoices.create and reports.view are checked only on pages that
 * admin and manager alone can open, and usePermissions lets those two roles
 * past every key. Only the two that decide a desktop create button for other
 * roles are offered.
 */
describe("the switches Manage Team offers", () => {
  it("are only the two that change what someone sees", () => {
    const keys = PERMISSION_GROUPS.flatMap((g) => g.keys.map((k) => k.key));
    expect(keys).toEqual(["customers.create", "expenses.create"]);
  });

  it("keeps the other keys, which the pages still pass to hasPermission", () => {
    expect(Object.values(PERMISSION_KEYS).sort()).toEqual(
      ["customers.create", "expenses.create", "invoices.create", "jobs.create", "quotes.create", "reports.view"],
    );
  });
});
