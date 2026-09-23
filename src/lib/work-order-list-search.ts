/**
 * The address a work order list row shows, and the search over it. Pure, so
 * the list and its tests share one reading of both.
 *
 * Typed by shape rather than by the generated row: the list reads its rows
 * through paginateAll<any>, with the client and the property embedded.
 */

export type AddressFields = {
  name?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

export type WorkOrderListRow = {
  title?: string | null;
  work_order_type?: string | null;
  location_override?: AddressFields | null;
  locations?: AddressFields | null;
  customers?: AddressFields | null;
};

/**
 * Address hierarchy for a work order:
 * manual override → linked property → the customer/lead's own address.
 *
 * An override with neither a street nor a name (RouteMap stores only a map
 * position there) falls through to the property.
 */
export function resolveWorkOrderAddress(wo: WorkOrderListRow): AddressFields | null {
  const ov = wo?.location_override;
  if (ov && (ov.address || ov.name)) return ov;
  if (wo?.locations) return wo.locations;
  const c = wo?.customers;
  if (c?.address) return { address: c.address, city: c.city, state: c.state, zip: c.zip };
  return null;
}

/** The Property column's text; '—' when there is no address at all. */
export function formatWorkOrderAddress(loc: AddressFields | null | undefined): string {
  if (!loc) return "—";
  const parts = [loc.address, loc.city, loc.state, loc.zip].filter(Boolean);
  return parts.join(", ");
}

/**
 * Whether a list row matches the search box.
 *
 * Search must find what the Property column shows. It used to look only at a
 * linked property's street, while New Work Order writes the client's address
 * into location_override whenever no pool is picked, so the street printed on
 * those rows found nothing.
 */
export function matchesWorkOrderSearch(wo: WorkOrderListRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const shown = resolveWorkOrderAddress(wo);
  const shownText = shown ? formatWorkOrderAddress(shown) : "";
  return [wo.customers?.name, wo.title, wo.work_order_type, wo.locations?.address, shownText].some(
    (text) => !!text && text.toLowerCase().includes(q),
  );
}
