import { STATUS_BADGE, STATUS_DOT } from "@/lib/status-colors";
import { WORK_ORDER_TYPES, canonicalWorkOrderType } from "../../supabase/functions/_shared/work-order-types";

export { WORK_ORDER_TYPES, canonicalWorkOrderType };

// Colours per type. The keys come from the shared list (WO-17), which the
// portal writes from too, so a type the office can pick is one it can filter
// and badge.
const TONE: Record<(typeof WORK_ORDER_TYPES)[number], keyof typeof STATUS_BADGE> = {
  "Service Call": "info",
  "New Client Pool Inspection": "success",
  "Paid Pool Inspection": "success",
  "Plaster and Tile Inspection": "purple",
  "Repair": "warning",
  "Pool Startup": "purple",
  "Filter Clean": "cyan",
};

export const REQUEST_TYPE_CONFIG: Record<string, { label: string; color: string; dot: string }> = Object.fromEntries(
  WORK_ORDER_TYPES.map((t) => [t, { label: t, color: STATUS_BADGE[TONE[t]], dot: STATUS_DOT[TONE[t]] }]),
);

export const REQUEST_TYPES = Object.keys(REQUEST_TYPE_CONFIG);

/** The badge config for a stored type, read through its canonical spelling. */
export function requestTypeConfigFor(raw: string | null | undefined): { label: string; color: string; dot: string } | null {
  const t = canonicalWorkOrderType(raw);
  return t ? REQUEST_TYPE_CONFIG[t] : null;
}
