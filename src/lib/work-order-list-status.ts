import { STATUS_BADGE, STATUS_DOT } from "@/lib/status-colors";

export interface WorkOrderListStatus {
  label: string;
  color: string;
  dot: string;
}

/**
 * The work order list's badges and its Status filter, in filter order.
 *
 * Every stored work_order_status value except 'new' has an entry here, and the
 * Status filter is built from this map, so a status missing here can be
 * neither badged nor filtered. That is how 'scheduled' and 'cancelled' rows
 * came to read 'Please Select': they fell back to the old 'new' entry. 'new'
 * has no entry on purpose. The list always splits it by date into overdue,
 * today, upcoming or unscheduled, so that entry was only ever reached through
 * the fallback.
 *
 * 'scheduled' keeps its own badge and is not folded into Overdue, Today or
 * Upcoming. Those cards count open ('new') work orders by date, and a scheduled
 * work order has already been booked.
 */
export const WORK_ORDER_LIST_STATUS: Record<string, WorkOrderListStatus> = {
  triaged: { label: "Triaged", color: STATUS_BADGE.success, dot: STATUS_DOT.success },
  scheduled: { label: "Scheduled", color: STATUS_BADGE.purple, dot: STATUS_DOT.purple },
  overdue: { label: "Overdue", color: STATUS_BADGE.destructive, dot: STATUS_DOT.destructive },
  today: { label: "Today", color: STATUS_BADGE.warning, dot: STATUS_DOT.warning },
  upcoming: { label: "Upcoming", color: STATUS_BADGE.info, dot: STATUS_DOT.info },
  unscheduled: { label: "Unscheduled", color: STATUS_BADGE.warning, dot: STATUS_DOT.warning },
  converted: { label: "Converted", color: STATUS_BADGE.primary, dot: STATUS_DOT.primary },
  closed: { label: "Archived", color: STATUS_BADGE.neutral, dot: STATUS_DOT.neutral },
  cancelled: { label: "Cancelled", color: STATUS_BADGE.neutral, dot: STATUS_DOT.neutral },
};

/** The Status filter's options after 'All', in the map's order. */
export function workOrderStatusFilterOptions(): Array<{ value: string; label: string }> {
  return Object.entries(WORK_ORDER_LIST_STATUS).map(([value, { label }]) => ({ value, label }));
}

/**
 * The badge for a row: its effective (date-split) status first, then what is
 * stored. A status this map does not know is shown as stored in a neutral
 * badge, never as another status's label.
 */
export function workOrderListBadge(
  effective: string | null | undefined,
  stored: string | null | undefined,
): WorkOrderListStatus {
  return (
    (effective ? WORK_ORDER_LIST_STATUS[effective] : undefined) ??
    (stored ? WORK_ORDER_LIST_STATUS[stored] : undefined) ?? {
      label: stored || effective || "—",
      color: STATUS_BADGE.neutral,
      dot: STATUS_DOT.neutral,
    }
  );
}

/**
 * 'All' means the active work orders. An archived one is found under Status >
 * Archived and a cancelled one under Status > Cancelled.
 */
export function inAllWorkOrdersView(effective: string | null | undefined): boolean {
  return effective !== "closed" && effective !== "cancelled";
}
