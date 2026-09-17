/**
 * The work order list's status vocabulary (WO-07).
 *
 * The list's badge map had no entry for 'scheduled' or 'cancelled', although
 * both are work_order_status values anyone can set from the detail page. Both
 * fell back to the 'new' entry and were badged 'Please Select', neither could be
 * picked in the Status filter (it is built from the same map), and 'All' kept
 * cancelled work orders in the active list. These cases pin every stored value
 * to a real label, so a future enum value fails here until it gets one.
 */
import { describe, it, expect } from "vitest";
import { Constants } from "@/integrations/supabase/types";
import { STATUS_BADGE } from "@/lib/status-colors";
import {
  WORK_ORDER_LIST_STATUS,
  inAllWorkOrdersView,
  workOrderListBadge,
  workOrderStatusFilterOptions,
} from "@/lib/work-order-list-status";

describe("work order list status", () => {
  it("has its own entry for every stored status except 'new', which is always split by date", () => {
    for (const status of Constants.public.Enums.work_order_status) {
      if (status === "new") continue;
      expect(Object.prototype.hasOwnProperty.call(WORK_ORDER_LIST_STATUS, status), `no list entry for '${status}'`).toBe(true);
    }
  });

  it("badges scheduled, cancelled, triaged and archived work orders by name", () => {
    expect(workOrderListBadge("scheduled", "scheduled").label).toBe("Scheduled");
    expect(workOrderListBadge("cancelled", "cancelled").label).toBe("Cancelled");
    expect(workOrderListBadge("triaged", "triaged").label).toBe("Triaged");
    expect(workOrderListBadge("closed", "closed").label).toBe("Archived");
    expect(workOrderListBadge("overdue", "new").label).toBe("Overdue");
  });

  it("never labels anything 'Please Select' or 'Assessment complete'", () => {
    for (const entry of Object.values(WORK_ORDER_LIST_STATUS)) {
      expect(entry.label).not.toBe("Please Select");
      expect(entry.label).not.toBe("Assessment complete");
    }
  });

  it("offers Triaged, Scheduled, Cancelled and Archived in the Status filter", () => {
    const labels = workOrderStatusFilterOptions().map((o) => o.label);
    for (const label of ["Triaged", "Scheduled", "Cancelled", "Archived"]) expect(labels).toContain(label);
    expect(labels).not.toContain("Please Select");
    expect(workOrderStatusFilterOptions().map((o) => o.value)).not.toContain("new");
  });

  it("shows an unmapped status as stored, in a neutral badge", () => {
    const badge = workOrderListBadge("assessment_complete", "assessment_complete");
    expect(badge.label).toBe("assessment_complete");
    expect(badge.color).toBe(STATUS_BADGE.neutral);
  });

  it("keeps archived and cancelled work orders out of All", () => {
    expect(inAllWorkOrdersView("closed")).toBe(false);
    expect(inAllWorkOrdersView("cancelled")).toBe(false);
    for (const status of ["triaged", "scheduled", "converted", "overdue", "today", "upcoming", "unscheduled"]) {
      expect(inAllWorkOrdersView(status), status).toBe(true);
    }
  });
});
