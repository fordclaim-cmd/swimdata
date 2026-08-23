import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { motion } from "framer-motion";
import { PiggyBank, CheckCircle, ChartLine, Sparkle } from "@phosphor-icons/react";
import { MarketingLayout } from "./MarketingLayout";
import { CompareTable, Faq, FinalCta } from "./LandingSections";
import {
  SofiCtaRow,
  SofiSuperpowerTabs,
  SofiBenefitsGrid,
  SofiStatBand,
  SofiTestimonials,
  SofiAwards,
  SofiPressStrip,
} from "./SofiSections";
import { TRIAL_DAYS, PRICE_FROM, plans, priceLabel } from "./plans";

const CANONICAL = "https://www.onepolerapp.com/";

/* ------------------------------------------------------------------ */
/* Sofi-style product mockup (right column of the split hero)          */
/* ------------------------------------------------------------------ */

function ProductMockup() {
  return (
    <motion.div
      initial={{ opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true }}
      transition={{ duration: 0.6, ease: "easeOut" }}
      className="relative w-full max-w-[340px] mx-auto"
          >
            <div className="rounded-[40px] relative bg-sofi-tile p-6 border border-sofi-hairline aspect-[4/5]">
        <motion.div
          animate={{ y: [0, -6, 0] }}
          transition={{ duration: 5, repeat: Infinity, ease: "easeInOut" }}
          className="space-y-4"
        >
          {/* Top card — route summary */}
          <div className="rounded-3xl bg-white p-5 shadow-xl">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-sofi-tile text-sofi-blue">
                <PiggyBank size={18} weight="duotone" />
              </span>
              <div>
                <p className="text-sm font-semibold text-sofi-navy">Route #23</p>
                <p className="text-xs text-sofi-slate">Mon · 14 stops</p>
              </div>
              <span className="ml-auto rounded-full bg-sofi-yellow px-2 py-0.5 text-[11px] font-bold text-sofi-navy">
                On time
              </span>
            </div>
            <div className="mt-4 flex items-baseline gap-1">
              <span className="text-3xl font-extrabold text-sofi-navy">$2,140</span>
              <span className="text-sm text-sofi-slate">/ month billed</span>
            </div>
            <div className="mt-3 h-2 w-full rounded-full bg-sofi-tile">
              <div className="relative w-[78%] h-full rounded-full bg-sofi-blue">
                              <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full bg-sofi-yellow" />
                            </div>
            </div>
          </div>

          {/* Middle card — stop checklist */}
          <div className="rounded-2xl bg-white p-4 border border-sofi-hairline shadow-sm">
            {[
              ["Stops completed", "11 / 14"],
              ["Autopay enrolled", "13 accounts"],
              ["Photos attached", "11"],
              ["Declines", "0 — all clear"],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between py-1.5">
                <span className="flex items-center gap-2 text-sm text-sofi-slate">
                  <CheckCircle size={16} weight="fill" color="#16A34A" />
                  {k}
                </span>
                <span className="text-sm font-semibold text-sofi-navy">{v}</span>
              </div>
            ))}
          </div>

          {/* Bottom card — result highlight */}
          <div className="rounded-2xl bg-sofi-yellow p-4">
            <p className="text-lg font-extrabold text-sofi-navy">Billing time cut 73%</p>
            <p className="flex items-center gap-1.5 text-sm font-medium text-sofi-navy">
              <ChartLine size={15} weight="duotone" /> routes bill themselves by end of day
            </p>
          </div>
        </motion.div>

        {/* Floating badges */}
        <motion.div
          className="absolute -top-4 -right-4"
          animate={{ rotate: [0, 8, 0] }}
          transition={{ duration: 4, repeat: Infinity }}
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-sofi-yellow text-sofi-navy">
            <Sparkle size={20} weight="fill" color="#0A1F3F" />
          </span>
        </motion.div>
        <motion.div
          className="absolute -bottom-4 -left-4"
          animate={{ rotate: [0, -6, 0] }}
          transition={{ duration: 3.5, repeat: Infinity }}
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-sofi-blue text-white">
            <CheckCircle size={20} weight="fill" color="#FFFFFF" />
          </span>
        </motion.div>
      </div>
    </motion.div>
  );
}

/* ------------------------------------------------------------------ */

export default function Landing() {
  return (
    <MarketingLayout>
      <Helmet>
        <title>OnePolerApp — Pool Service Business Software</title>
        <meta
          name="description"
          content={`Routes, scheduling, billing, photo proof and customer reports for pool service companies. Run the whole business from one app. Start your ${TRIAL_DAYS}-day free trial, no credit card required.`}
        />
        <link rel="canonical" href={CANONICAL} />
        <meta property="og:title" content="OnePolerApp — Pool Service Business Software" />
        <meta
          property="og:description"
          content="The operating system for pool service companies. Routing, billing, photo proof and customer comms in one place."
        />
      </Helmet>

      {/* Hero — split layout */}
      <section className="relative overflow-hidden bg-white">
        <div className="mx-auto max-w-6xl px-4 pt-16 pb-16 grid gap-10 md:grid-cols-2 items-center">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full border border-sofi-hairline bg-sofi-tile px-4 py-1.5 text-sm font-medium text-sofi-navy">
              <Sparkle size={13} weight="fill" color="#0066FF" />
              Built for pool pros, by pool pros
            </p>
            <h1 className="mt-6 text-4xl md:text-6xl font-extrabold tracking-tight text-sofi-navy text-balance">
              Run your entire pool business{" "}
              <span className="text-sofi-blue">from one app</span>
            </h1>
            <p className="mt-5 text-lg text-sofi-slate">
              Routing, scheduling, billing, photo proof-of-service and customer
              reports — all in one place, so you can grow routes instead of
              managing chaos.
            </p>
            <SofiCtaRow />
            <p className="mt-4 text-sm text-sofi-slate">
              Starting at ${PRICE_FROM.starter}/mo · {TRIAL_DAYS} days free · No credit card required
            </p>
          </div>
          <ProductMockup />
        </div>
      </section>

      <SofiStatBand />

      <SofiSuperpowerTabs />

      <SofiBenefitsGrid />

      <SofiTestimonials />

      <SofiAwards />

      {/* Plan teaser */}
      <section className="mx-auto max-w-6xl px-4 py-16">
        <div className="text-center">
          <h2 className="text-3xl font-extrabold tracking-tight text-sofi-navy sm:text-4xl">
            Pick the plan that fits your operation
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-sofi-slate">
            Simple, flat pricing — per company, not per feature add-on.
          </p>
        </div>
        <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {plans.map((p) => p.popular ? null : (
            <div key={p.id} className="flex flex-col justify-between rounded-3xl border border-sofi-hairline bg-white p-8">
              <div>
                <h3 className="text-xl font-bold text-sofi-navy">{p.name}</h3>
                <p className="mt-1 text-sm text-sofi-slate">{p.description}</p>
              </div>
              <div className="mt-4 text-3xl font-extrabold text-sofi-blue">
                {priceLabel(p)}
                <span className="text-base font-medium text-sofi-slate">/mo</span>
              </div>
            </div>
          ))}
          {plans.find((p) => p.popular)! && (
            <div className="relative flex flex-col justify-between rounded-3xl border-2 border-sofi-yellow bg-sofi-tint p-8">
              <div>
                <span className="inline-block rounded-full bg-sofi-blue px-3 py-1 text-xs font-semibold text-white">
                  MOST POPULAR
                </span>
                <h3 className="mt-3 text-xl font-bold text-sofi-navy">Growth</h3>
                <p className="mt-1 text-sm text-sofi-slate">Unlimited customers. Unlimited tech logins.</p>
              </div>
              <div className="mt-4 text-3xl font-extrabold text-sofi-blue">
                              {priceLabel(plans.find((p) => p.id === "growth")!)}
                              <span className="text-base font-medium text-sofi-slate">/mo</span>
                            </div>
            </div>
          )}
          <div className="rounded-3xl border border-dashed p-8 text-center bg-white">
            <span className="text-sm font-semibold text-sofi-blue">Need more? Talk to sales.</span>
          </div>
        </div>
        <div className="mt-8 text-center">
          <SofiCtaRow />
          <p className="mt-2 text-xs text-sofi-slate">{TRIAL_DAYS} days free · No credit card required</p>
        </div>
      </section>

      <CompareTable />

      <Faq />

      <FinalCta />

      <SofiPressStrip />
    </MarketingLayout>
  );
}