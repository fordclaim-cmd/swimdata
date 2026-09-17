import { describe, expect, it } from "vitest";
import {
  PAYABLE_INVOICE_STATUSES,
  PORTAL_IN_FLIGHT_LIST_CAP,
  SETTLED_PAYMENT_APPLIES_TO,
  heldPaymentNotice,
  isPayableInvoiceStatus,
  officeNotificationAddress,
  portalChargeableCents,
  portalInFlightListCreatedGte,
  portalInvoiceInFlightCents,
  portalInvoiceListGroup,
  portalInvoiceStanding,
  portalPaymentMethods,
  settledPaymentDisposition,
} from "../../../supabase/functions/_shared/invoice-payable";

/**
 * WHICH INVOICES A HOMEOWNER MAY PAY, AND WHERE MONEY THAT ALREADY SETTLED GOES.
 *
 * IP-01: the portal checked an invoice's status in one place, the invoice list.
 * An invoice opened by its ?invoice= link was judged on amount_due - amount_paid
 * alone, and voiding keeps both, so a voided invoice read as open. The page
 * offered Bank and Card, create_payment_intent minted an intent (and wrote a
 * Stripe customer onto the invoice), and confirm_payment and the webhook both
 * credited it and marked the VOID invoice paid.
 *
 * Two decisions live in supabase/functions/_shared/invoice-payable.ts now, and
 * they are deliberately different widths:
 *   - OFFERING payment (portalInvoiceStanding) is narrow;
 *   - APPLYING money that has already settled (settledPaymentDisposition) is
 *     wide, because refusing real money strands it where no office screen
 *     shows it.
 */

const INVOICE_STATUS_ENUM = [
  "draft",
  "sent",
  "partial",
  "paid",
  "void",
  "bad_debt",
  "refunded",
  "partially_refunded",
] as const;

const inv = (status: string | null, amount_due: number | null, amount_paid: number | null) => ({
  status,
  amount_due,
  amount_paid,
});

describe("the shared status lists", () => {
  it("offers payment on sent, partial and partially_refunded only", () => {
    expect([...PAYABLE_INVOICE_STATUSES]).toEqual(["sent", "partial", "partially_refunded"]);
  });

  it("applies settled money to those plus paid, refunded and bad_debt, and never to void or draft", () => {
    expect([...SETTLED_PAYMENT_APPLIES_TO]).toEqual(["sent", "partial", "partially_refunded", "paid", "refunded", "bad_debt"]);
    expect(SETTLED_PAYMENT_APPLIES_TO).not.toContain("void");
    expect(SETTLED_PAYMENT_APPLIES_TO).not.toContain("draft");
  });

  it("isPayableInvoiceStatus matches the list and nothing else", () => {
    for (const s of INVOICE_STATUS_ENUM) {
      expect(isPayableInvoiceStatus(s), s).toBe((PAYABLE_INVOICE_STATUSES as readonly string[]).includes(s));
    }
    for (const s of [null, undefined, "", "overdue", "SENT"]) expect(isPayableInvoiceStatus(s), String(s)).toBe(false);
  });
});

describe("portalInvoiceStanding: what the homeowner is offered", () => {
  it("maps every invoice_status value to a defined standing", () => {
    const kinds = Object.fromEntries(INVOICE_STATUS_ENUM.map((s) => [s, portalInvoiceStanding(inv(s, 5000, 0)).kind]));
    expect(kinds).toEqual({
      draft: "hidden",
      sent: "payable",
      partial: "payable",
      paid: "paid",
      void: "void",
      bad_debt: "closed",
      refunded: "closed",
      partially_refunded: "payable",
    });
  });

  it("IP-01: a voided invoice with a $60.00 balance is void, not payable", () => {
    expect(portalInvoiceStanding(inv("void", 6000, 0))).toEqual({ kind: "void" });
  });

  it("hides a draft with a balance, and closes bad_debt and a fully refunded invoice", () => {
    expect(portalInvoiceStanding(inv("draft", 5000, 0))).toEqual({ kind: "hidden" });
    expect(portalInvoiceStanding(inv("bad_debt", 7000, 0))).toEqual({ kind: "closed", status: "bad_debt" });
    expect(portalInvoiceStanding(inv("refunded", 9000, 0))).toEqual({ kind: "closed", status: "refunded" });
  });

  it("fails closed on a status it does not know, or none at all", () => {
    for (const s of ["overdue", null, ""]) {
      const standing = portalInvoiceStanding(inv(s, 5000, 0));
      expect(standing.kind, String(s)).toBe("closed");
    }
  });

  it("offers exactly the remaining balance in integer cents", () => {
    expect(portalInvoiceStanding(inv("sent", 4000, 0))).toEqual({ kind: "payable", remainingCents: 4000 });
    expect(portalInvoiceStanding(inv("partial", 10000, 4000))).toEqual({ kind: "payable", remainingCents: 6000 });
    expect(portalInvoiceStanding(inv("partially_refunded", 9000, 3000))).toEqual({ kind: "payable", remainingCents: 6000 });
  });

  it("calls a payable status with nothing left paid, and status paid is paid whatever the figures say", () => {
    expect(portalInvoiceStanding(inv("sent", 4000, 4000))).toEqual({ kind: "paid" });
    expect(portalInvoiceStanding(inv("partial", 4000, 4500))).toEqual({ kind: "paid" });
    expect(portalInvoiceStanding(inv("paid", 4000, 1000))).toEqual({ kind: "paid" });
  });

  it("counts null amounts as zero and never returns fractional cents", () => {
    expect(portalInvoiceStanding(inv("sent", null, null))).toEqual({ kind: "paid" });
    expect(portalInvoiceStanding(inv("sent", 5000, null))).toEqual({ kind: "payable", remainingCents: 5000 });
    const s = portalInvoiceStanding(inv("sent", 5000.4, 1000.6));
    expect(s.kind).toBe("payable");
    if (s.kind === "payable") expect(Number.isInteger(s.remainingCents)).toBe(true);
  });
});

describe("portalInvoiceListGroup: where the homeowner's invoice list files an invoice (IP-19)", () => {
  // 2026-09-16T12:00:00Z; "yesterday" and "tomorrow" are due dates either side.
  const now = Date.UTC(2026, 8, 16, 12, 0, 0);
  const yesterday = Date.UTC(2026, 8, 15);
  const tomorrow = Date.UTC(2026, 8, 17);

  it("files a fully refunded invoice under closed, not as money owed", () => {
    expect(portalInvoiceListGroup(inv("refunded", 9000, 0), yesterday, now)).toBe("closed");
    expect(portalInvoiceListGroup(inv("refunded", 9000, 0), null, now)).toBe("closed");
  });

  it("files a written-off invoice under closed even when its due date has passed", () => {
    expect(portalInvoiceListGroup(inv("bad_debt", 7000, 0), yesterday, now)).toBe("closed");
  });

  it("files a part-paid invoice under open, and past due only once its due date has passed", () => {
    expect(portalInvoiceListGroup(inv("partial", 10000, 4000), tomorrow, now)).toBe("open");
    expect(portalInvoiceListGroup(inv("partial", 10000, 4000), null, now)).toBe("open");
    expect(portalInvoiceListGroup(inv("sent", 12000, 0), yesterday, now)).toBe("past_due");
  });

  it("files paid, and a partially refunded invoice with nothing left to pay, under paid", () => {
    expect(portalInvoiceListGroup(inv("paid", 3000, 3000), yesterday, now)).toBe("paid");
    expect(portalInvoiceListGroup(inv("partially_refunded", 9000, 9000), yesterday, now)).toBe("paid");
    expect(portalInvoiceListGroup(inv("partially_refunded", 9000, 3000), tomorrow, now)).toBe("open");
  });

  it("files void and unknown statuses under closed, and leaves a draft out of the list", () => {
    expect(portalInvoiceListGroup(inv("void", 6000, 0), yesterday, now)).toBe("closed");
    expect(portalInvoiceListGroup(inv("overdue", 6000, 0), yesterday, now)).toBe("closed");
    expect(portalInvoiceListGroup(inv(null, 6000, 0), null, now)).toBe("closed");
    expect(portalInvoiceListGroup(inv("draft", 5000, 0), yesterday, now)).toBeNull();
  });

  it("agrees with portalInvoiceStanding on every invoice_status value", () => {
    for (const s of INVOICE_STATUS_ENUM) {
      const standing = portalInvoiceStanding(inv(s, 5000, 0)).kind;
      const group = portalInvoiceListGroup(inv(s, 5000, 0), tomorrow, now);
      const expected = standing === "hidden" ? null : standing === "payable" ? "open" : standing === "paid" ? "paid" : "closed";
      expect(group, s).toBe(expected);
    }
  });
});

describe("portalPaymentMethods: which ways the portal may take payment on an invoice (IP-21)", () => {
  it("offers bank then card when neither switch is set, which is every invoice on production today", () => {
    expect(portalPaymentMethods({ accept_card: null, accept_ach: null })).toEqual(["us_bank_account", "card"]);
    expect(portalPaymentMethods({})).toEqual(["us_bank_account", "card"]);
    expect(portalPaymentMethods({ accept_card: undefined, accept_ach: undefined })).toEqual(["us_bank_account", "card"]);
    expect(portalPaymentMethods({ accept_card: true, accept_ach: true })).toEqual(["us_bank_account", "card"]);
  });

  it("drops only a method switched off explicitly", () => {
    expect(portalPaymentMethods({ accept_card: false, accept_ach: null })).toEqual(["us_bank_account"]);
    expect(portalPaymentMethods({ accept_card: false, accept_ach: true })).toEqual(["us_bank_account"]);
    expect(portalPaymentMethods({ accept_card: true, accept_ach: false })).toEqual(["card"]);
    expect(portalPaymentMethods({ accept_card: null, accept_ach: false })).toEqual(["card"]);
  });

  it("offers nothing when both are switched off", () => {
    expect(portalPaymentMethods({ accept_card: false, accept_ach: false })).toEqual([]);
  });
});

describe("a bank payment still clearing on an invoice (IP-07)", () => {
  const INVOICE = "9ccb3431-72cd-eafa-639a-5f60d92db034";
  const OTHER = "11111111-2222-3333-4444-555555555555";
  const pi = (status: string, amount: number, metadata: Record<string, string> = {}) => ({ status, amount, metadata });

  describe("portalInFlightListCreatedGte: how far back the intent list reaches", () => {
    it("starts a day before the invoice was created, in whole seconds", () => {
      const created = Date.UTC(2026, 7, 1, 9, 30, 15, 750);
      const expected = Math.floor(created / 1000) - 86400;
      expect(portalInFlightListCreatedGte("2026-08-01T09:30:15.750Z")).toBe(expected);
      // PostgREST's own spelling of a timestamptz, microseconds and all.
      expect(portalInFlightListCreatedGte("2026-08-01T09:30:15.750123+00:00")).toBe(expected);
      expect(portalInFlightListCreatedGte("2026-08-01 09:30:15.750123+00")).toBe(expected);
    });

    it("is not a fixed window: an invoice from last year still reaches back to last year", () => {
      const gte = portalInFlightListCreatedGte("2025-06-01T00:00:00Z");
      expect(gte).toBe(Date.UTC(2025, 5, 1) / 1000 - 86400);
    });

    it("answers null, meaning no created filter at all, when there is no usable date", () => {
      for (const v of [null, undefined, "", "not a date"]) expect(portalInFlightListCreatedGte(v), String(v)).toBeNull();
    });
  });

  describe("portalInvoiceInFlightCents: what is already clearing for this invoice", () => {
    it("counts only processing intents for this invoice, by their base amount", () => {
      const intents = [
        pi("processing", 5000, { invoice_id: INVOICE, base_amount_cents: "5000" }),
        pi("processing", 2575, { invoice_id: INVOICE, base_amount_cents: "2500", surcharge_cents: "75" }),
        pi("succeeded", 5000, { invoice_id: INVOICE, base_amount_cents: "5000" }),
        pi("canceled", 5000, { invoice_id: INVOICE, base_amount_cents: "5000" }),
        pi("requires_payment_method", 5000, { invoice_id: INVOICE, base_amount_cents: "5000" }),
        pi("processing", 9000, { invoice_id: OTHER, base_amount_cents: "9000" }),
        pi("processing", 4000, { quote_id: INVOICE, base_amount_cents: "4000" }),
        pi("processing", 7000, { type: "invoice_payment_batch", invoice_id: INVOICE, base_amount_cents: "7000" }),
      ];
      expect(portalInvoiceInFlightCents(INVOICE, intents)).toBe(7500);
    });

    it("falls back to the intent amount when the base is missing or not a positive whole number", () => {
      expect(portalInvoiceInFlightCents(INVOICE, [pi("processing", 3000, { invoice_id: INVOICE })])).toBe(3000);
      expect(portalInvoiceInFlightCents(INVOICE, [pi("processing", 3000, { invoice_id: INVOICE, base_amount_cents: "0" })])).toBe(3000);
      expect(portalInvoiceInFlightCents(INVOICE, [pi("processing", 3000, { invoice_id: INVOICE, base_amount_cents: "12.5" })])).toBe(3000);
      expect(portalInvoiceInFlightCents(INVOICE, [{ status: "processing", amount: 3000, metadata: null }])).toBe(0);
    });

    it("answers integer cents, and zero when nothing is clearing", () => {
      expect(portalInvoiceInFlightCents(INVOICE, [])).toBe(0);
      const n = portalInvoiceInFlightCents(INVOICE, [pi("processing", 1999.6, { invoice_id: INVOICE })]);
      expect(Number.isInteger(n)).toBe(true);
    });

    it("sums a full list, and answers null for one longer than the cap, which was cut short", () => {
      expect(PORTAL_IN_FLIGHT_LIST_CAP).toBe(500);
      const full = Array.from({ length: PORTAL_IN_FLIGHT_LIST_CAP }, (_, i) =>
        i === PORTAL_IN_FLIGHT_LIST_CAP - 1 ? pi("processing", 100, { invoice_id: INVOICE }) : pi("succeeded", 100, { invoice_id: OTHER }),
      );
      expect(portalInvoiceInFlightCents(INVOICE, full)).toBe(100);
      expect(portalInvoiceInFlightCents(INVOICE, [...full, pi("succeeded", 100, { invoice_id: OTHER })])).toBeNull();
    });
  });

  describe("portalChargeableCents: what may be charged now", () => {
    it("charges the balance less what is clearing", () => {
      expect(portalChargeableCents(5000, 0)).toEqual({ kind: "charge", cents: 5000 });
      expect(portalChargeableCents(5000, 2000)).toEqual({ kind: "charge", cents: 3000 });
    });

    it("charges nothing while the whole balance is clearing", () => {
      expect(portalChargeableCents(5000, 5000)).toEqual({ kind: "in_flight", inFlightCents: 5000 });
      expect(portalChargeableCents(5000, 6000)).toEqual({ kind: "in_flight", inFlightCents: 6000 });
    });
  });
});

describe("settledPaymentDisposition: where money that already settled goes", () => {
  const NO_SOURCE = [undefined, null, ""];

  it("applies to every open, paid, refunded and written-off invoice, from the portal and from the office", () => {
    for (const status of ["sent", "partial", "partially_refunded", "paid", "refunded", "bad_debt"]) {
      for (const source of ["client_portal", ...NO_SOURCE]) {
        expect(settledPaymentDisposition({ status, source }), `${status} / ${String(source)}`).toEqual({ kind: "apply" });
      }
    }
  });

  it("holds a payment against a void invoice under every source, naming where it came from", () => {
    expect(settledPaymentDisposition({ status: "void", source: "client_portal" })).toEqual({
      kind: "hold",
      invoiceStatus: "void",
      origin: "customer portal",
    });
    for (const source of NO_SOURCE) {
      expect(settledPaymentDisposition({ status: "void", source })).toEqual({
        kind: "hold",
        invoiceStatus: "void",
        origin: "office autopay charge",
      });
    }
  });

  it("holds a draft only for a portal intent; an office auto_charge on a draft still credits", () => {
    expect(settledPaymentDisposition({ status: "draft", source: "client_portal" })).toEqual({
      kind: "hold",
      invoiceStatus: "draft",
      origin: "customer portal",
    });
    // auto_charge intents carry invoice_id and source "autopay" (none before
    // IP-02). For ACH the webhook is the only writer of that money, so holding
    // it would leave the office's own charge invisible against the draft it was
    // taken for.
    for (const source of [...NO_SOURCE, "autopay"]) {
      expect(settledPaymentDisposition({ status: "draft", source }), String(source)).toEqual({ kind: "apply" });
    }
  });

  it("holds an unreadable or unknown status under every source, so a select that loses `status` fails loud", () => {
    for (const status of [null, undefined, "overdue"]) {
      for (const source of ["client_portal", ...NO_SOURCE]) {
        expect(settledPaymentDisposition({ status, source }).kind, `${String(status)} / ${String(source)}`).toBe("hold");
      }
    }
  });

  it("applies when the invoice already carries this intent, even if it was voided since", () => {
    expect(settledPaymentDisposition({ status: "void", source: "client_portal", creditedByThisIntent: true })).toEqual({
      kind: "apply",
    });
    expect(settledPaymentDisposition({ status: "void", source: "client_portal", creditedByThisIntent: false }).kind).toBe(
      "hold",
    );
  });

  it("refunded is not OFFERED payment but settled money still lands on it", () => {
    expect(portalInvoiceStanding(inv("refunded", 9000, 0)).kind).toBe("closed");
    expect(settledPaymentDisposition({ status: "refunded", source: "client_portal" })).toEqual({ kind: "apply" });
    expect(portalInvoiceStanding(inv("bad_debt", 9000, 0)).kind).toBe("closed");
    expect(settledPaymentDisposition({ status: "bad_debt", source: "client_portal" })).toEqual({ kind: "apply" });
  });
});

describe("heldPaymentNotice", () => {
  // 2026-09-16T15:00:00Z
  const at = Date.UTC(2026, 8, 16, 15, 0, 0) / 1000;
  const base = {
    cents: 6000,
    invoiceStatus: "void",
    origin: "customer portal" as const,
    invoiceNumber: 1025 as string | number | null,
    invoiceId: "9ccb3431-72cd-eafa-639a-5f60d92db034",
    paidAtUnix: at,
  };

  it("formats dollars from integer cents without float arithmetic", () => {
    const amount = (cents: number) => heldPaymentNotice({ ...base, cents }).invoiceNote;
    expect(amount(6000)).toContain("$60.00");
    expect(amount(1999)).toContain("$19.99");
    expect(amount(5)).toContain("$0.05");
    expect(amount(123456)).toContain("$1,234.56");
  });

  it("dates the payment from the intent's own timestamp, in UTC, so both writers produce one string", () => {
    expect(heldPaymentNotice(base).invoiceNote).toContain("2026-09-16");
    // 23:30 in New York on the 15th is the 16th in UTC.
    const lateEvening = Date.UTC(2026, 8, 16, 3, 30, 0) / 1000;
    expect(heldPaymentNotice({ ...base, paidAtUnix: lateEvening }).invoiceNote).toContain("2026-09-16");
    expect(heldPaymentNotice(base)).toEqual(heldPaymentNotice({ ...base }));
  });

  it("tells the homeowner the payment was not applied and why, in customer-safe words", () => {
    const n = heldPaymentNotice(base);
    expect(n.invoiceNote).toBe(
      "Payment of $60.00 received on 2026-09-16 was not applied because this invoice is void. It is held for the office to refund or apply.",
    );
    expect(heldPaymentNotice({ ...base, invoiceStatus: "draft" }).invoiceNote).toContain("because this invoice is a draft.");
    for (const origin of ["customer portal", "office autopay charge"] as const) {
      const note = heldPaymentNotice({ ...base, origin }).invoiceNote;
      expect(note).not.toMatch(/autopay/i);
      expect(note).not.toMatch(/pi_/);
    }
  });

  it("names the invoice by number, or by the start of its id when it has none", () => {
    expect(heldPaymentNotice(base).ledgerNote).toContain("invoice #1025");
    expect(heldPaymentNotice({ ...base, invoiceNumber: null }).ledgerNote).toContain("invoice #9ccb3431 ");
    expect(heldPaymentNotice({ ...base, invoiceNumber: "" }).officeReference).toContain("Invoice #9ccb3431 ");
  });

  it("gives the office the status, where the money came from, and that it is NOT applied", () => {
    const portal = heldPaymentNotice(base);
    expect(portal.officeReference).toContain("(VOID)");
    expect(portal.officeReference).toContain("NOT applied");
    expect(portal.officeReference).toContain("customer portal");
    expect(portal.ledgerNote).toContain("customer portal");
    expect(portal.ledgerNote).toContain("while it was void");
    expect(portal.paymentTypeLabel).toBe("Invoice payment - NOT APPLIED");

    const office = heldPaymentNotice({ ...base, origin: "office autopay charge" });
    expect(office.officeReference).toContain("office autopay charge");
    expect(office.ledgerNote).toContain("office autopay charge");
    expect(office.ledgerNote).not.toContain("customer portal");
  });
});

describe("officeNotificationAddress", () => {
  it("prefers the payment notification address", () => {
    expect(
      officeNotificationAddress({ paymentNotificationEmail: "pay@co.test", companyEmail: "office@co.test", held: false }),
    ).toBe("pay@co.test");
    expect(
      officeNotificationAddress({ paymentNotificationEmail: "pay@co.test", companyEmail: "office@co.test", held: true }),
    ).toBe("pay@co.test");
  });

  it("falls back to the company address only for held money", () => {
    expect(officeNotificationAddress({ paymentNotificationEmail: null, companyEmail: "office@co.test", held: true })).toBe(
      "office@co.test",
    );
    expect(
      officeNotificationAddress({ paymentNotificationEmail: null, companyEmail: "office@co.test", held: false }),
    ).toBeNull();
  });

  it("ignores strings that are not addresses", () => {
    expect(officeNotificationAddress({ paymentNotificationEmail: "none", companyEmail: "office@co.test", held: true })).toBe(
      "office@co.test",
    );
    expect(officeNotificationAddress({ paymentNotificationEmail: "", companyEmail: "n/a", held: true })).toBeNull();
    expect(officeNotificationAddress({ paymentNotificationEmail: null, companyEmail: null, held: true })).toBeNull();
  });
});
