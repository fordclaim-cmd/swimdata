import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";

const native = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/native", () => ({ isNative: () => native.on, nativePlatform: () => (native.on ? "ios" : "web") }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signInWithPassword: vi.fn(), getSession: vi.fn(async () => ({ data: { session: null } })) } },
}));
vi.mock("@/lib/oauth", () => ({ signInWithGoogle: vi.fn() }));
vi.mock("@capacitor/preferences", () => ({ Preferences: { get: vi.fn(async () => ({ value: null })), set: vi.fn() } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import Auth from "@/pages/Auth";

function renderAuth() {
  return render(
    <HelmetProvider>
      <MemoryRouter>
        <Auth />
      </MemoryRouter>
    </HelmetProvider>,
  );
}

describe("Auth on native", () => {
  beforeEach(() => { native.on = false; });

  it("shows signup links and Google on the web", () => {
    renderAuth();
    expect(screen.getByText(/create an account/i)).toBeInTheDocument();
    expect(screen.getByText(/get started/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /google/i })).toBeInTheDocument();
  });

  it("hides signup links and Google inside the app shell", () => {
    native.on = true;
    renderAuth();
    expect(screen.queryByText(/create an account/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/get started/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /google/i })).not.toBeInTheDocument();
  });
});
