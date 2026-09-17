/**
 * WHICH INVOICES MAY BE WRITTEN OFF AS BAD DEBT.
 *
 * IP-41. write_off refused only an invoice with nothing left to pay and a void
 * one, and answered an invoice already written off as done. Everything else
 * with a balance was booked as a loss. That took in a draft that was never sent
 * to anyone (the e2e run wrote off an $86 draft), and a fully refunded invoice
 * too: invoiceAfterRefund (refund-ledger.ts) keeps amount_due when it takes the
 * refund off amount_paid, so a refunded invoice still shows a balance. A paid
 * row with a balance, or a status this code does not know, went the same way.
 *
 * A write-off says the customer was asked for real money and it will not be
 * collected. So only the statuses the product already treats as owed are
 * written off: PAYABLE_INVOICE_STATUSES (sent, partial, partially_refunded),
 * and only while something is left to pay. The rest are refused:
 *
 *   - draft: never sent, so nobody owes it. Void or delete it instead.
 *   - void: the invoice should never have existed.
 *   - refunded: the money went back on purpose. That is a refund, not a loss,
 *     and CollectPayment.tsx and the portal already treat it as closed with
 *     nothing to collect. If the owner ever wants refunded invoices written
 *     off, this is the one line to change.
 *   - paid, or no balance: nothing is owed.
 *   - anything else, including a missing status: refused rather than guessed.
 *
 * No screen offered a write-off for any of the refused statuses (InvoiceDetail
 * shows Write Off only on a sent or part-paid invoice with a balance), so this
 * changes what a direct call can do, not what the office sees.
 *
 * It imports only invoice-payable.ts, which has no imports, like
 * invoice-send.ts, so src/test/edge-money/invoice-write-off.test.ts can test it
 * directly.
 */

import { isPayableInvoiceStatus } from "./invoice-payable.ts";

export type WriteOffDecision =
  | { kind: "write_off"; outstandingCents: number }
  | { kind: "already" }
  | {
    kind: "refuse";
    code: "not_sent" | "void" | "refunded" | "nothing_owed" | "not_writable";
    message: string;
  };

export function invoiceWriteOffDecision(inv: {
  status: string | null | undefined;
  amount_due: number | null | undefined;
  amount_paid: number | null | undefined;
}): WriteOffDecision {
  const status = inv.status;
  // A retry or a double press lands here once the first one has written it off.
  if (status === "bad_debt") return { kind: "already" };
  if (status === "draft") {
    return {
      kind: "refuse",
      code: "not_sent",
      message:
        "This invoice is still a draft and was never sent, so there is no debt to write off. Void or delete it instead.",
    };
  }
  if (status === "void") {
    return { kind: "refuse", code: "void", message: "This invoice was voided, so there is no debt to write off." };
  }
  if (status === "refunded") {
    return {
      kind: "refuse",
      code: "refunded",
      message: "Every payment on this invoice was refunded, so nothing is owed on it to write off.",
    };
  }
  const outstanding = Math.round(Number(inv.amount_due) || 0) - Math.round(Number(inv.amount_paid) || 0);
  if (status === "paid" || (isPayableInvoiceStatus(status) && outstanding <= 0)) {
    return { kind: "refuse", code: "nothing_owed", message: "Nothing to write off — this invoice is fully paid." };
  }
  if (!isPayableInvoiceStatus(status)) {
    return { kind: "refuse", code: "not_writable", message: "This invoice can't be written off in its current state." };
  }
  return { kind: "write_off", outstandingCents: outstanding };
}
