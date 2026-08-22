import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { startOfWeek, endOfWeek, startOfMonth, endOfMonth, format, isSameMonth } from "date-fns";
import { TrendingUp, TrendingDown, ChevronRight, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fetchRouteChanges, type RouteChangeItem } from "@/lib/route-changes";

// service_cost is stored in integer cents — convert at render time.
function money(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(
    (cents || 0) / 100,
  );
}

export default function WeeklyRouteChanges() {
  const [open, setOpen] = useState<null | "added" | "lost">(null);
  const [period, setPeriod] = useState<"week" | "month">("week");

  const { rangeStart, rangeEnd, lostStart, label } = useMemo(() => {
    const now = new Date();
    // CRM launch cutover: everything before 8/4/2026 was bulk data loading, not new business.
    const cutover = new Date(2026, 7, 4, 0, 0, 0);
    if (period === "week") {
      const ws = startOfWeek(now, { weekStartsOn: 0 });
      const s = ws < cutover ? cutover : ws;
      const e = endOfWeek(now, { weekStartsOn: 0 });
      return {
        rangeStart: s.toISOString(),
        rangeEnd: e.toISOString(),
        // Losses are real business events regardless of the data-load cutover.
        lostStart: ws.toISOString(),
        label: `${format(s, "MMM d")} – ${format(e, "MMM d")}`,
      };
    }
    const ms = startOfMonth(now);
    const s = isSameMonth(now, cutover) && ms < cutover ? cutover : ms;
    const e = endOfMonth(now);
    return {
      rangeStart: s.toISOString(),
      rangeEnd: e.toISOString(),
      lostStart: ms.toISOString(),
      label: `${format(s, "MMM d")} – ${format(e, "MMM d")}`,
    };
  }, [period]);

  const { data, isLoading } = useQuery({
    queryKey: ["route-changes", period, rangeStart, lostStart],
    queryFn: () => fetchRouteChanges(rangeStart, rangeEnd, lostStart),
    staleTime: 5 * 60 * 1000,
  });

  const added = data?.added ?? [];
  const lost = data?.lost ?? [];
  const addedFees = added.reduce((s, i) => s + i.fee, 0);
  const lostFees = lost.reduce((s, i) => s + i.fee, 0);

  const items = open === "added" ? added : open === "lost" ? lost : [];

  return (
    <>
      <div className="flex items-center justify-end">
        <div className="inline-flex rounded-lg border border-border bg-card p-0.5">
          {(["week", "month"] as const).map((p) => (
            <button
              key={p}
              onClick={() => setPeriod(p)}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${
                period === p ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
              }`}
            >
              {p === "week" ? "This Week" : "This Month"}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          onClick={() => setOpen("added")}
          className="rounded-xl p-5 text-left hover:shadow-lg transition-all relative overflow-hidden bg-gradient-to-br from-[hsl(152,58%,35%)] to-[hsl(160,55%,42%)] text-white"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white/90 flex items-center gap-1.5">
              <TrendingUp className="h-4 w-4" /> New Routes Added ({period === "week" ? "Weekly" : "Monthly"})
            </h3>
            <ChevronRight className="h-4 w-4 text-white/40" />
          </div>
          <p className="text-xs text-white/70 mt-1">{label}</p>
          <p className="text-3xl font-bold mt-1">{isLoading ? "—" : added.length}</p>
          <p className="text-xs text-white/80 mt-1">+{money(addedFees)} combined monthly fees</p>
        </button>

        <button
          onClick={() => setOpen("lost")}
          className="rounded-xl p-5 text-left hover:shadow-lg transition-all relative overflow-hidden bg-gradient-to-br from-[hsl(0,62%,40%)] to-[hsl(12,62%,48%)] text-white"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white/90 flex items-center gap-1.5">
              <TrendingDown className="h-4 w-4" /> Routes Lost
            </h3>
            <ChevronRight className="h-4 w-4 text-white/40" />
          </div>
          <p className="text-xs text-white/70 mt-1">{label}</p>
          <p className="text-3xl font-bold mt-1">{isLoading ? "—" : lost.length}</p>
          <p className="text-xs text-white/80 mt-1">-{money(lostFees)} combined monthly fees</p>
        </button>
      </div>

      <Dialog open={open !== null} onOpenChange={(v) => !v && setOpen(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {open === "added" ? "New routes added" : "Routes lost"} · {label}
            </DialogTitle>
          </DialogHeader>

          <div className="flex items-center justify-between rounded-lg bg-muted/50 px-4 py-3 text-sm">
            <span className="font-semibold">{items.length} {items.length === 1 ? "property" : "properties"}</span>
            <span className={open === "added" ? "font-bold text-[hsl(var(--success))]" : "font-bold text-destructive"}>
              {open === "added" ? "+" : "-"}{money(open === "added" ? addedFees : lostFees)} combined monthly fees
            </span>
          </div>

          <div className="max-h-[55vh] overflow-y-auto divide-y divide-border">
            {isLoading && (
              <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
            )}
            {!isLoading && items.length === 0 && (
              <p className="py-8 text-center text-sm text-muted-foreground">No changes in this {period}.</p>
            )}
            {items.map((item) => (
              <div key={item.locationId} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{item.customerName}</p>
                  <p className="text-xs text-muted-foreground truncate">{item.locationName}{item.address ? ` · ${item.address}` : ""}</p>
                  {open === "lost" && (
                    <p className="mt-1 text-xs">
                      <span className="inline-flex items-center rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-semibold text-destructive">
                        {item.reason || "Reason not recorded"}
                      </span>
                      {item.notes && <span className="ml-2 text-muted-foreground">{item.notes}</span>}
                    </p>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <p className="text-sm font-bold">{money(item.fee)}</p>
                  <p className="text-[11px] text-muted-foreground">{format(new Date(item.at), "EEE, MMM d")}</p>
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}