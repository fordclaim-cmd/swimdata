import type { PostgrestError } from "@supabase/supabase-js";

/**
 * Unwraps a Supabase query result and throws on error.
 *
 * Use inside react-query `queryFn`s so failures surface as query errors
 * instead of silently rendering an empty list.
 */
export async function sbData<T>(
  query: PromiseLike<{ data: T | null; error: PostgrestError | null }>,
): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}
