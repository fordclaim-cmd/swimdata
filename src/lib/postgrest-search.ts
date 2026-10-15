/**
 * PostgREST's `or=` is a comma-separated list of filters and reads `,` `(` `)`
 * as grammar, so those characters in a search term change what the query MEANS
 * rather than being searched for; `%` and `*` are both ilike wildcards there.
 * Blank those out. Apostrophes and underscores are deliberately kept — they
 * are safe in an unquoted value (verified against the live tenant) and dropping
 * them would break O'Brien and first_last@… for no gain.
 */
export function sanitizeOrFilterTerm(s: string): string {
  return s.replace(/[,()"\\%*]/g, " ").replace(/\s+/g, " ").trim();
}
