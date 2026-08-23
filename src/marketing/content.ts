/**
 * Operator-sourced marketing content for OnePolerApp.
 *
 * Every claim here comes from Florida's Best Pools — the pool company that
 * builds and runs this software on its own routes every day. FBP numbers are
 * real, verifiable operational facts (Google reviews, licenses, route
 * history), used as the "built by operators" proof. Never invent numbers.
 */

export const FBP_PROOF = {
  /** Route-history fact — FBP runs 440+ weekly service stops on this software. */
  weeklyStops: "440+",
  /** Pools serviced across FBP's route history. */
  poolsServiced: "10,000+",
  /** Combined founder experience across the four FBP partners. */
  yearsCombined: "40+",
  /** Verified Google review count — re-verify at floridasbestpools.com before publishing changes. */
  googleReviews: "222+",
  reviewRating: "5.0",
  /** Licenses & memberships (public, verifiable). */
  cpoLicense: "CPO C-105377",
  fppsLicense: "FPPS 600551",
  fspaMember: "FSPA Member #77999",
  /** HQ */
  hq: "Boca Raton, FL",
} as const;

export const OPERATOR_STORIES = [
  {
    stat: FBP_PROOF.weeklyStops,
    label: "weekly stops run on OnePolerApp",
    body:
      "Florida's Best Pools schedules, routes, and documents every weekly stop for its 440+ service accounts inside this app — before it was ever sold to anyone else.",
  },
  {
    stat: FBP_PROOF.poolsServiced,
    label: "pools serviced by our founding team",
    body:
      "Four partners, 40+ years combined experience, 10,000+ pools across Palm Beach and Broward counties. The workflows in this app are the ones that built that business.",
  },
  {
    stat: `${FBP_PROOF.googleReviews} ★`,
    label: `Google reviews at ${FBP_PROOF.reviewRating} stars`,
    body:
      "Photo proof-of-service and branded customer reports are a big reason homeowners trust the route — and why they leave five-star reviews.",
  },
] as const;

export const OPERATOR_DIFFERENTIATORS = [
  {
    title: "Built on a live route",
    body: "Every feature ships because a real pool company needed it on a real Tuesday route — not because a product committee guessed.",
  },
  {
    title: "Operator-tested before release",
    body: "Techs run new features in the field for weeks before they reach your account. If it doesn't survive a Boca Raton August, it doesn't ship.",
  },
  {
    title: "Your data stays yours",
    body: "Your customers, routes, photos, and payment records are isolated to your company. Export or walk away any time — no hostage data.",
  },
  {
    title: "Flat, honest pricing",
    body: "The same flat-rate philosophy we use on our own pool service: published prices, no per-seat games, no surprise fees.",
  },
] as const;

export const FLORIDA_CONDITIONS = [
  {
    title: "Heat & UV that eat chemistry",
    body: "Above 85°F, chlorine demand shifts daily. Route software that tracks CYA, FC, and pH per stop keeps water inside spec instead of guessing.",
  },
  {
    title: "Rain that dilutes and drifts",
    body: "Summer downpours dump a week of balance in an hour. Techs log readings and treatment on-site, so the office sees drift before the water turns.",
  },
  {
    title: "Green-pool season is real",
    body: "Algae outbreaks are a workflow problem as much as a chemistry problem — the app tracks treatment visits, photos, and follow-ups until the water clears.",
  },
  {
    title: "Reclaimed-water quirks",
    body: "Boca Raton's purple-pipe reclaimed network changes pool chemistry in ways weather alone doesn't explain. Notes per property mean every tech knows the quirks.",
  },
] as const;

export const FAQ_ITEMS = [
  {
    q: "What is OnePolerApp?",
    a: "A business platform for pool service companies: customer and route management, scheduling, invoicing and autopay, photo proof-of-service, branded customer reports, technician mobile apps, and a homeowner payment portal — in one login for the office and one app for the truck.",
  },
  {
    q: "Who built OnePolerApp?",
    a: "Florida's Best Pools, a licensed and insured pool service company headquartered in Boca Raton, FL (CPO C-105377, FPPS 600551, FSPA Member #77999). We built it to run our own 440+ weekly stops, and it now powers other pool companies.",
  },
  {
    q: "How is this different from Skimmer or Jobber?",
    a: "Those are good products built by software companies. OnePolerApp is built by a pool company that runs its entire operation on it every day. When our route hits a problem — a green pool, a failed pump, a billing dispute — the fix ships to everyone. You get software written by people who answer service calls too.",
  },
  {
    // Prices live in plans.ts and must match it exactly. Until 2026-08-23 this
    // answer said $49/$99 while the pricing cards said $79/$149 and the hero
    // said "from $39" — four different numbers across the same site.
    q: "How much does OnePolerApp cost?",
    a: "Free for up to 10 pools, forever — 1 login, routes, scheduling, photos and customer reports included. Starter is $39/month for up to 50 pools with unlimited technician logins. Growth is $79/month for unlimited pools. Paid plans start with a 14-day free trial and no credit card. Annual billing saves about 17%.",
  },
  {
    q: "Do I need a credit card to start?",
    a: "No. The Free plan never asks for one, and the 14-day trial of a paid plan is fully functional without a card. You can export your data at any time.",
  },
  {
    q: "Can I move my customer list over from spreadsheets or another app?",
    a: "Yes. Import customers with addresses, pool details, and notes from CSV. Our team helps with the migration during your trial — included, not a paid service.",
  },
  {
    q: "Does it work offline on the truck?",
    a: "Yes — the technician app is offline-first. Techs complete stops, capture photos, and log chemistry in dead zones; everything syncs when they're back in coverage.",
  },
  {
    q: "Is my company's data isolated from other companies?",
    a: "Yes. Every record is scoped to your company with row-level security at the database layer. Your customers, photos, and financials are never visible to another company on the platform.",
  },
  {
    q: "Do my customers need an account?",
    a: "No. Homeowners get secure magic links for their payment portal and service reports — nothing to install, nothing to remember.",
  },
  {
    q: "What happens when my trial ends?",
    a: "If you added a card, your plan simply starts. If you didn't, nothing is charged — you drop to the Free plan and keep working, up to 10 pools. We don't auto-charge a card you never gave us, and your data export is always available.",
  },
] as const;
