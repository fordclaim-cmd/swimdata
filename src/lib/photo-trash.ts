import { supabase } from "@/integrations/supabase/client";

/**
 * Photos are never hard-deleted. Deleting stamps `deleted_at` / `deleted_by`
 * on `location_photos` and hides the row from every gallery query, so an
 * accidental delete can always be undone (and the storage object is kept).
 */
export async function softDeletePhotos(ids: string[], userId?: string | null) {
  if (!ids.length) return { error: null };
  const { error } = await supabase
    .from("location_photos")
    .update({ deleted_at: new Date().toISOString(), deleted_by: userId ?? null } as any)
    .in("id", ids);
  return { error };
}

export async function restorePhotos(ids: string[]) {
  if (!ids.length) return { error: null };
  const { error } = await supabase
    .from("location_photos")
    .update({ deleted_at: null, deleted_by: null } as any)
    .in("id", ids);
  return { error };
}
