// Central registry of permission keys stored in the user_permissions table.
// Mirrored by the checkbox layout in AdminUsersTable's Permissions card.
// Any key not present in user_permissions defaults to GRANTED (PERMISSIVE
// default) so existing users don't lose access; enforcement only kicks in
// when an admin explicitly saves a row with granted=false.

export const PERMISSION_KEYS = {
  // Invoices
  INVOICES_VIEW: "invoices.view",
  INVOICES_CREATE: "invoices.create",
  INVOICES_EDIT: "invoices.edit",
  INVOICES_DELETE: "invoices.delete",

  // Quotes
  QUOTES_VIEW: "quotes.view",
  QUOTES_CREATE: "quotes.create",
  QUOTES_EDIT: "quotes.edit",
  QUOTES_DELETE: "quotes.delete",

  // Jobs
  JOBS_VIEW: "jobs.view",
  JOBS_CREATE: "jobs.create",
  JOBS_EDIT: "jobs.edit",
  JOBS_DELETE: "jobs.delete",

  // Customers
  CUSTOMERS_VIEW: "customers.view",
  CUSTOMERS_CREATE: "customers.create",
  CUSTOMERS_EDIT: "customers.edit",
  CUSTOMERS_DELETE: "customers.delete",

  // Reports
  REPORTS_VIEW: "reports.view",

  // Expenses
  EXPENSES_VIEW: "expenses.view",
  EXPENSES_CREATE: "expenses.create",
  EXPENSES_EDIT: "expenses.edit",
  EXPENSES_DELETE: "expenses.delete",

  // Settings
  SETTINGS_VIEW: "settings.view",

  // Communication / misc
  PAYMENTS_VIEW: "payments.view",
  ROUTES_EDIT: "routes.edit",
  ROUTES_CREATE: "routes.create",
  SCHEDULES_EDIT_DISPATCH: "schedules.edit_dispatch",
  MARKETING_TOOLS: "marketing.tools",
  TWO_WAY_TEXTING: "communication.two_way_texting",
  SHOW_PRICING: "misc.show_pricing",
  JOB_COSTING: "misc.job_costing",
} as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[keyof typeof PERMISSION_KEYS];

// Grouped for UI rendering (Manage Team → Permissions card)
export interface PermissionGroup {
  label: string;
  keys: { key: PermissionKey; label: string; description?: string }[];
}

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    label: "Customers",
    keys: [
      { key: PERMISSION_KEYS.CUSTOMERS_VIEW, label: "View customers" },
      { key: PERMISSION_KEYS.CUSTOMERS_CREATE, label: "Create customers" },
      { key: PERMISSION_KEYS.CUSTOMERS_EDIT, label: "Edit customers" },
      { key: PERMISSION_KEYS.CUSTOMERS_DELETE, label: "Delete / archive customers" },
    ],
  },
  {
    label: "Quotes",
    keys: [
      { key: PERMISSION_KEYS.QUOTES_VIEW, label: "View quotes" },
      { key: PERMISSION_KEYS.QUOTES_CREATE, label: "Create quotes" },
      { key: PERMISSION_KEYS.QUOTES_EDIT, label: "Edit quotes" },
      { key: PERMISSION_KEYS.QUOTES_DELETE, label: "Delete quotes" },
    ],
  },
  {
    label: "Jobs",
    keys: [
      { key: PERMISSION_KEYS.JOBS_VIEW, label: "View jobs" },
      { key: PERMISSION_KEYS.JOBS_CREATE, label: "Create jobs" },
      { key: PERMISSION_KEYS.JOBS_EDIT, label: "Edit jobs" },
      { key: PERMISSION_KEYS.JOBS_DELETE, label: "Delete jobs" },
    ],
  },
  {
    label: "Invoices & Payments",
    keys: [
      { key: PERMISSION_KEYS.INVOICES_VIEW, label: "View invoices" },
      { key: PERMISSION_KEYS.INVOICES_CREATE, label: "Create invoices" },
      { key: PERMISSION_KEYS.INVOICES_EDIT, label: "Edit invoices" },
      { key: PERMISSION_KEYS.INVOICES_DELETE, label: "Delete / void invoices" },
      { key: PERMISSION_KEYS.PAYMENTS_VIEW, label: "View payments" },
    ],
  },
  {
    label: "Expenses",
    keys: [
      { key: PERMISSION_KEYS.EXPENSES_VIEW, label: "View expenses" },
      { key: PERMISSION_KEYS.EXPENSES_CREATE, label: "Log expenses" },
      { key: PERMISSION_KEYS.EXPENSES_EDIT, label: "Edit expenses" },
      { key: PERMISSION_KEYS.EXPENSES_DELETE, label: "Delete expenses" },
    ],
  },
  {
    label: "Reports & Settings",
    keys: [
      { key: PERMISSION_KEYS.REPORTS_VIEW, label: "View reports" },
      { key: PERMISSION_KEYS.SETTINGS_VIEW, label: "View settings" },
    ],
  },
  {
    label: "Routes & Scheduling",
    keys: [
      { key: PERMISSION_KEYS.ROUTES_EDIT, label: "Edit routes" },
      { key: PERMISSION_KEYS.ROUTES_CREATE, label: "Create routes" },
      { key: PERMISSION_KEYS.SCHEDULES_EDIT_DISPATCH, label: "Edit dispatch schedule" },
    ],
  },
  {
    label: "Other",
    keys: [
      { key: PERMISSION_KEYS.SHOW_PRICING, label: "See pricing on jobs" },
      { key: PERMISSION_KEYS.JOB_COSTING, label: "Access job costing" },
      { key: PERMISSION_KEYS.MARKETING_TOOLS, label: "Marketing tools" },
      { key: PERMISSION_KEYS.TWO_WAY_TEXTING, label: "Two-way SMS" },
    ],
  },
];