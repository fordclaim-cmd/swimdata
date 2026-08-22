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

export const ACTIVE_STATUS = "active";
export const SUPERSEDED_STATUS = "superseded";