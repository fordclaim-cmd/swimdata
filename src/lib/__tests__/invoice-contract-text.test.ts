import { describe, expect, it } from "vitest";
import { contractTextForSave, type ContractTextOrigin } from "@/lib/invoice-contract-text";

/**
 * WHAT CREATE INVOICE STORES AS THE INVOICE'S CONTRACT / DISCLAIMER (IP-18).
 *
 * invoices.contract_text: NULL follows the company default
 * (document_settings.invoice_contract_disclaimer, which every invoice printed
 * before this column existed), "" means no contract, anything else is this
 * invoice's own. The form's box is prefilled from the company default by a
 * read that can still be pending, retrying or failed when the office saves, so
 * an empty box does not mean "none" unless the office emptied it. Only a
 * contract the office actually changed is stored; everything else keeps
 * following the company setting.
 */

const DEFAULT = "Payment due on receipt. Chemicals are not refundable.";

const save = (text: string, origin: ContractTextOrigin, defaultText: string | null | undefined, storedText: string | null | undefined = null) =>
  contractTextForSave({ text, origin, defaultText, storedText });

describe("contractTextForSave", () => {
  it("a box that never showed a default or a stored contract, and was not typed in, follows the company default", () => {
    for (const text of ["", "anything", DEFAULT]) {
      expect(save(text, "unloaded", undefined), text).toBeNull();
      expect(save(text, "unloaded", DEFAULT), text).toBeNull();
    }
  });

  it("an untouched prefill follows the company default, whatever the default is", () => {
    expect(save(DEFAULT, "company_default", DEFAULT)).toBeNull();
    expect(save("", "company_default", null)).toBeNull();
    expect(save("", "company_default", "")).toBeNull();
  });

  it("the invoice's own stored contract is kept as it is, including none", () => {
    expect(save("Custom terms", "stored", DEFAULT, "Custom terms")).toBe("Custom terms");
    expect(save("", "stored", DEFAULT, "")).toBe("");
  });

  it("typed custom text is the invoice's own", () => {
    expect(save("Custom terms", "typed", DEFAULT)).toBe("Custom terms");
    expect(save("Custom terms", "typed", undefined)).toBe("Custom terms");
  });

  it("typed back to exactly the default follows the default, unless the invoice had its own contract", () => {
    expect(save(DEFAULT, "typed", DEFAULT, null)).toBeNull();
    expect(save(DEFAULT, "typed", DEFAULT, undefined)).toBeNull();
    expect(save(DEFAULT, "typed", DEFAULT, "Older terms")).toBe(DEFAULT);
    expect(save("", "typed", null, null), "a company with no default, box left empty").toBeNull();
  });

  it("emptying a box that showed the default is none; emptying one that never showed it is not", () => {
    expect(save("", "typed", DEFAULT)).toBe("");
    expect(save("  ", "typed", undefined)).toBeNull();
    expect(save("", "typed", undefined)).toBeNull();
    expect(save("", "typed", DEFAULT, "Older terms")).toBe("");
  });

  it("nothing is ever stored while the default never loaded and the box was not typed in", () => {
    for (const origin of ["unloaded", "company_default"] as const) {
      expect(save("", origin, undefined)).toBeNull();
    }
  });
});
