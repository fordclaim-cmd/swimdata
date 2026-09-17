import { describe, expect, it } from "vitest";
import {
  SUBSCRIPTION_INVITE_TYPE,
  enrollmentFields,
  enrollmentFromCheckout,
  monthlyServiceLookupKey,
  reusableMonthlyPrice,
  subscriptionMonthlyCents,
  subscriptionPeriod,
  toSubStatus,
} from "../../../supabase/functions/_shared/subscription-enrollment";

/**
 * A MONTHLY-BILLING ENROLLMENT IS RECORDED WHEN IT HAPPENS, FOR THE TENANT IT BELONGS TO (IP-06).
 *
 * The invite link manage-invoices sends a homeowner is a Stripe Checkout
 * session in subscription mode. Only save_subscription_result ever recorded
 * the enrollment, and only Payments.tsx called it, for a signed-in office user
 * landing on the office page the session returned to. A homeowner never lands
 * there, so their enrollment billed monthly at Stripe and never appeared in
 * the CRM. Every save also created a new Product and Price.
 *
 * And the pinned 2025-08-27.basil API moved current_period_start/end from the
 * Subscription onto its items, so `new Date(sub.current_period_start * 1000)`
 * threw RangeError in every writer, after Stripe had already started billing.
 *
 * The webhook records the enrollment now, through these decisions.
 */

const SEC = 1_790_000_000;
const without = (o: Record<string, string>, key: string): Record<string, string> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
const iso = (s: number) => new Date(s * 1000).toISOString();

describe("toSubStatus", () => {
  it("maps all eight Stripe subscription statuses onto the four this schema has", () => {
    expect(toSubStatus("active")).toBe("active");
    expect(toSubStatus("trialing")).toBe("active");
    expect(toSubStatus("past_due")).toBe("past_due");
    expect(toSubStatus("unpaid")).toBe("past_due");
    expect(toSubStatus("incomplete")).toBe("past_due");
    expect(toSubStatus("incomplete_expired")).toBe("cancelled");
    expect(toSubStatus("canceled")).toBe("cancelled");
    expect(toSubStatus("paused")).toBe("paused");
    expect(toSubStatus("something_new")).toBeNull();
    expect(toSubStatus(null)).toBeNull();
  });
});

describe("subscriptionPeriod", () => {
  it("reads the period from the items, where the basil API keeps it", () => {
    const sub = { status: "active", items: { data: [{ current_period_start: SEC, current_period_end: SEC + 2_592_000 }] } };
    expect(subscriptionPeriod(sub)).toEqual({ start: iso(SEC), end: iso(SEC + 2_592_000) });
  });

  it("gives nulls rather than throwing when there is no period anywhere", () => {
    const sub = { status: "active", items: { data: [{}] } } as Record<string, unknown>;
    // What the handlers wrote before, and why nothing was recorded.
    expect(() => new Date((sub as { current_period_start?: number }).current_period_start! * 1000).toISOString()).toThrow(
      RangeError,
    );
    expect(subscriptionPeriod(sub)).toEqual({ start: null, end: null });
    expect(subscriptionPeriod({})).toEqual({ start: null, end: null });
  });

  it("still reads the older top-level shape", () => {
    expect(subscriptionPeriod({ current_period_start: SEC, current_period_end: SEC + 10 })).toEqual({
      start: iso(SEC),
      end: iso(SEC + 10),
    });
  });
});

describe("subscriptionMonthlyCents and enrollmentFields", () => {
  it("sums each item's price times quantity", () => {
    const sub = {
      items: {
        data: [
          { price: { id: "price_a", unit_amount: 15_000 }, quantity: 1 },
          { price: { id: "price_b", unit_amount: 2_500 }, quantity: 2 },
        ],
      },
    };
    expect(subscriptionMonthlyCents(sub, 1)).toBe(20_000);
  });

  it("falls back to the invite's amount when the items carry no price", () => {
    expect(subscriptionMonthlyCents({ items: { data: [] } }, 12_500)).toBe(12_500);
    expect(subscriptionMonthlyCents({}, 12_500)).toBe(12_500);
    expect(subscriptionMonthlyCents({ items: { data: [{ price: { unit_amount: null } }] } }, 12_500)).toBe(12_500);
  });

  it("builds the row: status mapped, monthly, price and period from the subscription", () => {
    const sub = {
      status: "active",
      items: { data: [{ price: { id: "price_a", unit_amount: 15_000 }, quantity: 1, current_period_start: SEC, current_period_end: SEC + 5 }] },
    };
    expect(enrollmentFields(sub, 9_999)).toEqual({
      status: "active",
      amount: 15_000,
      interval: "month",
      stripe_price_id: "price_a",
      current_period_start: iso(SEC),
      current_period_end: iso(SEC + 5),
    });
  });

  it("an unknown status is recorded as past_due, never guessed active", () => {
    expect(enrollmentFields({ status: "something_new" }, 5_000)).toMatchObject({
      status: "past_due",
      amount: 5_000,
      interval: "month",
      stripe_price_id: null,
      current_period_start: null,
      current_period_end: null,
    });
  });
});

describe("the reusable monthly Price", () => {
  const key = monthlyServiceLookupKey("loc-1", 15_000);
  const price = (overrides: Record<string, unknown> = {}) => ({
    id: "price_ok",
    active: true,
    currency: "usd",
    unit_amount: 15_000,
    recurring: { interval: "month" },
    product: { id: "prod_1", active: true },
    ...overrides,
  });

  it("the lookup key names the property and the amount", () => {
    expect(key).toBe("monthly_service_loc-1_15000");
  });

  it("reuses an active monthly price whose product is active", () => {
    expect(reusableMonthlyPrice([price()], 15_000)).toBe("price_ok");
  });

  it("does not reuse anything that would fail at Checkout or bill a different amount", () => {
    expect(reusableMonthlyPrice([price({ product: { id: "prod_1", active: false } })], 15_000)).toBeNull();
    expect(reusableMonthlyPrice([price({ product: "prod_1" })], 15_000)).toBeNull();
    expect(reusableMonthlyPrice([price({ active: false })], 15_000)).toBeNull();
    expect(reusableMonthlyPrice([price({ unit_amount: 14_000 })], 15_000)).toBeNull();
    expect(reusableMonthlyPrice([price({ recurring: { interval: "year" } })], 15_000)).toBeNull();
    expect(reusableMonthlyPrice([price({ currency: "cad" })], 15_000)).toBeNull();
    expect(reusableMonthlyPrice([], 15_000)).toBeNull();
  });

  it("skips an unusable price and takes a usable one after it", () => {
    expect(reusableMonthlyPrice([price({ id: "price_bad", product: { active: false } }), price()], 15_000)).toBe("price_ok");
  });
});

describe("enrollmentFromCheckout", () => {
  const metadata = {
    type: SUBSCRIPTION_INVITE_TYPE,
    company_id: "co-1",
    customer_id: "cust-1",
    location_id: "loc-1",
    amount_cents: "15000",
  };
  const session = {
    metadata,
    eventCompanyId: "co-1" as string | null,
    mode: "subscription" as string | null,
    subscriptionId: "sub_1" as string | null,
    stripeCustomerId: "cus_1" as string | null,
  };

  it("records a subscription session started for this tenant", () => {
    expect(enrollmentFromCheckout(session)).toEqual({
      kind: "record",
      companyId: "co-1",
      customerId: "cust-1",
      locationId: "loc-1",
      subscriptionId: "sub_1",
      stripeCustomerId: "cus_1",
    });
  });

  it("refuses an event with no tenant", () => {
    expect(enrollmentFromCheckout({ ...session, eventCompanyId: null }).kind).toBe("refuse");
  });

  it("refuses metadata that does not name this tenant", () => {
    expect(enrollmentFromCheckout({ ...session, metadata: without(metadata, "company_id") }).kind).toBe("refuse");
    expect(enrollmentFromCheckout({ ...session, metadata: { ...metadata, company_id: "co-2" } }).kind).toBe("refuse");
  });

  it("refuses a session that is not a subscription", () => {
    expect(enrollmentFromCheckout({ ...session, mode: "payment" }).kind).toBe("refuse");
  });

  it("refuses a session missing its subscription, customer or property", () => {
    expect(enrollmentFromCheckout({ ...session, subscriptionId: null }).kind).toBe("refuse");
    expect(enrollmentFromCheckout({ ...session, metadata: { ...metadata, customer_id: "" } }).kind).toBe("refuse");
    expect(enrollmentFromCheckout({ ...session, metadata: without(metadata, "location_id") }).kind).toBe("refuse");
  });
});
