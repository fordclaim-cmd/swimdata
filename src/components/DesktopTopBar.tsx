import { useState, useRef, useEffect } from "react";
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

/** How many matches the dropdown will show. The footer reports the true total. */
const SHOWN = 10;

/**
 * PostgREST's `or=` is a comma-separated list of filters and reads `,` `(` `)`
 * as grammar, so those characters in a search term change what the query MEANS
 * rather than being searched for; `%` and `*` are both ilike wildcards there.
 * Blank those out. Apostrophes and underscores are deliberately kept — they
 * are safe in an unquoted value (verified against the live tenant) and dropping
 * them would break O'Brien and first_last@… for no gain.
 */
const sanitize = (s: string) => s.replace(/[,()"\\%*]/g, " ").replace(/\s+/g, " ").trim();

/**
 * A digits-only term should still find "555-0102". The browser used to strip
 * punctuation from both sides, which it can no longer do now that the matching
 * happens in Postgres, so put the wildcards between the digits instead:
 * "5550102" becomes %5%5%5%0%1%0%2%. It matches across any separator the phone
 * happens to be stored with. It is deliberately loose — seven digits in order
 * is specific enough for a quick-search that shows its result count.
 */
const phonePattern = (digits: string) => `%${digits.split("").join("%")}%`;

type QuickSearch = { results: QuickResult[]; total: number };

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

  // Debounce so a fast typist issues one search, not one per keystroke. This
  // box is mounted on every page, so its request rate is the whole app's.
  const [term, setTerm] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setTerm(query.trim()), 180);
    return () => clearTimeout(t);
  }, [query]);

  /**
   * Postgres does the matching now. It used to happen in the browser over two
   * blanket reads — `customers` capped at 1000 of 1503 rows and `locations`
   * with no limit at all — so a third of the book was unreachable through the
   * search box on EVERY page, and every page paid for ~2400 rows it mostly
   * never looked at. Searching server-side removes both problems at once: the
   * whole table is searchable, and nothing is fetched until someone types.
   *
   * The cap that remains is honest. We ask for `SHOWN + 1` rows and an exact
   * count, and the footer says "showing 10 of 46" rather than implying that
   * ten is all there is.
   */
  const { data: search, isFetching: searching, isError: searchFailed } = useQuery<QuickSearch>({
    queryKey: ["topbar-search", term],
    enabled: term.length >= 2,
    staleTime: 30 * 1000,
    queryFn: async () => {
      const q = sanitize(term);
      if (!q) return { results: [], total: 0 };
      const digits = term.replace(/\D/g, "");

      const custFilters = [
        `name.ilike.%${q}%`,
        `business_name.ilike.%${q}%`,
        `email.ilike.%${q}%`,
        `address.ilike.%${q}%`,
        `city.ilike.%${q}%`,
      ];
      if (digits.length >= 3) custFilters.push(`phone.ilike.${phonePattern(digits)}`);

      // A location matches on its own address/name/city OR on its customer's
      // name. PostgREST cannot OR across an embedded table, so that is two
      // requests whose rows are merged and de-duplicated by id below.
      const [cust, byAddr, byCust] = await Promise.all([
        supabase
          .from("customers")
          .select("id, name, email", { count: "exact" })
          .or(custFilters.join(","))
          .order("name").order("id").limit(SHOWN + 1),
        supabase
          .from("locations")
          .select("id, address, customers(name)", { count: "exact" })
          .eq("active", true)
          .or(`address.ilike.%${q}%,name.ilike.%${q}%,city.ilike.%${q}%`)
          .order("address").order("id").limit(SHOWN + 1),
        supabase
          .from("locations")
          .select("id, address, customers!inner(name)", { count: "exact" })
          .eq("active", true)
          .ilike("customers.name", `%${q}%`)
          .order("address").order("id").limit(SHOWN + 1),
      ]);

      // A failed page must not read as an empty one. Without this the dropdown
      // says "No results" when what actually happened is that the query never
      // ran — the same silent-empty lie the truncation was.
      const failure = cust.error || byAddr.error || byCust.error;
      if (failure) throw failure;

      const clients: QuickResult[] = ((cust.data as any[]) || []).map((c) => ({
        id: c.id, type: "client" as const, title: c.name, subtitle: c.email || undefined, icon: Users,
      }));

      const seen = new Set<string>();
      const pools: QuickResult[] = [];
      for (const l of [...(((byAddr.data as any[]) || [])), ...(((byCust.data as any[]) || []))]) {
        if (seen.has(l.id)) continue;
        seen.add(l.id);
        pools.push({
          id: l.id, type: "location", title: l.address,
          subtitle: l.customers?.name || undefined, icon: Waves,
        });
      }

      // Give each kind its own share of the ten slots, then let whichever kind
      // has more matches spend the other's leftovers. Concatenating instead
      // would let eleven client hits push every pool off the list.
      const clientSlots = Math.max(SHOWN - Math.min(pools.length, Math.floor(SHOWN / 2)), Math.ceil(SHOWN / 2));
      const out = [
        ...clients.slice(0, clientSlots),
        ...pools.slice(0, SHOWN - Math.min(clients.length, clientSlots)),
      ];

      // A pool that matches on BOTH its address and its customer's name is
      // counted by both location queries, so this total can read a little high
      // — hence the "~" in the footer. Over-stating the haystack is the safe
      // direction: it never tells a dispatcher that the record they are
      // hunting for does not exist.
      const total = (cust.count ?? 0) + (byAddr.count ?? 0) + (byCust.count ?? 0);
      return { results: out.slice(0, SHOWN), total: Math.max(total, out.length) };
    },
  });

  const results = search?.results ?? [];
  const total = search?.total ?? 0;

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
            ) : query.trim().length < 2 ? (
              <div className="px-4 py-6 text-center text-sm text-muted-foreground">
                Keep typing — two characters minimum
              </div>
            ) : searching ? (
              <div className="px-4 py-6 text-center text-sm text-muted-foreground">Searching…</div>
            ) : searchFailed ? (
              <div className="px-4 py-6 text-center text-sm text-destructive">
                Search failed — this is not "no matches". Try again.
              </div>
            ) : (
              <div className="px-4 py-6 text-center text-sm text-muted-foreground">
                No results for "{query}"
              </div>
            )}
            <div className="border-t border-border/50 px-4 py-2 flex items-center justify-between">
              {/* Say how much was NOT shown. The old footer counted the ten rows
                  in front of the user as if they were the whole answer. */}
              <span className="text-xs text-muted-foreground">
                {total > results.length
                  ? `Showing ${results.length} of ~${total} matches`
                  : `${results.length} result${results.length !== 1 ? "s" : ""}`}
              </span>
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
