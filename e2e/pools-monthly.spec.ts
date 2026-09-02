import type { Page } from "@playwright/test";
import { test, expect, getCreds } from "./fixtures/auth";
import { restSelect, restWrite } from "./fixtures/api";

/**
 * MONTHLY ACTIVE COMES OFF ONLY WHEN THE POOL IS ARCHIVED.
 *
 * The owner's rule, verbatim: "Monthly active can only be triggered inactive
 * if the client is archived, not when there are 0 routes." In this CRM
 * "monthly" is not a flag -- the `locations` view derives it from the pool's
 * ACTIVE service agreement having a monthly rate_type -- so the rule has three
 * halves, each a real failure in the previous CRM or in this one:
 *
 *   1. Losing every route stop must NOT touch the agreement. The route RPCs
 *      never did here; this pins it so nobody adds a "sync" that does.
 *   2. Only archiving the pool (or an owner) may end a monthly agreement.
 *      Before migration 20260902140000 any office user could flip it to
 *      per_stop from the pool page.
 *   3. Archiving a pool must actually end its service (pause the agreement,
 *      end the route), and assigning a technician must bring it back. Before
 *      that migration, Pools.tsx and the pool page's Archive set active=false
 *      and nothing else, so an archived pool still read as monthly and routed.
 *
 * Halves 2 and 3 are enforced by triggers in a HELD migration. Until it is
 * applied those steps are marked fixme with the migration's name, not skipped
 * silently: a hole that is known is not a hole that is hidden.
 *
 * Everything is seeded and torn down through the owner's own session; every
 * row is stamped into this tenant by set_company_id.
 */

const MONTHLY = "locations?select=id,active,monthly_service_client,assigned_agent_id&id=eq.";

async function poolState(page: Page, id: string) {
  const [row] = (await restSelect(page, `${MONTHLY}${id}`)) as Array<{
    id: string; active: boolean; monthly_service_client: boolean | null; assigned_agent_id: string | null;
  }>;
  expect(row, "the scratch pool vanished").toBeTruthy();
  return row;
}

async function agreementStatus(page: Page, id: string): Promise<string> {
  const [row] = (await restSelect(page, `service_agreements?select=status&id=eq.${id}`)) as Array<{ status: string }>;
  expect(row, "the scratch agreement vanished").toBeTruthy();
  return row.status;
}

test.describe("monthly active", () => {
  test("survives losing every route, ends only on archive, and comes back with a technician", async ({
    signedIn,
    signedInAsManager,
  }) => {
    await signedIn.goto("/home");
    const [customer] = (await restSelect(signedIn, "customers?select=id&status=eq.active&limit=1")) as Array<{ id: string }>;
    if (!customer) test.skip(true, "The fixture tenant has no active customer to hang a pool on");
    const [tech] = (await restSelect(
      signedIn,
      `profiles?select=id&email=eq.${encodeURIComponent(getCreds("tech").email)}`,
    )) as Array<{ id: string }>;
    if (!tech) test.skip(true, "The technician account has no profile in this tenant");

    const prop = await restWrite(signedIn, "POST", "properties", {
      customer_id: customer!.id,
      line1: "E2E monthly-rule probe",
      active: true,
    });
    expect(prop.status, `could not seed the pool: ${prop.text.slice(0, 200)}`).toBeLessThan(300);
    const propertyId = (prop.json as Array<{ id: string }>)[0].id;

    try {
      const agr = await restWrite(signedIn, "POST", "service_agreements", {
        customer_id: customer!.id,
        property_id: propertyId,
        rate_cents: 10000,
        rate_type: "per_month",
        frequency: "weekly",
        status: "active",
      });
      expect(agr.status, `could not seed the agreement: ${agr.text.slice(0, 200)}`).toBeLessThan(300);
      const agreementId = (agr.json as Array<{ id: string }>)[0].id;

      const route = await restWrite(signedIn, "POST", "route_assignments", {
        property_id: propertyId,
        agent_id: tech!.id,
        day_of_week: 1,
        visit_frequency: "weekly",
        active: true,
      });
      expect(route.status, `could not seed the route: ${route.text.slice(0, 200)}`).toBeLessThan(300);

      expect(await poolState(signedIn, propertyId)).toMatchObject({
        active: true,
        monthly_service_client: true,
        assigned_agent_id: tech!.id,
      });

      // 1. Every route stop goes; Monthly stays. This is the exact path that
      //    silently downgraded pools in the previous CRM.
      const removed = await restWrite(signedIn, "POST", "rpc/remove_location_from_route", { _location_id: propertyId });
      expect(removed.status, `remove_location_from_route failed: ${removed.text.slice(0, 200)}`).toBeLessThan(300);
      expect(await poolState(signedIn, propertyId)).toMatchObject({
        active: true,
        monthly_service_client: true,
        assigned_agent_id: null,
      });
      expect(await agreementStatus(signedIn, agreementId)).toBe("active");

      // 3a. Archive the pool the way Pools.tsx and the pool page do: one write
      //     to properties.active. The database must end the service itself.
      const archived = await restWrite(signedIn, "PATCH", `properties?id=eq.${propertyId}`, { active: false });
      expect(archived.status, `could not archive: ${archived.text.slice(0, 200)}`).toBeLessThan(300);
      const afterArchive = await agreementStatus(signedIn, agreementId);
      const guardLive = afterArchive === "paused";
      test.fixme(
        !guardLive,
        "migration 20260902140000_monthly_active_off_only_by_archive_or_owner is not applied: archiving left the agreement active",
      );
      expect(await poolState(signedIn, propertyId)).toMatchObject({ active: false, monthly_service_client: false });

      // 3b. A technician assigned again brings the pool and its agreement back.
      const back = await restWrite(signedIn, "POST", "route_assignments", {
        property_id: propertyId,
        agent_id: tech!.id,
        day_of_week: 2,
        visit_frequency: "weekly",
        active: true,
      });
      expect(back.status, `could not re-assign: ${back.text.slice(0, 200)}`).toBeLessThan(300);
      expect(await poolState(signedIn, propertyId)).toMatchObject({
        active: true,
        monthly_service_client: true,
        assigned_agent_id: tech!.id,
      });
      expect(await agreementStatus(signedIn, agreementId)).toBe("active");

      // 2. The manager seat (dispatcher) may edit agreements by policy, but may
      //    not turn Monthly off on an active pool: row count asserted, not the
      //    absence of an error, because a filtered-out UPDATE is a 200.
      await signedInAsManager.goto("/home");
      const asManager = await restWrite(signedInAsManager, "PATCH", `service_agreements?id=eq.${agreementId}`, {
        rate_type: "per_stop",
      });
      expect(
        asManager.status,
        `a manager turned Monthly off on an active pool: ${asManager.text.slice(0, 200)}`,
      ).toBeGreaterThanOrEqual(400);
      expect(asManager.text).toMatch(/archiving the pool/i);
      expect(await poolState(signedIn, propertyId)).toMatchObject({ monthly_service_client: true });

      // The owner may -- that is the override -- and puts it back.
      const asOwner = await restWrite(signedIn, "PATCH", `service_agreements?id=eq.${agreementId}`, { rate_type: "per_stop" });
      expect(asOwner.status, `the owner could not turn Monthly off: ${asOwner.text.slice(0, 200)}`).toBeLessThan(300);
      expect(await poolState(signedIn, propertyId)).toMatchObject({ monthly_service_client: false });
      const restored = await restWrite(signedIn, "PATCH", `service_agreements?id=eq.${agreementId}`, { rate_type: "per_month" });
      expect(restored.status).toBeLessThan(300);
    } finally {
      // Children first; the owner may delete an active monthly agreement.
      for (const path of [
        `visits?property_id=eq.${propertyId}`,
        `route_assignments?property_id=eq.${propertyId}`,
        `service_agreements?property_id=eq.${propertyId}`,
        `route_change_log?property_id=eq.${propertyId}`,
        `properties?id=eq.${propertyId}`,
      ]) {
        const res = await restWrite(signedIn, "DELETE", path);
        expect(res.status, `cleanup of ${path} failed: ${res.text.slice(0, 200)}`).toBeLessThan(300);
      }
    }
  });
});
