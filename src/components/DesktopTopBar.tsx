import { useState, useRef, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Search, Users, Waves, X, User as UserIcon, LogOut, Bell, Sparkles } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { fetchProfile } from "@/lib/pool-data";
import ActivityFeedSheet from "@/components/ActivityFeedSheet";
import PoolieAISheet from "@/components/PoolieAISheet";

interface QuickResult {
  id: string;
  type: "client" | "location";
  title: string;
  subtitle?: string;
  icon: typeof Users;
}

export default function DesktopTopBar() {
  const navigate = useNavigate();
  const { user, signOut } = useAuth();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [poolieOpen, setPoolieOpen] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const { data: profile } = useQuery({
    queryKey: ["topbar-profile", user?.id],
    enabled: !!user,
    queryFn: () => fetchProfile(),
  });

  // Fetch clients
  const { data: customers } = useQuery({
    queryKey: ["topbar-customers"],
    queryFn: async () => {
      const { data } = await supabase
        .from("customers")
        .select("id, name, email, phone, business_name, address, city")
        .order("name")
        .limit(5000);
      return data || [];
    },
  });

  // Fetch locations
  const { data: locations } = useQuery({
    queryKey: ["topbar-locations"],
    queryFn: async () => {
      const { data } = await supabase
        .from("locations")
        .select("id, address, customers(name)")
        .eq("active", true)
        .order("address");
      return data || [];
    },
  });

  const results = useMemo<QuickResult[]>(() => {
    const q = query.toLowerCase().trim();
    if (!q) return [];
    const out: QuickResult[] = [];

    const digits = q.replace(/\D/g, "");
    (customers || []).forEach((c: any) => {
      const phoneDigits = (c.phone || "").replace(/\D/g, "");
      if (
        c.name?.toLowerCase().includes(q) ||
        c.business_name?.toLowerCase().includes(q) ||
        c.email?.toLowerCase().includes(q) ||
        (digits.length >= 3 && phoneDigits.includes(digits)) ||
        c.address?.toLowerCase().includes(q) ||
        c.city?.toLowerCase().includes(q)
      ) {
        out.push({ id: c.id, type: "client", title: c.name, subtitle: c.email || undefined, icon: Users });
      }
    });

    (locations || []).forEach((l: any) => {
      if (l.address?.toLowerCase().includes(q) || l.customers?.name?.toLowerCase().includes(q)) {
        out.push({
          id: l.id,
          type: "location",
          title: l.address,
          subtitle: l.customers?.name || undefined,
          icon: Waves,
        });
      }
    });

    return out.slice(0, 10);
  }, [query, customers, locations]);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleSelect = (r: QuickResult) => {
    setOpen(false);
    setQuery("");
    if (r.type === "client") navigate(`/customer/${r.id}`);
    else navigate(`/location/${r.id}`);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setOpen(false);
    navigate(`/search?q=${encodeURIComponent(query.trim())}`);
    setQuery("");
  };

  const showDropdown = open && query.trim().length > 0;

  const initials = (profile?.full_name || user?.email || "?")
    .split(/\s+/)
    .map((s: string) => s[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <div className="hidden md:flex items-center justify-between gap-3 h-12 px-6 bg-card border-b border-border sticky top-0 z-30">
      {/* Left: signed-in user name (Jobber pattern) */}
      <div className="text-sm text-muted-foreground truncate">
        {profile?.full_name || ""}
      </div>
      <div className="flex items-center gap-3">
      <div ref={containerRef} className="relative w-[320px]">
        <form onSubmit={handleSubmit}>
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          <input
            ref={inputRef}
            type="text"
            aria-label="Search clients and locations"
            placeholder="Search clients, locations..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            className="w-full rounded-lg border border-input bg-card py-1.5 pl-9 pr-8 text-sm text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/20 transition-[border-color,box-shadow] duration-150"
          />
          {query && (
            <button
              type="button"
              onClick={() => { setQuery(""); setOpen(false); inputRef.current?.focus(); }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </form>

        {showDropdown && (
          <div className="absolute top-full right-0 mt-1 w-[380px] rounded-lg border border-border bg-popover shadow-high overflow-hidden z-50 animate-in fade-in-0 zoom-in-95 duration-150 ease-out">
            {results.length > 0 ? (
              <div className="max-h-[400px] overflow-y-auto py-1 px-1">
                {results.map((r) => (
                  <button
                    key={`${r.type}-${r.id}`}
                    onClick={() => handleSelect(r)}
                    className="w-full flex items-start gap-3 px-3 py-2.5 text-left rounded-lg hover:bg-muted/50 transition-colors duration-150"
                  >
                    <r.icon className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground truncate">{r.title}</p>
                      {r.subtitle && (
                        <p className="text-xs text-muted-foreground truncate">{r.subtitle}</p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-4 py-6 text-center text-sm text-muted-foreground">
                No results for "{query}"
              </div>
            )}
            <div className="border-t border-border/50 px-4 py-2 flex items-center justify-between">
              <span className="text-xs text-muted-foreground">{results.length} result{results.length !== 1 ? "s" : ""}</span>
              <button
                onClick={handleSubmit as any}
                className="text-xs font-medium text-primary hover:underline"
              >
                View all results →
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Poolie AI */}
      <button
        onClick={() => setPoolieOpen(true)}
        aria-label="Poolie AI"
        title="Poolie AI"
        className="h-9 w-9 rounded-full flex items-center justify-center text-foreground hover:bg-muted/60 transition-[transform,background-color] duration-150 active:scale-95 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        <Sparkles className="h-5 w-5" strokeWidth={2.5} />
      </button>

      {/* Notifications */}
      <button
        onClick={() => setFeedOpen(true)}
        aria-label="Notifications"
        title="Notifications"
        className="h-9 w-9 rounded-full flex items-center justify-center text-foreground hover:bg-muted/60 transition-[transform,background-color] duration-150 active:scale-95 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        <Bell className="h-5 w-5" strokeWidth={2.5} />
      </button>

      <ActivityFeedSheet open={feedOpen} onOpenChange={setFeedOpen} />

      <PoolieAISheet open={poolieOpen} onOpenChange={setPoolieOpen} />

      {/* User avatar menu - always render when authenticated */}
      {user ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              aria-label="Account menu"
              className="h-9 w-9 rounded-full bg-heading text-white text-xs font-bold flex items-center justify-center hover:opacity-90 transition-opacity duration-150 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              {initials}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel className="font-normal">
              <div className="flex flex-col">
                <span className="text-sm font-semibold text-foreground truncate">{profile?.full_name || "User"}</span>
                <span className="text-xs text-muted-foreground truncate">{user.email}</span>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => navigate("/profile")} className="cursor-pointer">
              <UserIcon className="mr-2 h-4 w-4" /> Profile
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={signOut} className="cursor-pointer text-destructive focus:text-destructive">
              <LogOut className="mr-2 h-4 w-4" /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      </div>
    </div>
  );
}
