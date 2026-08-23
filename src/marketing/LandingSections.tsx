import { useState } from "react";
import { Link } from "react-router-dom";
import {
  HardHat,
  UserRound,
  Check,
  X,
  Minus,
  ChevronDown,
  Clock,
  Banknote,
  Route,
  Camera,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/* Feature tabs — Office / Truck / Homeowner (HighLevel-style tour)    */
/* ------------------------------------------------------------------ */

const TABS = [
  {
    key: "office",
    label: "The office",
    icon: HardHat,
    title: "Run the whole business from one screen",
    blurb:
      "Quotes become jobs, completed work becomes invoices, and money moves without chasing anyone.",
    bullets: [
      "Quote → work order → job → invoice, one connected flow",
      "Collect card-on-file and ACH autopay at signup",
      "Deposits collected the moment a quote is approved",
      "Past-due tracking and payment links out of the box",
      "Every customer's full history on one page",
    ],
  },
  {
    key: "truck",
    label: "The truck",
    icon: HardHat,
    title: "Built for the cab, not the conference room",
    blurb:
      "Techs get a day sheet that works through dead zones — photos, chemistry and notes sync when they're back in signal.",
    bullets: [
      "Fully offline-first — no signal required at the curb",
      "Check-in / check-out with location stamping",
      "Before/after photo proof attached to every visit",
      "Water chemistry readings logged stop by stop",
      "Equipment history and repair notes in hand",
    ],
  },
  {
    key: "homeowner",
    label: "The homeowner",
    icon: UserRound,
    title: "Customers who can see the work stick around",
    blurb:
      "Every stop ends with proof: a clean, branded service report and a portal where paying is effortless.",
    bullets: [
      "Branded service report emailed after every visit",
      "Self-service portal for balances and invoices",
      "Photos of their own pool, not a generic receipt",
      "Autopay means zero \"is my card on file?\" calls",
    ],
  },
] as const;

export function FeatureTabs() {
  const [active, setActive] = useState<(typeof TABS)[number]["key"]>("office");
  const tab = TABS.find((t) => t.key === active)!;

  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:py-24">
      <div className="text-center">
        <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
          One app for the office, the truck, and the backyard
        </h2>
        <p className="mx-auto mt-3 max-w-2xl text-muted-foreground">
          Most software makes you choose between a great office tool and a great field tool. OnePolerApp is both.
        </p>
      </div>

      <div className="mt-8 flex justify-center gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setActive(t.key)}
            aria-expanded={active === t.key}
            className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition ${
              active === t.key
                ? "bg-sky-600 text-white shadow"
                : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"
            }`}
          >
            <t.icon className="h-4 w-4" />
            {t.label}
          </button>
        ))}
      </div>

      <div className="mt-8 grid gap-8 overflow-hidden rounded-3xl border bg-white p-8 shadow-sm md:grid-cols-2">
        <div>
          <h3 className="text-2xl font-bold">{tab.title}</h3>
          <p className="mt-2 text-slate-600">{tab.blurb}</p>
          <ul className="mt-6 space-y-3">
            {tab.bullets.map((b) => (
              <li key={b} className="flex items-start gap-3">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-100">
                  <Check className="h-3.5 w-3.5 text-sky-700" />
                </span>
                <span className="text-sm text-slate-700">{b}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex items-center justify-center rounded-2xl bg-gradient-to-br from-sky-50 via-cyan-50 to-teal-50 p-8">
          <div className="w-full max-w-xs space-y-3">
            {tab.bullets.slice(0, 3).map((b, i) => (
              <div
                key={b}
                className={`rounded-xl border bg-white/90 p-3 text-xs font-medium text-slate-600 shadow-sm ${
                  i === 1 ? "translate-x-4" : i === 2 ? "-translate-x-2" : ""
                }`}
              >
                {b}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Operator story — the Florida's Best Pools origin                    */
/* ------------------------------------------------------------------ */

const OPERATOR_STATS = [
  { value: "40+", label: "years of combined operating experience" },
  { value: "10,000+", label: "pool stops behind every workflow" },
  { value: "4", label: "founders — who still run routes weekly" },
  { value: "222+", label: "five-star reviews at our sister company" },
];

export function OperatorStory() {
  return (
    <section className="bg-gradient-to-b from-slate-900 to-sky-950 py-16 text-white sm:py-24">
      <div className="mx-auto max-w-6xl px-4">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-sm font-semibold uppercase tracking-widest text-sky-400">
            Built by operators, not observers
          </p>
          <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
            OnePolerApp grew inside a real pool company
          </h2>
          <p className="mt-4 text-slate-300">
            This software wasn't designed by a startup guessing what pool pros need. It runs the daily
            operation of Florida's Best Pools — a Boca Raton pool service whose four founders bring{" "}
            <strong className="text-white">40+ years</strong> of combined experience and have serviced{" "}
            <strong className="text-white">10,000+ pools</strong> across Palm Beach and Broward counties.
            Every route optimization, chemical log, and payment flow exists because a real crew needed it
            on a real truck, in Florida heat, last week.
          </p>
        </div>

        <dl className="mt-12 grid grid-cols-2 gap-6 lg:grid-cols-4">
          {OPERATOR_STATS.map((s) => (
            <div key={s.label} className="rounded-2xl bg-white/5 p-6 text-center ring-1 ring-white/10">
              <dd className="text-3xl font-extrabold text-sky-300">{s.value}</dd>
              <dt className="mt-2 text-xs font-medium uppercase tracking-wide text-slate-300">{s.label}</dt>
            </div>
          ))}
        </dl>

        <p className="mt-8 text-center text-xs text-slate-400">
          Sister company: Florida's Best Pools LLC, Boca Raton FL · CPO C-105377 · FPPS 600551 · FSPA Member #77999
        </p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Outcome cards                                                       */
/* ------------------------------------------------------------------ */

const OUTCOMES = [
  {
    icon: Route,
    title: "Fewer windshield miles",
    body: "Drag-and-drop route building with one-tap optimization sequences each tech's day by geography — fuel, wear, and windshield time all drop.",
  },
  {
    icon: Clock,
    title: "Evenings back",
    body: "Invoices generate from completed visits. No more nightly data entry translating route sheets into bills.",
  },
  {
    icon: Banknote,
    title: "Faster pay",
    body: "Deposits collected when quotes are approved. Autopay handles recurring service. Card declines surface the day they happen, not month-end.",
  },
  {
    icon: Camera,
    title: "Proof on every stop",
    body: "Photos, chemistry readings, and notes attach automatically — which is what turns a price shopper into a customer who stays for years.",
  },
];

export function Outcomes() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:py-24">
      <div className="text-center">
        <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
          What actually improves when you switch
        </h2>
        <p className="mx-auto mt-3 max-w-2xl text-muted-foreground">
          Not vanity metrics — the four things owners tell us matter at tax time and at the dinner table.
        </p>
      </div>
      <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {OUTCOMES.map((o) => (
          <div key={o.title} className="rounded-2xl border bg-white p-6 shadow-sm">
            <o.icon className="h-8 w-8 text-sky-600" />
            <h3 className="mt-4 font-bold">{o.title}</h3>
            <p className="mt-2 text-sm text-slate-600">{o.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Comparison table                                                    */
/* ------------------------------------------------------------------ */

type Cell = { ok: boolean; partial?: boolean };
const COLS: { name: string; cells: Cell[] }[] = [
  { name: "Pool-specific chemistry & equipment records", cells: [{ ok: false }, { ok: false, partial: true }, { ok: true }] },
  { name: "Works offline at the curb", cells: [{ ok: true }, { ok: false, partial: true }, { ok: true }] },
  { name: "Photo proof attached to every visit", cells: [{ ok: false }, { ok: false, partial: true }, { ok: true }] },
  { name: "Branded homeowner service reports", cells: [{ ok: false }, { ok: false, partial: true }, { ok: true }] },
  { name: "Deposits, autopay & card-on-file built in", cells: [{ ok: false }, { ok: true }, { ok: true }] },
  { name: "Route optimization", cells: [{ ok: false }, { ok: false, partial: true }, { ok: true }] },
  { name: "Priced for pool companies (not per-feature add-ons)", cells: [{ ok: true }, { ok: false, partial: true }, { ok: true }] },
];

export function CompareTable() {
  return (
    <section className="bg-sofi-tint py-16 sm:py-24">
      <div className="mx-auto max-w-5xl px-4">
        <div className="text-center">
          <h2 className="text-3xl font-extrabold tracking-tight text-sofi-navy sm:text-4xl">How it compares</h2>
          <p className="mx-auto mt-3 max-w-2xl text-sofi-slate">
            Honest version: spreadsheets are free until they cost you a customer. Generic field-service apps
            weren't built for water.
          </p>
        </div>

        <div className="mt-10 overflow-x-auto rounded-3xl border border-sofi-hairline bg-white shadow-sm">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b bg-sofi-tint/60">
                <th className="px-5 py-4 font-semibold text-sofi-navy">&nbsp;</th>
                <th className="px-4 py-4 text-center font-semibold text-sofi-slate">Spreadsheets & paper</th>
                <th className="px-4 py-4 text-center font-semibold text-sofi-slate">Generic field apps</th>
                <th className="px-4 py-4 text-center font-semibold text-sofi-blue">OnePolerApp</th>
              </tr>
            </thead>
            <tbody>
              {COLS.map((row) => (
                <tr key={row.name} className="border-b last:border-0">
                  <td className="px-5 py-3.5 font-medium text-sofi-navy">{row.name}</td>
                  {row.cells.map((c, i) => (
                    <td key={i} className="px-4 py-3.5 text-center">
                      {c.ok ? (
                        <Check className="mx-auto h-5 w-5 text-sofi-check" aria-label="Yes" />
                      ) : c.partial ? (
                        <Minus className="mx-auto h-5 w-5 text-sofi-yellow" aria-label="Partially" />
                      ) : (
                        <X className="mx-auto h-5 w-5 text-sofi-slate/40" aria-label="No" />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-center text-xs text-sofi-slate">
          Comparison reflects typical capabilities of generic field-service tools as of 2026; individual products vary.
        </p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* FAQ                                                                 */
/* ------------------------------------------------------------------ */

const FAQS: { q: string; a: string }[] = [
  {
    q: "How is OnePolerApp different from other pool service software?",
    a: "It's pool-native and operator-built. Chemistry logs, equipment histories, green-pool recovery workflows, salt-cell tracking — these aren't custom fields bolted onto a generic app, they're the core data model. And the product is steered daily by a working Boca Raton pool company, not an annual focus group.",
  },
  {
    q: "We run on spreadsheets today. How painful is switching?",
    a: "You import customers and locations (guided, free), run your routes the same week, and keep your old system read-only until you're comfortable. Most single-truck operations are fully moved in a weekend; larger crews typically take two. Your trial is long enough to complete one full billing cycle before you pay anything.",
  },
  {
    q: "Do technicians need cell signal at the curb?",
    a: "No. The tech app is offline-first: day sheets, check-ins, photos, chemistry readings, and notes all work in a canyon with zero bars and sync automatically when signal returns.",
  },
  {
    q: "How do homeowners see what was done?",
    a: "After each stop, a branded service report goes out by email with photos and chemistry readings. Customers also get a portal link showing balances and invoices, where they can pay in a couple of taps.",
  },
  {
    q: "Can customers pay through the app?",
    a: "Yes — card-on-file, ACH autopay, one-time payments, and deposits on approved quotes, all processed through Stripe. You keep your own Stripe account; we never hold your money.",
  },
  {
    q: "What does it cost?",
    a: "Starter is $39/month and Growth is $79/month — per company, not per tech. Both start with a 14-day free trial, no credit card required, and you can cancel anytime. See the pricing page for what's included.",
  },
  {
    q: "Is my customer data safe?",
    a: "Every company's data is isolated at the database row level (row-level security), transported encrypted, and backed up continuously. Your customer list is yours — exporting it is always one click.",
  },
];

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section id="faq" className="mx-auto max-w-3xl px-4 py-16 sm:py-24">
      <div className="text-center">
        <h2 className="text-3xl font-extrabold tracking-tight text-sofi-navy sm:text-4xl">Questions pool owners actually ask</h2>
      </div>
      <div className="mt-10 divide-y divide-sofi-hairline rounded-3xl border border-sofi-hairline bg-white shadow-sm">
        {FAQS.map((f, i) => (
          <div key={f.q}>
            <button
              onClick={() => setOpen(open === i ? null : i)}
              aria-expanded={open === i}
              className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left"
            >
              <span className="font-semibold text-sofi-navy">{f.q}</span>
              <ChevronDown
                className={`h-5 w-5 shrink-0 text-sofi-slate transition-transform ${open === i ? "rotate-180" : ""}`}
              />
            </button>
            {open === i && <p className="px-6 pb-5 text-sm leading-relaxed text-sofi-slate">{f.a}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Final CTA                                                           */
/* ------------------------------------------------------------------ */

export function FinalCta() {
  return (
    <section className="mx-auto max-w-6xl px-4 pb-20">
      <div className="rounded-3xl bg-sofi-blue px-6 py-14 text-center text-white shadow-[0_20px_45px_-15px_rgba(0,102,255,0.4)] sm:px-12">
        <h2 className="text-3xl font-extrabold tracking-tight text-white sm:text-4xl">Ready to run the route, not chase it?</h2>
        <p className="mx-auto mt-3 max-w-xl text-sofi-tile">
          Start free, import your customers, and send your first invoice this week. Software should earn its keep
          in days — this one does, because the people who built it bill on it too.
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Link
            to="/signup"
            className="rounded-full bg-sofi-yellow px-8 py-3.5 text-sm font-bold text-sofi-navy shadow"
          >
            Start your free trial
          </Link>
          <Link
            to="/pricing"
            className="rounded-full px-8 py-3.5 text-sm font-bold text-white ring-2 ring-white/40 hover:bg-white/10"
          >
            See pricing
          </Link>
        </div>
        <p className="mt-4 text-xs text-sky-200">14 days free · No credit card · Cancel anytime</p>
      </div>
    </section>
  );
}
