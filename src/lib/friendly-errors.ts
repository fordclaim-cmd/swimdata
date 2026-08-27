/**
 * Turns technical/blank error text into plain-English messages for users.
 * Used globally so every error toast says something a person can act on.
 *
 * Database failures are NOT decided here. They are decided in `db-errors.ts`,
 * which keys off SQLSTATE / PostgREST codes instead of English prose, and which
 * `humanizeError` consults first. The RULES below remain the answer for
 * everything that is not a database error: network, auth, storage, rate limits.
 *
 * Two mechanisms would be worse than one. This is the entry point; db-errors is
 * the table it reads from.
 */
import { describeDbError, type DescribeOptions } from "./db-errors";

const RULES: Array<{ test: RegExp; message: string }> = [
  { test: /customers_email_unique_ci/i, message: "That email is already used by another client or lead. Emails must be unique." },
  { test: /customers_phone_unique_norm/i, message: "That phone number is already used by another client or lead. Phone numbers must be unique." },
  { test: /duplicate key value|already exists|unique constraint/i, message: "That record already exists. Try a different email or phone number." },
  { test: /violates foreign key|foreign key constraint/i, message: "This item is linked to other records, so it can't be changed or removed yet." },
  { test: /not-null|null value in column/i, message: "A required field is missing. Please fill in all fields marked with a red *." },
  { test: /row-level security|permission denied|not authorized|forbidden|403/i, message: "You don't have permission to do that. Ask an admin for access." },
  { test: /jwt|invalid token|session.*expired|401|unauthorized/i, message: "Your session expired. Please sign in again." },
  { test: /invalid login credentials/i, message: "That email or password isn't correct." },
  { test: /email.*already registered|user already registered/i, message: "An account with that email already exists." },
  { test: /password.*(at least|should be|weak|pwned|compromised)/i, message: "That password is too weak or has been found in a data breach. Please pick a stronger one." },
  { test: /failed to fetch|network ?error|networkerror|load failed|err_internet|offline/i, message: "Can't reach the server. Check your internet connection and try again." },
  { test: /timeout|timed out|aborted/i, message: "That took too long to respond. Please try again." },
  { test: /payload too large|file size|exceeds the maximum/i, message: "That file is too large. Try a smaller file." },
  // `invalid input syntax for type ...` used to be answered here, always with
  // "We couldn't find that record". That was wrong for the case the owner hit:
  // an empty string reaching a uuid column means a required picker was left
  // blank, not that a record vanished. db-errors.ts tells those two apart.
  { test: /unrecognized time zone/i, message: "That date doesn't look valid. Please pick a date again." },
  { test: /no rows|0 rows|not found|404/i, message: "We couldn't find that record. It may have been deleted or moved." },
  { test: /rate limit|too many requests|429/i, message: "Too many attempts in a row. Please wait a moment and try again." },
  { test: /non-2xx status code|internal server error|500|edge function/i, message: "The server hit a problem handling that. Please try again in a moment." },
  { test: /storage|bucket|object not found/i, message: "We couldn't load or save that file. Please try again." },
  { test: /infinite recursion/i, message: "There's a permissions setup problem on this record. Please contact an admin." },
  { test: /invalid api key|api key/i, message: "A required integration isn't set up correctly. Please contact an admin." },
];

function raw(input: unknown): string {
  if (!input) return "";
  if (typeof input === "string") return input;
  if (input instanceof Error) return input.message || "";
  if (typeof input === "object") {
    const e = input as any;
    return (
      e.readableMessage ||
      e.message ||
      e.error_description ||
      (typeof e.error === "string" ? e.error : e.error?.message) ||
      e.details ||
      e.hint ||
      ""
    );
  }
  return String(input);
}

/** Returns a plain-English message for any error value. Never returns empty. */
export function humanizeError(
  input: unknown,
  fallback = "Something went wrong. Please try again.",
  opts: DescribeOptions = {},
): string {
  const text = raw(input).trim();
  const code = (input as any)?.code ? String((input as any).code) : "";
  const haystack = `${code} ${text}`;

  if (!text && !code) return fallback;

  // Database failures first, decided by code rather than by wording. Returns
  // null for anything that is not one, which is what keeps the RULES below
  // responsible for network / auth / storage.
  const db = describeDbError(input, opts);
  if (db) return db.message;

  for (const rule of RULES) {
    if (rule.test.test(haystack)) return rule.message;
  }

  // Already human-readable sentence? Keep it.
  if (text && text.length <= 200 && !/^[A-Z0-9_]+$/.test(text)) return text;

  return fallback;
}

/**
 * True when `text` is the kind of string a user must never be shown: raw
 * Postgres/PostgREST wording, or a bare code. Used only to decide whether to
 * log the original — the replacement happens either way.
 */
export function containsRawErrorText(text: unknown): boolean {
  return (
    typeof text === "string" &&
    /invalid input syntax|violates .* constraint|null value in column|does not exist|schema cache|SQLSTATE|relation "|column "|PGRST\d+|row-level security|duplicate key value/i.test(
      text,
    )
  );
}

const looksTechnical = containsRawErrorText;

/**
 * Humanizes an error toast's `{ title, description }` for the shadcn
 * `@/hooks/use-toast` system, which — unlike sonner — cannot be monkey-patched
 * from outside because `toast` is a module-local function. `use-toast.ts` calls
 * this instead, which is why 65 files got readable errors without 65 edits.
 *
 * The raw text goes to console.error whenever we replace something technical.
 * Hiding an error from the user must never mean losing it.
 */
export function friendlyToastProps<T extends { title?: unknown; description?: unknown }>(
  props: T,
): T {
  const { title, description } = props;
  const hasStringDescription = typeof description === "string" && description.trim() !== "";

  if (hasStringDescription) {
    const original = description as string;
    // Falling back to the ORIGINAL, not to "Something went wrong": humanizeError
    // gives up on any text over 200 characters, and a long description is far
    // more likely to be a sentence somebody wrote than a database error. Raw
    // database text is claimed by its code long before length matters.
    const friendly = humanizeError(original, original);
    if (friendly !== original && looksTechnical(original)) {
      console.error("[toast] raw error hidden from user:", original);
    }
    return { ...props, description: friendly };
  }

  // No description — the message, if any, is in the title.
  if (typeof title === "string" && title.trim() !== "") {
    const friendly = humanizeError(title, title);
    if (friendly !== title && looksTechnical(title)) {
      console.error("[toast] raw error hidden from user:", title);
    }
    return { ...props, title: friendly };
  }

  return props;
}

/**
 * Patches sonner's toast.error so every error toast shows a readable message
 * instead of a bare "Error" title or a raw database/API string.
 */
export function installFriendlyToastErrors(toast: any) {
  if (!toast || toast.__friendlyErrorsInstalled) return;
  toast.__friendlyErrorsInstalled = true;

  const originalError = toast.error.bind(toast);
  toast.error = (message?: any, data?: any) => {
    const title = typeof message === "string" ? message.trim() : message;
    const desc = data?.description;

    const isVagueTitle =
      typeof title !== "string" ||
      title === "" ||
      /^(error|failed|oops|something went wrong)[.!]?$/i.test(title);

    if (desc !== undefined && desc !== null) {
      const friendlyDesc = humanizeError(desc);
      if (typeof desc === "string" && friendlyDesc !== desc && looksTechnical(desc)) {
        console.error("[toast] raw error hidden from user:", desc);
      }
      return originalError(isVagueTitle ? friendlyDesc : title, {
        ...data,
        description: isVagueTitle ? undefined : friendlyDesc,
      });
    }

    return originalError(humanizeError(title), data);
  };
}
