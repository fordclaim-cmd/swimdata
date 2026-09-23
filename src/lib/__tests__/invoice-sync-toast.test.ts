import { describe, expect, it } from "vitest";
import { syncResultToast } from "../invoice-sync-toast";

// IP-39. Sync Status toasted "Status synced" whatever manage-invoices answered,
// including for an invoice with no Stripe link, where the sync reads nothing and
// writes nothing.
describe("syncResultToast", () => {
  it("an invoice not linked to Stripe has nothing to sync", () => {
    expect(
      syncResultToast({ status: "sent", synced: false, message: "This invoice is not linked to Stripe, so there is nothing to sync." }),
    ).toEqual({
      title: "Nothing to sync",
      description: "This invoice is not linked to Stripe, so there is nothing to sync.",
    });
  });

  it("reads the undeployed function's no-link answer, which has neither flag, the same way", () => {
    expect(syncResultToast({ status: "sent", message: "No payment provider linked" })).toEqual({
      title: "Nothing to sync",
      description: "No payment provider linked",
    });
  });

  it("a sync that took Stripe's amounts but kept the status says so", () => {
    expect(
      syncResultToast({ status_synced: false, message: "Amounts synced from Stripe; status left unchanged." }),
    ).toEqual({ title: "Synced with Stripe", description: "Amounts synced from Stripe; status left unchanged." });
  });

  it("a full sync says the status was synced", () => {
    expect(syncResultToast({ status_synced: true })).toEqual({ title: "Status synced" });
  });

  it("no answer at all claims nothing", () => {
    expect(syncResultToast(null)).toEqual({
      title: "Nothing to sync",
      description: "This invoice is not linked to Stripe, so there is nothing to sync.",
    });
  });
});
