import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { AuthRetryableFetchError } from "@supabase/supabase-js";

const auth = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
  resend: vi.fn(async () => ({ data: {}, error: null })),
}));
// The page must verify on its own client, never the app's shared one: that
// client would swap a signed-in visitor's session for the link's account.
const appAuth = vi.hoisted(() => ({ verifyOtp: vi.fn(), signOut: vi.fn(), resend: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: appAuth } }));
vi.mock("@/lib/confirmation-links", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/confirmation-links")>()),
  createConfirmationClient: () => ({ auth }),
}));

import EmailConfirmed from "@/pages/EmailConfirmed";

function AuthProbe() {
  const state = useLocation().state as { email?: string } | null;
  return <p>login page for {state?.email ?? "nobody"}</p>;
}

let tokenCounter = 0;
function openLink(query: string, strict = false) {
  window.history.replaceState(null, "", `/email-confirmed${query}`);
  const tree = (
    <HelmetProvider>
      <MemoryRouter initialEntries={["/email-confirmed"]}>
        <Routes>
          <Route path="/email-confirmed" element={<EmailConfirmed />} />
          <Route path="/auth" element={<AuthProbe />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

describe("EmailConfirmed", () => {
  beforeEach(() => {
    auth.verifyOtp.mockReset();
    auth.signOut.mockClear();
    auth.resend.mockClear();
    appAuth.verifyOtp.mockClear();
    tokenCounter += 1;
  });

  it("does not verify until the person presses the button, so a mail filter opening the link confirms nothing", async () => {
    auth.verifyOtp.mockResolvedValue({ data: { user: { email: "new@owner.test" }, session: {} }, error: null });
    openLink(`?token_hash=tok-${tokenCounter}&type=signup`, true);

    expect(await screen.findByRole("heading", { name: /^confirm your email$/i })).toBeInTheDocument();
    expect(window.location.search, "the one-time token was left in the address bar").toBe("");
    await new Promise((r) => setTimeout(r, 20));
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("verifies a signup link once on press, thanks the person, signs that session out and hands the email to login", async () => {
    auth.verifyOtp.mockResolvedValue({ data: { user: { email: "new@owner.test" }, session: {} }, error: null });
    openLink(`?token_hash=tok-${tokenCounter}&type=signup`, true);

    const button = await screen.findByRole("button", { name: /confirm my email/i });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(await screen.findByRole("heading", { name: /thanks for confirming your email/i })).toBeInTheDocument();
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: `tok-${tokenCounter}` });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(appAuth.verifyOtp).not.toHaveBeenCalled();
    expect(appAuth.signOut).not.toHaveBeenCalled();
    expect(screen.getByText("new@owner.test")).toBeInTheDocument();
    await waitFor(() => expect(document.title).toMatch(/^Email confirmed/));

    fireEvent.click(screen.getByRole("button", { name: /^log in$/i }));
    expect(await screen.findByText("login page for new@owner.test")).toBeInTheDocument();
  });

  it("says the link can't be used, and offers login and a new link, when the token is rejected", async () => {
    auth.verifyOtp.mockResolvedValue({
      data: { user: null, session: null },
      error: Object.assign(new Error("Email link is invalid or has expired"), { status: 403 }),
    });
    openLink(`?token_hash=tok-${tokenCounter}&type=signup`);
    fireEvent.click(await screen.findByRole("button", { name: /confirm my email/i }));

    expect(await screen.findByRole("heading", { name: /this link can't be used/i })).toBeInTheDocument();
    expect(auth.signOut).not.toHaveBeenCalled();
    await waitFor(() => expect(document.title).toMatch(/^Link can't be used/));

    fireEvent.change(screen.getByLabelText(/need a new confirmation link/i), { target: { value: "new@owner.test" } });
    fireEvent.click(screen.getByRole("button", { name: /send a new link/i }));
    await waitFor(() =>
      expect(auth.resend).toHaveBeenCalledWith({
        type: "signup",
        email: "new@owner.test",
        options: { emailRedirectTo: `${window.location.origin}/email-confirmed` },
      }),
    );
    expect(await screen.findByText(/a new link is on its way/i)).toBeInTheDocument();
  });

  it("keeps the link usable when the server can't be reached, and verifies again on retry", async () => {
    auth.verifyOtp
      .mockResolvedValueOnce({ data: { user: null, session: null }, error: new AuthRetryableFetchError("Failed to fetch", 0) })
      .mockResolvedValueOnce({ data: { user: { email: "new@owner.test" }, session: {} }, error: null });
    openLink(`?token_hash=tok-${tokenCounter}&type=signup`);
    fireEvent.click(await screen.findByRole("button", { name: /confirm my email/i }));

    expect(await screen.findByText(/couldn't reach the server/i)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /this link can't be used/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByRole("heading", { name: /thanks for confirming your email/i })).toBeInTheDocument();
    expect(auth.verifyOtp).toHaveBeenCalledTimes(2);
  });

  it("treats a 5xx from Supabase as unreachable, not as a used link", async () => {
    auth.verifyOtp.mockResolvedValue({
      data: { user: null, session: null },
      error: Object.assign(new Error("Internal Server Error"), { status: 500 }),
    });
    openLink(`?token_hash=tok-${tokenCounter}&type=signup`);
    fireEvent.click(await screen.findByRole("button", { name: /confirm my email/i }));
    expect(await screen.findByRole("button", { name: /try again/i })).toBeInTheDocument();
  });

  it("offers no button and never calls Supabase for a link with no token, or a type this page does not own", async () => {
    for (const query of ["", `?token_hash=tok-${tokenCounter}&type=recovery`, `?token_hash=tok-${tokenCounter}&type=email`]) {
      const { unmount } = openLink(query);
      expect(await screen.findByRole("heading", { name: /this link can't be used/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /confirm/i })).not.toBeInTheDocument();
      unmount();
    }
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("confirms a finished email change", async () => {
    auth.verifyOtp.mockResolvedValue({ data: { user: { email: "moved@owner.test" }, session: {} }, error: null });
    openLink(`?token_hash=tok-${tokenCounter}&type=email_change`);
    fireEvent.click(await screen.findByRole("button", { name: /confirm email change/i }));
    expect(await screen.findByRole("heading", { name: /your new email is confirmed/i })).toBeInTheDocument();
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "email_change", token_hash: `tok-${tokenCounter}` });
  });

  it("says 'almost done', not 'confirmed', for the first of a secure email change's two links", async () => {
    // GoTrue answers the first link with a message and neither a user nor a session.
    auth.verifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: null });
    openLink(`?token_hash=tok-${tokenCounter}&type=email_change`);
    fireEvent.click(await screen.findByRole("button", { name: /confirm email change/i }));

    expect(await screen.findByRole("heading", { name: /almost done/i })).toBeInTheDocument();
    expect(screen.getByText(/also sent a link to your other address/i)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /your new email is confirmed/i })).not.toBeInTheDocument();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("does not offer a signup resend when an email-change link fails", async () => {
    auth.verifyOtp.mockResolvedValue({
      data: { user: null, session: null },
      error: Object.assign(new Error("Email link is invalid or has expired"), { status: 403 }),
    });
    openLink(`?token_hash=tok-${tokenCounter}&type=email_change`);
    fireEvent.click(await screen.findByRole("button", { name: /confirm email change/i }));
    expect(await screen.findByRole("heading", { name: /this link can't be used/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/need a new confirmation link/i)).not.toBeInTheDocument();
  });
});
