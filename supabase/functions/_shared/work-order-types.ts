/**
 * THE WORK ORDER TYPES THE OFFICE KNOWS (WO-17).
 *
 * client-portal's create_request stored work_order_type "service", which no
 * office list contains. The /requests Type filter matches exactly, so no option
 * selected a homeowner's request and its badge was blank. The list itself was
 * kept in three copies (Requests, RequestDetail and src/lib/request-types.ts),
 * and the one RequestCreate reads had lost Filter Clean.
 *
 * This is the one list. The portal writes PORTAL_REQUEST_WORK_ORDER_TYPE, since
 * a homeowner does not pick a type and the office triages it. Rows written
 * before that, or seeded with other spellings, are read through
 * canonicalWorkOrderType: an exact match, then a case-insensitive one, then the
 * legacy "service". Anything else is not one of ours and comes back null, so the
 * office shows it as its raw text rather than guessing.
 *
 * It sits under supabase/functions/_shared/ with no imports so that both the
 * Vite app and a Deno function can load it;
 * src/test/edge-money/work-order-types.test.ts tests it.
 */

export const WORK_ORDER_TYPES = [
  "Service Call",
  "New Client Pool Inspection",
  "Paid Pool Inspection",
  "Plaster and Tile Inspection",
  "Repair",
  "Pool Startup",
  "Filter Clean",
] as const;

export type WorkOrderType = (typeof WORK_ORDER_TYPES)[number];

/** The type a homeowner's portal request is filed under. */
export const PORTAL_REQUEST_WORK_ORDER_TYPE: WorkOrderType = "Service Call";

const LEGACY_ALIASES: Record<string, WorkOrderType> = { service: "Service Call" };

/** The listed type a stored value means, or null when it is not one of them. */
export function canonicalWorkOrderType(raw: string | null | undefined): WorkOrderType | null {
  if (typeof raw !== "string") return null;
  const exact = WORK_ORDER_TYPES.find((t) => t === raw);
  if (exact) return exact;
  const folded = raw.trim().toLowerCase();
  if (!folded) return null;
  const loose = WORK_ORDER_TYPES.find((t) => t.toLowerCase() === folded);
  return loose ?? LEGACY_ALIASES[folded] ?? null;
}
