// Central registry of permission keys stored in public.user_grants and read
// through the user_permissions view (one row per grant; `granted` is always
// true, so the presence of a row is the grant).
//
// These are app-side switches only. No RLS policy reads them: the
// has_permission() INSERT policies went with the pre-baseline tables, and
// role_fence (20260827120000) decides every write by role. Admins and managers
// bypass every key in usePermissions, and a missing row is denied.
//
// Only customers.create and expenses.create change anything today, and only
// which desktop create button someone who is not an owner or manager sees.
// The other keys are checked on pages that only owners and managers can open,
// so Manage Team does not offer them. Enforcing any key in the database is an
// owner decision (XC-20).

export const PERMISSION_KEYS = {
  CUSTOMERS_CREATE: "customers.create",
  QUOTES_CREATE: "quotes.create",
  JOBS_CREATE: "jobs.create",
  INVOICES_CREATE: "invoices.create",
  EXPENSES_CREATE: "expenses.create",
  REPORTS_VIEW: "reports.view",
} as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[keyof typeof PERMISSION_KEYS];

// Grouped for UI rendering (Manage Team -> Permissions card)
export interface PermissionGroup {
  label: string;
  keys: { key: PermissionKey; label: string; description?: string }[];
}

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    label: "Create buttons",
    keys: [
      { key: PERMISSION_KEYS.CUSTOMERS_CREATE, label: "Create clients" },
      { key: PERMISSION_KEYS.EXPENSES_CREATE, label: "Log expenses" },
    ],
  },
];
