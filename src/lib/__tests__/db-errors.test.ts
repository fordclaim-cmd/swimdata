import { describe, it, expect, vi, afterEach } from "vitest";
import {
  describeDbError,
  humanizeDbError,
  reportDbError,
  readDbError,
  fieldLabel,
} from "@/lib/db-errors";
import { humanizeError, friendlyToastProps, containsRawErrorText } from "@/lib/friendly-errors";

/**
 * Error messages are the code that rots silently: nobody reads one until the
 * moment it matters, and by then it has been wrong for months. This file is the
 * only thing that looks at them on purpose.
 *
 * The anchor case is the one the owner actually hit on 2026-08-25 — a POST to
 * /rest/v1/jobs with `customer_id: ""`, answered by Postgres with
 * `invalid input syntax for type uuid: ""`, shown to him verbatim.
 */

/** The exact PostgrestError shape supabase-js hands a call site. */
const pgError = (over: Partial<Record<string, unknown>> = {}) => ({
  code: "",
  message: "",
  details: "",
  hint: "",
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* ─────────────────────── the message the owner saw ──────────────────────── */

describe("22P02 — the bug the owner reported", () => {
  const OWNERS_ERROR = pgError({
    code: "22P02",
    message: 'invalid input syntax for type uuid: ""',
  });

  it("never repeats the raw Postgres wording back to the user", () => {
    const out = humanizeDbError(OWNERS_ERROR);
    expect(out).not.toMatch(/invalid input syntax/i);
    expect(out).not.toMatch(/uuid/i);
    expect(containsRawErrorText(out)).toBe(false);
  });

  it("tells the user a required choice is blank, not that a record vanished", () => {
    // The old rule answered "We couldn't find that record — it may have been
    // deleted", which sends someone hunting for a missing client when the real
    // problem is that they never picked one.
    const out = humanizeDbError(OWNERS_ERROR);
    expect(out).toMatch(/blank|required/i);
    expect(out).not.toMatch(/deleted/i);
  });

  it("names the field and the thing being saved when the screen knows them", () => {
    expect(humanizeDbError(OWNERS_ERROR, { field: "customer_id", subject: "job" })).toBe(
      "Please choose a client for this job.",
    );
  });

  it("still reads as an instruction without a subject", () => {
    expect(humanizeDbError(OWNERS_ERROR, { field: "customer_id" })).toBe(
      "Please choose a client before saving.",
    );
  });

  it("distinguishes a blank choice from a uuid that points at a deleted row", () => {
    const missing = pgError({
      code: "22P02",
      message: "invalid input syntax for type uuid: \"not-a-uuid\"",
    });
    expect(humanizeDbError(missing)).toMatch(/couldn't find that record/i);
    expect(humanizeDbError(missing)).not.toMatch(/blank/i);
  });

  it("handles the other 22P02 types the app can produce", () => {
    expect(
      humanizeDbError(pgError({ code: "22P02", message: 'invalid input syntax for type date: "13/45/2026"' })),
    ).toMatch(/date/i);
    expect(
      humanizeDbError(pgError({ code: "22P02", message: 'invalid input syntax for type numeric: "abc"' })),
    ).toMatch(/number/i);
  });

  it("recognises the failure even when only the raw string survived", () => {
    // Plenty of call sites do `throw new Error(err.message)` and lose the code.
    const out = humanizeDbError('invalid input syntax for type uuid: ""');
    expect(out).not.toMatch(/invalid input syntax/i);
    expect(describeDbError('invalid input syntax for type uuid: ""')?.code).toBe("22P02");
  });
});

/* ───────────────────────── the required code table ──────────────────────── */

describe("required SQLSTATE coverage", () => {
  it("23505 unique violation says which value to change", () => {
    const generic = describeDbError(
      pgError({
        code: "23505",
        message: 'duplicate key value violates unique constraint "properties_nickname_key"',
      }),
    );
    expect(generic?.audience).toBe("user-can-fix");
    expect(generic?.message).toMatch(/already taken/i);
    expect(generic?.message).not.toMatch(/duplicate key/i);

    expect(
      humanizeDbError(
        pgError({
          code: "23505",
          message: 'duplicate key value violates unique constraint "customers_email_unique_ci"',
        }),
      ),
    ).toMatch(/email address is already used/i);

    expect(
      humanizeDbError(
        pgError({
          code: "23505",
          message: 'duplicate key value violates unique constraint "customers_phone_unique_norm"',
        }),
      ),
    ).toMatch(/phone number is already used/i);
  });

  it("a 23505 on jobs_one_job_per_quote says the quote already has a job (XC-02)", () => {
    expect(
      humanizeDbError(
        pgError({
          code: "23505",
          message: 'duplicate key value violates unique constraint "jobs_one_job_per_quote"',
          details: "Key (quote_id)=(0b6f7a52-1c1e-4d7c-9d0e-2f4b1c7e8a90) already exists.",
        }),
      ),
    ).toBe("This quote already has a job, so a second one was not made. Open the quote to find its job.");
  });

  it("23503 tells apart 'still has children' from 'parent is gone'", () => {
    const blockedDelete = humanizeDbError(
      pgError({
        code: "23503",
        message: 'update or delete on table "customers" violates foreign key constraint "jobs_customer_id_fkey" on table "jobs"',
        details: 'Key (id)=(abc) is still referenced from table "jobs".',
      }),
    );
    expect(blockedDelete).toMatch(/still linked/i);
    expect(blockedDelete).toMatch(/remove or reassign/i);

    const danglingParent = humanizeDbError(
      pgError({
        code: "23503",
        message: 'insert or update on table "jobs" violates foreign key constraint "jobs_customer_id_fkey"',
        details: 'Key (customer_id)=(abc) is not present in table "customers".',
      }),
    );
    expect(danglingParent).toMatch(/client you picked no longer exists/i);
    expect(danglingParent).toMatch(/reload/i);
  });

  it("23514 check constraint points at the value, not the constraint", () => {
    const out = humanizeDbError(
      pgError({
        code: "23514",
        message: 'new row for relation "invoices" violates check constraint "invoices_amount_positive"',
      }),
    );
    expect(out).toMatch(/greater than zero/i);
    expect(out).not.toMatch(/check constraint/i);
  });

  it("23502 not-null names the field that is empty", () => {
    expect(
      humanizeDbError(
        pgError({
          code: "23502",
          message: 'null value in column "property_id" of relation "visits" violates not-null constraint',
        }),
      ),
    ).toBe("The property is required. Please fill it in and try again.");
  });

  it("42501 permission denied tells the user who can grant access", () => {
    const out = describeDbError(
      pgError({ code: "42501", message: 'new row violates row-level security policy for table "jobs"' }),
    );
    expect(out?.audience).toBe("user-can-fix");
    expect(out?.message).toMatch(/don't have permission/i);
    expect(out?.message).toMatch(/owner or admin/i);
    expect(out?.message).not.toMatch(/row-level security/i);
  });

  it("42703 undefined column blames the app, not the person, and says it is logged", () => {
    const out = describeDbError(
      pgError({ code: "42703", message: 'column visits.location_id does not exist' }),
    );
    expect(out?.audience).toBe("app-is-broken");
    // The important half: it must NOT imply the user can fix this.
    expect(out?.message).not.toMatch(/please check|your entries|try a different/i);
    expect(out?.message).toMatch(/isn't anything you did/i);
    expect(out?.message).toMatch(/logged/i);
  });

  it("PGRST116 tells apart no rows from too many rows", () => {
    expect(
      humanizeDbError(pgError({ code: "PGRST116", details: "The result contains 0 rows" })),
    ).toMatch(/couldn't find that record/i);

    expect(
      humanizeDbError(pgError({ code: "PGRST116", details: "JSON object requested, multiple (or no) rows returned; results contain 4 rows" })),
    ).toMatch(/more than one match/i);
  });

  it("PGRST200 and PGRST205 are schema-cache faults, so they blame the app", () => {
    for (const code of ["PGRST200", "PGRST205"]) {
      const out = describeDbError(pgError({ code, message: "Could not find a relationship in the schema cache" }));
      expect(out?.audience, code).toBe("app-is-broken");
      expect(out?.message, code).toMatch(/isn't anything you did/i);
      expect(out?.message, code).not.toMatch(/schema cache/i);
    }
  });
});

/* ──────────────────────── properties that must hold ─────────────────────── */

describe("invariants", () => {
  const CORPUS: Array<Record<string, unknown>> = [
    pgError({ code: "22P02", message: 'invalid input syntax for type uuid: ""' }),
    pgError({ code: "22001", message: "value too long for type character varying(50)" }),
    pgError({ code: "22003", message: "numeric field overflow" }),
    pgError({ code: "23502", message: 'null value in column "customer_id" of relation "jobs" violates not-null constraint' }),
    pgError({ code: "23503", details: 'Key (customer_id)=(x) is not present in table "customers".' }),
    pgError({ code: "23505", message: 'duplicate key value violates unique constraint "x_key"' }),
    pgError({ code: "23514", message: 'violates check constraint "c"' }),
    pgError({ code: "23P01", message: 'conflicting key value violates exclusion constraint "e"' }),
    pgError({ code: "40001", message: "could not serialize access due to concurrent update" }),
    pgError({ code: "42501", message: "permission denied for table jobs" }),
    pgError({ code: "42703", message: 'column "nope" does not exist' }),
    pgError({ code: "42P01", message: 'relation "nope" does not exist' }),
    pgError({ code: "42883", message: "function nope(uuid) does not exist" }),
    pgError({ code: "57014", message: "canceling statement due to statement timeout" }),
    pgError({ code: "PGRST116", details: "The result contains 0 rows" }),
    pgError({ code: "PGRST200", message: "Could not find a relationship in the schema cache" }),
    pgError({ code: "PGRST204", message: "Could not find the 'x' column in the schema cache" }),
    pgError({ code: "PGRST205", message: "Could not find the table in the schema cache" }),
    pgError({ code: "PGRST301", message: "JWT expired" }),
    pgError({ code: "P0001", message: "A client must have an email address before it can be invoiced" }),
    pgError({ code: "XX000", message: "internal error" }),
  ];

  it("never leaks raw database wording for any covered code", () => {
    for (const err of CORPUS) {
      const out = humanizeDbError(err);
      expect(containsRawErrorText(out), `${err.code}: ${out}`).toBe(false);
      expect(out, String(err.code)).not.toMatch(/\bconstraint\b|\brelation\b|SQLSTATE|PGRST/i);
    }
  });

  it("always produces a sentence — capitalised, punctuated, non-empty", () => {
    for (const err of CORPUS) {
      const out = humanizeDbError(err);
      expect(out.length, String(err.code)).toBeGreaterThan(10);
      expect(out[0], String(err.code)).toBe(out[0].toUpperCase());
      expect(out.trim().endsWith("."), `${err.code}: ${out}`).toBe(true);
    }
  });

  it("classifies every covered code as somebody's problem", () => {
    for (const err of CORPUS) {
      const out = describeDbError(err);
      expect(out, String(err.code)).not.toBeNull();
      expect(["user-can-fix", "app-is-broken", "try-again"]).toContain(out!.audience);
    }
  });

  it("passes a hand-written trigger message through instead of overwriting it", () => {
    // P0001 is a business rule someone wrote for humans. Replacing it with a
    // generic sentence would throw away the most useful message in the system.
    expect(
      humanizeDbError(pgError({ code: "P0001", message: "A client must have an email address before it can be invoiced" })),
    ).toBe("A client must have an email address before it can be invoiced.");
  });

  it("returns null for things that are not database errors", () => {
    expect(describeDbError(null)).toBeNull();
    expect(describeDbError(new Error("Failed to fetch"))).toBeNull();
    expect(describeDbError({ message: "Invalid login credentials", code: "invalid_credentials" })).toBeNull();
    expect(describeDbError("Something went wrong")).toBeNull();
  });

  it("does not mistake an HTTP status in `code` for a SQLSTATE", () => {
    expect(readDbError({ code: "400", message: "Bad Request" }).code).toBe("");
  });
});

describe("fieldLabel", () => {
  it("turns column names into words a person uses", () => {
    expect(fieldLabel("customer_id")).toBe("client");
    expect(fieldLabel("assigned_agent_id")).toBe("technician");
    expect(fieldLabel("property_id")).toBe("property");
    expect(fieldLabel("work_order_id")).toBe("job");
  });

  it("degrades gracefully for a column it has never seen", () => {
    expect(fieldLabel("gate_code")).toBe("gate code");
    expect(fieldLabel("widget_id")).toBe("widget");
    expect(fieldLabel(undefined)).toBe("");
  });
});

/* ─────────────────── the raw text must survive, in the console ──────────── */

describe("the raw error is kept for whoever has to debug it", () => {
  it("reportDbError logs the original and returns only the sentence", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = pgError({ code: "22P02", message: 'invalid input syntax for type uuid: ""' });

    const shown = reportDbError("JobCreate.handleSave", err, { field: "customer_id", subject: "job" });

    expect(shown).toBe("Please choose a client for this job.");
    expect(spy).toHaveBeenCalledOnce();
    // The raw object itself goes to the console, not a summary of it.
    expect(spy.mock.calls[0]).toContain(err);
    expect(String(spy.mock.calls[0][0])).toContain("JobCreate.handleSave");
  });
});

/* ───────────────────── both toast systems route through it ──────────────── */

describe("toast plumbing", () => {
  it("humanizeError delegates database failures to the code table", () => {
    // Same entry point the sonner patch and 4 direct call sites already use.
    const out = humanizeError(pgError({ code: "22P02", message: 'invalid input syntax for type uuid: ""' }));
    expect(out).not.toMatch(/invalid input syntax/i);
    expect(out).toMatch(/blank|required/i);
  });

  it("humanizeError still answers non-database failures itself", () => {
    expect(humanizeError(new Error("Failed to fetch"))).toMatch(/internet connection/i);
    expect(humanizeError({ message: "Invalid login credentials" })).toMatch(/email or password/i);
  });

  it("friendlyToastProps rewrites the description the shadcn toast would render", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const out = friendlyToastProps({
      title: "Error creating job",
      description: 'invalid input syntax for type uuid: ""',
      variant: "destructive",
    });

    expect(out.title).toBe("Error creating job");
    expect(String(out.description)).not.toMatch(/invalid input syntax/i);
    // ...and the original is still in the console.
    expect(spy).toHaveBeenCalledWith(
      "[toast] raw error hidden from user:",
      'invalid input syntax for type uuid: ""',
    );
  });

  it("friendlyToastProps leaves a message that was already written for people alone", () => {
    const out = friendlyToastProps({
      title: "Error",
      description: "Please choose a client for this job.",
      variant: "destructive",
    });
    expect(out.description).toBe("Please choose a client for this job.");
  });

  it("friendlyToastProps humanizes the title when there is no description", () => {
    const out = friendlyToastProps({
      title: 'duplicate key value violates unique constraint "customers_email_unique_ci"',
      variant: "destructive",
    });
    expect(String(out.title)).toMatch(/email address is already used/i);
  });

  it("does not swallow a long description written by a person", () => {
    // humanizeError gives up over 200 characters and returns its generic
    // fallback. On the toast path that would replace a real explanation with
    // "Something went wrong", which is strictly worse than saying nothing.
    const long = `We couldn't send this invoice because the client has no email address on file. ${"Add one on their profile and try again. ".repeat(4)}`;
    expect(long.length).toBeGreaterThan(200);
    const out = friendlyToastProps({ title: "Error", description: long, variant: "destructive" });
    expect(out.description).toBe(long);
  });

  it("leaves non-string descriptions (React nodes) untouched", () => {
    const node = { $$typeof: Symbol.for("react.element") };
    const out = friendlyToastProps({ title: "Error", description: node, variant: "destructive" });
    expect(out.description).toBe(node);
  });
});
