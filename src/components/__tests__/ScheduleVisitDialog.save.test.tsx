/**
 * What Save on the job page's Schedule Visit dialog writes, and in what order.
 *
 * - "Schedule later" used to insert a visit dated TODAY (visits.scheduled_date
 *   cannot be null), which put a visit the office meant to leave unscheduled on
 *   a technician's route for the day. It now saves the team and books nothing.
 * - End date, end time and line items were collected and never sent anywhere;
 *   a visit row has nowhere to keep them, so the inputs are gone.
 * - A booked visit left its job 'unscheduled' with no date, so the Jobs list
 *   and the pipeline kept counting booked work as unscheduled. The first booked
 *   visit now gives an undated, unscheduled job a lead (when it has none) and
 *   then its date, each as a compare-and-set.
 * - The team upsert ran after the visit insert, so a failed upsert reported
 *   "Error scheduling visit" over a visit that existed and a retry booked a
 *   second one. The idempotent upsert now goes first, and once the visit
 *   exists no failure is reported as a failed booking.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

type Call = { method: string; args: unknown[] };
type Chain = { table: string; op: string | null; payload: unknown; calls: Call[] };
type Outcome = { data: unknown; error: { message: string } | null };

const state = vi.hoisted(() => ({
  chains: [] as Array<{ table: string; op: string | null; payload: unknown; calls: Array<{ method: string; args: unknown[] }> }>,
  /** "<table>.<op>#<n>" (n counts from 1 per table and op) -> the answer for that write. */
  outcomes: {} as Record<string, { data: unknown; error: { message: string } | null }>,
  toasts: [] as Array<{ title?: unknown; description?: unknown; variant?: unknown }>,
}));

vi.mock("@/integrations/supabase/client", () => {
  type Method = (...args: unknown[]) => Builder;
  interface Builder {
    insert: Method;
    upsert: Method;
    update: Method;
    select: Method;
    eq: Method;
    is: Method;
    single: Method;
    then: (onFulfilled: (r: Outcome) => unknown, onRejected?: (e: unknown) => unknown) => Promise<unknown>;
  }

  const builder = (table: string): Builder => {
    const chain: Chain = { table, op: null, payload: undefined, calls: [] };
    state.chains.push(chain);

    const settle = (): Outcome => {
      const n = state.chains.filter((c) => c.table === table && c.op === chain.op).indexOf(chain) + 1;
      const scripted = state.outcomes[`${table}.${chain.op}#${n}`];
      if (scripted) return scripted;
      if (chain.op === "insert") return { data: { id: "visit-1" }, error: null };
      // A compare-and-set that matched nothing answers an empty list, which is
      // what PostgREST sends for an UPDATE ... select that touched no row.
      if (chain.op === "update") return { data: [], error: null };
      return { data: null, error: null };
    };

    const op = (name: string): Method => (...args: unknown[]) => {
      chain.op = name;
      chain.payload = args[0];
      chain.calls.push({ method: name, args });
      return api;
    };
    const record = (method: string): Method => (...args: unknown[]) => {
      chain.calls.push({ method, args });
      return api;
    };
    const api: Builder = {
      insert: op("insert"),
      upsert: op("upsert"),
      update: op("update"),
      select: record("select"),
      eq: record("eq"),
      is: record("is"),
      single: record("single"),
      then: (onFulfilled, onRejected) => Promise.resolve(settle()).then(onFulfilled, onRejected),
    };
    return api;
  };

  return { supabase: { from: (table: string) => builder(table) } };
});

vi.mock("@/hooks/use-toast", () => {
  const toast = (t: { title?: unknown; description?: unknown; variant?: unknown }) => {
    state.toasts.push(t);
  };
  return { useToast: () => ({ toast }) };
});
vi.mock("@/hooks/use-phone-href", () => ({ useTelHref: () => undefined, usePhoneHref: () => undefined }));

import ScheduleVisitDialog from "@/components/ScheduleVisitDialog";

// Radix's popper measures its trigger; jsdom has no ResizeObserver.
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (!("ResizeObserver" in globalThis)) {
  Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true, writable: true });
}

const AGENTS = [
  { user_id: "a1", full_name: "Owner One" },
  { user_id: "a2", full_name: "Tina Tech" },
];
const BASE_JOB = {
  id: "job-1",
  property_id: "prop-1",
  customer_id: "cust-1",
  status: "unscheduled",
  scheduled_date: null,
  assigned_agent_id: "a1" as string | null,
  job_type: "repair",
  customers: { name: "Casey Client" },
};

function renderDialog(job: Record<string, unknown> = BASE_JOB) {
  const onOpenChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ScheduleVisitDialog open onOpenChange={onOpenChange} job={job} agents={AGENTS} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { onOpenChange };
}

const writes = () => state.chains.filter((c) => c.op !== null);
const writesTo = (table: string) => writes().filter((c) => c.table === table);
const titles = () => state.toasts.map((t) => t.title);
const checkboxBeside = (text: string) =>
  screen.getByText(text).closest("label")!.querySelector('button[role="checkbox"]') as HTMLElement;
const startDateInput = () => screen.getByText("Start date").nextElementSibling as HTMLInputElement;
/** Each filter call, as "method:arg0:arg1", in the order the chain made them. */
const filters = (c: Chain) =>
  c.calls.filter((k) => k.method !== c.op).map((k) => [k.method, ...k.args].map(String).join(":"));

const PARTIAL = "Visit scheduled, but the job is still marked Unscheduled";

describe("ScheduleVisitDialog — Save", () => {
  beforeEach(() => {
    state.chains = [];
    state.outcomes = {};
    state.toasts = [];
  });

  it("has no end date, end time or line-item inputs, which nothing could save", () => {
    renderDialog();
    for (const text of ["End date", "End time", "Line items", "Add Line Item", "Product / Service"]) {
      expect(screen.queryByText(text), `"${text}" is still offered`).toBeNull();
    }
    expect(screen.getByText("Start date")).toBeTruthy();
    expect(screen.getByText("Start time")).toBeTruthy();
  });

  it("Schedule later saves the team and books no visit", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    await user.click(checkboxBeside("Schedule later"));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(titles()).toContain("Team saved"));
    const team = writesTo("job_team_members");
    expect(team.length).toBe(1);
    expect(team[0].op).toBe("upsert");
    expect(team[0].payload).toEqual([{ job_id: "job-1", agent_id: "a1" }]);
    expect(team[0].calls[0].args[1]).toEqual({ onConflict: "job_id,agent_id" });
    expect(writesTo("visits"), "Schedule later booked a visit").toEqual([]);
    expect(writesTo("jobs"), "Schedule later changed the job").toEqual([]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("a failed team write books nothing, so Save is safe to press again", async () => {
    state.outcomes["job_team_members.upsert#1"] = { data: null, error: { message: "team write refused" } };
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(titles()).toContain("Error scheduling visit"));
    expect(writesTo("visits"), "the visit was written before the team write failed").toEqual([]);
    expect(writesTo("jobs")).toEqual([]);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("a dated Save writes the team, the visit, then the job's lead and date as compare-and-sets", async () => {
    const user = userEvent.setup();
    renderDialog();
    fireEvent.change(startDateInput(), { target: { value: "2026-10-01" } });
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(titles()).toContain("Visit scheduled successfully"));
    expect(writes().map((c) => `${c.table}.${c.op}`)).toEqual([
      "job_team_members.upsert",
      "visits.insert",
      "jobs.update",
      "jobs.update",
    ]);
    const visit = writesTo("visits")[0].payload as Record<string, unknown>;
    expect(visit.scheduled_date).toBe("2026-10-01");
    expect(visit.agent_id).toBe("a1");
    expect(visit.job_id).toBe("job-1");

    const [lead, date] = writesTo("jobs");
    expect(lead.payload).toEqual({ assigned_agent_id: "a1" });
    expect(filters(lead)).toEqual([
      "eq:id:job-1",
      "eq:status:unscheduled",
      "is:scheduled_date:null",
      "is:assigned_agent_id:null",
      "is:deleted_at:null",
      "select:id",
    ]);
    expect(date.payload).toEqual({ status: "scheduled", scheduled_date: "2026-10-01", scheduled_time: null });
    expect(filters(date)).toEqual([
      "eq:id:job-1",
      "eq:status:unscheduled",
      "is:scheduled_date:null",
      "is:deleted_at:null",
      "select:id",
    ]);
  });

  it("a failed date write after the visit exists is reported as a booked visit, never as a failed booking", async () => {
    state.outcomes["jobs.update#2"] = { data: null, error: { message: "date write refused" } };
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(titles()).toContain(PARTIAL));
    expect(titles()).not.toContain("Error scheduling visit");
    expect(writesTo("visits").length).toBe(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("a job with no lead gets the visit's primary team member as its lead, before its date", async () => {
    const user = userEvent.setup();
    renderDialog({ ...BASE_JOB, assigned_agent_id: null });
    expect(screen.getByText("No team members assigned")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Assign" }));
    // The popover renders in a portal, outside the dialog's own subtree.
    await user.click(await waitFor(() => checkboxBeside("Tina Tech")));
    fireEvent.change(startDateInput(), { target: { value: "2026-10-02" } });
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(titles()).toContain("Visit scheduled successfully"));
    const jobs = writesTo("jobs");
    expect(jobs.length).toBe(2);
    expect(jobs[0].payload).toEqual({ assigned_agent_id: "a2" });
    expect(filters(jobs[0])).toEqual([
      "eq:id:job-1",
      "eq:status:unscheduled",
      "is:scheduled_date:null",
      "is:assigned_agent_id:null",
      "is:deleted_at:null",
      "select:id",
    ]);
    expect(jobs[1].payload).toEqual({ status: "scheduled", scheduled_date: "2026-10-02", scheduled_time: null });
    expect((writesTo("visits")[0].payload as Record<string, unknown>).agent_id).toBe("a2");
  });

  it("a failed lead write skips the date write, so the job is never dated without a lead", async () => {
    state.outcomes["jobs.update#1"] = { data: null, error: { message: "lead write refused" } };
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(titles()).toContain(PARTIAL));
    expect(writesTo("jobs").length, "the date was written after the lead write failed").toBe(1);
    expect(titles()).not.toContain("Error scheduling visit");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
