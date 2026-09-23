/**
 * What Create Invoice stores in invoices.contract_text (IP-18).
 *
 * The form's Contract / Disclaimer box was never sent, so every invoice printed
 * the company default (document_settings.invoice_contract_disclaimer) whatever
 * the office typed. The column now carries the invoice's own contract: NULL
 * follows the company default, "" means none, anything else is this invoice's.
 *
 * The box is prefilled from the company default by a read that can still be
 * pending, retrying or failed when Save is pressed, and on an edit it can land
 * before or after the invoice itself. So an empty box is not evidence the
 * office wants no contract. Only a contract the office actually changed is
 * stored; an untouched box stores NULL, which is what every invoice did before
 * the column existed, and keeps following the company setting if it changes.
 * Tested in src/lib/__tests__/invoice-contract-text.test.ts.
 */

/**
 * Where the box's text came from:
 *   - "unloaded": nothing has filled it and nobody typed in it;
 *   - "company_default": the company default, after its read succeeded;
 *   - "stored": the invoice's own saved contract (possibly "");
 *   - "typed": the office typed in it.
 */
export type ContractTextOrigin = "unloaded" | "company_default" | "stored" | "typed";

export function contractTextForSave(input: {
  text: string;
  origin: ContractTextOrigin;
  /** undefined: the company default never resolved. null: the company has none. */
  defaultText: string | null | undefined;
  /** The invoice's stored contract_text, when editing one that has its own. */
  storedText: string | null | undefined;
}): string | null {
  const { text, origin, defaultText, storedText } = input;
  if (origin === "unloaded" || origin === "company_default") return null;
  if (origin === "stored") return text;

  // Typed.
  if (storedText == null) {
    // Emptying a box that never showed the default is not a decision to print
    // no contract, so fail safe to the company setting.
    if (defaultText === undefined && text.trim() === "") return null;
    // Typed back to exactly the default: keep following it.
    if (defaultText !== undefined && text === (defaultText ?? "")) return null;
  }
  return text;
}
