/**
 * Seeding a work order's custom field card from its stored values. Pure, so
 * the card and its tests share one reading of a stored row.
 */

/** A custom_field_values row, as the card selects it. */
export type StoredFieldValue = {
  field_id: string;
  value_text: string | null;
  value_number: number | null;
  value_boolean: boolean | null;
  value_date: string | null;
  value_datetime: string | null;
  value_json: unknown;
};

/** What seeding needs of a definition; RequestFieldDef has it. */
type FieldDefShape = { id: string; field_type: string };

/** The form value a stored row holds for a definition of this type. */
export function storedFieldValue(def: FieldDefShape, row: StoredFieldValue): unknown {
  switch (def.field_type) {
    case "number":
    case "decimal":
    case "currency":
      return row.value_number ?? "";
    case "boolean":
      return row.value_boolean ?? false;
    case "date":
      return row.value_date ?? "";
    case "datetime":
      return row.value_datetime ? String(row.value_datetime).slice(0, 16) : "";
    case "multi_select":
      return Array.isArray(row.value_json) ? row.value_json : [];
    default:
      return row.value_text ?? "";
  }
}

/**
 * The form's values: a copy of the defaults with each stored value laid over
 * its definition. No rows, because the read is still pending, failed, or found
 * nothing saved, gives the defaults.
 */
export function applyStoredFieldValues(
  defs: readonly FieldDefShape[],
  defaults: Record<string, unknown>,
  rows: readonly StoredFieldValue[] | undefined,
): Record<string, unknown> {
  const next = { ...defaults };
  if (!rows) return next;
  for (const def of defs) {
    const row = rows.find((r) => r.field_id === def.id);
    if (row) next[def.id] = storedFieldValue(def, row);
  }
  return next;
}
