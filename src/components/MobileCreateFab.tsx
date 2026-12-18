import { useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { Plus, Inbox, ClipboardCheck, Receipt, CircleDollarSign, FileText, Wrench, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { CREATE_ACTION_COLORS } from "@/lib/create-action-colors";

const hiddenRoutes = [
  "/requests/new",
  "/tasks/new",
  "/invoices/new",
  "/quotes/new",
  "/jobs/new",
  "/add",
  "/auth",
  "/accept-invite",
  "/reset-password",
];

// A client's, lead's or pool's page draws its own record-scoped + in this same
// corner, and a route's next-stop bar ends in its Optimize button there. The
// global button rendered later at the same z-index, so it painted on top and
// took the tap. None of these prefixes match the lists (/customers, /leads,
// /routes/...).
const hiddenPrefixes = [
  "/portal/",
  "/public/",
  "/request/",
  "/visit/",
  "/customer/",
  "/lead/",
  "/location/",
  "/route/",
];

const hiddenPatterns = [
  /^\/requests\/(?!new)[^/]+/,
  // Taking a payment or a deposit puts Charge and Save Payment under this corner.
  /^\/(invoices|quotes)\/[^/]+\/collect-(payment|deposit)$/,
];

const items = [
  { label: "Work Order", icon: Inbox, color: CREATE_ACTION_COLORS.work_order, path: "/requests/new" },
  { label: "Task", icon: ClipboardCheck, color: CREATE_ACTION_COLORS.task, path: "/tasks" },
  { label: "Expense", icon: Receipt, color: CREATE_ACTION_COLORS.expense, path: "/expenses?new=1" },
  { label: "Invoice", icon: CircleDollarSign, color: CREATE_ACTION_COLORS.invoice, path: "/invoices/new" },
  { label: "Quote", icon: FileText, color: CREATE_ACTION_COLORS.quote, path: "/quotes/new" },
  { label: "Job", icon: Wrench, color: CREATE_ACTION_COLORS.job, path: "/jobs/new" },
  { label: "Client", icon: Users, color: CREATE_ACTION_COLORS.customer, path: "/add" },
];

export default function MobileCreateFab() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { isAdmin, isManager, loading } = useAuth();

  if (loading) return null;
  if (!(isAdmin || isManager)) return null;

  if (
    hiddenRoutes.some((r) => location.pathname === r || location.pathname.startsWith(r + "?")) ||
    hiddenPrefixes.some((p) => location.pathname.startsWith(p)) ||
    hiddenPatterns.some((re) => re.test(location.pathname))
  ) {
    return null;
  }

  return (
    <div className="md:hidden print:hidden mobile-create-fab">
      {open && (
        <div
          className="fixed inset-0 z-40 bg-background/80 backdrop-blur-sm"
          onClick={() => setOpen(false)}
        />
      )}
      <div className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-4 z-50 flex flex-col items-end gap-3">
        {open && (
          <div className="flex flex-col items-end gap-2.5 animate-in fade-in slide-in-from-bottom-4 duration-200">
            {items.map((item) => (
              <button
                key={item.label}
                onClick={() => {
                  setOpen(false);
                  navigate(item.path);
                }}
                className="flex items-center gap-3"
              >
                <span className="text-sm font-semibold text-foreground">{item.label}</span>
                <div className="h-11 w-11 rounded-full flex items-center justify-center shadow-md bg-card border border-border">
                  <item.icon className={cn("h-5 w-5", item.color)} />
                </div>
              </button>
            ))}
          </div>
        )}
        <button
          onClick={() => setOpen(!open)}
          aria-label="Create new"
          className={cn(
            "h-14 w-14 rounded-full flex items-center justify-center shadow-base transition-all duration-200",
            open ? "bg-heading rotate-45" : "bg-primary"
          )}
        >
          <Plus className="h-7 w-7 text-white" strokeWidth={2.5} />
        </button>
      </div>
    </div>
  );
}