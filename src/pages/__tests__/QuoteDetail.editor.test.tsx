/**
 * THE QUOTE PAGE'S LINE EDITOR: WHAT ITS SAVE WRITES, AND WHAT IT REFUSES.
 *
 * QT-10. handleSaveLineItems deleted every line on the quote without checking
 * the result, then inserted the new set, then updated the totals without
 * reading the error and always said "Line items updated". A failed insert left
 * a priced quote with no lines; a failed totals update reported success.
 *
 * QT-06. The editor's deposit dialog and its Save accepted a deposit above the
 * quote total ($500 on a $150 quote), which the portal and Collect Deposit then
 * asked the homeowner for. The new-quote form already refused it. Its link also
 * offered a "Payment Schedule" the dialog has no way to set.
 *
 * QT-03. The editor loaded a quote's deposit_mode as 'deposit' or 'none' and
 * wrote it back the same way, so pressing Save on a payment-schedule quote,
 * with nothing changed, rewrote 'schedule' to 'none'.
 *
 * QT-15. The editor took a discount above the subtotal and saved a negative
 * amount_total.
 *
 * QT-13. The editor's "Create new item" wrote the line's sale price as the
 * catalog row's unit_cost and never linked the line to the row it made.
 *
 * QT-19. A photo added in the editor was uploaded, then left off the line, and
 * a line's existing photo path was dropped by the next save.
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts), so each
 * case asserts on the requests the Save actually sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { failed, fakeSupabase, ok, type FakeCall, type FakeResult, type Row } from "@/test/fake-supabase";

vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("@/test/fake-supabase")).fakeSupabase.client,
}));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAdmin: true, isManager: false, user: { id: "user-1" }, companyId: "co-1" }),
}));
vi.mock("@/lib/route-techs", () => ({ fetchRouteTechs: async () => [] }));
vi.mock("@/lib/company", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/company")>()),
  useCompanyIdentity: () => ({ name: "Test Pools" }),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/components/DocumentCompanyHeader", () => ({ DocumentCompanyHeader: () => null }));
vi.mock("@/components/RecordProvenance", () => ({ RecordProvenance: () => null }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));
vi.mock("@/lib/image-compress", () => ({ compressImage: async (file: File) => file }));
vi.mock("@/components/StorageImage", () => ({ StorageImage: () => null }));

const toasts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: (t: Record<string, unknown>) => toasts.calls.push(t) }),
  toast: (t: Record<string, unknown>) => toasts.calls.push(t),
}));

import QuoteDetail from "@/pages/QuoteDetail";

/** A $150 draft with two lines. */
const QUOTE: Row = {
  id: "q-1",
  quote_number: 42,
  subject: "Pump rebuild",
  status: "draft",
  customer_id: "cust-1",
  property_id: null,
  created_by: "user-1",
  created_at: "2026-09-01T12:00:00Z",
  amount_total: 15000,
  discount_amount: 0,
  tax_rate: 0,
  deposit_mode: null,
  deposit_type: null,
  deposit_value: null,
  deposit_paid_cents: 0,
  sent_at: null,
  notes: null,
  internal_notes: null,
  contract_text: null,
  customers: { name: "Jane Homeowner", email: "jane@example.com", phone: null },
  locations: null,
};

const LINES: Row[] = [
  { id: "li-1", quote_id: "q-1", description: "Pump: rebuild", quantity: 1, unit_amount: 10000, amount: 10000, sort_order: 0, product_id: null, image_url: null },
  { id: "li-2", quote_id: "q-1", description: "Filter: clean", quantity: 1, unit_amount: 5000, amount: 5000, sort_order: 1, product_id: null, image_url: null },
];

function servePage(quote: Row, extra?: (call: FakeCall) => FakeResult | Promise<FakeResult> | undefined) {
  fakeSupabase.respond((call) => {
    const custom = extra?.(call);
    if (custom) return custom;
    if (call.op === "select") {
      if (call.table === "quotes") return ok(quote);
      if (call.table === "quote_line_items") return ok(call.columns === "id" ? LINES.map((l) => ({ id: l.id })) : LINES);
      if (call.table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test" });
      if (call.table === "document_settings") return ok(null);
      return ok([]);
    }
    if (call.op === "insert" && call.table === "quote_line_items") {
      return ok((call.payload as Row[]).map((_, i) => ({ id: `new-${i}` })));
    }
    if (call.op === "delete" && call.table === "quote_line_items") {
      const ids = call.filters.find((f) => f.method === "in")?.args[1] as string[] | undefined;
      return ok((ids ?? []).map((id) => ({ id })));
    }
    return ok(call.columns ? [{ id: quote.id }] : null);
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/quotes/q-1"]}>
        <Routes>
          <Route path="/quotes/:id" element={<QuoteDetail />} />
          <Route path="*" element={<div>navigated away</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Opens the line editor with the pencil beside "Product / Service". */
async function openEditor(user: ReturnType<typeof userEvent.setup>) {
  const heading = await screen.findByRole("heading", { name: "Product / Service" });
  await waitFor(() => expect(screen.getAllByText("Pump").length).toBeGreaterThan(0));
  await user.click(within(heading.parentElement as HTMLElement).getByRole("button"));
  await screen.findByRole("button", { name: "Add Line Item" });
}

const titles = () => toasts.calls.map((t) => t.title);

beforeEach(() => {
  fakeSupabase.reset();
  toasts.calls = [];
});

describe("QuoteDetail line editor save (QT-10)", () => {
  it("a failed line insert leaves the lines: no delete, no quotes update, and the editor stays open", async () => {
    servePage(QUOTE, (call) =>
      call.op === "insert" && call.table === "quote_line_items" ? failed("E2E stubbed failure") : undefined,
    );
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Error"));

    expect(fakeSupabase.writes("quote_line_items").map((c) => c.op)).toEqual(["insert"]);
    expect(fakeSupabase.writes("quotes")).toEqual([]);
    expect(titles()).not.toContain("Line items updated");
    expect(screen.getByRole("button", { name: "Add Line Item" })).toBeTruthy();
  });

  it("a failed totals update does not say Line items updated, and keeps the editor open", async () => {
    servePage(QUOTE, (call) => (call.op === "update" && call.table === "quotes" ? failed("permission denied") : undefined));
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fakeSupabase.writes("quotes")).toHaveLength(1));
    await waitFor(() => expect(toasts.calls.length).toBeGreaterThan(0));

    expect(titles()).not.toContain("Line items updated");
    expect(toasts.calls).toContainEqual(
      expect.objectContaining({ title: "Lines saved, but the totals weren't", variant: "destructive" }),
    );
    expect(screen.getByRole("button", { name: "Add Line Item" })).toBeTruthy();
  });

  it("a good save replaces the lines before it writes the totals, and closes the editor", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));

    const order = fakeSupabase.calls
      .filter((c) => c.op !== "select" || (c.table === "quote_line_items" && c.columns === "id"))
      .map((c) => `${c.op} ${c.table}`);
    expect(order).toEqual([
      "select quote_line_items",
      "insert quote_line_items",
      "delete quote_line_items",
      "update quotes",
    ]);
    expect(fakeSupabase.writes("quotes")[0].payload).toMatchObject({ amount_total: 15000 });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add Line Item" })).toBeNull());
  });

  it("a double-tap on Save sends one save, and Save and Cancel are disabled while it runs", async () => {
    // Two saves at once both read the old lines and both insert, so the quote
    // ended up with every line twice against one total and both said "Line
    // items updated". The insert is held open so the buttons can be seen mid-save.
    let releaseInsert: () => void = () => undefined;
    const insertHeld = new Promise<void>((resolve) => { releaseInsert = resolve; });
    servePage(QUOTE, (call) =>
      call.op === "insert" && call.table === "quote_line_items"
        ? insertHeld.then(() => ok((call.payload as Row[]).map((_, i) => ({ id: `new-${i}` }))))
        : undefined,
    );
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    // Both clicks land in one batch, before React re-renders the button as
    // disabled, so only the handler's own guard can stop the second.
    const save = screen.getByRole("button", { name: "Save" });
    act(() => {
      save.click();
      save.click();
    });

    await waitFor(() => expect(fakeSupabase.writes("quote_line_items")).toHaveLength(1));
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);

    releaseInsert();
    await waitFor(() => expect(titles()).toContain("Line items updated"));
    expect(fakeSupabase.writes("quote_line_items").map((c) => c.op)).toEqual(["insert", "delete"]);
    expect(fakeSupabase.writes("quotes")).toHaveLength(1);
    expect(titles().filter((t) => t === "Line items updated")).toHaveLength(1);
  });

  it("after a failed save, Save can be pressed again", async () => {
    let failInsert = true;
    servePage(QUOTE, (call) =>
      call.op === "insert" && call.table === "quote_line_items" && failInsert ? failed("E2E stubbed failure") : undefined,
    );
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Error"));
    await waitFor(() => expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false));

    failInsert = false;
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));
  });
});

describe("QuoteDetail line editor deposit (QT-06)", () => {
  it("refuses a $500 deposit on a $150 quote, writes nothing, and its link names only the deposit it sets", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    const link = screen.getByRole("button", { name: /^Add Deposit/ });
    expect(link.textContent?.trim()).toBe("Add Deposit");
    await user.click(link);
    const dialog = await screen.findByRole("dialog", { name: "Required Deposit" });
    await user.click(within(dialog).getByRole("button", { name: "$" }));
    await user.type(within(dialog).getByPlaceholderText("0.00"), "500.00");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(screen.getByText("⚠ Deposit must not exceed total")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Deposit exceeds total"));

    expect(fakeSupabase.writes()).toEqual([]);
    expect(screen.getByRole("button", { name: "Add Line Item" })).toBeTruthy();
    expect(screen.queryByText(/Payment Schedule/)).toBeNull();
  });

  it("a deposit within the total still saves", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: /^Add Deposit/ }));
    const dialog = await screen.findByRole("dialog", { name: "Required Deposit" });
    await user.click(within(dialog).getByRole("button", { name: "$" }));
    await user.type(within(dialog).getByPlaceholderText("0.00"), "150.00");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("⚠ Deposit must not exceed total")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));
    expect(fakeSupabase.writes("quotes")[0].payload).toMatchObject({ deposit_mode: "deposit", deposit_type: "flat", deposit_value: 150 });
  });
});

describe("QuoteDetail line editor totals (QT-15)", () => {
  it("the line editor refuses a discount above the subtotal and writes nothing, keeping the editor open", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Add Discount" }));
    // The two line prices come first; the discount box is the last money input.
    const inputs = screen.getAllByPlaceholderText("0.00");
    await user.type(inputs[inputs.length - 1], "200.00");
    await user.tab();
    expect(screen.getByText("⚠ Discount must not exceed subtotal")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Discount exceeds subtotal", variant: "destructive" })),
    );
    expect(fakeSupabase.writes()).toEqual([]);
    expect(screen.getByRole("button", { name: "Add Line Item" })).toBeTruthy();
  });

  it("a discount equal to the subtotal still saves a $0.00 quote", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Add Discount" }));
    const inputs = screen.getAllByPlaceholderText("0.00");
    await user.type(inputs[inputs.length - 1], "150.00");
    await user.tab();
    expect(screen.queryByText("⚠ Discount must not exceed subtotal")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));
    expect(fakeSupabase.writes("quotes")[0].payload).toMatchObject({ amount_total: 0, discount_amount: 15000 });
  });
});

describe("QuoteDetail line editor Create new item (QT-13)", () => {
  it("Create new item in the line editor writes no cost, and the saved lines carry the new item's id", async () => {
    servePage(QUOTE, (call) =>
      call.op === "insert" && call.table === "products_services" ? ok(call.columns ? { id: "p-new" } : null) : undefined,
    );
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Add Line Item" }));
    const names = screen.getAllByPlaceholderText("Search or type product/service name");
    await user.type(names[2], "Skimmer lid");
    await user.type(screen.getAllByPlaceholderText("0.00")[2], "45.25");
    await user.tab();
    await user.click(names[2]);
    await user.click(await screen.findByRole("button", { name: "Create new item" }));

    await waitFor(() => expect(titles()).toContain("Saved to catalog"));
    const [catalog] = fakeSupabase.writes("products_services");
    expect(catalog.payload).toMatchObject({ name: "Skimmer lid", unit_price_cents: 4525 });
    expect(catalog.payload).not.toHaveProperty("unit_cost");

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));
    const insert = fakeSupabase.writes("quote_line_items").find((c) => c.op === "insert");
    expect((insert?.payload as Row[]).map((r) => r.product_id)).toEqual([null, null, "p-new"]);
  });
});

describe("QuoteDetail line editor on a payment-schedule quote (QT-03)", () => {
  const SCHEDULE_QUOTE: Row = { ...QUOTE, deposit_mode: "schedule", deposit_type: "percent", deposit_value: 0 };

  it("saving the line editor on a schedule quote writes deposit_mode schedule", async () => {
    servePage(SCHEDULE_QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));

    expect(fakeSupabase.writes("quotes")).toHaveLength(1);
    expect(fakeSupabase.writes("quotes")[0].payload).toMatchObject({ deposit_mode: "schedule", deposit_type: "percent", deposit_value: 0 });
  });

  it("a deposit added in the editor still replaces the schedule", async () => {
    servePage(SCHEDULE_QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    await user.click(screen.getByRole("button", { name: "Add Deposit" }));
    const dialog = await screen.findByRole("dialog", { name: "Required Deposit" });
    await user.type(within(dialog).getByPlaceholderText("0%"), "40");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));
    expect(fakeSupabase.writes("quotes")[0].payload).toMatchObject({ deposit_mode: "deposit", deposit_type: "percent", deposit_value: 40 });
  });
});

describe("QuoteDetail line editor photos (QT-19)", () => {
  it("a photo added in the editor is written on its line, and a line's existing image_url survives a save", async () => {
    URL.createObjectURL = () => "blob:preview";
    URL.revokeObjectURL = () => undefined;
    const uploads: string[] = [];
    (fakeSupabase.client.storage as { from: (bucket: string) => Record<string, unknown> }).from = (bucket: string) => ({
      upload: (path: string) => {
        uploads.push(`${bucket}/${path}`);
        return Promise.resolve({ data: { path }, error: null });
      },
      remove: () => Promise.resolve({ data: [], error: null }),
    });
    const withPhoto = [LINES[0], { ...LINES[1], image_url: "quote-images/co-1/q-1/old.jpg" }];
    fakeSupabase.respond((call) => {
      if (call.op === "select" && call.table === "quote_line_items") {
        return ok(call.columns === "id" ? withPhoto.map((l) => ({ id: l.id })) : withPhoto);
      }
      if (call.op === "select" && call.table === "quotes") return ok(QUOTE);
      if (call.op === "select") return ok(call.table === "document_settings" ? null : []);
      if (call.op === "insert") return ok((call.payload as Row[]).map((_, i) => ({ id: `new-${i}` })));
      if (call.op === "delete") {
        const ids = call.filters.find((f) => f.method === "in")?.args[1] as string[] | undefined;
        return ok((ids ?? []).map((id) => ({ id })));
      }
      return ok(call.columns ? [{ id: "q-1" }] : null);
    });
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    const [firstLineFile] = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    await user.upload(firstLineFile, new File(["png"], "pump.png", { type: "image/png" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));

    expect(uploads).toHaveLength(1);
    expect(uploads[0].startsWith("quote-images/co-1/q-1/0-")).toBe(true);
    const insert = fakeSupabase.writes("quote_line_items").find((c) => c.op === "insert");
    expect((insert?.payload as Row[]).map((r) => r.image_url)).toEqual([uploads[0], "quote-images/co-1/q-1/old.jpg"]);
  });
});

describe("QuoteDetail line editor has no text-only line (QT-27)", () => {
  it("offers no 'Add Text': a quote line is always priced, so it could only add another priced line", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);
    expect(screen.queryByRole("button", { name: "Add Text" })).toBeNull();
  });
});

describe("QuoteDetail line editor quantity (QT-30)", () => {
  it("a quantity of 2.5 at $100.00 is saved as 2.5, amount 25000, and the total follows", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    const qty = screen.getAllByRole("spinbutton")[0];
    await user.clear(qty);
    await user.type(qty, "2.5");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(titles()).toContain("Line items updated"));

    const insert = fakeSupabase.writes("quote_line_items").find((c) => c.op === "insert");
    expect((insert?.payload as Row[])[0]).toMatchObject({ quantity: 2.5, unit_amount: 10000, amount: 25000 });
    expect(fakeSupabase.writes("quotes")[0].payload).toMatchObject({ amount_total: 30000 });
  });

  it("a line that does not come to whole cents is refused before anything is written", async () => {
    servePage(QUOTE);
    const user = userEvent.setup();
    renderPage();
    await openEditor(user);

    const qty = screen.getAllByRole("spinbutton")[0];
    await user.clear(qty);
    await user.type(qty, "1.005");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(toasts.calls).toContainEqual(
        expect.objectContaining({ title: "Line 1: quantity times price must come to a whole number of cents.", variant: "destructive" }),
      ),
    );
    expect(fakeSupabase.writes()).toEqual([]);
  });
});
