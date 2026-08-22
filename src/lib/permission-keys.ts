// Central registry of permission keys stored in the user_permissions table.
//
// This list is deliberately small: it contains ONLY the permissions that are
// actually enforced, both in the UI and — critically — in the database via the
// `public.has_permission()` predicate baked into the RLS INSERT policies for
// customers, quotes, jobs, invoices and expenses.
//
// Fail-closed: a user with no `granted = true` row for a key is DENIED. Admins
// and managers bypass every check. Do NOT add a key here until it is enforced
// in RLS — an unenforced checkbox is worse than no checkbox, because it
// manufactures false confidence about who can touch money.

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
    label: "Create records",
    keys: [
      { key: PERMISSION_KEYS.CUSTOMERS_CREATE, label: "Create clients" },
      { key: PERMISSION_KEYS.QUOTES_CREATE, label: "Create quotes" },
      { key: PERMISSION_KEYS.JOBS_CREATE, label: "Create jobs" },
      { key: PERMISSION_KEYS.INVOICES_CREATE, label: "Create invoices" },
      { key: PERMISSION_KEYS.EXPENSES_CREATE, label: "Log expenses" },
    ],
  },
  {
    label: "Reporting",
    keys: [
      {
        key: PERMISSION_KEYS.REPORTS_VIEW,
        label: "View reports",
        description: "Hides the Reports page. Underlying data access is governed by role.",
      },
    ],
  },
];
