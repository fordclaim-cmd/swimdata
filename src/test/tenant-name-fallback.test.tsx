/**
 * A fallback must never be a DIFFERENT tenant's identity.
 *
 * Every surface here used to hardcode "Florida's Best Pools" — one real tenant
 * of this platform — as its fallback. This renders each one for a tenant that
 * has NO company_settings row and asserts that what a homeowner or a signed-in
 * user actually sees is that tenant's own name, or a neutral product string,
 * and never another company.
 *
 * The fixture is not hypothetical. Measured against the live database on
 * 2026-08-27: 23 of the 26 `companies` rows have no `company_settings` row at
 * all, so the settings lookup returns nothing and the fallback is what those
 * 23 tenants get. Only `companies.name` (NOT NULL) is available for them.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";

const TENANT = "Coquina Pool Services"; // a real tenant with settings_company_name = NULL

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "u1" }, session: null, loading: false,
    isAdmin: true, isManager: false, isOffice: false, isReporter: false,
    role: "admin", companyId: "644cbb8b-dd5d-4d04-07ba-b5b43d22e96a",
    signOut: async () => {},
  }),
}));
vi.mock("@/hooks/usePlatformAdmin", () => ({
  usePlatformAdmin: () => ({ isPlatformAdmin: false, isPending: false }),
}));
vi.mock("@/hooks/useUnreadLeads", () => ({ useUnreadLeads: () => ({ count: 0 }) }));
vi.mock("@/hooks/useSignedUrl", () => ({ useSignedUrl: () => null }));

vi.mock("@/integrations/supabase/client", () => {
  // company_settings: NO ROW (the measured state for 23 of 26 tenants).
  // companies: the tenant's own row.
  type Row = { name: string } | null;
  type Result = { data: Row; error: { message: string; code: string } | null };
  interface Chain {
    select: () => Chain;
    eq: () => Chain;
    limit: () => Chain;
    maybeSingle: () => Promise<Result>;
    single: () => Promise<Result>;
  }
  function builder(table: string): Chain {
    const row: Row = table === "companies" ? { name: TENANT } : null;
    const result: Result = { data: row, error: null };
    const chain: Chain = {
      select: () => chain,
      eq: () => chain,
      limit: () => chain,
      maybeSingle: async () => result,
      // `.single()` errors when there is no row — which is exactly what
      // QuoteDetail's company_settings query does for these 23 tenants.
      single: async () =>
        row ? result : { data: null, error: { message: "no rows", code: "PGRST116" } },
    };
    return chain;
  }
  return {
    supabase: {
      from: (table: string) => builder(table),
      auth: {
        getSession: async () => ({ data: { session: null }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        exchangeCodeForSession: async () => ({ data: { session: null }, error: null }),
        verifyOtp: async () => ({ data: { session: null }, error: null }),
        updateUser: async () => ({ data: null, error: null }),
        resetPasswordForEmail: async () => ({ data: null, error: null }),
        signInWithOtp: async () => ({ data: null, error: null }),
      },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  };
});

import AppSidebar from "@/components/AppSidebar";
import ResetPassword from "@/pages/ResetPassword";
import QuoteSmsDialog from "@/components/QuoteSmsDialog";
import QuoteEmailDialog from "@/components/QuoteEmailDialog";
import { useCompanyIdentity } from "@/lib/company";
import { injectExif } from "@/lib/exif";
import piexif from "piexifjs";
import fs from "node:fs";

const OTHER_TENANT = /Florida|floridasbestpools|One Poler|Smith's Best/i;

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>,
  );
}

/** Exactly what QuoteCreate/QuoteDetail now compute and pass down. */
function QuoteSurfaces() {
  const { name } = useCompanyIdentity();
  const quoteFromName = name || "us";
  return (
    <>
      <QuoteSmsDialog
        open onOpenChange={() => {}}
        customerName="Dana Reyes" customerPhone="5615550101"
        quoteNumber="Q-1001" companyName={quoteFromName}
      />
      <QuoteEmailDialog
        key={quoteFromName}
        open onOpenChange={() => {}} onSend={async () => {}}
        customerName="Dana Reyes" customerEmail="dana@example.com"
        quoteNumber="Q-1001" companyName={quoteFromName}
        companyEmail={null} totalFormatted="$1,250.00"
      />
    </>
  );
}

describe("no other tenant's identity leaks when company_settings is missing", () => {
  it("AppSidebar renders the tenant's own name", async () => {
    wrap(<AppSidebar />);
    await waitFor(() => expect(screen.getAllByText(TENANT).length).toBeGreaterThan(0));
    expect(document.body.textContent).not.toMatch(OTHER_TENANT);
  });

  it("Quote SMS + email drafts a homeowner receives name the tenant", async () => {
    wrap(<QuoteSurfaces />);
    await waitFor(() =>
      expect(document.body.textContent).toContain(`here's your quote from ${TENANT}.`),
    );
    // Subject lives in an <input value=...>, and the signature in a textarea.
    const values = Array.from(
      document.querySelectorAll("input, textarea"),
    ).map((el) => (el as HTMLInputElement | HTMLTextAreaElement).value);
    expect(values.some((v) => v.startsWith(`Quote from ${TENANT}`))).toBe(true);
    expect(values.some((v) => v.trimEnd().endsWith(TENANT))).toBe(true);
    for (const v of values) expect(v).not.toMatch(OTHER_TENANT);
    // The "get in touch with us at <address>" clause is dropped, not filled
    // with someone else's inbox.
    expect(document.body.textContent).not.toMatch(/get in touch with us at/);
    expect(document.body.textContent).not.toMatch(OTHER_TENANT);
  });

  it("ResetPassword titles the page with the product, not a tenant", async () => {
    wrap(<ResetPassword />);
    await waitFor(() => expect(document.title).toBe("Reset password — OnePolerApp"));
    expect(document.title).not.toMatch(OTHER_TENANT);
    expect(document.body.textContent).not.toMatch(OTHER_TENANT);
  });

  it("EXIF Software tag of a written photo names the product, not a company", async () => {
    const oneByOneJpeg =
      "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==";
    const bin = atob(oneByOneJpeg);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const out = await injectExif(new Blob([bytes], { type: "image/jpeg" }), {
      lat: 26.35, lng: -80.08, takenAt: "2026-08-27T14:03:00Z", caption: "Filter cleaned",
    });
    // jsdom's Blob has no arrayBuffer(); read it the way the app does.
    const dataUrl: string = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result as string);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(out);
    });
    const exif = piexif.load(dataUrl);
    const software = exif["0th"][piexif.ImageIFD.Software];
    expect(software).toBe("OnePolerApp");
    expect(String(software)).not.toMatch(OTHER_TENANT);
  });

  it("none of the six owned files still hardcode another tenant", () => {
    const owned = [
      "src/lib/company.ts",
      "src/components/AppSidebar.tsx",
      "src/pages/QuoteCreate.tsx",
      "src/pages/QuoteDetail.tsx",
      "src/pages/ResetPassword.tsx",
      "src/lib/exif.ts",
    ];
    for (const f of owned) {
      const src = fs.readFileSync(f, "utf8");
      // Strip comments so the explanatory prose above each fix does not count.
      const code = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .filter((l) => !l.trim().startsWith("//"))
        .join("\n");
      const hits = code.split("\n").filter((l) => OTHER_TENANT.test(l));
      // company.ts keeps ONE deliberate occurrence: PLATFORM_OPERATOR_NAME,
      // the operator named on the pre-auth legal pages.
      const allowed = f === "src/lib/company.ts" ? 2 : 0;
      expect(hits.length, `${f} -> ${hits.join(" | ")}`).toBe(allowed);
    }
  });
});
