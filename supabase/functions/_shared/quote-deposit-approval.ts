/**
 * APPROVE A QUOTE WHOSE DEPOSIT HAS BEEN PAID (QT-09).
 *
 * The rule is deposit-approval.ts. This is the one read-and-update every
 * online deposit writer runs once its ledger credit has landed:
 *
 *   - stripe-webhook checkout.session.completed (quote_deposit);
 *   - stripe-webhook payment_intent.succeeded (quote_deposit);
 *   - client-portal confirm_deposit_payment, on its fresh and already-recorded
 *     paths.
 *
 * It reads quotes.deposit_paid_cents AFTER the credit, so a redelivery or the
 * second of two writers cannot count one payment twice, and a second partial
 * payment that completes the deposit approves. The UPDATE is a compare-and-set
 * on the statuses a payment may approve from, so an office decision made in
 * between (declined, converted) is never overwritten.
 *
 * Best effort, and it never throws: the money is already on the books when
 * this runs, and an approval failure must not surface as a failed payment.
 * The office can still press Mark Approved.
 *
 * The client is typed from the specifier both callers already import, so this
 * adds nothing new to either function's module graph.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.2";
import { DEPOSIT_APPROVES_FROM, depositApprovesQuote, depositRequiredCents } from "./deposit-approval.ts";

/**
 * @param supabase A SERVICE-ROLE client. Every query here carries company_id itself.
 * @param sender   Who is approving, for log lines only, e.g. "stripe-webhook".
 */
export async function approveQuoteForPaidDeposit(
  supabase: SupabaseClient,
  sender: string,
  opts: { quoteId: string; companyId: string; customerId?: string | null },
): Promise<void> {
  try {
    const query = supabase
      .from("quotes")
      .select("id, status, amount_total, deposit_mode, deposit_type, deposit_value, deposit_paid_cents")
      .eq("id", opts.quoteId)
      .eq("company_id", opts.companyId);
    // The portal also fences on the customer its token resolved to.
    if (opts.customerId) query.eq("customer_id", opts.customerId);
    const { data: quote, error: quoteErr } = await query.maybeSingle();
    if (quoteErr) {
      console.error(`[${sender}] deposit approval: quote ${opts.quoteId} could not be read; NOT approved`, {
        companyId: opts.companyId,
        error: quoteErr,
      });
      return;
    }
    if (!quote) {
      console.error(`[${sender}] deposit approval: quote ${opts.quoteId} not found in company ${opts.companyId}; NOT approved`);
      return;
    }

    if (!depositApprovesQuote(quote)) {
      console.log(
        `[${sender}] quote ${opts.quoteId} not approved by its deposit: status ${quote.status}, ` +
          `${Number(quote.deposit_paid_cents) || 0} of ${depositRequiredCents(quote)} cents paid`,
      );
      return;
    }

    const { data: approved, error: approveErr } = await supabase
      .from("quotes")
      .update({ status: "approved", approved_at: new Date().toISOString() })
      .eq("id", opts.quoteId)
      .eq("company_id", opts.companyId)
      .in("status", [...DEPOSIT_APPROVES_FROM])
      .select("id");
    // Zero rows means the quote moved on between the read and the write, most
    // likely approved by the other deposit writer. Not an error, and not the
    // success an unchecked write would have claimed either.
    if (approveErr) {
      console.error(`[${sender}] deposit approval: UPDATE failed for quote ${opts.quoteId}; NOT approved`, {
        companyId: opts.companyId,
        error: approveErr,
      });
    } else if (!approved || approved.length === 0) {
      console.log(`[${sender}] quote ${opts.quoteId} not approved: it moved on concurrently`);
    } else {
      console.log(`[${sender}] quote ${opts.quoteId} approved: its deposit is paid`);
    }
  } catch (e) {
    console.error(`[${sender}] deposit approval threw for quote ${opts.quoteId}; NOT approved`, e);
  }
}
