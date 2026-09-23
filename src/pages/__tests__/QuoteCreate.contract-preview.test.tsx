/**
 * THE NEW QUOTE FORM'S CONTRACT DEFAULT AND CLIENT PREVIEW.
 *
 * QT-26. "Apply to all future quotes" under Contract / Disclaimer was a
 * checkbox wired to nothing: ticking it saved the quote and changed no default.
 * It now writes document_settings.quote_contract_disclaimer, the same field
 * Settings > Business Profiles edits, once the quote itself has saved.
 *
 * QT-27. "Client view > Change" handed the preview its lines under a key the
 * preview does not read, with no amounts, so it listed nothing and summed
 * $0.00. And "Add Text" offered a text-only line the data model cannot store:
 * it added another priced line.
 *
 * The harness is QuoteCreate.first-save.test.tsx's.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { eqValue, failed, fakeSupabase, ok, type FakeCall, type FakeResult, type Row } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: true, isManager: false, user: { id: "user-1" }, companyId: "co-1" }),
}));
vi.mock("@/lib/company", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/company")>()),
  useCompanyIdentity: () => ({ name: "Test Pools" }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/components/DocumentCompanyHeader", () => ({ DocumentCompanyHeader: () => null }));
vi.mock("@/lib/image-compress", () => ({ compressImage: async (file: File) => file }));

const storage = vi.hoisted(() => ({ uploads: [] as string[], removed: [] as string[] }));
vi.mock("@/lib/storage-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage-utils")>()),
  removeStoredPaths: async (paths: Array<string | null | undefined>) => {
    storage.removed.push(...paths.filter((p): p is string => !!p));
  },
}));

const nav = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => (to: string) => nav.calls.push(to),
}));

const toasts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: (t: Record<string, unknown>) => toasts.calls.push(t) }),
  toast: (t: Record<string, unknown>) => toasts.calls.push(t),
}));

/** The props the form last handed the email dialog. */
const dialogs = vi.hoisted(() => ({
  email: null as null | { onSend: (p: { subject: string; message: string; sendCopy: boolean }) => Promise<void> },
}));
vi.mock("@/components/QuoteSmsDialog", () => ({ default: () => null }));
vi.mock("@/components/QuoteEmailDialog", () => ({
  default: (props: NonNullable<typeof dialogs.email>) => {
    dialogs.email = props;
    return null;
  },
}));

import QuoteCreate from "@/pages/QuoteCreate";

/** Per-case overrides; anything left undefined gets the ordinary answer. */
const answers = {
  custom: null as null | ((call: FakeCall) => FakeResult | Promise<FakeResult> | undefined),
  /** Numbers the inserted quotes q1, q2, ... */
  quoteInserts: 0,
};

function serve() {
  fakeSupabase.respond((call: FakeCall) => {
    const custom = answers.custom?.(call);
    if (custom) return custom;
    const { table, op } = call;
    if (op === "select") {
      if (table === "customers") return ok([{ id: "0c1c1c1c-0000-4000-8000-000000000001", name: "Jane Homeowner", email: "jane@example.com", phone: "+15555550100" }]);
      if (table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test", allow_deposits: false });
      if (table === "document_settings") return ok(null);
      if (table === "quotes") return ok({ status: "draft" });
      return ok([]);
    }
    if (op === "insert" && table === "quotes") return ok({ id: `q${++answers.quoteInserts}` });
    if (op === "insert" && table === "products_services") return ok(call.columns ? { id: "p-new" } : null);
    if (op === "insert" && table === "quote_line_items") {
      return ok((call.payload as Row[]).map((_, i) => ({ id: `li-new-${i}` })));
    }
    if (op === "delete") return ok(call.columns ? [{ id: "q1" }] : null);
    if (op === "update") return ok(call.columns ? [{ id: "q1" }] : null);
    return ok(null);
  });
}

function renderForm() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes/new?customer=0c1c1c1c-0000-4000-8000-000000000001"]}>
        <Routes>
          <Route path="/quotes/new" element={<QuoteCreate />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

type User = ReturnType<typeof userEvent.setup>;

/** Opens the form with one line named `name` priced at `price` dollars. */
async function fillForm(user: User, name = "Pump", price = "20.00") {
  renderForm();
  await screen.findByText("Jane Homeowner");
  await user.type(screen.getByPlaceholderText("Title"), "First save");
  await user.type(screen.getByPlaceholderText("Search or type product/service name"), name);
  await user.click(screen.getByPlaceholderText("Title"));
  const [unitPrice] = screen.getAllByPlaceholderText("0.00");
  await user.type(unitPrice, price);
  await user.tab();
}

async function chooseFromSaveMenu(user: User, item: string) {
  const save = screen.getByRole("button", { name: "Save Quote" });
  const trigger = save.parentElement?.querySelectorAll("button")[1] as HTMLElement;
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

const trail = () => fakeSupabase.writes().map((c) => `${c.op} ${c.table}`);
const titles = () => toasts.calls.map((t) => t.title);
const statusReads = () =>
  fakeSupabase.calls.filter((c) => c.table === "quotes" && c.op === "select" && c.columns === "status");
const destructiveDescription = () => String(toasts.calls.find((t) => t.variant === "destructive")?.description);

beforeEach(() => {
  fakeSupabase.reset();
  answers.custom = null;
  answers.quoteInserts = 0;
  serve();
  nav.calls = [];
  toasts.calls = [];
  dialogs.email = null;
  storage.uploads = [];
  storage.removed = [];
  // The fake's storage answers every upload; this one also records where each went.
  (fakeSupabase.client.storage as { from: (bucket: string) => Record<string, unknown> }).from = (bucket: string) => ({
    upload: (path: string) => {
      storage.uploads.push(`${bucket}/${path}`);
      return Promise.resolve({ data: { path }, error: null });
    },
    remove: () => Promise.resolve({ data: [], error: null }),
  });
  URL.createObjectURL = () => "blob:preview";
  URL.revokeObjectURL = () => undefined;
});

const upserts = () => fakeSupabase.writes("document_settings").filter((c) => c.op === "upsert");

/** Fills the contract box with `text`, ticking "Apply to all future quotes" when asked. */
async function writeContract(user: User, text: string, applyToFuture: boolean) {
  const box = screen.getByRole("heading", { name: "Contract / Disclaimer" }).closest("div")?.parentElement as HTMLElement;
  const textarea = box.querySelector("textarea") as HTMLTextAreaElement;
  await user.clear(textarea);
  await user.type(textarea, text);
  if (applyToFuture) await user.click(screen.getByLabelText("Apply to all future quotes"));
}

describe("QuoteCreate 'Apply to all future quotes' (QT-26)", () => {
  it("ticked: after the quote and its lines save, the contract becomes the tenant default", async () => {
    const user = userEvent.setup();
    await fillForm(user);
    await writeContract(user, "Net 30. No refunds on parts.", true);
    await user.click(screen.getByRole("button", { name: "Save Quote" }));

    await waitFor(() => expect(upserts()).toHaveLength(1));
    expect(upserts()[0].payload).toEqual({ quote_contract_disclaimer: "Net 30. No refunds on parts." });
    const order = trail();
    expect(order.indexOf("upsert document_settings")).toBeGreaterThan(order.indexOf("insert quote_line_items"));
    expect(order.indexOf("insert quote_line_items")).toBeGreaterThan(order.indexOf("insert quotes"));
    await waitFor(() => expect(titles()).toContain("Contract saved as the default for new quotes"));
  });

  it("unticked: no default is written", async () => {
    const user = userEvent.setup();
    await fillForm(user);
    await writeContract(user, "Net 30.", false);
    await user.click(screen.getByRole("button", { name: "Save Quote" }));

    await waitFor(() => expect(titles()).toContain("Quote saved as draft"));
    expect(upserts()).toEqual([]);
  });

  it("ticked, but the lines fail and the quote is taken back: no default is written", async () => {
    answers.custom = (call) =>
      call.op === "insert" && call.table === "quote_line_items" ? failed("E2E stubbed failure") : undefined;
    const user = userEvent.setup();
    await fillForm(user);
    await writeContract(user, "Net 30.", true);
    await user.click(screen.getByRole("button", { name: "Save Quote" }));

    await waitFor(() => expect(titles()).toContain("Error"));
    expect(upserts()).toEqual([]);
  });

  it("the default's write fails: the quote still saved, and a destructive toast says the default was not changed", async () => {
    answers.custom = (call) =>
      call.op === "upsert" && call.table === "document_settings" ? failed("permission denied") : undefined;
    const user = userEvent.setup();
    await fillForm(user);
    await writeContract(user, "Net 30.", true);
    await user.click(screen.getByRole("button", { name: "Save Quote" }));

    await waitFor(() => expect(upserts()).toHaveLength(1));
    await waitFor(() => expect(toasts.calls.some((t) => t.variant === "destructive")).toBe(true));
    expect(titles()).toContain("Quote saved as draft");
    expect(destructiveDescription()).toMatch(/default/);
    expect(destructiveDescription()).toMatch(/permission denied/);
  });
});

describe("QuoteCreate client preview (QT-27)", () => {
  it("lists the lines being typed, with their amounts, discount and totals", async () => {
    const user = userEvent.setup();
    await fillForm(user, "Filter clean", "10.00");
    await user.click(screen.getByRole("button", { name: "Add Line Item" }));
    const names = screen.getAllByPlaceholderText("Search or type product/service name");
    await user.type(names[names.length - 1], "Light");
    await user.click(screen.getByPlaceholderText("Title"));
    const prices = screen.getAllByPlaceholderText("0.00");
    await user.type(prices[prices.length - 1], "5.00");
    await user.tab();
    await user.click(screen.getAllByLabelText("Mark as optional").pop() as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Add Discount" }));
    const inputs = screen.getAllByPlaceholderText("0.00");
    await user.type(inputs[inputs.length - 1], "2.00");
    await user.tab();

    await user.click(screen.getByRole("button", { name: "Change" }));
    const dialog = await screen.findByRole("dialog");
    const view = within(dialog);
    expect(view.getByText("Filter clean")).toBeTruthy();
    expect(view.getByText("Light")).toBeTruthy();
    expect(view.getByText("(Optional)")).toBeTruthy();
    expect(view.getByText("-$2.00")).toBeTruthy();
    const footer = (label: string) => view.getAllByText(label).pop()?.nextElementSibling?.textContent;
    expect(footer("Subtotal")).toBe("$10.00");
    expect(footer("Total")).toBe("$8.00");
  });

  it("offers no 'Add Text': a quote line is always priced", async () => {
    renderForm();
    await screen.findByText("Jane Homeowner");
    expect(screen.getByRole("button", { name: "Add Line Item" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add Text" })).toBeNull();
  });
});
