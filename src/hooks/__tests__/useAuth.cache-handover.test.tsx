/**
 * The query cache is handed over, not inherited, when the signed-in person changes.
 *
 * One QueryClient lives above AuthProvider for the life of the tab, and signing
 * in does not reload the page. Most lists key their cache by what they show, not
 * by who is looking (the Clients list is ["customers-with-locations", "records"]),
 * and their data stays fresh for minutes. Without a hand-over, the next person
 * to sign in on a shared tablet or office PC, possibly in another company, is
 * shown the last person's lists straight from memory with no refetch.
 *
 * A token refresh for the same person, and a refresh that fails while a
 * technician is out of signal, must keep everything: the route they are
 * working depends on it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Session } from "@supabase/supabase-js";

type AuthCallback = (event: string, session: Session | null) => void;

const authMock = vi.hoisted(() => ({
  callback: null as AuthCallback | null,
}));

vi.mock("@/integrations/supabase/client", () => {
  // The role and company reads don't matter here: every chain resolves empty.
  const builder = () => {
    const result = Promise.resolve({ data: null, error: null });
    const chain: Record<string, unknown> = {
      then: (ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) => result.then(ok, bad),
    };
    for (const step of ["select", "eq", "in", "is", "order", "limit"]) chain[step] = () => chain;
    chain.maybeSingle = () => result;
    chain.single = () => result;
    return chain;
  };
  return {
    supabase: {
      from: vi.fn(() => builder()),
      auth: {
        onAuthStateChange: vi.fn((cb: AuthCallback) => {
          authMock.callback = cb;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
        getSession: vi.fn(() => Promise.resolve({ data: { session: null }, error: null })),
        signOut: vi.fn(() => Promise.resolve({ error: null })),
      },
    },
  };
});

import { AuthProvider } from "@/hooks/useAuth";

const CLIENTS_KEY = ["customers-with-locations", "records"];

function sessionFor(userId: string, companyId = `company-of-${userId}`): Session {
  return {
    access_token: `token-${userId}`,
    refresh_token: `refresh-${userId}`,
    expires_in: 3600,
    token_type: "bearer",
    user: {
      id: userId,
      aud: "authenticated",
      app_metadata: { company_id: companyId },
      user_metadata: {},
      created_at: "2026-09-01T00:00:00Z",
    },
  } as Session;
}

function fire(event: string, session: Session | null) {
  act(() => {
    authMock.callback!(event, session);
  });
}

async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } } });
  render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <div />
      </AuthProvider>
    </QueryClientProvider>,
  );
  // Let getSession() settle so its result can't land in the middle of a case.
  await act(async () => {});
  return qc;
}

describe("AuthProvider query cache hand-over", () => {
  beforeEach(() => {
    localStorage.clear();
    authMock.callback = null;
  });

  it("drops the cached lists when the person signs out", async () => {
    const qc = await mount();
    fire("SIGNED_IN", sessionFor("user-a"));
    qc.setQueryData(CLIENTS_KEY, [{ id: "c1" }]);

    fire("SIGNED_OUT", null);

    expect(qc.getQueryData(CLIENTS_KEY)).toBeUndefined();
  });

  it("drops the cached lists when someone else signs in without a sign-out in between", async () => {
    const qc = await mount();
    fire("SIGNED_IN", sessionFor("user-a"));
    qc.setQueryData(CLIENTS_KEY, [{ id: "c1" }]);

    fire("SIGNED_IN", sessionFor("user-b"));

    expect(qc.getQueryData(CLIENTS_KEY)).toBeUndefined();
  });

  it("drops a stored session's cached lists when a different person signs in", async () => {
    // The tab booted signed in from the persisted session, with no auth event yet.
    localStorage.setItem("sb-test-auth-token", JSON.stringify(sessionFor("user-a")));
    const qc = await mount();
    qc.setQueryData(CLIENTS_KEY, [{ id: "c1" }]);

    fire("SIGNED_IN", sessionFor("user-b"));

    expect(qc.getQueryData(CLIENTS_KEY)).toBeUndefined();
  });

  it("keeps the cached lists when the same person's token refreshes", async () => {
    const qc = await mount();
    fire("SIGNED_IN", sessionFor("user-a"));
    qc.setQueryData(CLIENTS_KEY, [{ id: "c1" }]);

    fire("TOKEN_REFRESHED", sessionFor("user-a"));

    expect(qc.getQueryData(CLIENTS_KEY)).toEqual([{ id: "c1" }]);
  });

  it("keeps the cached lists when a refresh fails out of signal", async () => {
    const qc = await mount();
    fire("SIGNED_IN", sessionFor("user-a"));
    qc.setQueryData(CLIENTS_KEY, [{ id: "c1" }]);

    fire("TOKEN_REFRESHED", null);

    expect(qc.getQueryData(CLIENTS_KEY)).toEqual([{ id: "c1" }]);
  });
});
