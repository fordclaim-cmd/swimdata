/**
 * Single source of truth for SaaS plan pricing.
 * Consumed by the marketing Pricing page and (later) by the
 * create-subscription-checkout edge function via Vercel env mirror.
 * Prices in whole dollars, monthly billing by default.
 */
export interface Plan {
  id: "starter" | "growth";
  name: string;
  monthlyPrice: number; // USD/month when billed monthly
  annualPrice: number; // USD/month-equivalent when billed annually
  blurb: string;
  popular?: boolean;
  features: string[];
}

export const PLANS: Plan[] = [
  {
    id: "starter",
    name: "Starter",
    monthlyPrice: 79,
    annualPrice: 65,
    blurb: "For solo operators and small routes getting organized.",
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
    monthlyPrice: 149,
    annualPrice: 124,
    blurb: "For growing companies running multiple techs.",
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

export const TRIAL_DAYS = 14;

/** Annual per-month price shown on cards. */
export function annualPerMonth(p: Plan): number {
  return p.annualPrice;
}
