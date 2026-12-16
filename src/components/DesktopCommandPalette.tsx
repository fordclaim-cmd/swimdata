import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  Home,
  Calendar,
  Users,
  Waves,
  Inbox,
  FileText,
  Wrench,
  CircleDollarSign,
  CreditCard,
  Map,
  Camera,
  BarChart3,
  WalletCards,
  Settings,
  UserPlus,
  Hammer,
  ClipboardList,
  LayoutDashboard,
  ListTodo,
  Phone,
  Mail,
  Search,
  Gauge,
  User as UserIcon,
  Bell,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth, type AppRole } from "@/hooks/useAuth";
import { usePlatformAdmin } from "@/hooks/usePlatformAdmin";
import { visibleCreateActions } from "@/lib/create-actions";
import { sanitizeOrFilterTerm } from "@/lib/postgrest-search";

interface PageEntry {
  label: string;
  path: string;
  icon: React.ElementType;
  keywords?: string;
  roles?: AppRole[];
  platformAdminOnly?: boolean;
}

const PAGES: PageEntry[] = [
  { label: "Home", path: "/home", icon: Home, keywords: "dashboard overview" },
  { label: "Schedule", path: "/schedule", icon: Calendar, keywords: "calendar dispatch" },
  { label: "Leads", path: "/leads", icon: UserPlus, roles: ["admin", "manager"] },
  { label: "Clients", path: "/customers", icon: Users, keywords: "customers" },
  { label: "Pools", path: "/pools", icon: Waves, keywords: "locations properties" },
  { label: "Work Orders", path: "/requests", icon: Inbox, keywords: "requests" },
  { label: "Quotes", path: "/quotes", icon: FileText, roles: ["admin", "manager"] },
  { label: "Jobs", path: "/jobs", icon: Wrench, roles: ["admin", "manager"] },
  { label: "Invoices", path: "/invoices", icon: CircleDollarSign, roles: ["admin", "manager"] },
  { label: "Payments", path: "/payments", icon: CreditCard, roles: ["admin", "manager"] },
  { label: "My Routes", path: "/my-routes", icon: Map, roles: ["agent"] },
  { label: "Route Dashboard", path: "/routes/dashboard", icon: LayoutDashboard, roles: ["admin", "manager"] },
  { label: "Route Builder", path: "/routes/builder", icon: Hammer, roles: ["admin", "manager"] },
  { label: "Route Assignments", path: "/routes/assignments", icon: ClipboardList, roles: ["admin", "manager"] },
  { label: "Fleet Map", path: "/map", icon: Map, keywords: "route map" },
  { label: "Tasks", path: "/tasks", icon: ListTodo },
  { label: "Photos", path: "/photos", icon: Camera },
  { label: "Reports", path: "/reports", icon: BarChart3, roles: ["admin"] },
  { label: "Comms Reports", path: "/reports/comms", icon: Phone, roles: ["admin"] },
  { label: "Customer Reports", path: "/reports/customer-reports", icon: Mail, roles: ["admin"], keywords: "visit reports" },
  { label: "Expenses", path: "/expenses", icon: WalletCards },
  { label: "Notifications", path: "/notifications", icon: Bell, roles: ["admin", "manager"] },
  { label: "Profile", path: "/profile", icon: UserIcon },
  { label: "Settings", path: "/settings", icon: Settings, roles: ["admin", "manager"] },
  { label: "Global Search", path: "/search", icon: Search },
  { label: "Platform Console", path: "/platform", icon: Gauge, platformAdminOnly: true },
];

interface PaletteCustomer {
  id: string;
  name: string;
  email: string | null;
  business_name: string | null;
}

interface PaletteLocation {
  id: string;
  name: string | null;
  address: string | null;
  customerName: string | null;
}

const phonePattern = (digits: string) => `%${digits.split("").join("%")}%`;

export default function DesktopCommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const { user, role, isAdmin, isManager, isReporter } = useAuth();
  const { isPlatformAdmin } = usePlatformAdmin();
  const userRole: AppRole = role ?? "agent";
  const canWrite = !isReporter;

  const [input, setInput] = useState("");
  const [term, setTerm] = useState("");

  useEffect(() => {
    if (!open) {
      setInput("");
      setTerm("");
      return;
    }
    const timer = setTimeout(() => setTerm(input.trim()), 180);
    return () => clearTimeout(timer);
  }, [input, open]);

  const visiblePages = useMemo(
    () =>
      PAGES.filter((p) => {
        if (p.platformAdminOnly) return isPlatformAdmin;
        if (!p.roles) return true;
        if (p.roles.includes("admin") && isAdmin) return true;
        if (p.roles.includes("manager") && isManager) return true;
        return p.roles.includes(userRole);
      }),
    [userRole, isAdmin, isManager, isPlatformAdmin],
  );

  const visibleCreate = useMemo(() => {
    if (!canWrite) return [];
    return visibleCreateActions(userRole);
  }, [canWrite, userRole]);

  const { data: searchData, isFetching: searching } = useQuery<{
    customers: PaletteCustomer[];
    locations: PaletteLocation[];
  }>({
    queryKey: ["command-palette-search", term],
    enabled: open && !!user && term.length >= 2,
    staleTime: 30 * 1000,
    queryFn: async () => {
      const q = sanitizeOrFilterTerm(term);
      if (!q) return { customers: [], locations: [] };
      const pattern = `%${q}%`;
      const digits = term.replace(/\D/g, "");

      const [custByName, custByBiz, custByEmail, custByPhone, locByAddr, locByName, locByCust] =
        await Promise.all([
          supabase
            .from("customers")
            .select("id, name, email, business_name")
            .ilike("name", pattern)
            .order("name")
            .order("id")
            .limit(8),
          supabase
            .from("customers")
            .select("id, name, email, business_name")
            .ilike("business_name", pattern)
            .order("name")
            .order("id")
            .limit(8),
          supabase
            .from("customers")
            .select("id, name, email, business_name")
            .ilike("email", pattern)
            .order("name")
            .order("id")
            .limit(8),
          digits.length >= 3
            ? supabase
                .from("customers")
                .select("id, name, email, business_name")
                .ilike("phone", phonePattern(digits))
                .order("name")
                .order("id")
                .limit(8)
            : Promise.resolve({ data: [] as PaletteCustomer[], error: null }),
          supabase
            .from("locations")
            .select("id, name, address, customers(name)")
            .eq("active", true)
            .ilike("address", pattern)
            .order("address")
            .order("id")
            .limit(8),
          supabase
            .from("locations")
            .select("id, name, address, customers(name)")
            .eq("active", true)
            .ilike("name", pattern)
            .order("address")
            .order("id")
            .limit(8),
          supabase
            .from("locations")
            .select("id, name, address, customers!inner(name)")
            .eq("active", true)
            .ilike("customers.name", pattern)
            .order("address")
            .order("id")
            .limit(8),
        ]);

      const failure =
        custByName.error ||
        custByBiz.error ||
        custByEmail.error ||
        custByPhone.error ||
        locByAddr.error ||
        locByName.error ||
        locByCust.error;
      if (failure) throw failure;

      const seenCust = new Set<string>();
      const customers: PaletteCustomer[] = [];
      for (const row of [
        ...(custByName.data || []),
        ...(custByBiz.data || []),
        ...(custByEmail.data || []),
        ...(custByPhone.data || []),
      ]) {
        if (!row.id || seenCust.has(row.id)) continue;
        seenCust.add(row.id);
        customers.push({
          id: row.id,
          name: row.name,
          email: row.email,
          business_name: row.business_name,
        });
        if (customers.length >= 10) break;
      }

      const seenLoc = new Set<string>();
      const locations: PaletteLocation[] = [];
      for (const row of [
        ...(locByAddr.data || []),
        ...(locByName.data || []),
        ...(locByCust.data || []),
      ] as Array<{
        id: string | null;
        name: string | null;
        address: string | null;
        customers?: { name: string | null } | null;
      }>) {
        if (!row.id || seenLoc.has(row.id)) continue;
        seenLoc.add(row.id);
        locations.push({
          id: row.id,
          name: row.name,
          address: row.address,
          customerName: row.customers?.name ?? null,
        });
        if (locations.length >= 10) break;
      }

      return { customers, locations };
    },
  });

  const customers = searchData?.customers ?? [];
  const locations = searchData?.locations ?? [];

  const go = (path: string) => {
    onOpenChange(false);
    navigate(path);
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput
        value={input}
        onValueChange={setInput}
        placeholder="Jump to a page, create record, or find a client or pool…"
      />
      <CommandList>
        <CommandEmpty>
          {searching ? "Searching…" : "No matching pages, clients, or pools."}
        </CommandEmpty>

        {visibleCreate.length > 0 && (
          <>
            <CommandGroup heading="Quick Create">
              {visibleCreate.map((action) => (
                <CommandItem
                  key={action.path}
                  value={`create new ${action.label}`}
                  onSelect={() => go(action.path)}
                >
                  <action.icon className="mr-2 h-4 w-4 text-primary" />
                  <span>New {action.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        <CommandGroup heading="Pages">
          {visiblePages.map((p) => (
            <CommandItem
              key={p.path}
              value={`${p.label} ${p.keywords || ""}`}
              onSelect={() => go(p.path)}
            >
              <p.icon className="mr-2 h-4 w-4 text-muted-foreground" />
              <span>{p.label}</span>
            </CommandItem>
          ))}
        </CommandGroup>

        {customers.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Clients">
              {customers.map((c) => (
                <CommandItem
                  key={`c-${c.id}`}
                  value={`${term} client ${c.name} ${c.business_name || ""} ${c.email || ""}`}
                  onSelect={() => go(`/customer/${c.id}`)}
                >
                  <Users className="mr-2 h-4 w-4 text-muted-foreground shrink-0" />
                  <span className="truncate">{c.name}</span>
                  {c.email && (
                    <span className="ml-auto pl-2 text-xs text-muted-foreground truncate max-w-[180px]">
                      {c.email}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {locations.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Pools">
              {locations.map((l) => (
                <CommandItem
                  key={`l-${l.id}`}
                  value={`${term} pool ${l.name || ""} ${l.address || ""} ${l.customerName || ""}`}
                  onSelect={() => go(`/location/${l.id}`)}
                >
                  <Waves className="mr-2 h-4 w-4 text-muted-foreground shrink-0" />
                  <span className="truncate">{l.name || l.address || "Pool"}</span>
                  {(l.customerName || (l.name && l.address)) && (
                    <span className="ml-auto pl-2 text-xs text-muted-foreground truncate max-w-[200px]">
                      {[l.customerName, l.name ? l.address : null].filter(Boolean).join(" • ")}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
