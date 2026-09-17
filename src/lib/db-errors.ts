/**
 * The one place that turns a database failure into a sentence a person can act on.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 *
 * On 2026-08-25 the owner saved a job and was shown, verbatim:
 *
 *     invalid input syntax for type uuid: ""
 *
 * His reply was the whole specification for this file: "need laymen terms, no
 * one understand invalid input syntax for type uuid".
 *
 * `friendly-errors.ts` already existed and already had a rule for that string —
 * but it was only ever installed over sonner's `toast.error`, and the screen he
 * was on uses the *other* toast system (`@/hooks/use-toast`, 65 files). So the
 * humanizing layer covered 44 files and the error came out of one of the other
 * 65. Reproduced in a real browser against the running dev server:
 *
 *     toast({ title: "Error creating job",
 *             description: 'invalid input syntax for type uuid: ""',
 *             variant: "destructive" })
 *     -> rendered text: 'Error creating job\ninvalid input syntax for type uuid: ""'
 *
 * That is why this module is keyed on SQLSTATE / PostgREST codes rather than on
 * prose, and why both toast systems now route through it. A regex over English
 * error text is a guess; `23505` is a fact.
 *
 * ── TWO RULES THE MESSAGES FOLLOW ───────────────────────────────────────────
 *
 * 1. Say what the user should DO. "Please choose a client for this job" beats
 *    "invalid input syntax". Where there is nothing they can do — a 42703 means
 *    the app asked for a column that does not exist, which is our bug, not
 *    theirs — say THAT plainly and tell them it is logged, rather than implying
 *    they typed something wrong.
 *
 * 2. Never discard the raw text. `reportDbError` writes it to console.error and
 *    returns the sentence. The goal is that the USER never sees it, not that it
 *    stops existing — somebody still has to debug it.
 */

/** What kind of problem this is, which decides how the sentence is written. */
export type DbErrorAudience =
  /** The person on the screen can fix it: pick a client, change the email. */
  | "user-can-fix"
  /** Nobody on the screen can fix it: the app or the schema is wrong. */
  | "app-is-broken"
  /** Transient: a retry is genuinely likely to work. */
  | "try-again";

/** The raw facts we could recover from whatever the caller threw at us. */
export interface DbErrorFacts {
  /** SQLSTATE ("23505") or PostgREST code ("PGRST116"), "" when unknown. */
  code: string;
  message: string;
  details: string;
  hint: string;
  /** Constraint name when Postgres gave us one, else "". */
  constraint: string;
  /** Column name when we could recover one, else "". */
  column: string;
  /** HTTP status when the failure came over PostgREST. */
  status?: number;
}

export interface DbErrorExplanation {
  /** The sentence to show a person. Never empty, never contains raw SQL text. */
  message: string;
  audience: DbErrorAudience;
  /** The code we decided on, for logging and for tests. */
  code: string;
  /** Everything we parsed, so callers can log it. */
  facts: DbErrorFacts;
}

export interface DescribeOptions {
  /**
   * What is being saved, used to finish a sentence: `subject: "job"` turns
   * "Please choose a client" into "Please choose a client for this job".
   */
  subject?: string;
  /**
   * The column the screen knows it was sending, for the codes where Postgres
   * does not name one. 22P02 in particular carries no column at all.
   */
  field?: string;
}

/* ───────────────────────── field names → English ────────────────────────── */

const FIELD_LABELS: Record<string, string> = {
  customer_id: "client",
  client_id: "client",
  lead_id: "lead",
  property_id: "property",
  location_id: "property",
  body_of_water_id: "pool",
  water_body_id: "pool",
  pool_id: "pool",
  agent_id: "technician",
  assigned_agent_id: "technician",
  technician_id: "technician",
  tech_id: "technician",
  user_id: "user",
  profile_id: "user",
  invoice_id: "invoice",
  quote_id: "quote",
  job_id: "job",
  work_order_id: "job",
  visit_id: "visit",
  task_id: "task",
  route_assignment_id: "route assignment",
  payment_method_id: "payment method",
  subscription_id: "subscription",
  service_request_id: "service request",
  tenant_id: "company",
  company_id: "company",
  organization_id: "company",
  email: "email address",
  phone: "phone number",
  name: "name",
};

/** "assigned_agent_id" -> "technician"; "gate_code" -> "gate code". */
export function fieldLabel(column: string | undefined | null): string {
  if (!column) return "";
  const key = column.trim().toLowerCase();
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  return key.replace(/_id$/, "").replace(/_/g, " ").trim();
}

/**
 * Constraint names are the only clue 23505 gives us, and two of them carry a
 * much better sentence than the generic "already taken".
 */
const CONSTRAINT_LABELS: Array<{ test: RegExp; label: string }> = [
  { test: /email/i, label: "email address" },
  { test: /phone/i, label: "phone number" },
  { test: /slug/i, label: "web address" },
  { test: /name/i, label: "name" },
];

function labelFromConstraint(constraint: string): string {
  for (const c of CONSTRAINT_LABELS) if (c.test.test(constraint)) return c.label;
  return "";
}

/* ────────────────────────────── parsing ─────────────────────────────────── */

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * When the caller only handed us a string (or an Error whose message is a raw
 * Postgres string), recover the SQLSTATE from the wording. A code inferred this
 * way is still far better than pattern-matching prose downstream, because it
 * collapses every phrasing of the same failure onto one branch.
 */
const TEXT_TO_CODE: Array<{ test: RegExp; code: string }> = [
  { test: /invalid input syntax for type/i, code: "22P02" },
  { test: /duplicate key value violates unique constraint/i, code: "23505" },
  { test: /violates foreign key constraint|is still referenced from table/i, code: "23503" },
  { test: /violates check constraint/i, code: "23514" },
  { test: /null value in column .* violates not-null constraint/i, code: "23502" },
  { test: /violates exclusion constraint/i, code: "23P01" },
  { test: /violates row-level security policy|permission denied for/i, code: "42501" },
  { test: /column .* does not exist/i, code: "42703" },
  { test: /relation .* does not exist/i, code: "42P01" },
  { test: /function .* does not exist/i, code: "42883" },
  { test: /value too long for type/i, code: "22001" },
  { test: /numeric field overflow|value out of range/i, code: "22003" },
  { test: /division by zero/i, code: "22012" },
  { test: /could not find .* in the schema cache/i, code: "PGRST205" },
  { test: /deadlock detected/i, code: "40P01" },
  { test: /could not serialize access/i, code: "40001" },
  { test: /canceling statement due to statement timeout/i, code: "57014" },
];

function inferCode(text: string): string {
  for (const r of TEXT_TO_CODE) if (r.test.test(text)) return r.code;
  return "";
}

/** Pull whatever facts exist off any error-ish value. Never throws. */
export function readDbError(input: unknown): DbErrorFacts {
  if (input == null) return { code: "", message: "", details: "", hint: "", constraint: "", column: "" };

  if (typeof input === "string") {
    // A bare string is the common case, not the exotic one: call sites all over
    // this app do `throw new Error(err.message)` and the code, details and
    // constraint fields never survive. Recover them from the text or the string
    // branch answers worse than the object branch for the same failure.
    const constraint = constraintFrom(input);
    return {
      code: inferCode(input),
      message: input,
      details: "",
      hint: "",
      constraint,
      column: columnFrom(input, constraint),
    };
  }

  const e = input as Record<string, unknown>;
  const message = str(e.message) || str(e.readableMessage) || str(e.error_description) ||
    (typeof e.error === "string"
      ? e.error
      : str((e.error as Record<string, unknown> | null | undefined)?.message));
  const details = str(e.details);
  const hint = str(e.hint);
  const haystack = `${message} ${details}`;

  let code = str(e.code).trim();
  // Supabase sometimes reports the HTTP status in `code`; that is not a SQLSTATE.
  if (/^\d{3}$/.test(code)) code = "";
  if (!code) code = inferCode(haystack);

  const constraint = str(e.constraint) || constraintFrom(haystack);
  const column = str(e.column) || columnFrom(haystack, constraint);

  const statusRaw = e.status ?? e.statusCode;
  const status = typeof statusRaw === "number" ? statusRaw : undefined;

  return { code, message, details, hint, constraint, column, status };
}

function constraintFrom(text: string): string {
  const m = /violates (?:unique|foreign key|check|exclusion) constraint "([^"]+)"/i.exec(text) ||
    /duplicate key value violates unique constraint "([^"]+)"/i.exec(text);
  return m ? m[1] : "";
}

function columnFrom(text: string, constraint: string): string {
  // 23502: null value in column "customer_id" of relation "jobs"
  const notNull = /null value in column "([^"]+)"/i.exec(text);
  if (notNull) return notNull[1];
  // 23503 / 23505 details: Key (customer_id)=(...) is not present in table "customers".
  const key = /Key \(([^)]+)\)=/i.exec(text);
  if (key) return key[1].split(",")[0].trim();
  // 42703: column "foo" does not exist
  const undef = /column "([^"]+)" does not exist/i.exec(text);
  if (undef) return undef[1];
  // Last resort: a constraint name usually ends in the column it guards.
  if (constraint) {
    const m = /_([a-z0-9]+(?:_[a-z0-9]+)*?)_(?:key|unique|idx|fkey|check)$/i.exec(constraint);
    if (m) return m[1];
  }
  return "";
}

/* ──────────────────────────── the sentences ─────────────────────────────── */

/**
 * Every failure where the app, not the person, is at fault says the same thing.
 * There is no instruction to give — telling them to "check their entries" would
 * send them hunting for a mistake they did not make.
 */
const APP_IS_BROKEN =
  "Something went wrong on our end, so this couldn't be saved. It isn't anything you did. " +
  "We've logged the details — please try again in a few minutes, or contact support if it keeps happening.";

const NOT_FOUND =
  "We couldn't find that record. It may have been deleted, or you may not have access to it.";

/** "client" + subject "job" -> "Please choose a client for this job." */
function chooseSentence(label: string, subject?: string): string {
  const thing = label || "value";
  const verb = /\b(client|lead|property|pool|technician|user|invoice|quote|job|visit|task)\b/.test(thing)
    ? "choose"
    : "enter";
  return subject
    ? `Please ${verb} a ${thing} for this ${subject}.`
    : `Please ${verb} a ${thing} before saving.`;
}

function explain22P02(f: DbErrorFacts, opts: DescribeOptions): { message: string; audience: DbErrorAudience } {
  const text = `${f.message} ${f.details}`;
  const type = /invalid input syntax for type (\w+)/i.exec(text)?.[1]?.toLowerCase() || "";
  // `: ""` is the signature of a required picker that was never touched. The
  // database is right to refuse it — an empty string is not a missing value.
  const isEmpty = /:\s*""\s*$/.test(f.message.trim()) || /:\s*""[\s,)]/.test(text);
  const label = fieldLabel(f.column || opts.field);

  if (isEmpty) {
    return {
      message: label
        ? chooseSentence(label, opts.subject)
        : "One of the required choices on this form is still blank. Please fill in everything marked required and try again.",
      audience: "user-can-fix",
    };
  }
  if (type === "uuid") {
    return {
      message: `${NOT_FOUND} Reload the page and pick it again.`,
      audience: "user-can-fix",
    };
  }
  if (type === "date" || type === "timestamp" || type === "timestamptz" || type === "time") {
    return { message: "That date doesn't look valid. Please pick the date again.", audience: "user-can-fix" };
  }
  if (["numeric", "integer", "bigint", "smallint", "real", "double"].includes(type)) {
    return {
      message: label
        ? `The ${label} needs to be a number. Please remove any letters or symbols and try again.`
        : "One of the number fields has letters or symbols in it. Please enter numbers only and try again.",
      audience: "user-can-fix",
    };
  }
  return {
    message: label
      ? `The ${label} isn't in a format we can save. Please check it and try again.`
      : "One of the values on this form isn't in a format we can save. Please check your entries and try again.",
    audience: "user-can-fix",
  };
}

function explain23505(f: DbErrorFacts, opts: DescribeOptions): string {
  const label = labelFromConstraint(f.constraint) || fieldLabel(f.column || opts.field);
  if (/customers_email_unique_ci/i.test(f.constraint)) {
    return "That email address is already used by another client or lead. Please use a different one.";
  }
  if (/customers_phone_unique_norm/i.test(f.constraint)) {
    return "That phone number is already used by another client or lead. Please use a different one.";
  }
  // XC-02's held index: one job per quote. Read from a constraint name, it would
  // otherwise say "That quote is already taken", which explains nothing.
  if (/jobs_one_job_per_quote/i.test(f.constraint)) {
    return "This quote already has a job, so a second one was not made. Open the quote to find its job.";
  }
  if (label) return `That ${label} is already taken. Please use a different one.`;
  return "A record with those details already exists. Change what makes it unique and try again.";
}

function explain23503(f: DbErrorFacts, opts: DescribeOptions): string {
  const text = `${f.message} ${f.details}`;
  // Two very different failures share this code. "still referenced from table"
  // means the row has children and cannot be deleted; anything else means the
  // row we tried to point AT is gone.
  if (/is still referenced from table/i.test(text)) {
    return "This is still linked to other records, so it can't be deleted yet. Remove or reassign those first.";
  }
  const label = fieldLabel(f.column || opts.field);
  return label
    ? `The ${label} you picked no longer exists. Reload the page and choose it again.`
    : "Something this record points to no longer exists. Reload the page and try again.";
}

function explain23514(f: DbErrorFacts, opts: DescribeOptions): string {
  const c = f.constraint;
  if (/positive|non_negative|_gt_?0|amount|price|cost|total/i.test(c)) {
    return "That amount isn't allowed. Please enter an amount greater than zero and try again.";
  }
  if (/email/i.test(c)) return "That email address doesn't look valid. Please check it and try again.";
  if (/phone/i.test(c)) return "That phone number doesn't look valid. Please check it and try again.";
  if (/date|start|end/i.test(c)) return "Those dates don't work together. Please check them and try again.";
  const label = fieldLabel(f.column);
  return label
    ? `The ${label} isn't allowed here. Please change it and try again.`
    : "One of the values on this form isn't allowed. Please review your entries and try again.";
}

function explainPGRST116(f: DbErrorFacts): string {
  // PGRST116 is "expected one row" — it fires for zero rows AND for many rows.
  // Telling someone their record is missing when the real problem is duplicates
  // sends them to the wrong place entirely.
  const many = /results contain ([2-9]|\d{2,}) rows/i.exec(`${f.message} ${f.details}`);
  if (many) {
    return "We found more than one match for that, so nothing was changed. Please refresh the page and try again.";
  }
  return NOT_FOUND;
}

/* ────────────────────────────── the switch ──────────────────────────────── */

/** Codes where the app is at fault and the user has no move to make. */
const APP_FAULT_CODES = new Set([
  "42703", // undefined_column — we asked for a column that isn't there
  "42P01", // undefined_table
  "42883", // undefined_function
  "42P02", // undefined_parameter
  "42601", // syntax_error
  "PGRST200", // relationship not found in the schema cache
  "PGRST202", // function not found in the schema cache
  "PGRST204", // column not found in the schema cache
  "PGRST205", // table not found in the schema cache
]);

/** Codes where retrying is genuinely likely to work. */
const RETRY_CODES: Record<string, string> = {
  "40001": "Someone else changed this at the same moment. Please try again.",
  "40P01": "Someone else changed this at the same moment. Please try again.",
  "55P03": "This record is being edited right now. Please try again in a moment.",
  "57014": "That took too long to finish. Please try again.",
  "53300": "The server is busy right now. Please try again in a moment.",
  "08006": "We couldn't reach the server. Check your connection and try again.",
  "08003": "We couldn't reach the server. Check your connection and try again.",
};

/**
 * Explain a database failure, or return `null` when the input isn't one.
 *
 * Returning null matters: it is what lets `humanizeError` keep handling the
 * network / auth / storage failures it already handled, instead of this module
 * claiming every error in the app and answering the wrong question.
 */
export function describeDbError(input: unknown, opts: DescribeOptions = {}): DbErrorExplanation | null {
  const facts = readDbError(input);
  const code = facts.code;
  if (!code) return null;

  const done = (message: string, audience: DbErrorAudience): DbErrorExplanation =>
    ({ message, audience, code, facts });

  if (APP_FAULT_CODES.has(code)) return done(APP_IS_BROKEN, "app-is-broken");
  if (RETRY_CODES[code]) return done(RETRY_CODES[code], "try-again");

  switch (code) {
    case "22P02": {
      const r = explain22P02(facts, opts);
      return done(r.message, r.audience);
    }
    case "22001":
      return done("That's too long to save. Please shorten it and try again.", "user-can-fix");
    case "22003":
      return done("That number is too large to save. Please enter a smaller amount.", "user-can-fix");
    case "22012":
      return done(APP_IS_BROKEN, "app-is-broken");
    case "22007":
    case "22008":
      return done("That date doesn't look valid. Please pick the date again.", "user-can-fix");
    case "23502": {
      const label = fieldLabel(facts.column || opts.field);
      return done(
        label
          ? `The ${label} is required. Please fill it in and try again.`
          : "A required field is empty. Please fill in everything marked required and try again.",
        "user-can-fix",
      );
    }
    case "23503":
      return done(explain23503(facts, opts), "user-can-fix");
    case "23505":
      return done(explain23505(facts, opts), "user-can-fix");
    case "23514":
      return done(explain23514(facts, opts), "user-can-fix");
    case "23P01":
      return done("That time slot is already taken. Please pick a different one.", "user-can-fix");
    case "42501":
      return done(
        "You don't have permission to do that. Ask an owner or admin on your team for access.",
        "user-can-fix",
      );
    case "PGRST116":
      return done(explainPGRST116(facts), "user-can-fix");
    case "PGRST301":
    case "PGRST303":
      return done("Your session has expired. Please sign in again.", "user-can-fix");
    case "P0001": {
      // A trigger raised a business rule on purpose. Those messages are written
      // for humans already, so passing one through beats overwriting it — but
      // only when it actually reads like a sentence.
      const m = facts.message.trim();
      const readable = m && m.length <= 200 && /[a-z]\s/.test(m) && !/[_"]{1}/.test(m);
      if (!readable) return done(APP_IS_BROKEN, "app-is-broken");
      // Trigger authors write "Customer must have an email" without a full
      // stop; every other message in this file ends in one, and a toast that
      // sometimes does and sometimes doesn't reads like a bug.
      return done(/[.!?]$/.test(m) ? m : `${m}.`, "user-can-fix");
    }
    default:
      // An unrecognised SQLSTATE is still a database error, and a raw one must
      // never reach the screen. 42xxx and 5xxxx are ours to fix; the rest we
      // treat as retryable rather than blaming the person.
      if (/^(42|53|58|XX)/.test(code)) return done(APP_IS_BROKEN, "app-is-broken");
      if (/^PGRST/.test(code)) return done(APP_IS_BROKEN, "app-is-broken");
      if (/^\d\w{4}$/.test(code)) {
        return done("We couldn't save that. Please try again in a moment.", "try-again");
      }
      return null;
  }
}

/**
 * The sentence alone, with a fallback for anything this module doesn't own.
 * Prefer `humanizeError` from `friendly-errors` at call sites — it runs this
 * first and then covers network / auth / storage failures too.
 */
export function humanizeDbError(
  input: unknown,
  opts: DescribeOptions & { fallback?: string } = {},
): string {
  return describeDbError(input, opts)?.message ??
    (opts.fallback ?? "Something went wrong. Please try again.");
}

/**
 * Log the raw failure and return the sentence to show.
 *
 * This is the shape call sites should reach for. The raw text stays in the
 * console for whoever has to debug it; only the return value goes on screen.
 */
export function reportDbError(
  context: string,
  input: unknown,
  opts: DescribeOptions & { fallback?: string } = {},
): string {
  const explanation = describeDbError(input, opts);
  // Always log — a discarded error has cost this project real time more than once.
  console.error(`[${context}]`, input, explanation ? `-> ${explanation.code}` : "(not a database error)");
  return explanation?.message ?? (opts.fallback ?? "Something went wrong. Please try again.");
}
