import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const native = vi.hoisted(() => ({ on: false }));
type Access = {
  company: { id: string; name: string; status: string };
  trialDaysLeft: number | null;
  blockedReason: string | null;
};
const company = vi.hoisted(() => ({
  state: { company: { id: "co-1", name: "Acme Pools", status: "trialing" }, trialDaysLeft: 4, blockedReason: null } as Access,
}));
vi.mock("@/lib/native", () => ({ isNative: () => native.on, nativePlatform: () => "web" }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: false }) }));
vi.mock("@/hooks/useCompany", () => ({ useCompany: () => company.state }));

import TrialBanner from "@/components/TrialBanner";

const trialing = (daysLeft: number) => ({
  company: { id: "co-1", name: "Acme Pools", status: "trialing" },
  trialDaysLeft: daysLeft,
  blockedReason: null,
});

function renderBanner() {
  return render(<MemoryRouter><TrialBanner /></MemoryRouter>);
}

describe("TrialBanner dismissal", () => {
  beforeEach(() => {
    localStorage.clear();
    company.state = trialing(4);
  });

  it("hides the trial nag when the X is tapped and stays hidden on re-render", () => {
    const { unmount } = renderBanner();
    expect(screen.getByRole("status")).toHaveTextContent(/free trial ends in 4 days/);
    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    unmount();
    renderBanner();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("comes back once the days-left count changes", () => {
    const { unmount } = renderBanner();
    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    unmount();
    company.state = trialing(3);
    renderBanner();
    expect(screen.getByRole("status")).toHaveTextContent(/free trial ends in 3 days/);
  });

  it("never offers a dismiss on the past-due warning", () => {
    company.state = { company: { id: "co-1", name: "Acme Pools", status: "active" }, trialDaysLeft: null, blockedReason: "past_due" };
    renderBanner();
    expect(screen.getByRole("status")).toHaveTextContent(/couldn.t take payment/);
    expect(screen.queryByRole("button", { name: /dismiss/i })).not.toBeInTheDocument();
  });
});
