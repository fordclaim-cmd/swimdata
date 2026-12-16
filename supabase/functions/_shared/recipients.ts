/**
 * Recipient-on-file validation for outbound customer email & SMS edge functions.
 *
 * Outbound quote/invoice/visit-report functions carry bearer credentials
 * (portal tokens, magic report links) and go out under the tenant's brand.
 * Letting a request override `recipient_email` or `phone` to an arbitrary
 * address turns the endpoint into a branded phishing relay and lets a
 * compromised staff token exfiltrate portal links to an external inbox.
 *
 * Valid overrides must match an email/phone already recorded on the customer
 * row (`customers.email`, `customers.phone`, `customers.alt_phone`) or one of
 * their `customer_contacts` rows in the same tenant.
 */

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || !EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

export function normalizeUsPhone(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let digits = raw.replace(/[^\d]/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return null;
  return `+1${digits}`;
}

export interface CustomerRecipientsOnFile {
  emails: Set<string>;
  phones: Set<string>;
}

export function collectRecipientsOnFile(
  customer: { email?: string | null; phone?: string | null; alt_phone?: string | null } | null | undefined,
  contacts: ReadonlyArray<{ email?: string | null; phone?: string | null }> | null | undefined,
): CustomerRecipientsOnFile {
  const emails = new Set<string>();
  const phones = new Set<string>();

  const addEmail = (v: string | null | undefined) => {
    const n = normalizeEmail(v);
    if (n) emails.add(n);
  };
  const addPhone = (v: string | null | undefined) => {
    const n = normalizeUsPhone(v);
    if (n) phones.add(n);
  };

  if (customer) {
    addEmail(customer.email);
    addPhone(customer.phone);
    addPhone(customer.alt_phone);
  }
  for (const c of contacts ?? []) {
    addEmail(c.email);
    addPhone(c.phone);
  }
  return { emails, phones };
}

export function isRecipientOnFile(
  kind: "email" | "phone",
  candidate: string | null | undefined,
  onFile: CustomerRecipientsOnFile,
): boolean {
  if (kind === "email") {
    const norm = normalizeEmail(candidate);
    return norm !== null && onFile.emails.has(norm);
  }
  const norm = normalizeUsPhone(candidate);
  return norm !== null && onFile.phones.has(norm);
}

interface CustomerContactRow {
  email?: string | null;
  phone?: string | null;
  alt_phone?: string | null;
}

interface RecipientFinalQuery extends PromiseLike<{ data: CustomerContactRow[] | null; error: unknown | null }> {
  maybeSingle(): PromiseLike<{ data: CustomerContactRow | null; error: unknown | null }>;
}

interface RecipientFirstEq {
  eq(column: string, value: string): RecipientFinalQuery;
}

interface RecipientSelectResult {
  eq(column: string, value: string): RecipientFirstEq;
}

interface RecipientTableBuilder {
  select(columns: string): RecipientSelectResult;
}

export interface RecipientQueryClient {
  from(table: "customers" | "customer_contacts"): unknown;
}

/**
 * Load all emails and phones on file for a customer within `companyId`
 * (both the primary `customers` record and `customer_contacts`).
 */
export async function loadCustomerRecipientsOnFile(
  supabase: RecipientQueryClient,
  companyId: string,
  customerId: string,
  customerRow?: { email?: string | null; phone?: string | null; alt_phone?: string | null } | null,
): Promise<{ onFile: CustomerRecipientsOnFile | null; error: unknown | null }> {
  let cust = customerRow;
  if (cust === undefined) {
    const customersTable = supabase.from("customers") as RecipientTableBuilder;
    const { data, error } = await customersTable
      .select("email, phone, alt_phone")
      .eq("id", customerId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (error) return { onFile: null, error };
    cust = data;
  }

  const contactsTable = supabase.from("customer_contacts") as RecipientTableBuilder;
  const { data: contacts, error: contactsErr } = await contactsTable
    .select("email, phone")
    .eq("customer_id", customerId)
    .eq("company_id", companyId);
  if (contactsErr) return { onFile: null, error: contactsErr };

  return {
    onFile: collectRecipientsOnFile(cust, contacts),
    error: null,
  };
}
