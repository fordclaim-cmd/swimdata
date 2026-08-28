import { useState, useMemo, useRef, useEffect } from "react";
import { AlertTriangle, Check, ChevronsUpDown, RefreshCw, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface Customer {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
}

interface CustomerComboboxProps {
  customers: Customer[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  /** Overrides the accessible name when the placeholder is not descriptive. */
  ariaLabel?: string;
  className?: string;
  /** True while the customer list is still being fetched. */
  loading?: boolean;
  /** Set when the fetch failed. The list is then empty for a reason. */
  error?: unknown;
  /** Retry the failed fetch. Rendered as a button inside the empty state. */
  onRetry?: () => void;
}

/**
 * Four different situations used to print the same four words, "No customers
 * found": still loading, the read failed, the tenant genuinely has no
 * customers, and a search that matched nothing. The first two are the ones
 * that matter -- a job could not be booked for anyone and the screen said
 * nothing about why -- so each gets its own sentence, and a failed read gets a
 * way back.
 */
export default function CustomerCombobox({
  customers,
  value,
  onValueChange,
  placeholder = "Search or select a customer...",
  ariaLabel,
  className,
  loading = false,
  error,
  onRetry,
}: CustomerComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = customers.find((c) => c.id === value);

  const filtered = useMemo(() => {
    if (!search.trim()) return customers;
    const q = search.toLowerCase();
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.email?.toLowerCase().includes(q) ||
        c.phone?.includes(q)
    );
  }, [customers, search]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 50);
    } else {
      setSearch("");
    }
  }, [open]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          // `combobox` is NOT a name-from-content role, so the placeholder and
          // the selected customer -- both of which live in the child span below
          // -- contribute nothing to this control's accessible name. Without
          // this it announced as an unlabelled combobox, and could not be
          // addressed by name at all: getByRole("combobox", { name: ... })
          // matched nothing on the New Job form.
          aria-label={ariaLabel ?? placeholder}
          className={cn(
            "w-full justify-between font-normal text-left",
            !value && "text-muted-foreground",
            className
          )}
        >
          <span className="truncate">
            {selected
              ? `${selected.name}${selected.email ? ` (${selected.email})` : ""}`
              : placeholder}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <div className="flex items-center border-b border-border px-3">
          <Search className="h-4 w-4 text-muted-foreground shrink-0 mr-2" />
          <Input
            ref={inputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Type to search..."
            className="border-0 shadow-none focus-visible:ring-0 h-10 px-0"
          />
        </div>
        <div className="max-h-60 overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <EmptyState
              loading={loading}
              error={error}
              search={search.trim()}
              total={customers.length}
              onRetry={onRetry}
            />
          ) : (
            filtered.map((c) => (
              <button
                key={c.id}
                onClick={() => {
                  onValueChange(c.id);
                  setOpen(false);
                }}
                className={cn(
                  "w-full flex items-center gap-2 px-3 py-2 text-sm rounded-md hover:bg-muted transition-colors text-left",
                  value === c.id && "bg-muted"
                )}
              >
                <Check
                  className={cn(
                    "h-4 w-4 shrink-0",
                    value === c.id ? "opacity-100 text-primary" : "opacity-0"
                  )}
                />
                <div className="min-w-0">
                  <p className="font-medium text-foreground truncate">{c.name}</p>
                  {c.email && (
                    <p className="text-xs text-muted-foreground truncate">{c.email}</p>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function EmptyState({
  loading,
  error,
  search,
  total,
  onRetry,
}: {
  loading: boolean;
  error: unknown;
  search: string;
  total: number;
  onRetry?: () => void;
}) {
  if (error) {
    return (
      <div className="px-3 py-5 flex flex-col items-center text-center gap-2">
        <AlertTriangle className="h-4 w-4 text-destructive" strokeWidth={2.5} />
        <p className="text-sm font-medium text-foreground">Couldn't load your clients</p>
        <p className="text-xs text-muted-foreground">
          The list didn't load, so nothing is shown here. Check your connection and try again.
        </p>
        {onRetry && (
          <Button
            variant="outline"
            size="sm"
            className="mt-1 gap-1.5"
            onClick={(e) => {
              e.preventDefault();
              onRetry();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </Button>
        )}
      </div>
    );
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground text-center py-4">Loading clients…</p>;
  }

  // A search that matched nothing is a different situation from having no
  // clients at all, and the wording has to say which.
  if (search) {
    return (
      <p className="text-sm text-muted-foreground text-center py-4 px-3 break-words">
        No clients match “{search}”
      </p>
    );
  }

  if (total === 0) {
    return (
      <p className="text-sm text-muted-foreground text-center py-4 px-3">
        You don't have any clients yet. Add one first, then come back here.
      </p>
    );
  }

  return <p className="text-sm text-muted-foreground text-center py-4">No customers found</p>;
}
