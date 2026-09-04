import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const native = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/native", () => ({ isNative: () => native.on, nativePlatform: () => (native.on ? "ios" : "web") }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true }) }));
vi.mock("@/hooks/useCompany", () => ({
  useCompany: () => ({
    company: { name: "Acme Pools" },
    trialDaysLeft: null,
    blockedReason: "past_due",
  }),
}));

import TrialBanner from "@/components/TrialBanner";

describe("TrialBanner on native", () => {
  beforeEach(() => {
    native.on = false;
  });

  it("links an admin to billing on the web", () => {
    render(
      <MemoryRouter>
        <TrialBanner />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", "/settings?tab=billing");
  });

  it("drops the billing link inside the app shell but keeps the status sentence", () => {
    native.on = true;
    render(
      <MemoryRouter>
        <TrialBanner />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/We couldn.t take payment for Acme Pools/);
  });
});
