import { useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { Plus, Inbox, ClipboardCheck, Receipt, CircleDollarSign, FileText, Wrench, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";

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
  "/my-routes",
  "/map",
  // List pages that render their own page-specific FAB — avoid double FABs
  "/requests",
  "/quotes",
  "/invoices",
  "/jobs",
];

const hiddenPrefixes = [
  "/visit/",
  "/portal/",
  "/public/",
  "/routes/",
  "/route/",
];

const items = [
  { label: "Work Order", icon: Inbox, color: "text-[hsl(25,80%,50%)]", path: "/requests/new" },
  { label: "Task", icon: ClipboardCheck, color: "text-[hsl(210,60%,40%)]", path: "/tasks" },
  { label: "Expense", icon: Receipt, color: "text-[hsl(25,60%,40%)]", path: "/expenses?new=1" },
  { label: "Invoice", icon: CircleDollarSign, color: "text-[hsl(200,60%,35%)]", path: "/invoices/new" },
  { label: "Quote", icon: FileText, color: "text-[hsl(345,40%,40%)]", path: "/quotes/new" },
  { label: "Job", icon: Wrench, color: "text-[hsl(120,50%,35%)]", path: "/jobs/new" },
  { label: "Client", icon: Users, color: "text-foreground", path: "/add" },
];

export default function MobileCreateFab() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { isAdmin, isManager, isOffice, loading } = useAuth();

  if (loading) return null;
  if (!(isAdmin || isManager || isOffice)) return null;

  if (
    hiddenRoutes.some((r) => location.pathname === r || location.pathname.startsWith(r + "?")) ||
    hiddenPrefixes.some((p) => location.pathname.startsWith(p))
  ) {
    return null;
  }

  return (
    <div className="md:hidden">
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
            "h-14 w-14 rounded-full flex items-center justify-center shadow-lg transition-all duration-200",
            open ? "bg-foreground rotate-45" : "bg-[hsl(200,40%,25%)]"
          )}
        >
          <Plus className="h-7 w-7 text-white" />
        </button>
      </div>
    </div>
  );
}