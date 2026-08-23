import { useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Check } from "lucide-react";
import { MarketingLayout } from "./MarketingLayout";
import { plans, priceLabel, priceLabelAnnual, ANNUAL_SAVING_PCT, TRIAL_DAYS } from "./plans";
import { Button } from "@/components/ui/button";

const CANONICAL = "https://www.onepolerapp.com/pricing";

export default function Pricing() {
  const [annual, setAnnual] = useState(false);

  return (
    <MarketingLayout>
      <Helmet>
        <title>Pricing — OnePolerApp</title>
        <meta
          name="description"
          content="Simple pricing for pool service companies. Start your free trial — no credit card required."
        />
        <link rel="canonical" href={CANONICAL} />
      </Helmet>

      <section className="py-16 md:py-20">
        <div className="mx-auto max-w-5xl px-4 text-center">
          <h1 className="text-4xl font-extrabold tracking-tight">Simple pricing</h1>
          <p className="mt-4 text-lg text-slate-600">
            Free forever up to 10 pools. Paid plans start with a {TRIAL_DAYS}-day free trial —
            no credit card required.
          </p>

          <div className="mt-8 inline-flex items-center gap-3 rounded-full border bg-slate-50 p-1 text-sm font-medium">
            <button
              className={`rounded-full px-4 py-1.5 ${!annual ? "bg-white shadow" : "text-slate-500"}`}
              onClick={() => setAnnual(false)}
            >
              Monthly
            </button>
            <button
              className={`rounded-full px-4 py-1.5 ${annual ? "bg-white shadow" : "text-slate-500"}`}
              onClick={() => setAnnual(true)}
            >
              Annual <span className="ml-1 rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-700">save ~{ANNUAL_SAVING_PCT}%</span>
            </button>
          </div>

          <div className="mt-10 grid gap-8 md:grid-cols-3">
            {plans.map((plan) => {
              const price = annual ? priceLabelAnnual(plan) : priceLabel(plan);
              const isFree = plan.price === 0;
              return (
                <div
                  key={plan.id}
                  className={`relative rounded-2xl border p-8 text-left ${
                    plan.popular ? "border-sky-600 shadow-lg ring-1 ring-sky-600" : ""
                  }`}
                >
                  {plan.popular && (
                    <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-sky-600 px-3 py-1 text-xs font-semibold text-white">
                      MOST POPULAR
                    </span>
                  )}
                  <h2 className="text-xl font-bold">{plan.name}</h2>
                  <p className="mt-1 text-sm text-slate-500">{plan.blurb}</p>
                  <p className="mt-6">
                    <span className="text-4xl font-extrabold">{price}</span>
                    {!isFree && <span className="text-slate-500">/mo</span>}
                    {annual && !isFree && (
                      <span className="ml-2 text-sm text-slate-400">billed annually</span>
                    )}
                    {isFree && <span className="ml-2 text-sm text-slate-400">forever</span>}
                  </p>
                  <Button
                    className="mt-6 w-full h-11"
                    variant={plan.popular ? "default" : "outline"}
                    asChild
                  >
                    <Link to="/signup">{isFree ? "Start free" : "Start free trial"}</Link>
                  </Button>
                  <ul className="mt-8 space-y-3">
                    {plan.features.map((f) => (
                      <li key={f} className="flex items-start gap-2 text-sm text-slate-700">
                        <Check className="mt-0.5 size-4 shrink-0 text-green-600" />
                        {f}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>

          <p className="mt-10 text-sm text-slate-500">
            Running a large operation or need dedicated infrastructure?{" "}
            <a href="mailto:support@onepolerapp.com" className="font-medium text-sky-700 hover:underline">
              Talk to us about Enterprise
            </a>
          </p>
        </div>
      </section>
    </MarketingLayout>
  );
}
