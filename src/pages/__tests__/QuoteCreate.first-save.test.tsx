/**
 * THE NEW QUOTE FORM'S FIRST SAVE: WHAT IT WRITES, IN WHICH ORDER, AND WHAT IT
 * REFUSES.
 *
 * QT-15. A discount above the subtotal saved a negative amount_total.
 *
 * QT-13. "Create new item" wrote the line's sale price into the catalog row's
 * unit_cost, and never put the new row's id on the line, so the job page could
 * find no cost for it and the catalog showed cost equal to price.
 *
 * QT-14. Send as Email inserted the quote as sent, and went to the list, before
 * the email was attempted, so a failed email left an "Awaiting response" quote
 * nobody received.
 *
 * QT-16. The quote was inserted, then its lines, and nothing was taken back when
 * the lines failed: a priced quote with no lines was left, and Save again
 * inserted a second quote beside it.
 *
 * QT-19. A line's photo was uploaded but its path was written on no line.
 *
 * Rendered against a recording fake client (src/test/fake-supabase.ts), so each
 * case asserts on the requests the form actually sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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

describe("QuoteCreate totals (QT-15)", () => {
  it("a discount above the subtotal is refused: a destructive toast and no write of any kind", async () => {
    const user = userEvent.setup();
    await fillForm(user, "Small job", "20.00");
    await user.click(screen.getByRole("button", { name: "Add Discount" }));
    const inputs = screen.getAllByPlaceholderText("0.00");
    await user.type(inputs[inputs.length - 1], "50.00");
    await user.tab();

    expect(screen.getByText("⚠ Discount must not exceed subtotal")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() =>
      expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Discount exceeds subtotal", variant: "destructive" })),
    );
    expect(trail()).toEqual([]);
    expect(nav.calls).toEqual([]);
  });
});

describe("QuoteCreate Create new item (QT-13)", () => {
  it("Create new item writes the typed price as unit_price_cents with no cost, and Save Quote links the line to the new item", async () => {
    const user = userEvent.setup();
    await fillForm(user, "Skimmer lid", "45.25");
    await user.click(screen.getByPlaceholderText("Search or type product/service name"));
    await user.click(await screen.findByRole("button", { name: "Create new item" }));

    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Saved to catalog" })));
    const [catalog] = fakeSupabase.writes("products_services");
    expect(catalog.payload).toMatchObject({ name: "Skimmer lid", unit_price_cents: 4525, type: "service" });
    expect(catalog.payload).not.toHaveProperty("unit_cost");
    expect(catalog.payload).not.toHaveProperty("unit_cost_cents");

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));
    const [lines] = fakeSupabase.writes("quote_line_items");
    expect((lines.payload as Row[])[0]).toMatchObject({ product_id: "p-new", unit_amount: 4525 });
  });

  it("a name retyped after Create new item leaves the line unlinked", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    answers.custom = (call) =>
      call.op === "insert" && call.table === "products_services" ? held.then(() => ok({ id: "p-new" })) : undefined;
    const user = userEvent.setup();
    await fillForm(user, "Skimmer lid", "45.25");
    const name = screen.getByPlaceholderText("Search or type product/service name");
    await user.click(name);
    await user.click(await screen.findByRole("button", { name: "Create new item" }));
    await user.type(name, " cover");
    release();
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Saved to catalog" })));

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));
    const [lines] = fakeSupabase.writes("quote_line_items");
    expect((lines.payload as Row[])[0]).toMatchObject({ product_id: null });
  });
});

describe("QuoteCreate Send as Email on a new quote (QT-14)", () => {
  it("Send as Email on a new quote inserts a draft, stays on the form, and a failed email leaves it a draft with the dialog's promise rejected", async () => {
    fakeSupabase.respondInvoke(() => ok({ error: "Could not send email" }));
    const user = userEvent.setup();
    await fillForm(user);
    await waitFor(() => expect(dialogs.email).not.toBeNull());

    await expect(dialogs.email!.onSend({ subject: "Your quote", message: "Hi", sendCopy: false })).rejects.toThrow(
      "Could not send email",
    );

    expect(trail()).toEqual(["insert quotes", "insert quote_line_items"]);
    const [insert] = fakeSupabase.writes("quotes");
    expect(insert.payload).toMatchObject({ status: "draft", sent_at: null });
    expect(fakeSupabase.invokes.map((i) => [i.name, i.body.quote_id])).toEqual([["send-quote-email", "q1"]]);
    expect(nav.calls).toEqual([]);
    expect(toasts.calls).toContainEqual(expect.objectContaining({ variant: "destructive" }));
  });

  it("a delivered email on a new quote goes to the list only after the send", async () => {
    let navAtInvoke = -1;
    fakeSupabase.respondInvoke(() => {
      navAtInvoke = nav.calls.length;
      return ok({ success: true, recipient: "jane@example.com" });
    });
    const user = userEvent.setup();
    await fillForm(user);
    await waitFor(() => expect(dialogs.email).not.toBeNull());

    await dialogs.email!.onSend({ subject: "Your quote", message: "Hi", sendCopy: false });

    expect(navAtInvoke).toBe(0);
    expect(nav.calls).toEqual(["/quotes"]);
    expect(fakeSupabase.writes("quotes").map((c) => c.op)).toEqual(["insert"]);
    expect(titles()).toContain("Quote emailed to jane@example.com");
  });
});

describe("QuoteCreate first save when the lines fail (QT-16)", () => {
  it("a failed line insert deletes the quote it just inserted, and Save again inserts one quote, not a second beside it", async () => {
    answers.custom = (call) =>
      call.op === "insert" && call.table === "quote_line_items" ? failed("E2E stubbed failure") : undefined;
    const user = userEvent.setup();
    await fillForm(user);

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(trail()).toEqual(["insert quotes", "insert quote_line_items", "delete quotes"]));
    const del = fakeSupabase.writes("quotes")[1];
    expect(eqValue(del, "id")).toBe("q1");
    expect(eqValue(del, "status")).toBe("draft");
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ variant: "destructive" })));
    expect(destructiveDescription()).toBe("Nothing was saved: E2E stubbed failure");
    expect(nav.calls).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(fakeSupabase.writes("quotes")).toHaveLength(4));
    expect(fakeSupabase.writes("quotes").map((c) => c.op)).toEqual(["insert", "delete", "insert", "delete"]);
    expect(statusReads()).toEqual([]);
  });

  it("on a manager seat, where the delete removes nothing, the kept quote is set to amount_total 0 and discount 0, fenced to draft, and Save again fills that same quote", async () => {
    let linesFail = true;
    answers.custom = (call) => {
      if (call.op === "insert" && call.table === "quote_line_items" && linesFail) return failed("E2E stubbed failure");
      if (call.op === "delete" && call.table === "quotes") return ok([]);
      return undefined;
    };
    const user = userEvent.setup();
    await fillForm(user);

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() =>
      expect(trail()).toEqual(["insert quotes", "insert quote_line_items", "delete quotes", "update quotes"]),
    );
    const zero = fakeSupabase.writes("quotes")[2];
    expect(zero.payload).toEqual({ amount_total: 0, discount_amount: 0 });
    expect(eqValue(zero, "id")).toBe("q1");
    expect(eqValue(zero, "status")).toBe("draft");
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ variant: "destructive" })));
    expect(destructiveDescription()).toBe(
      "The quote's lines couldn't be saved: E2E stubbed failure. It was kept as a $0 draft; press Save again to finish it.",
    );

    linesFail = false;
    const before = fakeSupabase.writes().length;
    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));

    expect(statusReads()).toHaveLength(1);
    expect(eqValue(statusReads()[0], "id")).toBe("q1");
    const writes = fakeSupabase.writes().slice(before);
    expect(writes.map((c) => `${c.op} ${c.table}`)).toEqual(["insert quote_line_items", "update quotes"]);
    expect(writes[1].payload).toMatchObject({ amount_total: 2000, discount_amount: 0 });
    expect(eqValue(writes[1], "id")).toBe("q1");
    expect(eqValue(writes[1], "status")).toBe("draft");
    expect(fakeSupabase.writes("quotes").filter((c) => c.op === "insert")).toHaveLength(1);
  });

  it("when the kept quote's total can't be cleared either, the toast says so", async () => {
    answers.custom = (call) => {
      if (call.op === "insert" && call.table === "quote_line_items") return failed("E2E stubbed failure");
      if (call.op === "delete" && call.table === "quotes") return ok([]);
      if (call.op === "update" && call.table === "quotes") return ok([]);
      return undefined;
    };
    const user = userEvent.setup();
    await fillForm(user);

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ variant: "destructive" })));
    expect(destructiveDescription()).toBe(
      "The quote's lines couldn't be saved: E2E stubbed failure, and its total couldn't be cleared. Press Save again to finish it.",
    );
  });

  it("Mark as Awaiting Response on a new quote inserts a draft and marks it sent only after its lines are stored, then goes to the list", async () => {
    let navAtUpdate = -1;
    answers.custom = (call) => {
      if (call.op === "update" && call.table === "quotes") navAtUpdate = nav.calls.length;
      return undefined;
    };
    const user = userEvent.setup();
    await fillForm(user);
    await chooseFromSaveMenu(user, "Mark as Awaiting Response");
    await waitFor(() => expect(nav.calls).toEqual(["/quotes"]));

    expect(trail()).toEqual(["insert quotes", "insert quote_line_items", "update quotes"]);
    const [insert, update] = fakeSupabase.writes("quotes");
    expect(insert.payload).toMatchObject({ status: "draft", sent_at: null });
    expect(update.payload).toMatchObject({ status: "sent" });
    expect(typeof (update.payload as Row).sent_at).toBe("string");
    expect(eqValue(update, "id")).toBe("q1");
    expect(eqValue(update, "status")).toBe("draft");
    expect(navAtUpdate).toBe(0);
    expect(titles()).toContain("Quote created and sent");
  });

  it("a photo uploaded for a quote that was taken back is removed and uploaded again on the retry", async () => {
    let linesFail = true;
    answers.custom = (call) =>
      call.op === "insert" && call.table === "quote_line_items" && linesFail ? failed("E2E stubbed failure") : undefined;
    const user = userEvent.setup();
    await fillForm(user);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(["png"], "pool.png", { type: "image/png" }));

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(storage.removed).toHaveLength(1));
    expect(storage.uploads).toHaveLength(1);
    expect(storage.uploads[0].startsWith("quote-images/co-1/q1/")).toBe(true);
    expect(storage.removed).toEqual(storage.uploads);

    linesFail = false;
    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));
    expect(storage.uploads).toHaveLength(2);
    expect(storage.uploads[1].startsWith("quote-images/co-1/q2/")).toBe(true);
  });
});

describe("QuoteCreate line photos (QT-19)", () => {
  const NO_COLUMN: FakeResult = {
    data: null,
    error: { code: "PGRST204", message: "Could not find the 'image_url' column of 'quote_line_items' in the schema cache" },
  };

  it("a line photo is uploaded under quote-images/co-1/q1/ and its stored path is written on the line", async () => {
    const user = userEvent.setup();
    await fillForm(user);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(["png"], "pool.png", { type: "image/png" }));

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));

    expect(storage.uploads).toHaveLength(1);
    expect(storage.uploads[0].startsWith("quote-images/co-1/q1/")).toBe(true);
    const [lines] = fakeSupabase.writes("quote_line_items");
    expect((lines.payload as Row[])[0]).toMatchObject({ quote_id: "q1", image_url: storage.uploads[0] });
    expect(storage.removed).toEqual([]);
  });

  it("before the image_url column exists, the quote saves without the photo, says so, and removes the upload", async () => {
    answers.custom = (call) =>
      call.op === "insert" && call.table === "quote_line_items" && (call.payload as Row[]).some((r) => "image_url" in r)
        ? NO_COLUMN
        : undefined;
    const user = userEvent.setup();
    await fillForm(user);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, new File(["png"], "pool.png", { type: "image/png" }));

    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));

    expect(trail()).toEqual(["insert quotes", "insert quote_line_items", "insert quote_line_items"]);
    expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Saved without the line photos" }));
    expect(storage.removed).toEqual(storage.uploads);
  });
});
