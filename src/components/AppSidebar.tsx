import { NavLink } from "@/components/NavLink";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Home, MapPin, Wrench, Map, Users, Calendar, Settings, Briefcase,
  Hammer, ClipboardList, LayoutDashboard, ChevronRight,
  Menu, BarChart3, ListTodo, Camera, Receipt, FileText, Waves, Inbox,
  PlusCircle, CreditCard, CircleDollarSign, UserPlus, MessageSquarePlus, Mail,
  FilePlus2, ReceiptText, WalletCards, User as UserIcon, GraduationCap, Phone,
} from "lucide-react";
import { useState, useCallback } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { Separator } from "@/components/ui/separator";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useUnreadLeads } from "@/hooks/useUnreadLeads";
import { prefetchRoute } from "@/lib/route-prefetch";
import { useCompanyName } from "@/lib/company";

type SidebarRole = "admin" | "manager" | "agent";

interface NavItem {
  path: string;
  label: string;
  icon: React.ElementType;
  separator?: boolean;
  isCreate?: boolean;
  /** If set, only these roles can see this item */
  roles?: SidebarRole[];
  children?: { path: string; label: string; icon: React.ElementType; roles?: SidebarRole[] }[];
}

const createActions = [
  { label: "Client", icon: UserPlus, path: "/add", color: "text-primary", roles: undefined as SidebarRole[] | undefined },
  { label: "Work Order", icon: MessageSquarePlus, path: "/requests/new", color: "text-amber-600", roles: undefined as SidebarRole[] | undefined },
  { label: "Quote", icon: FilePlus2, path: "/quotes/new", color: "text-blue-600", roles: ["admin", "manager"] as SidebarRole[] },
  { label: "Job", icon: Wrench, path: "/jobs/new", color: "text-orange-600", roles: ["admin", "manager"] as SidebarRole[] },
  { label: "Invoice", icon: ReceiptText, path: "/invoices/new", color: "text-purple-600", roles: ["admin", "manager"] as SidebarRole[] },
];

const navItems: NavItem[] = [
  { path: "/create", label: "Create", icon: PlusCircle, isCreate: true },
  { path: "/", label: "Home", icon: Home },
  { path: "/training", label: "Training", icon: GraduationCap, roles: ["admin"] },
  { path: "/schedule", label: "Schedule", icon: Calendar, separator: true },
  {
    path: "/contacts",
    label: "Contacts",
    icon: Users,
    children: [
      { path: "/leads", label: "Leads", icon: UserPlus, roles: ["admin", "manager"] },
      { path: "/customers", label: "Clients", icon: Users },
      { path: "/pools", label: "Pools", icon: Waves },
    ],
  },
  { path: "/requests", label: "Work Orders", icon: Inbox },
  { path: "/quotes", label: "Quotes", icon: FileText, roles: ["admin", "manager"] },
  { path: "/jobs", label: "Jobs", icon: Wrench, roles: ["admin", "manager"] },
  { path: "/invoices", label: "Invoices", icon: CircleDollarSign, roles: ["admin", "manager"] },
  { path: "/payments", label: "Payments", icon: CreditCard, roles: ["admin", "manager"] },
  { path: "/my-routes", label: "My Routes", icon: Map, roles: ["agent"] },
  {
    path: "/routes",
    label: "Routes",
    icon: Map,
    roles: ["admin", "manager"],
    children: [
      { path: "/routes/builder", label: "Route Builder", icon: Hammer, roles: ["admin", "manager"] },
      { path: "/routes/assignments", label: "Route Assignments", icon: ClipboardList, roles: ["admin", "manager"] },
      { path: "/routes/dashboard", label: "Route Dashboard", icon: LayoutDashboard },
    ],
  },
  { path: "/tasks", label: "Tasks", icon: ListTodo },
  { path: "/photos", label: "Photos", icon: Camera },
  {
    path: "/reports",
    label: "Reports",
    icon: BarChart3,
    roles: ["admin", "manager"],
    children: [
      { path: "/reports", label: "Reports", icon: BarChart3, roles: ["admin", "manager"] },
      { path: "/reports/comms", label: "Comms", icon: Phone, roles: ["admin", "manager"] },
      { path: "/reports/customer-reports", label: "Customer Reports", icon: Mail, roles: ["admin", "manager"] },
    ],
  },
  { path: "/expenses", label: "Expenses", icon: WalletCards },
  { path: "/profile", label: "Profile", icon: UserIcon, roles: ["agent"] },
  { path: "/settings", label: "Settings", icon: Settings, roles: ["admin", "manager"] },
];

export default function AppSidebar() {
  const location = useLocation();
  const navigate = useNavigate();
  const { isAdmin, isManager, role } = useAuth();
  const userRole: SidebarRole = (role || "agent") as SidebarRole;
  const companyName = useCompanyName();
  const { count: unreadLeadCount } = useUnreadLeads();
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    new Set(navItems.filter((n) => n.children && (location.pathname.startsWith(n.path) || n.children.some((c) => location.pathname.startsWith(c.path)))).map((n) => n.path))
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const toggleGroup = (path: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      next.has(path) ? next.delete(path) : next.add(path);
      return next;
    });
  };

  const isActive = (path: string) => {
    if (path === "/") return location.pathname === "/";
    // For parent groups like /contacts, check if any child path matches
    const item = navItems.find((n) => n.path === path);
    if (item?.children) {
      return item.children.some((c) => location.pathname.startsWith(c.path));
    }
    return location.pathname.startsWith(path);
  };

  const sidebarContent = (
    <>
      {/* Logo / Brand */}
      <div className="relative px-4 py-4 border-b border-border/50 overflow-hidden">
        <div className="absolute inset-x-0 top-0 h-[3px] pool-gradient-sunset" />
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-lg pool-gradient flex items-center justify-center shadow-glow">
            <Waves className="h-3.5 w-3.5 text-white" strokeWidth={2.5} />
          </div>
          <span className="text-[15px] font-bold text-primary tracking-tight font-display">{companyName}</span>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-0.5">
        {navItems.filter((item) => !item.roles || item.roles.includes(userRole)).map((item) => {
          const active = isActive(item.path);
          const hasChildren = !!item.children;
          const isExpanded = expandedGroups.has(item.path);

          // Create button with popover
          if (item.isCreate) {
            return (
              <div key={item.path}>
                <Popover open={createOpen} onOpenChange={setCreateOpen}>
                  <PopoverTrigger asChild>
                    <button
                      className="w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted-foreground transition-[background-color,box-shadow,color] duration-200 ease-[cubic-bezier(0.25,0.46,0.45,0.94)] hover:bg-muted/50 hover:text-foreground active:scale-[0.98]"
                    >
                      <PlusCircle className="h-[18px] w-[18px] shrink-0" />
                      <span>Create</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent side="right" align="start" className="w-auto p-1.5" sideOffset={8}>
                    <div className="flex gap-1">
                      {createActions.filter((a) => !a.roles || a.roles.includes(userRole)).map((action) => (
                        <button
                          key={action.path}
                          onClick={() => {
                            setCreateOpen(false);
                            navigate(action.path);
                          }}
                          className="flex flex-col items-center gap-1.5 rounded-lg px-3 py-2.5 hover:bg-muted/60 transition-colors duration-150 active:scale-95 min-w-[56px]"
                        >
                          <action.icon className={cn("h-5 w-5", action.color)} strokeWidth={2.5} />
                          <span className="text-[11px] font-semibold text-foreground">{action.label}</span>
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            );
          }

          if (hasChildren) {
            return (
            <div key={item.path}>
                <button
                  onClick={() => toggleGroup(item.path)}
                  className={cn(
                    "w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-[background-color,box-shadow,color] duration-200 ease-[cubic-bezier(0.25,0.46,0.45,0.94)]",
                    active
                      ? "text-primary"
                      : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  )}
                >
                  <item.icon className="h-[18px] w-[18px] shrink-0" />
                  <span className="flex-1 text-left">{item.label}</span>
                  {/* Badge on collapsed parent if children have badges */}
                  {!isExpanded && item.path === "/contacts" && unreadLeadCount > 0 && (
                    <span className="inline-flex items-center justify-center min-w-[20px] h-5 rounded-full bg-destructive text-destructive-foreground text-[11px] font-bold px-1.5 mr-1">
                      {unreadLeadCount > 99 ? "99+" : unreadLeadCount}
                    </span>
                  )}
                  <ChevronRight
                    className={cn(
                      "h-4 w-4 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.25,0.46,0.45,0.94)]",
                      isExpanded && "rotate-90"
                    )}
                  />
                </button>
                <div
                  className={cn(
                    "grid transition-[grid-template-rows] duration-[250ms] ease-[cubic-bezier(0.32,0.72,0,1)]",
                    isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
                  )}
                >
                  <div className="overflow-hidden">
                    <div className="ml-4 pl-3 border-l border-border/60 space-y-0.5 mt-0.5 mb-1">
                      {item.children!.filter((child) => !child.roles || child.roles.includes(userRole)).map((child) => {
                      const badgeCount = child.path === "/leads" ? unreadLeadCount : 0;
                      return (
                        <NavLink
                          key={child.path}
                          to={child.path}
                          className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-[background-color,box-shadow,color] duration-200 ease-[cubic-bezier(0.25,0.46,0.45,0.94)] hover:bg-muted/50 hover:text-foreground"
                          activeClassName="bg-background/80 shadow-[var(--elevation-1)] text-primary hover:bg-background/80 hover:text-primary"
                          onClick={() => setMobileOpen(false)}
                          onMouseEnter={() => prefetchRoute(child.path)}
                        >
                          <child.icon className="h-4 w-4 shrink-0" />
                          <span className="flex-1">{child.label}</span>
                          {badgeCount > 0 && (
                            <span className="inline-flex items-center justify-center min-w-[20px] h-5 rounded-full bg-destructive text-destructive-foreground text-[11px] font-bold px-1.5">
                              {badgeCount > 99 ? "99+" : badgeCount}
                            </span>
                          )}
                        </NavLink>
                      );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            );
          }

          return (
            <div key={item.path}>
              {item.separator && <Separator className="my-2 mx-3" />}
              <NavLink
                to={item.path}
                end={item.path === "/"}
                className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted-foreground transition-[background-color,box-shadow,color] duration-200 ease-[cubic-bezier(0.25,0.46,0.45,0.94)] hover:bg-muted/50 hover:text-foreground"
                activeClassName="bg-background/80 shadow-[var(--elevation-1)] text-primary hover:bg-background/80 hover:text-primary"
                onClick={() => setMobileOpen(false)}
                onMouseEnter={() => prefetchRoute(item.path)}
              >
                <item.icon className="h-[18px] w-[18px] shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            </div>
          );
        })}
      </nav>
    </>
  );

  return (
    <>
      {/* Desktop Sidebar only — mobile uses MobileTabBar */}
      <aside className="hidden md:flex w-56 flex-col border-r border-border/50 bg-card/75 backdrop-blur-xl shrink-0 h-screen sticky top-0 relative">
        <div className="absolute inset-y-0 right-0 w-px pool-gradient-subtle pointer-events-none" />
        {sidebarContent}
      </aside>
    </>
  );
}
