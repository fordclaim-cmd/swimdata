/**
 * A work order's custom field card while its stored values load (WO-16).
 *
 * The values read defaulted to a fresh [] on every render, and the effect that
 * seeds the form ran on each one, so whatever was typed while the read was
 * pending was reset to the defaults over and over (and forever after a failed
 * read). Save, which writes every field, could also be pressed before the
 * stored values were known and overwrite them with defaults.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Row = Record<string, unknown>;
type ReadOutcome = Row[] | { message: string };

const state = vi.hoisted(() => ({
  defs: [] as Array<Record<string, unknown>>,
  /** Settles the custom_field_values read, to its rows or to the error it fails with; replaced per test. */
  values: Promise.resolve([] as Array<Record<string, unknown>> | { message: string }),
  upserts: [] as Array<{ rows: unknown; options: unknown }>,
}));

vi.mock("@/integrations/supabase/client", () => {
  interface Result {
    data: unknown;
    error: { message: string } | null;
  }
  interface Builder {
    select: (...args: unknown[]) => Builder;
    eq: (...args: unknown[]) => Builder;
    order: (...args: unknown[]) => Builder;
    upsert: (rows: unknown, options?: unknown) => Builder;
    then: (onFulfilled: (r: Result) => unknown, onRejected?: (reason: unknown) => unknown) => Promise<unknown>;
  }
  const builder = (table: string): Builder => {
    let upserting = false;
    const settle = async (): Promise<Result> => {
      if (upserting) return { data: null, error: null };
      if (table === "custom_field_definitions") return { data: state.defs, error: null };
      if (table === "custom_field_values") {
        const outcome = await state.values;
        return Array.isArray(outcome) ? { data: outcome, error: null } : { data: null, error: outcome };
      }
      return { data: [], error: null };
    };
    const api: Builder = {
      select: () => api,
      eq: () => api,
      order: () => api,
      upsert: (rows, options) => {
        upserting = true;
        state.upserts.push({ rows, options });
        return api;
      },
      then: (onFulfilled, onRejected) => settle().then(onFulfilled, onRejected),
    };
    return api;
  };
  return { supabase: { from: (table: string) => builder(table) } };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isReporter: false }) }));
vi.mock("@/lib/route-techs", () => ({ fetchRouteTechs: async () => [] }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import WorkOrderCustomFields from "@/components/WorkOrderCustomFields";

const WO = "wo-1";
const definition = (id: string, display_name: string, field_type: string, sort_order: number) => ({
  id,
  field_type,
  internal_name: id,
  display_name,
  description: null,
  is_required: false,
  default_value: null,
  options: null,
  applies_to_types: null,
  sort_order,
});
const CHLORINE = definition("f-chlorine", "Chlorine", "text", 1);
const HEATER = definition("f-heater", "Heater", "boolean", 2);

const stored = (field_id: string, over: Row): Row => ({
  field_id,
  value_text: null,
  value_number: null,
  value_boolean: null,
  value_date: null,
  value_datetime: null,
  value_json: null,
  ...over,
});

function held(): { promise: Promise<ReadOutcome>; release: (outcome: ReadOutcome) => void } {
  let release: (outcome: ReadOutcome) => void = () => undefined;
  const promise = new Promise<ReadOutcome>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WorkOrderCustomFields requestId={WO} requestType="Repair" />
    </QueryClientProvider>,
  );
}

async function chlorineInput(): Promise<HTMLInputElement> {
  const label = await screen.findByText("Chlorine");
  const input = label.parentElement?.querySelector("input");
  if (!input) throw new Error("no Chlorine input");
  return input;
}

const saveButton = () => screen.getByRole("button", { name: /^(Save|Saving\.\.\.|Loading\.\.\.)$/ });

/** Lets queued renders, effects and timers run. */
const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });

beforeEach(() => {
  state.defs = [CHLORINE, HEATER];
  state.values = Promise.resolve([]);
  state.upserts = [];
});

describe("the custom field card while its stored values load", () => {
  it("(a) keeps what is typed while the read is pending, and Save waits for it", async () => {
    const read = held();
    state.values = read.promise;
    const user = userEvent.setup();
    renderCard();

    await user.type(await chlorineInput(), "7.4");
    await flush();
    expect(await chlorineInput()).toHaveValue("7.4");
    expect(saveButton()).toBeDisabled();
  });

  it("(b) stored values that land later fill the untouched fields, keep what was typed, and Save writes both", async () => {
    const read = held();
    state.values = read.promise;
    const user = userEvent.setup();
    renderCard();
    await user.type(await chlorineInput(), "7.4");

    await act(async () => {
      read.release([stored(HEATER.id, { value_boolean: true })]);
    });
    await waitFor(() => expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true"));
    expect(await chlorineInput()).toHaveValue("7.4");

    await waitFor(() => expect(saveButton()).toBeEnabled());
    await user.click(saveButton());
    await waitFor(() => expect(state.upserts).toHaveLength(1));
    expect(state.upserts[0].rows).toEqual([
      expect.objectContaining({ field_id: CHLORINE.id, entity_id: WO, value_text: "7.4" }),
      expect.objectContaining({ field_id: HEATER.id, entity_id: WO, value_boolean: true }),
    ]);
    expect(state.upserts[0].options).toEqual({ onConflict: "field_id,entity_id" });
  });

  it("(c) a failed read says so and offers Retry, Save never writes over values it could not read, and what was typed stays", async () => {
    const read = held();
    state.values = read.promise;
    const user = userEvent.setup();
    renderCard();
    await user.type(await chlorineInput(), "7.4");

    await act(async () => {
      read.release({ message: "values read failed" });
    });
    expect(await screen.findByText(/Couldn't load the saved values/)).toHaveTextContent("values read failed");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    await user.click(saveButton());
    await flush();
    expect(state.upserts).toEqual([]);
    expect(await chlorineInput()).toHaveValue("7.4");

    // A retry that succeeds lets Save through, still keeping what was typed.
    state.values = Promise.resolve([]);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(screen.queryByText(/Couldn't load the saved values/)).toBeNull();
    expect(await chlorineInput()).toHaveValue("7.4");
  });
});
