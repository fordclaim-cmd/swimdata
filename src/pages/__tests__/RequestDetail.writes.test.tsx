/**
 * What the work order page offers and what it reports after a write.
 *
 * XC-11: a converted work order (by its status, or by a quote or live job that
 *   carries its id) offers Open Quote / Open Job instead of Convert, and the
 *   status control says Converted.
 * XC-14 / WO-08: a write the database refuses comes back as a zero-row success,
 *   so a refused status change, assignment or edit must be reported as refused,
 *   not as saved; and a read-only seat is shown no status select, Archive or
 *   Convert.
 * WO-09: a work order with no client links to the job form without customer=.
 * WO-10: an edit or a technician's reschedule keeps to 6:00 AM to 8:00 PM.
 * WO-11: the footer names who last changed the work order only when that is
 *   recorded. work_orders had no updated_by, so every footer said "by System".
 * WO-14: Convert to Quote is offered only to an admin or a manager (QuoteCreate
 *   sends anyone else to /home), and Delete only to a role the database lets
 *   delete a work order.
 * WO-15: the edit form offers no archived pool for a new link, but keeps the
 *   one the work order is already on.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { WorkOrderConversions } from "@/lib/work-order-rules";

vi.mock("@/integrations/supabase/client", async () => (await import("@/test/fake-supabase-db")).fakeClientModule());

interface AuthState {
  user: { id: string };
  isAdmin: boolean;
  isManager: boolean;
  isReporter: boolean;
  role: string;
}

const ADMIN: AuthState = { user: { id: "owner-1" }, isAdmin: true, isManager: false, isReporter: false, role: "admin" };

const mocks = vi.hoisted(() => ({
  auth: { current: null as AuthState | null },
  conversions: { current: { quotes: [], jobs: [] } as WorkOrderConversions },
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth.current }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/lib/route-techs", () => ({ fetchRouteTechs: async () => [{ user_id: "tech-1", full_name: "Tech One" }] }));
vi.mock("@/lib/work-order-convertible", () => ({
  fetchWorkOrderConversions: async () => mocks.conversions.current,
  checkWorkOrderConvertible: async () => null,
}));
vi.mock("@/components/RequestPhotos", () => ({ RequestPhotos: () => null }));
vi.mock("@/components/WorkOrderNotes", () => ({ default: () => null }));
vi.mock("@/components/WorkOrderCustomFields", () => ({ default: () => null }));
vi.mock("@/components/MobileHeader", () => ({ default: () => null }));

import { fakeDb, resetFakeDb } from "@/test/fake-supabase-db";
import { SERVICE_TIME_WINDOW_MESSAGE } from "@/lib/work-order-rules";
import RequestDetail from "@/pages/RequestDetail";

const WO = "0b7a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const CLIENT = "11111111-2222-4333-8444-555555555555";

function seed(overrides: Record<string, unknown> = {}) {
  resetFakeDb({
    work_orders: [
      {
        id: WO,
        title: "Heater will not fire",
        status: "new",
        work_order_type: "Repair",
        description: "Came on cold.",
        customer_id: CLIENT,
        property_id: null,
        location_override: null,
        assigned_to: null,
        scheduled_date: null,
        scheduled_time: null,
        requested_date: "2026-09-01",
        created_at: "2026-09-01T12:00:00Z",
        updated_at: "2026-09-01T12:00:00Z",
        created_by: "owner-1",
        updated_by: null,
        customers: { id: CLIENT, name: "Client One", status: "active" },
        locations: null,
        ...overrides,
      },
    ],
    profiles: [{ user_id: "owner-1", full_name: "Owner One" }, { user_id: "tech-1", full_name: "Tech One" }],
    locations: [],
  });
}

function WhereAmI() {
  const location = useLocation();
  return <p data-testid="landed">{`${location.pathname}${location.search}`}</p>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/requests/${WO}`]}>
        <Routes>
          <Route path="/requests/:id" element={<RequestDetail />} />
          <Route path="*" element={<WhereAmI />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// Radix leaves pointer-events: none on <body> for a moment after a sheet
// closes, which user-event would otherwise refuse to click through.
const setupUser = () => userEvent.setup({ pointerEventsCheck: 0 });

/** Wait for the work order to render, then open the phone's More sheet. */
async function openSheet(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText("Came on cold.");
  await user.click(await screen.findByRole("button", { name: /More/ }));
  return within(await screen.findByRole("dialog"));
}

/** The combobox whose text matches, once one does. */
const comboboxWith = (text: RegExp) =>
  waitFor(() => {
    const match = screen.queryAllByRole("combobox").find((c) => text.test(c.textContent ?? ""));
    if (!match) throw new Error(`no combobox reads ${text}`);
    return match;
  });

beforeEach(() => {
  mocks.auth.current = ADMIN;
  mocks.conversions.current = { quotes: [], jobs: [] };
  mocks.toast.error.mockClear();
  mocks.toast.success.mockClear();
  seed();
});

describe("a converted work order", () => {
  it("(a) marked converted offers no Convert, and its status control says Converted", async () => {
    seed({ status: "converted" });
    const user = setupUser();
    renderPage();
    const sheet = await openSheet(user);
    expect(sheet.queryByRole("button", { name: /Convert to Quote/ })).toBeNull();
    expect(sheet.queryByRole("button", { name: /Convert to Job/ })).toBeNull();
    await user.keyboard("{Escape}");
    expect(await comboboxWith(/^Converted$/)).toBeInTheDocument();
  });

  it("(b) open but already quoted offers Open Quote instead of Convert", async () => {
    mocks.conversions.current = { quotes: [{ id: "q-12", quote_number: 12 }], jobs: [] };
    const user = setupUser();
    renderPage();
    const sheet = await openSheet(user);
    expect(await sheet.findByRole("button", { name: /Open Quote #12/ })).toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: /Convert to Quote/ })).toBeNull();
    expect(sheet.queryByRole("button", { name: /Convert to Job/ })).toBeNull();
    await user.click(sheet.getByRole("button", { name: /Open Quote #12/ }));
    expect(await screen.findByTestId("landed")).toHaveTextContent("/quotes/q-12");
  });
});

describe("a write the database refuses", () => {
  it("(c) Archive that changes no rows is reported as refused", async () => {
    fakeDb.refuseWrites.add("work_orders");
    const user = setupUser();
    renderPage();
    const sheet = await openSheet(user);
    await user.click(sheet.getByRole("button", { name: /Archive/ }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Couldn't update status", expect.anything()));
    expect(mocks.toast.success).not.toHaveBeenCalledWith("Status updated");
  });

  it("(d) an assignment and an edit that change no rows are reported as refused, and the editor stays open", async () => {
    fakeDb.refuseWrites.add("work_orders");
    const user = setupUser();
    renderPage();
    await screen.findByText("Came on cold.");
    await user.click(await comboboxWith(/Unassigned/));
    await user.click(await screen.findByRole("option", { name: "Tech One" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Couldn't assign tech", expect.anything()));
    expect(mocks.toast.success).not.toHaveBeenCalledWith("Tech assigned");

    await user.click(screen.getByRole("button", { name: /^Edit$/ }));
    expect(await screen.findByText("Edit Work Order")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("Failed to save changes", expect.anything()));
    expect(mocks.toast.success).not.toHaveBeenCalledWith("Work order updated");
    expect(screen.getByText("Edit Work Order")).toBeInTheDocument();
  });
});

describe("a read-only seat", () => {
  it("(e) sees the status as a pill and is offered no More actions", async () => {
    mocks.auth.current = { user: { id: "reader-1" }, isAdmin: false, isManager: false, isReporter: true, role: "reporter" };
    renderPage();
    expect(await screen.findByText("Came on cold.")).toBeInTheDocument();
    expect(screen.queryAllByRole("combobox").filter((c) => /New|Change status/.test(c.textContent ?? ""))).toEqual([]);
    expect(screen.getByText("New")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /More/ })).toBeNull();
  });
});

describe("a work order with no client", () => {
  it("(f) links to the job form without customer=", async () => {
    seed({ customer_id: null, customers: null });
    const user = setupUser();
    renderPage();
    const sheet = await openSheet(user);
    await user.click(sheet.getByRole("button", { name: /Convert to Job/ }));
    const landed = await screen.findByTestId("landed");
    expect(landed).toHaveTextContent(`/jobs/new`);
    expect(landed).toHaveTextContent(`requestId=${WO}`);
    expect(landed.textContent).not.toContain("customer=");
  });
});

describe("the service time window", () => {
  const timeInput = () => {
    const input = screen.getByText("Scheduled Time").parentElement?.querySelector("input");
    if (!input) throw new Error("no Scheduled Time input");
    return input;
  };

  it("(g) an edit to 11:00 PM is refused before anything is written", async () => {
    const user = setupUser();
    renderPage();
    await user.click(await screen.findByRole("button", { name: /^Edit$/ }));
    const input = timeInput();
    await user.clear(input);
    await user.type(input, "23:00");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(SERVICE_TIME_WINDOW_MESSAGE));
    expect(fakeDb.updates.filter((u) => u.table === "work_orders")).toEqual([]);
  });

  it("(h) a technician's reschedule to 5:00 AM is refused the same way", async () => {
    mocks.auth.current = { user: { id: "tech-1" }, isAdmin: false, isManager: false, isReporter: false, role: "agent" };
    seed({ assigned_to: "tech-1" });
    fakeDb.rpc.get_own_agent_type = "technician";
    const user = setupUser();
    renderPage();
    await user.click(await screen.findByRole("button", { name: /^Reschedule$/ }));
    const input = timeInput();
    await user.clear(input);
    await user.type(input, "05:00");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(SERVICE_TIME_WINDOW_MESSAGE));
    expect(fakeDb.updates.filter((u) => u.table === "work_orders")).toEqual([]);
  });
});

describe("the footer", () => {
  /** The Updated line, once the creator's name has resolved (the actor read has landed). */
  async function updatedLine() {
    await waitFor(() => expect(screen.getByText(/^Created /).textContent).toContain("by Owner One"));
    return screen.getByText(/^Updated /);
  }

  it("(i) names nobody for the last change when the work order does not record who made it", async () => {
    seed({ updated_by: null });
    const first = renderPage();
    let line = await updatedLine();
    expect(line.textContent).not.toContain("by System");
    expect(line.textContent).not.toContain(" · by ");
    first.unmount();

    // Before the held migration work_orders has no updated_by column at all.
    seed();
    delete fakeDb.rows.work_orders[0].updated_by;
    renderPage();
    line = await updatedLine();
    expect(line.textContent).not.toContain("by System");
    expect(line.textContent).not.toContain(" · by ");
  });

  it("(ii) names the person when the work order records who last changed it", async () => {
    seed({ updated_by: "tech-1" });
    renderPage();
    await waitFor(() => expect(screen.getByText(/^Updated /).textContent).toContain("· by Tech One"));
  });
});

describe("what each role is offered", () => {
  it("(j) a technician is offered Convert to Job and Archive on their own work order, but not Convert to Quote or Delete", async () => {
    mocks.auth.current = { user: { id: "tech-1" }, isAdmin: false, isManager: false, isReporter: false, role: "agent" };
    seed({ created_by: "tech-1", assigned_to: "tech-1" });
    fakeDb.rpc.get_own_agent_type = "technician";
    const user = setupUser();
    renderPage();
    const sheet = await openSheet(user);
    expect(await sheet.findByRole("button", { name: /Convert to Job/ })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: /Archive/ })).toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: /Convert to Quote/ })).toBeNull();
    expect(sheet.queryByRole("button", { name: /Delete/ })).toBeNull();
  });

  it("(k) the office is offered Delete on its own work order, but not Convert to Quote", async () => {
    mocks.auth.current = { user: { id: "office-1" }, isAdmin: false, isManager: false, isReporter: false, role: "office" };
    seed({ created_by: "office-1" });
    const user = setupUser();
    renderPage();
    const sheet = await openSheet(user);
    expect(await sheet.findByRole("button", { name: /Convert to Job/ })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: /Delete/ })).toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: /Convert to Quote/ })).toBeNull();
  });

  it("(l) a manager is offered Convert to Quote, and Delete only on a work order they created", async () => {
    mocks.auth.current = { user: { id: "mgr-1" }, isAdmin: false, isManager: true, isReporter: false, role: "manager" };
    seed({ created_by: "mgr-1" });
    const user = setupUser();
    const own = renderPage();
    let sheet = await openSheet(user);
    expect(await sheet.findByRole("button", { name: /Convert to Quote/ })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: /Delete/ })).toBeInTheDocument();
    own.unmount();

    seed({ created_by: "owner-1" });
    renderPage();
    sheet = await openSheet(user);
    expect(await sheet.findByRole("button", { name: /Convert to Quote/ })).toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: /Delete/ })).toBeNull();
  });
});

describe("the edit form's saved locations", () => {
  it("(m) offers no archived pool, but keeps and marks the archived pool the work order is already on", async () => {
    seed({ property_id: "p-old" });
    const place = { customer_id: CLIENT, address: "1 Pool Rd", city: "Jupiter", state: "FL", zip: "33458" };
    fakeDb.rows.locations = [
      { id: "p-1", name: "Pool A", active: true, ...place },
      { id: "p-old", name: "Old Pool", active: false, ...place },
      { id: "p-gone", name: "Gone Pool", active: false, ...place },
    ];
    const user = setupUser();
    renderPage();
    await user.click(await screen.findByRole("button", { name: /^Edit$/ }));

    // Selected, not blank: a title-only edit must not read as unlinking it.
    const picker = await comboboxWith(/Old Pool/);
    await user.click(picker);
    expect(await screen.findByRole("option", { name: /^Pool A — / })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /^Old Pool \(archived\) — / })).toBeInTheDocument();
    expect(screen.queryAllByRole("option").filter((o) => /Gone Pool/.test(o.textContent ?? ""))).toEqual([]);
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Work order updated"));
    const saved = fakeDb.updates.filter((u) => u.table === "work_orders");
    expect(saved).toHaveLength(1);
    expect(saved[0].values.property_id).toBe("p-old");

    // The harness returns every column whatever is selected, so only the logged
    // select proves the real read carries the column the filter depends on.
    const locationReads = fakeDb.log.filter((entry) => entry.startsWith("locations:select:"));
    expect(locationReads.length).toBeGreaterThan(0);
    expect(locationReads.every((entry) => /\bactive\b/.test(entry.slice("locations:select:".length)))).toBe(true);
  });
});
