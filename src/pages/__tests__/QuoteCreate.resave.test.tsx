/**
 * THE NEW QUOTE FORM, AFTER IT HAS ALREADY SAVED THE QUOTE ONCE.
 *
 * QT-04. "Send as Text Message" saves the quote and leaves the form open. The
 * save opened with `if (savedQuoteId) return savedQuoteId;`, a guard against
 * inserting a second quote on a retry, and it ran before validation, any write,
 * the toast and navigation. So after a text, Save Quote and Mark as Awaiting
 * Response wrote nothing and said nothing: the edits were lost and the quote
 * stayed a draft.
 *
 * The form now updates the quote it saved, while that quote is still a draft.
 * Once a real text has gone out (send-document-sms moves the draft to sent),
 * edits are refused rather than written onto a quote the homeowner already
 * holds a link to, but an unchanged form still lets Convert to Job and Send as
 * Email carry on, because both worked after a text before this change.
 *
 * Every case first saves the quote through Send as Text Message (quote q1),
 * then sets what the status read answers, then does one thing.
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
vi.mock("@/components/DocumentCompanyHeader", () => ({ DocumentCompanyHeader: () => null }));
vi.mock("@/lib/activity-log", () => ({ logActivity: () => undefined }));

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

/** The props the form last handed each send dialog. */
const dialogs = vi.hoisted(() => ({
  sms: null as null | { open: boolean; quoteId?: string | null; onSent?: () => unknown },
  email: null as null | {
    open: boolean;
    onSend: (p: { subject: string; message: string; sendCopy: boolean }) => Promise<void>;
  },
}));
vi.mock("@/components/QuoteSmsDialog", () => ({
  default: (props: NonNullable<typeof dialogs.sms>) => {
    dialogs.sms = props;
    return null;
  },
}));
vi.mock("@/components/QuoteEmailDialog", () => ({
  default: (props: NonNullable<typeof dialogs.email>) => {
    dialogs.email = props;
    return null;
  },
}));

import QuoteCreate from "@/pages/QuoteCreate";

const db = {
  status: "draft",
  /** What Convert to Job's read of the quote answers, when a case changes it. */
  conversionRead: null as FakeResult | null,
  /** What the job insert answers, when a case changes it. */
  jobInsert: null as FakeResult | null,
};

function serve() {
  fakeSupabase.respond((call: FakeCall) => {
    const { table, op } = call;
    if (op === "select") {
      if (table === "customers") return ok([{ id: "0c1c1c1c-0000-4000-8000-000000000001", name: "Jane Homeowner", email: "jane@example.com", phone: "+15555550100" }]);
      if (table === "company_settings") return ok({ company_name: "Test Pools", email: "office@test", allow_deposits: false });
      if (table === "document_settings") return ok(null);
      if (table === "quotes" && call.columns === "status") return ok({ status: db.status });
      if (table === "quotes") {
        return db.conversionRead ?? ok({ subject: "Texted", notes: null, customer_id: "0c1c1c1c-0000-4000-8000-000000000001", property_id: null, amount_total: 0, status: db.status, converted_at: null });
      }
      if (table === "quote_line_items") return ok([{ id: "li-old" }]);
      return ok([]);
    }
    if (op === "insert" && table === "quotes") return ok({ id: "q1" });
    if (op === "insert" && table === "jobs") return db.jobInsert ?? ok({ id: "job-1" });
    if (op === "insert" && table === "quote_line_items") {
      return ok(call.columns ? (call.payload as Row[]).map((_, i) => ({ id: `li-new-${i}` })) : null);
    }
    if (op === "delete") {
      const ids = call.filters.find((f) => f.method === "in")?.args[1] as string[] | undefined;
      return ok((ids ?? []).map((id) => ({ id })));
    }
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

async function chooseFromSaveMenu(user: User, item: string) {
  const save = screen.getByRole("button", { name: "Save Quote" });
  const trigger = save.parentElement?.querySelectorAll("button")[1] as HTMLElement;
  await user.click(trigger);
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

/** Fills the form and saves it through Send as Text Message. Returns how many writes that took. */
async function saveByText(user: User): Promise<number> {
  renderForm();
  await screen.findByText("Jane Homeowner");
  await user.type(screen.getByPlaceholderText("Title"), "Texted");
  await user.type(screen.getByPlaceholderText("Search or type product/service name"), "Pump");
  await chooseFromSaveMenu(user, "Send as Text Message");
  await waitFor(() => expect(dialogs.sms?.open).toBe(true));
  expect(dialogs.sms?.quoteId).toBe("q1");
  expect(fakeSupabase.writes("quotes").map((c) => c.op)).toEqual(["insert"]);
  nav.calls = [];
  toasts.calls = [];
  return fakeSupabase.writes().length;
}

async function retitle(user: User, title: string) {
  const input = screen.getByPlaceholderText("Title");
  await user.clear(input);
  await user.type(input, title);
}

const writesAfter = (n: number, table?: string) =>
  fakeSupabase.writes().slice(n).filter((c) => table === undefined || c.table === table);

beforeEach(() => {
  fakeSupabase.reset();
  serve();
  db.status = "draft";
  db.conversionRead = null;
  db.jobInsert = null;
  nav.calls = [];
  toasts.calls = [];
  dialogs.sms = null;
  dialogs.email = null;
});

describe("QuoteCreate after the quote was saved once (QT-04)", () => {
  it("draft, edited, Save Quote: replaces the lines and updates the same quote, fenced to draft", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    await retitle(user, "Retitled after texting");
    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));

    const writes = writesAfter(before);
    expect(writes.map((c) => `${c.op} ${c.table}`)).toEqual([
      "insert quote_line_items",
      "delete quote_line_items",
      "update quotes",
    ]);
    const update = writes[2];
    expect(update.payload).toMatchObject({ subject: "Retitled after texting", customer_id: "0c1c1c1c-0000-4000-8000-000000000001" });
    expect(update.payload).not.toHaveProperty("status");
    expect(eqValue(update, "id")).toBe("q1");
    expect(eqValue(update, "status")).toBe("draft");
    expect(fakeSupabase.writes("quotes").filter((c) => c.op === "insert")).toHaveLength(1);
    // The status was read before anything was written.
    const statusRead = fakeSupabase.calls.findIndex((c) => c.table === "quotes" && c.columns === "status");
    expect(statusRead).toBeGreaterThan(-1);
    expect(statusRead).toBeLessThan(fakeSupabase.calls.indexOf(writes[0]));
  });

  it("draft, edited, Mark as Awaiting Response: the update carries the edit, status sent and sent_at", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    await retitle(user, "Retitled and marked");
    await chooseFromSaveMenu(user, "Mark as Awaiting Response");
    await waitFor(() => expect(writesAfter(before, "quotes")).toHaveLength(1));

    const [update] = writesAfter(before, "quotes");
    expect(update.op).toBe("update");
    expect(update.payload).toMatchObject({ subject: "Retitled and marked", status: "sent" });
    expect(typeof (update.payload as Row).sent_at).toBe("string");
    expect(eqValue(update, "status")).toBe("draft");
  });

  it("draft, unchanged, Mark as Awaiting Response: no line writes, one update of only status and sent_at", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    await chooseFromSaveMenu(user, "Mark as Awaiting Response");
    await waitFor(() => expect(writesAfter(before, "quotes")).toHaveLength(1));

    expect(writesAfter(before, "quote_line_items")).toEqual([]);
    const [update] = writesAfter(before, "quotes");
    expect(Object.keys(update.payload as Row).sort()).toEqual(["sent_at", "status"]);
    expect((update.payload as Row).status).toBe("sent");
    expect(eqValue(update, "status")).toBe("draft");
  });

  it("sent by the text, edited, Save Quote: writes nothing, says so, and opens the quote", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    db.status = "sent";
    await retitle(user, "Too late");
    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes/q1"));

    expect(writesAfter(before)).toEqual([]);
    expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Quote already sent", variant: "destructive" }));
  });

  it("sent by the text, unchanged, Convert to Job: the job is created from q1 and nothing else is written", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    db.status = "sent";
    await chooseFromSaveMenu(user, "Convert to Job");
    await waitFor(() => expect(nav.calls).toContain("/jobs/job-1"));

    const writes = writesAfter(before);
    expect(writes.map((c) => `${c.op} ${c.table}`)).toEqual(["insert jobs", "update quotes"]);
    expect(writes[0].payload).toMatchObject({ quote_id: "q1" });
    expect(writes[1].payload).toMatchObject({ status: "converted" });
  });

  it("sent by the text, converted elsewhere, Convert to Job: no job is inserted (XC-02)", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    db.status = "sent";
    db.conversionRead = ok({
      subject: "Texted",
      notes: null,
      customer_id: "0c1c1c1c-0000-4000-8000-000000000001",
      property_id: null,
      amount_total: 0,
      status: "converted",
      converted_at: "2026-09-10T12:00:00Z",
    });
    await chooseFromSaveMenu(user, "Convert to Job");
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Conversion failed" })));

    expect(writesAfter(before)).toEqual([]);
    expect(nav.calls.some((to) => to.startsWith("/jobs/"))).toBe(false);
  });

  it("a failed quote read on Convert to Job inserts no job and toasts Conversion failed (XC-02)", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    db.status = "sent";
    db.conversionRead = failed("e2e: quote re-read stubbed to fail");
    await chooseFromSaveMenu(user, "Convert to Job");
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Conversion failed" })));

    expect(writesAfter(before)).toEqual([]);
    expect(fakeSupabase.calls.some((c) => c.table === "jobs")).toBe(false);
  });

  it("a job insert refused by jobs_one_job_per_quote: writes are ['insert jobs'] only and the toast says the quote already has a job (XC-02)", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    db.status = "sent";
    db.jobInsert = {
      data: null,
      error: { code: "23505", message: 'duplicate key value violates unique constraint "jobs_one_job_per_quote"' },
    };
    await chooseFromSaveMenu(user, "Convert to Job");
    await waitFor(() => expect(toasts.calls).toContainEqual(expect.objectContaining({ title: "Conversion failed" })));

    expect(writesAfter(before).map((c) => `${c.op} ${c.table}`)).toEqual(["insert jobs"]);
    const toast = toasts.calls.find((t) => t.title === "Conversion failed");
    expect(toast?.description).toBe("This quote already has a job, so a second one was not made.");
  });

  it("sent by the text, unchanged, Send as Email: the email is requested for q1 and nothing is written", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    db.status = "sent";
    await waitFor(() => expect(dialogs.email).not.toBeNull());
    await expect(dialogs.email!.onSend({ subject: "Your quote", message: "Hi", sendCopy: false })).resolves.toBeUndefined();

    expect(fakeSupabase.invokes.map((i) => [i.name, i.body.quote_id])).toEqual([["send-quote-email", "q1"]]);
    expect(writesAfter(before)).toEqual([]);
  });

  it("sent by the text, unchanged, Save Quote: writes nothing and says there was nothing to save", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    db.status = "sent";
    await user.click(screen.getByRole("button", { name: "Save Quote" }));
    await waitFor(() => expect(nav.calls).toContain("/quotes"));

    expect(writesAfter(before)).toEqual([]);
    const sentToast = toasts.calls.find((t) => t.title === "Quote already sent");
    expect(sentToast).toBeTruthy();
    expect(sentToast?.variant).toBeUndefined();
  });

  it("draft, unchanged, Send as Email: the email is requested for q1 and the form does not mark it sent first", async () => {
    const user = userEvent.setup();
    const before = await saveByText(user);
    await waitFor(() => expect(dialogs.email).not.toBeNull());
    await dialogs.email!.onSend({ subject: "Your quote", message: "Hi", sendCopy: false });

    expect(fakeSupabase.invokes.map((i) => [i.name, i.body.quote_id])).toEqual([["send-quote-email", "q1"]]);
    expect(writesAfter(before, "quotes")).toEqual([]);
  });
});
