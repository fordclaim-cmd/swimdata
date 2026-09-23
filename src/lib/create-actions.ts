import type { LucideIcon } from "lucide-react";
import { UserPlus, MessageSquarePlus, FilePlus2, Wrench, ReceiptText } from "lucide-react";
import { CREATE_ACTION_COLORS } from "@/lib/create-action-colors";
import type { AppRole } from "@/hooks/useAuth";

export type CreateRole = AppRole;

export interface CreateAction {
  label: string;
  icon: LucideIcon;
  /** Tailwind text colour class, shared with the mobile FAB. */
  color: string;
  path: string;
  /**
   * Roles that may see it. Required, so a new entry cannot default to
   * "everyone" and reach a read-only seat. read_only writes nothing (the
   * database's role fence refuses every insert), so 'reporter' is in no list,
   * and an empty menu hides the '+' altogether.
   */
  roles: CreateRole[];
}

/**
 * What the "+" in the top bar offers, in the order the office reaches for
 * them. One list, so the desktop bar and anything else that grows a create
 * menu agree on the entities and their colours.
 */
export const CREATE_ACTIONS: CreateAction[] = [
  { label: "Client", icon: UserPlus, color: CREATE_ACTION_COLORS.customer, path: "/add", roles: ["admin", "manager", "office", "agent"] },
  { label: "Work order", icon: MessageSquarePlus, color: CREATE_ACTION_COLORS.work_order, path: "/requests/new", roles: ["admin", "manager", "office", "agent"] },
  { label: "Quote", icon: FilePlus2, color: CREATE_ACTION_COLORS.quote, path: "/quotes/new", roles: ["admin", "manager"] },
  { label: "Job", icon: Wrench, color: CREATE_ACTION_COLORS.job, path: "/jobs/new", roles: ["admin", "manager"] },
  { label: "Invoice", icon: ReceiptText, color: CREATE_ACTION_COLORS.invoice, path: "/invoices/new", roles: ["admin", "manager"] },
];

export const visibleCreateActions = (role: CreateRole): CreateAction[] =>
  CREATE_ACTIONS.filter((a) => a.roles.includes(role));
