import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const native = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/native", () => ({ isNative: () => native.on, nativePlatform: () => (native.on ? "ios" : "web") }));
const signOut = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: true, user: { email: "owner@acme.test" }, signOut }),
}));
vi.mock("@/hooks/useCompany", () => ({
  useCompany: () => ({ hasAccess: false, blockedReason: "trial_expired", company: { name: "Acme Pools" } }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: vi.fn() } } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import PlanGate from "@/components/PlanGate";

const NOTICE = "Manage your plan from a computer at onepolerapp.com";

describe("PlanGate on native", () => {
  beforeEach(() => { native.on = false; });

  it("offers checkout buttons on the web", () => {
    render(<MemoryRouter><PlanGate><p>APP</p></PlanGate></MemoryRouter>);
    expect(screen.getByRole("button", { name: /starter/i })).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it("shows only the plain notice inside the app shell", () => {
    native.on = true;
    render(<MemoryRouter><PlanGate><p>APP</p></PlanGate></MemoryRouter>);
    // App Store 3.1.1: no purchase controls inside the shell. Sign out is not a
    // purchase and stays, so a person can still leave a dead account.
    expect(screen.queryByRole("button", { name: /starter|growth|stripe/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign out/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /compare plans/i })).not.toBeInTheDocument();
    const notice = screen.getByText(NOTICE);
    expect(notice.closest("a")).toBeNull();
  });

  it("says who is signed in and signs out on request", () => {
    render(<MemoryRouter><PlanGate><p>APP</p></PlanGate></MemoryRouter>);
    expect(screen.getByText(/signed in as/i)).toHaveTextContent("owner@acme.test");
    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
