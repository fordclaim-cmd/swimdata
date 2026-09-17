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
  /** Cents, as stored. The editors always write a number; a copied line carries what it had. */
  unit_amount: number | null;
  amount: number | null;
  sort_order: number;
  product_id: string | null;
  /**
   * The line's photo as its stored path (quote-images/<company>/<quote>/<file>),
   * or null for none. Written only when set; see insertQuoteLineRows for why.
   */
  image_url?: string | null;
}

/** PostgREST's answer to a write naming a column its schema cache does not have. */
const photoColumnMissing = (error: { code?: string; message?: string }) =>
  error.code === "PGRST204" && (error.message ?? "").includes("image_url");

/**
 * Insert `rows` as the lines of one quote, and return their new ids.
 *
 * QT-19. Both quote editors uploaded a line's photo but wrote its path on no
 * line, because quote_line_items lost its image_url column in baseline_04. The
 * held migration 20260917120000 brings it back. Until that is applied,
 * PostgREST answers an insert naming the column with PGRST204, so a batch that
 * carries a photo is inserted once more without it, and `photosDropped` tells
 * the caller to say so and remove the uploads no line records. A batch with no
 * photo never names the column, so it behaves the same before and after.
 *
 * Nothing may READ image_url by name (a select, filter or order) until the
 * migration is applied: production would refuse it with 42703 for every
 * tenant, and `npm run schema:audit` cannot catch it, because the generated
 * types were edited by hand to carry the column. Reads use select("*"), which
 * returns the key only once the column exists.
 */
export async function insertQuoteLineRows(
  quoteId: string,
  rows: QuoteLineFields[],
): Promise<{ ids: string[]; photosDropped: boolean }> {
  const insertLines = (withPhotos: boolean) =>
    supabase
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
          ...(withPhotos && r.image_url ? { image_url: r.image_url } : {}),
        })),
      )
      .select("id");

  const { data: added, error: addErr } = await insertLines(true);
  if (addErr && photoColumnMissing(addErr) && rows.some((r) => !!r.image_url)) {
    const { data: withoutPhotos, error: retryErr } = await insertLines(false);
    if (retryErr) throw new Error(retryErr.message);
    return { ids: (withoutPhotos ?? []).map((r) => r.id), photosDropped: true };
  }
  if (addErr) throw new Error(addErr.message);
  return { ids: (added ?? []).map((r) => r.id), photosDropped: false };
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
 * migration. Two saves of one quote at once end the same way: both insert,
 * one removes the old lines, and the other finds a stranger's lines beside its
 * own and says so rather than reporting success. The quote page also refuses a
 * second Save while one is running.
 */
export async function replaceQuoteLineItems(quoteId: string, rows: QuoteLineFields[]): Promise<{ photosDropped: boolean }> {
  const { data: before, error: readErr } = await supabase
    .from("quote_line_items")
    .select("id")
    .eq("quote_id", quoteId);
  if (readErr) throw new Error("Could not read this quote's lines; nothing was changed.");
  const oldIds = (before ?? []).map((r) => r.id);

  let newIds: string[] = [];
  // Whether the lines went in without their photos (see insertQuoteLineRows).
  let photosDropped = false;
  if (rows.length > 0) {
    // A failure here leaves the old lines untouched.
    ({ ids: newIds, photosDropped } = await insertQuoteLineRows(quoteId, rows));
  }
  const replaced = { photosDropped };

  if (oldIds.length === 0) return replaced;

  const { data: removed, error: removeErr } = await supabase
    .from("quote_line_items")
    .delete()
    .eq("quote_id", quoteId)
    .in("id", oldIds)
    .select("id");
  // Fewer rows than asked (but some) only happens when someone else removed a
  // line at the same moment; the old set is gone either way, so that stands.
  if (!removeErr && removed && removed.length > 0) return replaced;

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
  if (!oldIds.some((oldId) => stillThere.has(oldId))) {
    // The old lines are gone. When the removal's answer was simply lost, the
    // new lines are all that is left and nothing is wrong. But when another
    // save took them (a double-tap on Save, or a second tab), that save's lines
    // are on the quote beside these ones, every line shown twice against one
    // total, and that is not a success. Neither set is taken out: with no old
    // line to fall back on, the other save undoing its own lines at the same
    // moment could leave the quote with none. Saving again reads every id.
    const newSet = new Set(newIds);
    const others = [...stillThere].filter((lineId) => !newSet.has(lineId));
    if (newIds.length === 0 || others.length === 0) return replaced;
    console.error("[quote-line-items] another save's lines are on the quote beside these", {
      quoteId,
      newIds,
      otherIds: others,
    });
    throw new Error(LINES_TWICE);
  }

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
