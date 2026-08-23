import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import {
  Route as RouteIcon,
  CalendarCheck,
  CreditCard,
  Camera,
  MessageSquareText,
  Smartphone,
  CheckCircle2,
  ArrowRight,
} from "lucide-react";
import { MarketingLayout } from "./MarketingLayout";
import { Button } from "@/components/ui/button";
import { FeatureTabs, OperatorStory, Outcomes, CompareTable, Faq, FinalCta } from "./LandingSections";
import { TRIAL_DAYS, PRICE_FROM, plans, priceLabel } from "./plans";

const CANONICAL = "https://www.onepolerapp.com/";

const FEATURES = [
  {
    icon: RouteIcon,
    title: "Smart routing",
    body: "Drag-and-drop route building, automatic optimization, and per-tech day sheets that cut windshield time.",
  },
  {
    icon: CalendarCheck,
    title: "Scheduling that keeps up",
    body: "One-off cleans, monthly service, work orders and quotes on one calendar your whole crew actually uses.",
  },
  {
    icon: CreditCard,
    title: "Billing & autopay",
    body: "Invoices generate from completed work. Card on file, ACH autopay, deposits on approved quotes.",
  },
  {
    icon: Camera,
    title: "Photo proof of service",
    body: "Before/after photos, water-condition evidence, and equipment scans attached to every visit automatically.",
  },
  {
    icon: MessageSquareText,
    title: "Customer reports & comms",
    body: "Branded service reports emailed after every stop, plus SMS and call logs in one customer timeline.",
  },
  {
    icon: Smartphone,
    title: "Built for the truck, not the desk",
    body: "Offline-first mobile experience — techs work through dead zones and everything syncs when they're back.",
  },
];

const STEPS = [
  { n: "1", title: "Start your free trial", body: "No card required. Create your company account in under a minute." },
  { n: "2", title: "Add your customers & routes", body: "Import a spreadsheet or add stops by hand — you're running routes the same day." },
  { n: "3", title: "Get paid faster", body: "Autopay, invoices, and branded customer reports run themselves." },
];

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

      {/* Hero */}
      <section className="relative overflow-hidden bg-gradient-to-b from-sky-50 to-white">
        <div className="mx-auto max-w-6xl px-4 py-20 md:py-28 text-center">
          <p className="inline-flex items-center gap-2 rounded-full border border-sky-200 bg-white px-4 py-1 text-sm font-medium text-sky-700">
            Built for pool pros, by pool pros
          </p>
          <h1 className="mt-6 text-4xl md:text-6xl font-extrabold tracking-tight text-balance">
            Run your entire pool business{" "}
            <span className="text-sky-600">from one app</span>
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-slate-600">
            Routing, scheduling, billing, photo proof-of-service and customer
            reports — all in one place, so you can grow routes instead of
            managing chaos.
          </p>
          <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3">
            <Button size="lg" className="h-12 px-8 text-base" asChild>
              <Link to="/signup">
                Start free trial <ArrowRight className="ml-2 size-4" />
              </Link>
            </Button>
            <Button size="lg" variant="outline" className="h-12 px-8 text-base" asChild>
              <Link to="/pricing">See pricing</Link>
            </Button>
          </div>
          <p className="mt-4 text-sm text-slate-500">
            Starting at ${PRICE_FROM.starter}/mo · {TRIAL_DAYS} days free · No credit card required
          </p>
        </div>
      </section>

      {/* Social proof strip */}
      <section className="border-y bg-slate-900 py-10 text-white">
        <div className="mx-auto max-w-6xl px-4 grid grid-cols-2 gap-6 text-center md:grid-cols-3">
          {[
            ["20+ hrs", "saved per month"],
            ["Fewer miles", "smarter routes"],
            ["Faster pay", "autopay built in"],
          ].map(([big, small]) => (
            <div key={small}>
              <p className="text-2xl md:text-3xl font-bold">{big}</p>
              <p className="mt-1 text-sm text-slate-300">{small}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Operator story */}
      <OperatorStory />

      {/* Feature tabs */}
      <FeatureTabs />

      {/* Features grid */}
      <section className="py-20">
        <div className="mx-auto max-w-6xl px-4">
          <h2 className="text-center text-3xl md:text-4xl font-bold tracking-tight">
            Everything you need to run the route
          </h2>
          <p className="mx-auto mt-4 max-w-xl text-center text-slate-600">
            One login for the office, one app for the truck.
          </p>
          <div className="mt-12 grid gap-8 md:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-2xl border p-6 transition-shadow hover:shadow-md">
                <span className="grid size-11 place-items-center rounded-xl bg-sky-100 text-sky-700">
                  <Icon className="size-6" />
                </span>
                <h3 className="mt-4 font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How it works */}
      <section className="bg-slate-50 py-20">
        <div className="mx-auto max-w-6xl px-4">
          <h2 className="text-center text-3xl md:text-4xl font-bold tracking-tight">
            Up and running the same day
          </h2>
          <div className="mt-12 grid gap-8 md:grid-cols-3">
            {STEPS.map((s) => (
              <div key={s.n} className="relative rounded-2xl border bg-white p-6">
                <span className="grid size-9 place-items-center rounded-full bg-sky-600 font-bold text-white">
                  {s.n}
                </span>
                <h3 className="mt-4 font-semibold">{s.title}</h3>
                <p className="mt-2 text-sm text-slate-600">{s.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Outcomes */}
      <Outcomes />

      {/* Plan teaser */}
      <section className="mx-auto max-w-6xl px-4 py-20">
        <div className="text-center">
          <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
            Pick the plan that fits your operation
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-slate-600">
            Simple, flat pricing — per company, not per feature add-on.
          </p>
        </div>
        <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {plans.map((p) => p.popular ? null : (
            <div
              key={p.id}
              className="flex flex-col justify-between rounded-2xl border p-8 shadow-sm"
            >
              <div>
                <h3 className="text-xl font-bold">{p.name}</h3>
                <p className="mt-1 text-sm text-slate-500">{p.description}</p>
              </div>
              <div className="mt-4 text-3xl font-extrabold text-sky-700">{priceLabel(p)}<span className="text-base font-medium text-slate-500">/mo</span></div>
            </div>
          ))}
          {plans.find((p) => p.popular)! && (
            <div className="relative flex flex-col justify-between rounded-2xl border-2 border-sky-600 p-8 shadow-lg">
              <div>
                <span className="inline-block rounded-full bg-sky-600 px-3 py-1 text-xs font-semibold text-white">
                  MOST POPULAR
                </span>
                <h3 className="mt-3 text-xl font-bold">Growth</h3>
                <p className="mt-1 text-sm text-slate-500">Unlimited customers. Unlimited tech logins.</p>
              </div>
              <div className="mt-4 text-3xl font-extrabold text-sky-700">${priceLabel(plans.find((p) => p.id === "growth")!)}<span className="text-base font-medium text-slate-500">/mo</span></div>
            </div>
          )}
          <div className="rounded-2xl border border-dashed p-8 text-center">
            <span className="text-sm font-semibold text-sky-700">
              Need more? Talk to sales.
            </span>
          </div>
        </div>
        <div className="mt-8 text-center">
          <Button size="lg" className="h-12 px-8 text-base" asChild>
            <Link to="/signup">Start your free trial</Link>
          </Button>
          <p className="mt-2 text-xs text-slate-500">{TRIAL_DAYS} days free · No credit card required</p>
        </div>
      </section>

      {/* Comparison */}
      <CompareTable />

      {/* FAQ */}
      <Faq />

      {/* Final CTA */}
      <FinalCta />
    </MarketingLayout>
  );
}
