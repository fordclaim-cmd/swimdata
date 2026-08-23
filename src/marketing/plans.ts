/**
 * Single source of truth for SaaS plan pricing.
 * Consumed by the marketing Pricing page, the SignupStart picker, and (later)
 * the create-subscription-checkout edge function via Vercel env mirror.
 *
 * Note: the public marketing pages reference Starter at $39/mo and Growth at
 * $79/mo — the "from" prices customers see. The full-plan prices below (with
 * annual discounting) are what's shown per-plan in the picker.
 *
 * Prices in whole dollars, monthly billing by default.
 */

/* Public-facing "from" prices shown on hero / pricing teaser. */
export const PRICE_FROM = { starter: 39, growth: 79 } as const;

export interface Plan {
  id: "starter" | "growth";
  name: string;
  price: number;       // USD/month when billed monthly
  annualPrice: number;  // USD/month-equivalent when billed annually
  description: string;
  blurb: string;        // short sub-line
  popular?: boolean;
  features: string[];
}

export const plans: Plan[] = [
  {
    id: "starter",
    name: "Starter",
    price: 79,
    annualPrice: 65,
    description: "For solo operators and small routes getting organized.",
    blurb: "Up to 50 active customers. 1 technician login.",
    features: [
      "Up to 50 active customers",
      "1 technician login",
      "Routes & scheduling",
      "Invoicing + card autopay",
      "Branded customer service reports",
      "Photo documentation",
      "Email support",
    ],
  },
  {
    id: "growth",
    name: "Growth",
    price: 149,
    annualPrice: 124,
    description: "For growing companies running multiple techs.",
    blurb: "Unlimited customers. Unlimited tech logins.",
    popular: true,
    features: [
      "Unlimited customers",
      "Unlimited technician logins",
      "Everything in Starter",
      "Route optimization",
      "Quotes with deposit collection",
      "ACH autopay",
      "Work orders & task assignment",
      "Priority support",
    ],
  },
];

/* Backwards-compatible alias for any code still reading PLANS. */
export const PLANS = plans;

export const TRIAL_DAYS = 14;

/** Annual per-month price shown on cards. */
export function annualPerMonth(p: Plan): number {
  return p.annualPrice;
}

/** Formatted monthly price for display, e.g. "$79" or "Free". */
export function priceLabel(p: Plan): string {
  return p.price === 0 ? "Free" : `$${p.price}`;
}

/** Formatted annual per-month price, e.g. "$65". */
export function priceLabelAnnual(p: Plan): string {
  return `$${p.annualPrice}`;
}
