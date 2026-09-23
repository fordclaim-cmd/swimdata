/**
 * WHETHER A PAYMENT METHOD SAVED IN THE PORTAL IS RECORDED FOR THE OFFICE (IP-26, IP-37).
 *
 * Office autopay and Collect Payment read only public.customer_payment_methods.
 * The portal wallet confirmed a SetupIntent and only toasted, and a payment made
 * with "Save payment method" ticked kept the method at Stripe and nowhere else,
 * although the wallet tells the homeowner that saving lets the company pay
 * future invoices automatically. client-portal now writes the row, and every
 * decision about whether to is here:
 *
 *   - walletSetupIntentDecision: the wallet records only its own SetupIntent
 *     (metadata.source client_portal_wallet), minted for this portal customer,
 *     once it has succeeded with a Stripe customer and a method on it.
 *   - paymentIntentSaveDecision: a portal payment records its method only when
 *     the homeowner asked to save it (setup_future_usage) and the payment was
 *     confirmed, which is when the mandate or card consent was given: succeeded,
 *     or a bank debit still processing.
 *   - savedMethodRecordable: only a card or a US bank account, attached to the
 *     Stripe customer the intent names. The office treats every payment_type
 *     other than "card" as a bank payment (no card surcharge, booked as ACH), so
 *     a Link or Cash App method would be charged and booked wrongly; and the
 *     wallet lists and removes only these two types, so the homeowner could
 *     never see or remove any other. A method attached to no customer, or to
 *     another one, cannot be charged by the office at all.
 *
 * Rows are written with autopay off and not the default. The office switches
 * autopay on (toggle_autopay); a homeowner saving a card is not consent to be
 * charged on a schedule the office has not set up.
 *
 * It sits under supabase/functions/_shared/ with no imports, so it is tested
 * from src/test/edge-money/portal-saved-method.test.ts, and
 * portal-saved-method-wiring.test.ts holds client-portal to calling it.
 */

/** The method types the wallet can list and remove, and the office can surcharge and book correctly. */
export const PORTAL_SAVABLE_METHOD_TYPES = ["card", "us_bank_account"] as const;

/** A Stripe reference as the API returns it: an id string, an expanded object, or nothing. */
export function stripeObjectId(ref: unknown): string | null {
  if (typeof ref === "string") return ref || null;
  if (ref && typeof ref === "object") {
    const id = (ref as { id?: unknown }).id;
    return typeof id === "string" && id ? id : null;
  }
  return null;
}

export type SaveDecision =
  | { kind: "record"; stripeCustomerId: string; paymentMethodId: string }
  | { kind: "not_yet"; status: string }
  | { kind: "incomplete" };

export type WalletSetupIntentDecision = SaveDecision | { kind: "refused"; reason: "wrong_source" | "wrong_customer" };

interface SetupIntentLike {
  id?: string;
  status?: string | null;
  customer?: unknown;
  payment_method?: unknown;
  metadata?: Record<string, string | undefined> | null;
}

/** Whether record_saved_method may record the method on this wallet SetupIntent for this portal customer. */
export function walletSetupIntentDecision(si: SetupIntentLike, customerId: string): WalletSetupIntentDecision {
  if (si.metadata?.source !== "client_portal_wallet") return { kind: "refused", reason: "wrong_source" };
  if (si.metadata?.customer_id !== customerId) return { kind: "refused", reason: "wrong_customer" };
  if (si.status !== "succeeded") return { kind: "not_yet", status: si.status || "unknown" };
  const stripeCustomerId = stripeObjectId(si.customer);
  const paymentMethodId = stripeObjectId(si.payment_method);
  if (!stripeCustomerId || !paymentMethodId) return { kind: "incomplete" };
  return { kind: "record", stripeCustomerId, paymentMethodId };
}

export type PaymentIntentSaveDecision = SaveDecision | { kind: "not_saved" };

interface PaymentIntentLike {
  id?: string;
  status?: string | null;
  setup_future_usage?: string | null;
  customer?: unknown;
  payment_method?: unknown;
}

/** Whether a confirmed portal payment carries a method the homeowner asked to save. */
export function paymentIntentSaveDecision(pi: PaymentIntentLike): PaymentIntentSaveDecision {
  if (!pi.setup_future_usage) return { kind: "not_saved" };
  if (pi.status !== "succeeded" && pi.status !== "processing") return { kind: "not_yet", status: pi.status || "unknown" };
  const stripeCustomerId = stripeObjectId(pi.customer);
  const paymentMethodId = stripeObjectId(pi.payment_method);
  if (!stripeCustomerId || !paymentMethodId) return { kind: "incomplete" };
  return { kind: "record", stripeCustomerId, paymentMethodId };
}

export interface SavedMethodDetails {
  payment_type: (typeof PORTAL_SAVABLE_METHOD_TYPES)[number];
  brand: string | null;
  last4: string | null;
  exp_month: number | null;
  exp_year: number | null;
}

export type SavedMethodRecordable =
  | { kind: "record"; details: SavedMethodDetails }
  | { kind: "unsupported_type"; type: string }
  | { kind: "not_attached" };

interface PaymentMethodLike {
  id?: string;
  type?: string | null;
  customer?: unknown;
  card?: { brand?: string | null; last4?: string | null; exp_month?: number | null; exp_year?: number | null } | null;
  us_bank_account?: { bank_name?: string | null; last4?: string | null } | null;
}

/**
 * Whether this retrieved PaymentMethod may be written to customer_payment_methods
 * for this Stripe customer, and the columns to write. The columns are the ones
 * stripe-webhook's checkout save and manage-invoices already write.
 */
export function savedMethodRecordable(pm: PaymentMethodLike, stripeCustomerId: string): SavedMethodRecordable {
  const type = pm.type;
  if (type !== "card" && type !== "us_bank_account") return { kind: "unsupported_type", type: type || "unknown" };
  if (stripeObjectId(pm.customer) !== stripeCustomerId) return { kind: "not_attached" };
  return {
    kind: "record",
    details: {
      payment_type: type,
      brand: pm.card?.brand || pm.us_bank_account?.bank_name || null,
      last4: pm.card?.last4 || pm.us_bank_account?.last4 || null,
      exp_month: pm.card?.exp_month || null,
      exp_year: pm.card?.exp_year || null,
    },
  };
}
