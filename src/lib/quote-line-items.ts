import { supabase } from "@/integrations/supabase/client";

/**
 * One line as the quote editors build it. The quote id is not part of it: the
 * helper writes the id it was given onto every row, so a line can only ever
 * land on the quote being replaced. The columns are listed out in the insert
 * below, rather than passed through, so `npm run schema:audit` can check them.
 */
export interface QuoteLineFields {
  description: string;
  quantity: number;
  unit_amount: number;
  amount: number;
  sort_order: number;
  product_id: string | null;
}

const LINES_TWICE =
  "The new lines were saved but the old ones couldn't be removed, so the quote may show its lines twice. Open it and save again.";
const NO_PERMISSION = "You don't have permission to change this quote's lines.";

/**
 * Replace every line on a quote with `rows`, never leaving it with none.
 *
 * QT-10. The quote page's editor deleted all of a quote's lines (without
 * checking the result) and then inserted the new set. When the insert failed,
 * a dropped connection say, the customer's quote had no lines while its total
 * still described them. So the order is reversed here: the new rows go in
 * first, and only once they exist are the OLD rows removed, by the ids read
 * before the insert. Nothing references quote_line_items ids and nothing makes
 * (quote_id, sort_order) unique, so both sets can exist for a moment.
 *
 * If the old rows cannot be removed (an error, or RLS deleting nothing, which
 * PostgREST reports as a success with no rows), the new rows are taken back out
 * so the quote is exactly as it was, and the caller gets the error. But an
 * error from the removal is not proof that nothing was removed: a gateway
 * timeout or a lost response can arrive after PostgREST committed the delete.
 * Undoing then would take the new lines out too and empty the quote, which is
 * the very failure this exists to prevent. So the helper reads the quote's
 * lines again first and undoes only while an old line is verifiably still
 * there. If that read fails as well it undoes nothing, and says the lines may
 * show twice.
 *
 * What this is NOT is a transaction. A connection that drops after the insert
 * (or loses the insert's response) leaves both sets on the quote: its lines
 * show twice, with an error on screen, instead of vanishing. Visible and
 * fixable by saving again, since the next save reads every current id, which
 * is the better of the two ways to fail. Making it atomic needs an RPC and a
 * migration.
 */
export async function replaceQuoteLineItems(quoteId: string, rows: QuoteLineFields[]): Promise<void> {
  const { data: before, error: readErr } = await supabase
    .from("quote_line_items")
    .select("id")
    .eq("quote_id", quoteId);
  if (readErr) throw new Error("Could not read this quote's lines; nothing was changed.");
  const oldIds = (before ?? []).map((r) => r.id);

  let newIds: string[] = [];
  if (rows.length > 0) {
    // A failure here leaves the old lines untouched.
    const { data: added, error: addErr } = await supabase
      .from("quote_line_items")
      .insert(
        rows.map((r) => ({
          quote_id: quoteId,
          description: r.description,
          quantity: r.quantity,
          unit_amount: r.unit_amount,
          amount: r.amount,
          sort_order: r.sort_order,
          product_id: r.product_id,
        })),
      )
      .select("id");
    if (addErr) throw new Error(addErr.message);
    newIds = (added ?? []).map((r) => r.id);
  }

  if (oldIds.length === 0) return;

  const { data: removed, error: removeErr } = await supabase
    .from("quote_line_items")
    .delete()
    .eq("quote_id", quoteId)
    .in("id", oldIds)
    .select("id");
  // Fewer rows than asked (but some) only happens when someone else removed a
  // line at the same moment; the old set is gone either way, so that stands.
  if (!removeErr && removed && removed.length > 0) return;

  // Look before undoing: the removal may have landed even though it errored.
  const { data: after, error: recheckErr } = await supabase
    .from("quote_line_items")
    .select("id")
    .eq("quote_id", quoteId);
  if (recheckErr) {
    console.error("[quote-line-items] could not confirm whether the old lines were removed", {
      quoteId,
      removeError: removeErr,
      recheckError: recheckErr,
    });
    if (newIds.length > 0) throw new Error(LINES_TWICE);
    throw new Error(removeErr?.message ?? NO_PERMISSION);
  }
  const stillThere = new Set((after ?? []).map((r) => r.id));
  // The old lines are gone (the removal's answer was lost, or another save took
  // them), so the new lines are the quote's lines and nothing is wrong.
  if (!oldIds.some((oldId) => stillThere.has(oldId))) return;

  // An old line is verifiably still on the quote, so taking the new ones back
  // out cannot leave it empty.
  if (newIds.length > 0) {
    const { data: undone, error: undoErr } = await supabase
      .from("quote_line_items")
      .delete()
      .eq("quote_id", quoteId)
      .in("id", newIds)
      .select("id");
    if (undoErr || !undone || undone.length !== newIds.length) {
      console.error("[quote-line-items] old lines kept and new lines could not be removed", {
        quoteId,
        removeError: removeErr,
        undoError: undoErr,
      });
      throw new Error(LINES_TWICE);
    }
  }
  throw new Error(removeErr?.message ?? NO_PERMISSION);
}
