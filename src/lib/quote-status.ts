import type { Database } from "@/integrations/supabase/types";
import type { StatusTone } from "@/lib/status-colors";

export type QuoteStatus = Database["public"]["Enums"]["quote_status"];

// KEYED ON THE quote_status ENUM, and shared by the list and the quote page.
// Each page used to keep its own map. They carried `rejected` and
// `changes_requested`, which the enum cannot produce, and lacked `viewed` and
// `declined`, which it produces constantly, so 41 viewed quotes and 25 declined
// ones fell through a `|| statusConfig.draft` fallback and rendered as "Draft".
// A quote the homeowner had already opened looked unsent; a quote they had
// turned down looked like it had never gone out. The list page fixed its copy
// and the quote page kept the old one, so the two disagreed about the same
// quote. Record<QuoteStatus> makes the next enum change a compile error
// instead of a mislabel.
export const QUOTE_STATUS_DISPLAY: Record<QuoteStatus, { label: string; tone: StatusTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  sent: { label: "Awaiting response", tone: "warning" },
  viewed: { label: "Viewed", tone: "info" },
  approved: { label: "Approved", tone: "success" },
  converted: { label: "Converted", tone: "primary" },
  declined: { label: "Declined", tone: "destructive" },
  expired: { label: "Archived", tone: "neutral" },
};

/**
 * The label and tone for a quote's status. A value this map does not know is
 * shown as itself, in a neutral tone, and never as "Draft": calling a quote a
 * draft tells the office it was never sent, which is the one thing a fallback
 * must not claim.
 */
export function quoteStatusDisplay(status: string | null | undefined): { label: string; tone: StatusTone } {
  if (status && Object.prototype.hasOwnProperty.call(QUOTE_STATUS_DISPLAY, status)) {
    return QUOTE_STATUS_DISPLAY[status as QuoteStatus];
  }
  if (!status) return { label: "Unknown", tone: "neutral" };
  const words = status.replace(/_/g, " ");
  return { label: words.charAt(0).toUpperCase() + words.slice(1), tone: "neutral" };
}
