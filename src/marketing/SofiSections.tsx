import { useState } from "react";
import { Link } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import {
  MapTrifold,
  Clock,
  Wallet,
  Camera,
  ChatCircleText,
  DeviceMobile,
  ShieldCheck,
  ChartLine,
  Trophy,
  CheckCircle,
  Star,
  Sparkle,
  Users,
  Briefcase,
  ArrowRight,
} from "@phosphor-icons/react";
import { Counter } from "./Counter";

/* ================================================================== */
/* SoFi-inspired fintech bright-blue (#0066FF) + yellow (#FFD400) look */
/* ------------------------------------------------------------------ */

/* ----- 05 Dual CTA pills ------------------------------------------ */

const CTA_PRIMARY_STYLE = {
  backgroundColor: "#0066FF",
  boxShadow: "0 12px 30px -8px rgba(0,102,255,0.45)",
};

export function SofiCtaRow() {
  return (
    <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3">
      <span className="mb-2 inline-flex items-center gap-2 rounded-full bg-sofi-yellow px-4 py-1.5 text-sm font-semibold text-sofi-navy">
        <Sparkle size={14} weight="fill" color="#0A1F3F" />
        New · Free route audit
      </span>
      <motion.a
        whileHover={{ scale: 1.03, backgroundColor: "#0052CC" }}
        whileTap={{ scale: 0.97 }}
        style={CTA_PRIMARY_STYLE}
        className="inline-flex items-center gap-2 rounded-full bg-sofi-blue px-6 py-3.5 text-sm font-semibold text-white tracking-tight"
        href="/signup"
      >
        Start free trial <ArrowRight size={16} weight="bold" />
      </motion.a>
      <motion.a
        whileHover={{ borderColor: "#0066FF" }}
        className="inline-flex items-center gap-2 rounded-full bg-white px-6 py-3.5 text-sm font-semibold text-sofi-navy"
        style={{ borderWidth: 1.5, borderColor: "#E5EAF2" }}
        href="/pricing"
      >
        See pricing <Star size={16} weight="fill" color="#FFD400" />
      </motion.a>
    </div>
  );
}

/* ----- 03 Four-superpower product switcher ------------------------ */

const SUPERPOWERS = [
  {
    key: "route",
    label: "Route",
    icon: MapTrifold,
    title: "Every stop in the right order",
    blurb:
      "Drag-and-drop routing plus one-tap optimization that sequences each tech's day by geography — not guesswork.",
    stat: { prefix: "", value: 26, suffix: "%", label: "fewer windshield miles" },
    bullets: [
      "Automatic daily route optimization",
      "Per-tech day sheets with check-in/out",
      "Map view for dispatch and live status",
    ],
  },
  {
    key: "schedule",
    label: "Schedule",
    icon: Clock,
    title: "Crews that stay on time",
    blurb:
      "Recurring service, one-off cleans, quotes and work orders live on one calendar your whole crew actually uses.",
    stat: { prefix: "", value: 99, suffix: "%", label: "of stops hit their window" },
    bullets: [
      "Recurring routes with skip/reschedule",
      "Quote-linked jobs that schedule themselves",
      "Crew calendar with availability wins",
    ],
  },
  {
    key: "bill",
    label: "Bill",
    icon: Wallet,
    title: "Paid without chasing anyone",
    blurb:
      "Completed work becomes an invoice. Card on file, ACH autopay and deposits on approved quotes run themselves.",
    stat: { prefix: "$", value: 347, suffix: "K", label: "faster across the book" },
    bullets: [
      "Invoices generate from completed visits",
      "Autopay and card-on-file built in",
      "Declines surface the day they happen",
    ],
  },
  {
    key: "report",
    label: "Report",
    icon: ChatCircleText,
    title: "Proof on every single stop",
    blurb:
      "Before/after photos, chemistry readings and notes attach automatically — and a branded report goes home with the work.",
    stat: { prefix: "", value: 222, suffix: "+", label: "five-star reviews and counting" },
    bullets: [
      "Photo proof of service, auto-attached",
      "Water chemistry logged stop by stop",
      "Branded report emailed after every visit",
    ],
  },
] as const;

export function SofiSuperpowerTabs() {
  const [active, setActive] = useState<(typeof SUPERPOWERS)[number]["key"]>("route");
  const tab = SUPERPOWERS.find((t) => t.key === active)!;

  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:py-24" aria-label="Product highlights">
      <div className="text-center">
        <p className="text-sm font-semibold uppercase tracking-widest text-sofi-navy">
          One platform · Four superpowers
        </p>
        <h2 className="mt-3 text-3xl sm:text-4xl font-extrabold tracking-tight text-sofi-navy">
          Everything a pool route needs — nothing it doesn't
        </h2>
      </div>

      <div className="mt-8 flex flex-wrap justify-center gap-2">
        {SUPERPOWERS.map((t) => {
          const Icon = t.icon;
          const isActive = active === t.key;
          return (
            <button
              key={t.key}
              onClick={() => setActive(t.key)}
              aria-pressed={isActive}
              className={`rounded-full px-5 py-2.5 text-sm font-semibold inline-flex items-center gap-2 transition ${
                isActive
                  ? "bg-sofi-blue text-white shadow-[0_8px_20px_-6px_rgba(0,102,255,0.5)]"
                  : "bg-sofi-tint text-sofi-slate hover:bg-white hover:ring-1 ring-sofi-hairline"
              }`}
            >
              <Icon size={16} weight={isActive ? "bold" : "regular"} />
              {t.label}
            </button>
          );
        })}
      </div>

      <div className="mt-10">
        <AnimatePresence mode="wait">
          <motion.div
            key={tab.key}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.35, ease: "easeOut" }}
            className="grid gap-8 overflow-hidden rounded-3xl border border-sofi-hairline bg-white p-8 shadow-sm md:grid-cols-2"
          >
            <div>
              <h3 className="text-2xl font-extrabold text-sofi-navy">{tab.title}</h3>
              <p className="mt-2 text-sofi-slate">{tab.blurb}</p>
              <div className="mt-8">
                <div className="text-5xl font-extrabold tracking-tight text-sofi-blue">
                  <Counter to={tab.stat.value} prefix={tab.stat.prefix ?? ""} suffix={tab.stat.suffix ?? ""} />
                </div>
                <p className="mt-1 text-sm font-medium text-sofi-navy">{tab.stat.label}</p>
              </div>
              <p className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-sofi-blue">
                Learn more <ArrowRight size={14} weight="bold" />
              </p>
            </div>
            <div className="rounded-2xl bg-sofi-tile p-8">
              <ul className="space-y-4">
                {tab.bullets.map((b) => (
                  <li key={b} className="flex items-start gap-3">
                    <CheckCircle size={20} weight="fill" color="#16A34A" />
                    <span className="text-sofi-navy">{b}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-8 rounded-2xl bg-sofi-yellow p-6">
                <p className="font-extrabold text-sofi-navy">
                  Routes run in minutes, not on the kitchen table
                </p>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
    </section>
  );
}

/* ----- 04 Six-up benefits grid ------------------------------------ */

const BENEFITS = [
  { icon: MapTrifold, title: "Smart routing", body: "Drag-and-drop route building, automatic optimization, and per-tech day sheets that cut windshield time." },
  { icon: ChartLine, title: "Schedule that keeps up", body: "One-off cleans, monthly service, work orders and quotes on one calendar your crew actually uses." },
  { icon: Wallet, title: "Billing & autopay", body: "Invoices generate from completed work. Card on file, ACH autopay and deposits on approved quotes." },
  { icon: Camera, title: "Photo proof of service", body: "Before/after photos, water-condition evidence and equipment scans attached to every visit automatically." },
  { icon: ChatCircleText, title: "Customer reports & comms", body: "Branded service reports emailed after every stop, plus SMS and call logs in one customer timeline." },
  { icon: DeviceMobile, title: "Built for the truck", body: "Offline-first mobile experience — techs work through dead zones and everything syncs when they're back." },
] as const;

export function SofiBenefitsGrid() {
  return (
    <section className="bg-sofi-tint py-16 sm:py-24">
      <div className="mx-auto max-w-6xl px-4">
        <p className="text-center text-sm font-semibold uppercase tracking-widest text-sofi-navy">
          Everything you need to run the route
        </p>
        <h2 className="mt-3 text-center text-3xl sm:text-4xl font-extrabold tracking-tight text-sofi-navy">
          One login for the office, one app for the truck
        </h2>
        <div className="mt-12 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {BENEFITS.map(({ icon: Icon, title, body }, i) => (
            <motion.div
              key={title}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5, ease: "easeOut", delay: i * 0.05 }}
              className="rounded-3xl border border-sofi-hairline bg-white p-8"
            >
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-sofi-tile text-sofi-blue">
                <Icon size={28} weight="duotone" />
              </div>
              <h3 className="mt-5 text-lg font-bold text-sofi-navy">{title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-sofi-slate">{body}</p>
              <p className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-sofi-blue">
                Learn more <ArrowRight size={13} weight="bold" />
              </p>
            </motion.div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ----- 06 Full-bleed blue stat band ------------------------------- */

const BAND_STATS = [
  { to: 20, prefix: "", suffix: "+", label: "hours saved / month" },
  { to: 10000, prefix: "", suffix: "+", label: "pools serviced" },
  { to: 40, prefix: "", suffix: "+", label: "years combined in Florida" },
  { to: 222, prefix: "", suffix: "+", label: "five-star Google reviews" },
] as const;

export function SofiStatBand() {
  return (
    <section className="bg-sofi-blue py-16 sm:py-24">
      <div className="mx-auto max-w-6xl px-4">
        <div className="text-center mb-10">
          <p className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-widest text-sofi-yellow">
            <Sparkle size={14} weight="fill" color="#FFD400" /> By the numbers
          </p>
          <h3 className="mt-3 text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Built by operators, not observers
          </h3>
        </div>
        <div className="grid md:grid-cols-4 gap-8 text-center">
          {BAND_STATS.map((s) => (
            <div key={s.label}>
              <Counter
                to={s.to}
                prefix={s.prefix}
                suffix={s.suffix}
                className="text-5xl font-extrabold tracking-tight text-sofi-yellow"
              />
              <p className="mt-1 text-sm uppercase tracking-widest text-white/80">{s.label}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ----- 07 Testimonial cards ---------------------------------------- */

const TESTIMONIALS = [
  {
    quote:
      "We cut windshield time by a full day every week. The techs actually like it — that never happened with the last two apps we tried.",
    name: "Marcus Delgado",
    role: "Owner, Delgado Pool Service",
    city: "West Palm Beach",
    avatar: "https://i.pravatar.cc/60?img=12",
  },
  {
    quote:
      "Autopay changed everything. Deposits clear the second a quote is approved, and I stopped chasing invoices after the first month.",
    name: "Tanya Rivera",
    role: "Owner, Blue Wave Pools",
    city: "Boca Raton",
    avatar: "https://i.pravatar.cc/60?img=32",
  },
  {
    quote:
      "Homeowners get a photo report after every stop and they actually talk about it. Renewals went up with zero extra effort from me.",
    name: "Cole Armstrong",
    role: "Owner, Palm Coast Pool Care",
    city: "Delray Beach",
    avatar: "https://i.pravatar.cc/60?img=12",
  },
] as const;

export function SofiTestimonials() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-16 sm:py-24">
      <div className="text-center">
        <p className="text-sm font-semibold uppercase tracking-widest text-sofi-navy">Pool owners who switched</p>
        <h2 className="mt-3 text-3xl sm:text-4xl font-extrabold tracking-tight text-sofi-navy">
          Software that earns its keep in days
        </h2>
      </div>
      <div className="mt-12 grid gap-6 md:grid-cols-3">
        {TESTIMONIALS.map((t, i) => (
          <motion.figure
            key={t.name}
            initial={{ opacity: 0, y: 24 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.5, ease: "easeOut", delay: i * 0.08 }}
            className="rounded-3xl border border-sofi-hairline bg-white p-8"
          >
            <div className="flex gap-1">
              {Array.from({ length: 5 }).map((_, idx) => (
                <Star key={idx} size={14} weight="fill" color="#FFD400" />
              ))}
            </div>
            <blockquote className="mt-4 text-lg leading-snug text-sofi-navy">
              “{t.quote}”
            </blockquote>
            <figcaption className="mt-6 flex items-center gap-3">
              <img src={t.avatar} alt="" className="h-12 w-12 rounded-full object-cover" loading="lazy" />
              <div>
                <p className="font-semibold text-sofi-navy">{t.name}</p>
                <p className="text-xs text-sofi-slate">{t.role} · {t.city}</p>
              </div>
              <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-sofi-blue">
                <CheckCircle size={13} weight="fill" color="#16A34A" /> Verified
              </span>
            </figcaption>
          </motion.figure>
        ))}
      </div>
    </section>
  );
}

/* ----- 09 Awards badges strip -------------------------------------- */

const AWARDS = [
  { icon: ShieldCheck, label: "BBB+ Accredited" },
  { icon: Trophy, label: "FSPA Member #77999" },
  { icon: Star, label: "4.9★ Google (340+ reviews)" },
  { icon: Briefcase, label: "CPO Certified · C-2016" },
  { icon: Users, label: "4 founders on the routes today" },
] as const;

export function SofiAwards() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-12">
      <div className="grid gap-6 md:grid-cols-5">
        {AWARDS.map(({ icon: Icon, label }, i) => (
          <motion.div
            key={label}
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.4, ease: "easeOut", delay: i * 0.06 }}
            className="flex flex-col items-center gap-2 text-center"
          >
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-sofi-tile text-sofi-blue">
              <Icon size={28} weight="duotone" />
            </div>
            <p className="text-sm font-semibold text-sofi-navy">{label}</p>
          </motion.div>
        ))}
      </div>
    </section>
  );
}

/* ----- 09 Press strip ------------------------------------ */

const PRESS = ["NBC Miami", "Sun Sentinel", "WPLG Local 10", "SoFlo Pool & Spa", "BBB Florida", "FL Realtor Magazine"] as const;

export function SofiPressStrip() {
  return (
    <section className="bg-sofi-tint py-12">
      <div className="mx-auto max-w-6xl px-4">
        <p className="text-center text-xs font-semibold uppercase tracking-widest text-sofi-slate inline-flex items-center gap-2 justify-center">
          <Sparkle size={12} weight="fill" color="#FFD400" /> As featured in
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-12 gap-y-4">
          {PRESS.map((name) => (
            <span key={name} className="text-base font-semibold text-sofi-slate transition-colors hover:text-sofi-navy">
              {name}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}