/**
 * Fields that identify a physical device. A confirmed change to any of these
 * means a different unit was installed — supersede, never overwrite.
 */
export const IDENTITY_FIELDS = ["brand", "model", "serial_number"] as const;

/** Non-identity fields carried onto a superseding row when not re-confirmed. */
export const CARRIED_FIELDS = [
  "name",
  "equipment_type",
  "horsepower",
  "voltage",
  "amperage",
  "speed_type",
  "size",
  "year",
  "condition",
  "notes",
] as const;

export const WRITABLE_FIELDS = [...IDENTITY_FIELDS, ...CARRIED_FIELDS] as const;

/**
 * Fields this module reasons about that public.equipment has no column for.
 *
 * Migration 20260815141240 adds all seven to public.equipment. Prod's migration
 * history was re-cut on 2026-08-23 and its earliest entry is 20260823150209, so
 * that migration was never replayed and the columns are not there:
 *
 *   MEASURED 2026-08-26, GET /rest/v1/equipment?select=...,equipment_type,...
 *     -> 400 {"code":"42703","message":"column equipment.equipment_type does
 *        not exist"}
 *   the same select without these seven -> 200
 *
 * PostgREST fails the WHOLE statement on one unknown column, so naming any of
 * them killed the audit's very first read. The plan still reasons about all of
 * WRITABLE_FIELDS -- this list only gates what crosses the wire, so when the
 * migration lands, empty this array and the gate opens with nothing else to
 * change.
 *
 * `equipment_type` is the odd one: the normalized table calls that concept
 * `category`, which loadActiveEquipment already reads and the insert already
 * writes. It is unmapped as a *writable field*, not as a concept.
 */
export const UNMAPPED_FIELDS = [
  "equipment_type",
  "horsepower",
  "voltage",
  "amperage",
  "speed_type",
  "size",
  "year",
] as const;

/** The writable fields that public.equipment can actually store today. */
export const PERSISTED_FIELDS = WRITABLE_FIELDS.filter(
  (f) => !(UNMAPPED_FIELDS as readonly string[]).includes(f),
);

export const ACTIVE_STATUS = "active";
export const SUPERSEDED_STATUS = "superseded";