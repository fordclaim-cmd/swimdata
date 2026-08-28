/**
 * Two things this pins, in both directions.
 *
 * 1. VISIBILITY. The platform box in the sidebar must be INVISIBLE to anyone
 *    not on the platform_admins allow-list — not greyed out, not present and
 *    disabled. A disabled control still announces that the screen exists. And
 *    it must not depend on a company role: the fixture below is an OWNER (the
 *    highest tenant role) and still sees nothing, because owning a tenant is
 *    not operating the platform.
 *
 * 2. THE TWO NUMBERS THE DATA WILL TRY TO MAKE US LIE ABOUT.
 *    * Paying can be zero, and the screen must say zero rather than finding
 *      something friendlier to show.
 *    * A tenant reading status='active' with no stripe_subscription_id must
 *      appear as its own state with its own label, and must NOT be counted as
 *      paying. This is the measured state of Florida's Best Pools.
 *
 * Visibility is not the control — the route and the edge function refuse on
 * their own, which is covered elsewhere. This file covers what a user SEES.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { PlatformCompany, PlatformOverview } from "@/lib/platform-console";

const state = vi.hoisted(() => ({
  isPlatformAdmin: false,
  overview: null as PlatformOverview | null,
}));

vi.mock("@/hooks/usePlatformAdmin", () => ({
  usePlatformAdmin: () => ({ isPlatformAdmin: state.isPlatformAdmin, isPending: false }),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "u1" },
    session: null,
    loading: false,
    // Deliberately the HIGHEST tenant role. If the box ever keys off this,
    // these tests go red.
    isAdmin: true,
    isManager: false,
    isOffice: false,
    isReporter: false,
    role: "admin",
    companyId: "c1",
    signOut: async () => {},
  }),
}));

vi.mock("@/hooks/useUnreadLeads", () => ({ useUnreadLeads: () => ({ count: 0 }) }));
vi.mock("@/hooks/useSignedUrl", () => ({ useSignedUrl: () => null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
    functions: { invoke: async () => ({ data: null, error: null }) },
  },
}));

vi.mock("@/lib/platform-console", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-console")>();
  return {
    ...actual,
    fetchPlatformOverview: async () => {
      if (!state.overview) throw new Error("no fixture");
      return state.overview;
    },
  };
});

import AppSidebar from "@/components/AppSidebar";
import PlatformConsole from "@/pages/PlatformConsole";

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

function company(over: Partial<PlatformCompany> & Pick<PlatformCompany, "lifecycle_state">): PlatformCompany {
  return {
    company_id: over.company_name ?? "id",
    company_name: "A Pool Co",
    signed_up_at: "2026-08-01T00:00:00.000Z",
    plan: "growth",
    plan_interval: "month",
    status: "trialing",
    trial_ends_at: null,
    trial_days_remaining: null,
    current_period_end: null,
    canceled_at: null,
    cancel_scheduled: false,
    has_stripe_subscription: false,
    has_stripe_platform_customer: false,
    active_user_count: 0,
    customer_count: 0,
    active_customer_count: 0,
    active_pool_count: 0,
    last_activity_at: null,
    ...over,
  };
}

beforeEach(() => {
  state.isPlatformAdmin = false;
  state.overview = null;
});

describe("the platform box in the sidebar", () => {
  it("is absent entirely for a tenant owner who is not a platform operator", () => {
    state.isPlatformAdmin = false;
    wrap(<AppSidebar />);

    // Settings is there — this is a real, fully-privileged tenant admin.
    expect(screen.getByText("Settings")).toBeInTheDocument();
    // The platform box is not rendered at all: no node, disabled or otherwise.
    expect(screen.queryByText("Platform")).not.toBeInTheDocument();
    expect(screen.queryByText(/Sign-ups, trials/i)).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/platform"]')).toBeNull();
  });

  it("appears below Settings, in its own box, for a platform operator", () => {
    state.isPlatformAdmin = true;
    wrap(<AppSidebar />);

    const link = document.querySelector('a[href="/platform"]');
    expect(link).not.toBeNull();
    expect(screen.getByText("Platform")).toBeInTheDocument();
    expect(screen.getByText(/Sign-ups, trials & paying customers/i)).toBeInTheDocument();

    // "Below settings in a seperate box": after the Settings row in document
    // order, and outside the <nav> that holds the ordinary tenant rows.
    const settings = screen.getByText("Settings");
    expect(settings.compareDocumentPosition(link!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link!.closest("nav")).toBeNull();
  });
});

describe("the console screen tells the truth about revenue", () => {
  it("shows zero paying, and says so, when no tenant has a subscription", async () => {
    state.isPlatformAdmin = true;
    state.overview = {
      generatedAt: "2026-08-27T12:00:00.000Z",
      companies: [
        company({ company_name: "Swimdata Demo Co", lifecycle_state: "trialing", trial_days_remaining: 5 }),
        company({ company_name: "My Pool Company", lifecycle_state: "trialing", trial_days_remaining: 11 }),
      ],
    };
    wrap(<PlatformConsole />);

    await waitFor(() =>
      expect(screen.getByText("No company is paying us yet")).toBeInTheDocument(),
    );
    // The zero is rendered, not replaced by something more comfortable. The
    // tile is located by the sentence that states its grounding, because
    // "Paying" also appears as a filter chip.
    const payingTile = screen
      .getByText(/status = active AND a real stripe_subscription_id/i)
      .closest("div")!.parentElement!;
    expect(payingTile.querySelector(".font-display")?.textContent).toBe("0");
  });

  it("surfaces active-with-no-subscription as its own state and keeps it out of Paying", async () => {
    state.isPlatformAdmin = true;
    state.overview = {
      generatedAt: "2026-08-27T12:00:00.000Z",
      companies: [
        company({
          company_name: "Florida's Best Pools",
          lifecycle_state: "active_without_subscription",
          status: "active",
          has_stripe_subscription: false,
          current_period_end: "2026-09-22T17:36:31.000Z",
          active_user_count: 6,
          active_customer_count: 232,
          active_pool_count: 276,
        }),
      ],
    };
    wrap(<PlatformConsole />);

    await waitFor(() =>
      expect(
        screen.getByText(/1 company reads as active with no subscription behind it/i),
      ).toBeInTheDocument(),
    );
    // Named, and the affected tenant listed by name.
    expect(screen.getAllByText(/Florida's Best Pools/).length).toBeGreaterThan(0);
    expect(screen.getByText("Marked active with no Stripe subscription")).toBeInTheDocument();
    // Still not counted as revenue.
    expect(screen.getByText("No company is paying us yet")).toBeInTheDocument();
  });

  it("puts the lapsed trial at the top of the roster, not the alphabetically-first company", async () => {
    state.isPlatformAdmin = true;
    state.overview = {
      generatedAt: "2026-08-27T12:00:00.000Z",
      companies: [
        company({
          company_name: "Anchor Point Pools",
          lifecycle_state: "paying",
          status: "active",
          has_stripe_subscription: true,
          active_user_count: 2,
          last_activity_at: "2026-08-27T00:00:00.000Z",
        }),
        company({
          company_name: "Zephyr Pool Care",
          lifecycle_state: "trial_expired",
          trial_days_remaining: -14,
        }),
      ],
    };
    wrap(<PlatformConsole />);

    await waitFor(() =>
      expect(screen.getAllByText("Zephyr Pool Care").length).toBeGreaterThan(0),
    );
    // Scoped to the roster on purpose. The claim is about the ROSTER's order,
    // and a lapsed trial is now legitimately named twice on this screen — once
    // in the roster and once in the data-quality strip, which lists the tenants
    // still holding access after their trial ran out. A document-wide selector
    // would also sweep up the plan-mix and at-risk tables, so it would fail on
    // page composition rather than on ordering, which is not what this pins.
    const roster = document.querySelector('table[aria-label="Pool companies on OnePolerApp"]');
    expect(roster).not.toBeNull();
    const names = Array.from(roster!.querySelectorAll("tbody tr td:first-child")).map(
      (td) => td.textContent,
    );
    expect(names).toEqual(["Zephyr Pool Care", "Anchor Point Pools"]);
  });

  it("says the platform is empty rather than rendering a broken-looking screen", async () => {
    state.isPlatformAdmin = true;
    state.overview = { generatedAt: "2026-08-27T12:00:00.000Z", companies: [] };
    wrap(<PlatformConsole />);

    await waitFor(() =>
      expect(screen.getByText("No pool company has signed up yet")).toBeInTheDocument(),
    );
    expect(screen.getByText(/is\s*empty, not because anything failed/i)).toBeInTheDocument();
  });
});
