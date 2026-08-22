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
    body: "Before/after photos, water-condition evidence, and equipment scans — attached to every visit automatically.",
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
          content="Routes, scheduling, billing, photo proof and customer reports for pool service companies. Run the whole business from one app."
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
              <Link to="/app/auth">Sign in</Link>
            </Button>
          </div>
          <p className="mt-4 text-sm text-slate-500">
            Free to start · No credit card required · Cancel anytime
          </p>
        </div>
      </section>

      {/* Social proof strip */}
      <section className="border-y bg-slate-900 py-10 text-white">
        <div className="mx-auto max-w-6xl px-4 grid grid-cols-3 gap-6 text-center">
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

      {/* Features */}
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

      {/* Included list */}
      <section className="py-20">
        <div className="mx-auto max-w-3xl px-4">
          <h2 className="text-center text-3xl font-bold tracking-tight">
            Every plan includes
          </h2>
          <ul className="mt-8 grid gap-3 sm:grid-cols-2">
            {[
              "Unlimited customers & pools",
              "Route optimization",
              "Invoicing & autopay (card + ACH)",
              "Branded customer service reports",
              "Photo documentation",
              "Quote approvals with deposits",
              "Work orders & tasks",
              "Email support",
            ].map((item) => (
              <li key={item} className="flex items-start gap-2 text-slate-700">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-green-600" />
                {item}
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Final CTA */}
      <section className="bg-gradient-to-b from-sky-50 to-white py-20">
        <div className="mx-auto max-w-2xl px-4 text-center">
          <h2 className="text-3xl md:text-4xl font-bold tracking-tight">
            Ready to make a splash?
          </h2>
          <p className="mt-4 text-slate-600">
            Join pool pros running their whole operation on OnePolerApp.
          </p>
          <Button size="lg" className="mt-8 h-12 px-10 text-base" asChild>
            <Link to="/signup">Get started free</Link>
          </Button>
        </div>
      </section>
    </MarketingLayout>
  );
}
