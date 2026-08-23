/**
 * Single source of truth for SaaS plan pricing.
 *
 * Consumed by the marketing hero, the Pricing page, the FAQ blocks, the
 * SignupStart picker, and the create-subscription-checkout edge function
 * (which maps planId -> Stripe Price via STRIPE_PRICE_* env vars).
 *
 * There is exactly ONE price per plan here. Before 2026-08-23 the site quoted
 * four different price sets from four files — the hero said "from $39", the
 * cards said $79/$149, and two separate FAQs said $39/$79 and $49/$99. A
 * visitor could not tell what the product cost. Every surface now reads from
 * this file; do not hardcode a price anywhere else.
 *
 * Prices are whole US dollars per month.
 */

export type PlanId = "free" | "starter" | "growth";

export interface Plan {
  id: PlanId;
  name: string;
  /** USD/month billed monthly. 0 for the free tier. */
  price: number;
  /** USD/month-equivalent when billed annually (~17% off). */
  annualPrice: number;
  /** Max active pools (bodies of water). null = unlimited. */
  poolLimit: number | null;
  /** Max staff logins. null = unlimited. */
  userLimit: number | null;
  description: string;
  /** Short sub-line under the plan name on the card. */
  blurb: string;
  popular?: boolean;
  /** True for the tier a visitor lands on by default in the signup picker. */
  defaultChoice?: boolean;
  features: string[];
}

export const plans: Plan[] = [
  {
    id: "free",
    name: "Free",
    price: 0,
    annualPrice: 0,
    poolLimit: 10,
    userLimit: 1,
    description: "For solo operators getting off paper. Free forever, no card.",
    blurb: "Up to 10 pools. 1 login.",
    features: [
      "Up to 10 pools",
      "1 login",
      "Routes & scheduling",
      "Photo documentation",
      "Branded customer service reports",
      "Community support",
    ],
  },
  {
    id: "starter",
    name: "Starter",
    price: 39,
    annualPrice: 32,
    poolLimit: 50,
    userLimit: null,
    description: "For small routes that have outgrown a spreadsheet.",
    blurb: "Up to 50 pools. Unlimited logins.",
    defaultChoice: true,
    features: [
      "Up to 50 pools",
      "Unlimited technician logins",
      "Everything in Free",
      "Invoicing + card autopay",
      "Quotes with deposit collection",
      "Work orders & task assignment",
      "Email support",
    ],
  },
  {
    id: "growth",
    name: "Growth",
    price: 79,
    annualPrice: 65,
    poolLimit: null,
    userLimit: null,
    description: "For growing companies running multiple techs.",
    blurb: "Unlimited pools. Unlimited logins.",
    popular: true,
    features: [
      "Unlimited pools",
      "Unlimited technician logins",
      "Everything in Starter",
      "Route optimization",
      "ACH autopay",
      "Equipment scans & AI photo QA",
      "Priority support",
    ],
  },
];

/** Plans a customer can actually pay for. */
export const paidPlans = plans.filter((p) => p.price > 0);

export const TRIAL_DAYS = 14;

/** The lowest non-zero price, for "starting at" copy. Derived, never hardcoded. */
export const STARTING_AT = Math.min(...paidPlans.map((p) => p.price));

/** Rounded annual saving, for the monthly/annual toggle badge. */
export const ANNUAL_SAVING_PCT = Math.round(
  (1 - paidPlans[0]!.annualPrice / paidPlans[0]!.price) * 100,
);

export function getPlan(id: string | null | undefined): Plan {
  return plans.find((p) => p.id === id) ?? plans[0]!;
}

/** Formatted monthly price, e.g. "$39" or "Free". */
export function priceLabel(p: Plan): string {
  return p.price === 0 ? "Free" : `$${p.price}`;
}

/** Formatted annual per-month price, e.g. "$32" or "Free". */
export function priceLabelAnnual(p: Plan): string {
  return p.annualPrice === 0 ? "Free" : `$${p.annualPrice}`;
}

/** Human-readable cap, e.g. "Up to 50 pools" / "Unlimited pools". */
export function poolLimitLabel(p: Plan): string {
  return p.poolLimit === null ? "Unlimited pools" : `Up to ${p.poolLimit} pools`;
}

/** Is this tenant over the pool cap for its plan? */
export function isOverPoolLimit(planId: string | null | undefined, poolCount: number): boolean {
  const limit = getPlan(planId).poolLimit;
  return limit !== null && poolCount > limit;
}

/** Backwards-compatible alias for any code still reading PLANS. */
export const PLANS = plans;
