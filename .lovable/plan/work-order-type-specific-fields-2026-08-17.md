# Work Order Type-Specific Fields

Add configurable data fields to work orders that appear only for the selected work order type (e.g. 10 fields for Plaster and Tile Inspection).

## How it works

1. In Settings > Custom Fields, a new **Work Orders** tab appears alongside Locations, Customers, and Visits.
2. When creating a field there, you pick which work order types it applies to (Service Call, New Client Pool Inspection, Paid Pool Inspection, Plaster and Tile Inspection, Repair, Pool Startup). Leave empty = applies to all types.
3. On a work order, a "Type Details" section renders the matching fields for that work order's type, using the existing field types (text, long text, number, decimal, currency, date, date & time, yes/no, single select, multi select, user).
4. Required fields are marked with a red asterisk and block save when empty.
5. Changing a work order's type swaps the visible field set; answers entered for other types are kept but hidden.

Not included for now: CSV export columns and client-facing report rendering.

## Technical details

- Extend the `custom_field_entity` enum with `request`.
- Add `applies_to_types text[]` to `custom_field_definitions` (null/empty = all types); values match `requests.request_type` strings.
- Reuse `custom_field_values` with `entity_id = requests.id`; add request-scoped RLS policies matching existing work order access rules, plus grants.
- `src/components/admin/AdminCustomFields.tsx`: add the `request` entity tab and an "Applies to work order types" multi-select shown only for that entity.
- New `src/components/WorkOrderCustomFields.tsx`: renders and saves the field set for a given request id + type; slotted into `src/pages/RequestDetail.tsx` above Work Order Notes, matching the current condensed card styling.
- `src/pages/RequestCreate.tsx`: render the same fields under the type selector so they can be filled at creation; values written after the request insert.
- Move `REQUEST_TYPE_CONFIG` out of `RequestCreate.tsx` into a shared module so the admin UI and detail page read the same type list.