/* eslint-disable */
// Fixture: queries the audit CANNOT check statically. Each one must be REPORTED
// as unchecked, never silently skipped -- an unchecked query that prints nothing
// is indistinguishable from a validated one, which is how a guard turns into
// decoration.
//
// EXPECT U_TABLE from-dynamic
// EXPECT U_SELECT visits:select-unresolved
// EXPECT U_WRITE_PAYLOAD visits:insert-unresolved
// EXPECT U_FILTER_COLUMN visits:eq-unresolved
// EXPECT U_FILTER_COLUMN customers:or-unresolved

const supabase: any = null;

export async function dynamicTable(table: string) {
  return await supabase.from(table).select("id");
}

export async function computedSelect(extra: string) {
  return await supabase.from("visits").select(`id, ${extra}`);
}

export async function opaquePayload(row: Record<string, unknown>) {
  return await supabase.from("visits").insert(row);
}

export async function dynamicFilterColumn(column: string, value: string) {
  return await supabase.from("visits").select("id").eq(column, value);
}

export async function computedOr(term: string) {
  return await supabase.from("customers").select("id").or(`name.ilike.%${term}%`);
}
