import { NavLink } from "@/components/NavLink";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Home, MapPin, Wrench, Map, Users, Calendar, Settings, Briefcase,
  Hammer, ClipboardList, LayoutDashboard, ChevronRight, FileText,
  BarChart3, ListTodo, Camera, Waves, Inbox,
  PlusCircle, CreditCard, CircleDollarSign, UserPlus, MessageSquarePlus, Mail,
  FilePlus2, ReceiptText, WalletCards, User as UserIcon, GraduationCap, Phone,
} from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { Separator } from "@/components/ui/separator";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useUnreadLeads } from "@/hooks/useUnreadLeads";
import { prefetchRoute } from "@/lib/route-prefetch";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useSignedUrl } from "@/hooks/useSignedUrl";
import { CREATE_ACTION_COLORS } from "@/lib/create-action-colors";

type SidebarRole = "admin" | "manager" | "agent" | "partner" | "hr";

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
  { label: "Client", icon: UserPlus, color: CREATE_ACTION_COLORS.customer, path: "/add", roles: undefined as SidebarRole[] | undefined },
  { label: "Work Order", icon: MessageSquarePlus, color: CREATE_ACTION_COLORS.work_order, path: "/requests/new", roles: undefined as SidebarRole[] | undefined },
  { label: "Quote", icon: FilePlus2, color: CREATE_ACTION_COLORS.quote, path: "/quotes/new", roles: ["admin", "manager"] as SidebarRole[] },
  { label: "Job", icon: Wrench, color: CREATE_ACTION_COLORS.job, path: "/jobs/new", roles: ["admin", "manager"] as SidebarRole[] },
  { label: "Invoice", icon: ReceiptText, color: CREATE_ACTION_COLORS.invoice, path: "/invoices/new", roles: ["admin", "manager"] as SidebarRole[] },
];

const navItems: NavItem[] = [
  { path: "/create", label: "Create", icon: PlusCircle, isCreate: true, roles: ["admin", "manager"] },

  { path: "/home", label: "Home", icon: Home },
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
    roles: ["admin"],
    children: [
      { path: "/reports", label: "Reports", icon: BarChart3, roles: ["admin"] },
      { path: "/reports/comms", label: "Comms", icon: Phone, roles: ["admin"] },
      { path: "/reports/customer-reports", label: "Customer Reports", icon: Mail, roles: ["admin"] },
    ],
  },
  { path: "/expenses", label: "Expenses", icon: WalletCards },
  { path: "/profile", label: "Profile", icon: UserIcon, roles: ["agent", "partner"] },
  {
    path: "/admin/partners-hub",
    label: "Partners",
    icon: Users,
    roles: ["admin", "manager"],
    children: [
      { path: "/admin/partners", label: "Partners", icon: Users, roles: ["admin"] },
      { path: "/admin/partner-leads", label: "Partner Leads", icon: Inbox, roles: ["admin", "manager"] },
    ],
  },
  { path: "/hr", label: "HR", icon: Briefcase, roles: ["admin", "hr"] },
  { path: "/settings", label: "Settings", icon: Settings, roles: ["admin", "manager"] },
];

export default function AppSidebar() {
  const location = useLocation();
  const navigate = useNavigate();
  const { role } = useAuth();
  const userRole: SidebarRole = (role || "agent") as SidebarRole;
  const { count: unreadLeadCount } = useUnreadLeads();
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
    new Set(navItems.filter((n) => n.children && (location.pathname.startsWith(n.path) || n.children.some((c) => location.pathname.startsWith(c.path)))).map((n) => n.path))
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const { data: brand } = useQuery({
    queryKey: ["sidebar-brand"],
    queryFn: async () => {
      const { data } = await supabase
        .from("company_settings")
        .select("company_name, logo_path")
        .limit(1)
        .maybeSingle();
      return data;
    },
    staleTime: 5 * 60 * 1000,
  });
  const brandLogoUrl = useSignedUrl(brand?.logo_path ?? null);

  const toggleGroup = (path: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const isActive = (path: string) => {
    if (path === "/home") return location.pathname === "/home";
    const item = navItems.find((n) => n.path === path);
    if (item?.children) {
      return item.children.some((c) => location.pathname.startsWith(c.path));
    }
    return location.pathname.startsWith(path);
  };

  const sidebarContent = (
    <>
      {/* Logo / Brand */}
      <div className="flex items-center gap-2 px-4 py-4">
        {brandLogoUrl ? (
          <img
            src={brandLogoUrl}
            alt={`${brand?.company_name ?? "Company"} logo`}
            className="h-8 w-8 rounded-lg object-contain shrink-0"
          />
        ) : (
          <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center shrink-0">
            <Waves className="h-4 w-4 text-white" strokeWidth={2.5} />
          </div>
        )}
        <span className="font-display text-[15px] font-bold text-heading tracking-normal truncate">
          {brand?.company_name || "Florida's Best Pools"}
        </span>
      </div>

      {/* Create — plain nav row with plus-square icon (Jobber pattern) */}
      <div className="px-2 pb-1">
        <Popover open={createOpen} onOpenChange={setCreateOpen}>
          <PopoverTrigger asChild>
            <button
              className="w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-muted focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <PlusCircle className="h-4 w-4 shrink-0" strokeWidth={2} />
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
                  className="flex flex-col items-center gap-1.5 rounded-lg px-3 py-2.5 hover:bg-muted transition-colors duration-150 active:scale-95 min-w-[56px]"
                >
                  <action.icon className={cn("h-5 w-5", action.color)} strokeWidth={2} />
                  <span className="text-[11px] font-semibold text-foreground">{action.label}</span>
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
        {navItems.filter((item) => !item.isCreate && (!item.roles || item.roles.includes(userRole))).map((item) => {
          const active = isActive(item.path);
          const hasChildren = !!item.children;
          const isExpanded = expandedGroups.has(item.path);

          if (hasChildren) {
            return (
              <div key={item.path}>
                <button
                  onClick={() => toggleGroup(item.path)}
                  className={cn(
                    "w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150",
                    active
                      ? "bg-muted text-heading"
                      : "text-foreground hover:bg-muted/60"
                  )}
                >
                  <item.icon className={cn("h-4 w-4 shrink-0", active ? "text-heading" : "text-muted-foreground")} strokeWidth={2} />
                  <span className="flex-1 text-left">{item.label}</span>
                  {!isExpanded && item.path === "/contacts" && unreadLeadCount > 0 && (
                    <span className="inline-flex items-center justify-center min-w-[20px] h-5 rounded-full bg-destructive text-white text-[11px] font-bold px-1.5 mr-1">
                      {unreadLeadCount > 99 ? "99+" : unreadLeadCount}
                    </span>
                  )}
                  <ChevronRight
                    className={cn(
                      "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
                      isExpanded && "rotate-90"
                    )}
                  />
                </button>
                <div
                  className={cn(
                    "grid transition-[grid-template-rows] duration-200 ease-out",
                    isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
                  )}
                >
                  <div className="overflow-hidden">
                    <div className="ml-4 pl-3 border-l border-border space-y-0.5 mt-0.5 mb-1">
                      {item.children!.filter((child) => !child.roles || child.roles.includes(userRole)).map((child) => {
                      const badgeCount = child.path === "/leads" ? unreadLeadCount : 0;
                      return (
                        <NavLink
                          key={child.path}
                          to={child.path}
                          className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-muted/60 hover:text-foreground"
                          activeClassName="bg-muted text-heading hover:bg-muted"
                          onClick={() => setMobileOpen(false)}
                          onMouseEnter={() => prefetchRoute(child.path)}
                        >
                          <child.icon className="h-4 w-4 shrink-0" strokeWidth={2} />
                          <span className="flex-1">{child.label}</span>
                          {badgeCount > 0 && (
                            <span className="inline-flex items-center justify-center min-w-[20px] h-5 rounded-full bg-destructive text-white text-[11px] font-bold px-1.5">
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
                end={item.path === "/home"}
                className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-muted/60 hover:text-foreground"
                activeClassName="bg-muted text-heading hover:bg-muted [&_svg]:text-heading"
                onClick={() => setMobileOpen(false)}
                onMouseEnter={() => prefetchRoute(item.path)}
              >
                <item.icon className="h-4 w-4 shrink-0" strokeWidth={2} />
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
      <aside className="hidden md:flex w-56 flex-col bg-sidebar shrink-0 h-screen sticky top-0 relative">
        {sidebarContent}
      </aside>
    </>
  );
}
