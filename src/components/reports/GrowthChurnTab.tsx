import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchRouteChanges, type RouteChangeItem } from "@/lib/route-changes";
import { formatCents } from "@/lib/money";
import { format, startOfWeek, endOfWeek, startOfMonth, endOfMonth, subDays, isSameMonth } from "date-fns";
import { Link } from "react-router-dom";
import { TrendingUp, TrendingDown, Loader2, Scale, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Row = RouteChangeItem;

// Same CRM launch cutover the dashboard cards use — anything before this was
// bulk data loading, not new business.
const CUTOVER = new Date(2026, 7, 4, 0, 0, 0);

const RANGES = [
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 12 months" },
  { value: "all", label: "All time" },
];

function resolveRange(range: string) {
  const now = new Date();
  if (range === "week") {
    const ws = startOfWeek(now, { weekStartsOn: 0 });
    return { start: ws < CUTOVER ? CUTOVER : ws, end: endOfWeek(now, { weekStartsOn: 0 }), lostStart: ws };
  }
  if (range === "month") {
    const ms = startOfMonth(now);
    return {
      start: isSameMonth(now, CUTOVER) && ms < CUTOVER ? CUTOVER : ms,
      end: endOfMonth(now),
      lostStart: ms,
    };
  }
  if (range === "all") {
    return { start: CUTOVER, end: now, lostStart: new Date(2000, 0, 1) };
  }
  const s = subDays(now, Number(range));
  return { start: s < CUTOVER ? CUTOVER : s, end: now, lostStart: s };
}

function Kpi({
  label,
  value,
  sub,
  tone,
  icon: Icon,
}: {
  label: string;
  value: string | number;
  sub?: string;
  tone: "up" | "down" | "neutral";
  icon: React.ElementType;
}) {
  const toneClass =
    tone === "up"
      ? "text-[hsl(var(--success))]"
      : tone === "down"
        ? "text-destructive"
        : "text-primary";
  return (
    <div className="bg-card rounded-xl border border-border p-4">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-muted-foreground">{label}</p>
        <Icon className={`h-4 w-4 ${toneClass}`} />
      </div>
      <p className={`text-2xl font-bold mt-1 ${toneClass}`}>{value}</p>
      {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
    </div>
  );
}

function groupCount(rows: Row[], key: (r: Row) => string) {
  const map = new Map<string, { count: number; cents: number }>();
  rows.forEach((r) => {
    const k = key(r) || "Not recorded";
    const cur = map.get(k) || { count: 0, cents: 0 };
    map.set(k, { count: cur.count + 1, cents: cur.cents + r.fee });
  });
  return Array.from(map.entries()).sort((a, b) => b[1].count - a[1].count);
}

function toCsv(rows: Row[], kind: "lost" | "gained") {
  const head =
    kind === "lost"
      ? ["Client", "Property", "Address", "Lost on", "Reason", "Notes", "Monthly revenue lost"]
      : ["Client", "Property", "Address", "Added on", "Lead source", "Service requested", "Monthly revenue"];
  const body = rows.map((r) => [
    r.customerName,
    r.locationName,
    r.address,
    format(new Date(r.at), "yyyy-MM-dd"),
    kind === "lost" ? r.reason || "" : r.leadSource || "",
    kind === "lost" ? r.notes || "" : r.serviceRequested || "",
    (r.fee / 100).toFixed(2),
  ]);
  return [head, ...body]
    .map((cols) => cols.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
    .join("\n");
}

function download(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function GrowthChurnTab() {
  const [range, setRange] = useState("90");
  const [view, setView] = useState<"compare" | "gained" | "lost">("compare");

  const { start, end, lostStart } = useMemo(() => resolveRange(range), [range]);
  const label = `${format(start, "MMM d")} – ${format(end, "MMM d, yyyy")}`;

  const { data, isLoading } = useQuery({
    queryKey: ["growth-churn", range, start.toISOString()],
    queryFn: () => fetchRouteChanges(start.toISOString(), end.toISOString(), lostStart.toISOString()),
    staleTime: 5 * 60 * 1000,
  });

  const lost = data?.lost ?? [];
  const gained = data?.added ?? [];
  const lostCents = lost.reduce((s, r) => s + r.fee, 0);
  const gainedCents = gained.reduce((s, r) => s + r.fee, 0);
  const netCents = gainedCents - lostCents;
  const lostPools = lost.length;
  const gainedPools = gained.length;
  const lostClients = new Set(lost.map((r) => r.customerId || r.customerName)).size;
  const gainedClients = new Set(gained.map((r) => r.customerId || r.customerName)).size;

  const reasons = useMemo(() => groupCount(lost, (r) => r.reason || ""), [lost]);
  const sources = useMemo(() => groupCount(gained, (r) => r.leadSource || ""), [gained]);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-foreground">Gained vs Lost</h2>
          <p className="text-xs text-muted-foreground">{label} · matches the dashboard route counters</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-border bg-card p-0.5">
            {(["compare", "gained", "lost"] as const).map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`px-3 py-1 text-xs font-semibold rounded-md capitalize transition-colors ${
                  view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                }`}
              >
                {v === "compare" ? "Comparison" : v === "gained" ? "New clients" : "Archived"}
              </button>
            ))}
          </div>
          <Select value={range} onValueChange={setRange}>
            <SelectTrigger className="w-[150px] h-9 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RANGES.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {r.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Kpi
              label="New Clients"
              value={gainedClients}
              sub={`${gainedPools} pools`}
              tone="up"
              icon={TrendingUp}
            />
            <Kpi
              label="Revenue Gained"
              value={formatCents(gainedCents)}
              sub="per month"
              tone="up"
              icon={TrendingUp}
            />
            <Kpi
              label="Clients Lost"
              value={lostClients}
              sub={`${lostPools} pools`}
              tone="down"
              icon={TrendingDown}
            />
            <Kpi
              label="Revenue Lost"
              value={formatCents(lostCents)}
              sub="per month"
              tone="down"
              icon={TrendingDown}
            />
          </div>

          {view === "compare" && (
            <>
              <div className="bg-card rounded-xl border border-border p-5">
                <div className="flex items-center gap-2 mb-3">
                  <Scale className="h-4 w-4 text-primary" />
                  <h3 className="text-sm font-bold text-foreground">Net Change</h3>
                </div>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="text-left py-2 px-3 text-muted-foreground font-semibold">Metric</th>
                      <th className="text-right py-2 px-3 font-semibold text-[hsl(var(--success))]">Gained</th>
                      <th className="text-right py-2 px-3 font-semibold text-destructive">Lost</th>
                      <th className="text-right py-2 px-3 font-semibold text-foreground">Net</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    <tr>
                      <td className="py-2 px-3 text-foreground">Clients</td>
                      <td className="text-right py-2 px-3 font-medium">{gainedClients}</td>
                      <td className="text-right py-2 px-3 font-medium">{lostClients}</td>
                      <td className="text-right py-2 px-3 font-bold">
                        {gainedClients - lostClients >= 0 ? "+" : ""}
                        {gainedClients - lostClients}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 text-foreground">Pools</td>
                      <td className="text-right py-2 px-3 font-medium">{gainedPools}</td>
                      <td className="text-right py-2 px-3 font-medium">{lostPools}</td>
                      <td className="text-right py-2 px-3 font-bold">
                        {gainedPools - lostPools >= 0 ? "+" : ""}
                        {gainedPools - lostPools}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 text-foreground">Monthly service revenue</td>
                      <td className="text-right py-2 px-3 font-medium">{formatCents(gainedCents)}</td>
                      <td className="text-right py-2 px-3 font-medium">{formatCents(lostCents)}</td>
                      <td
                        className={`text-right py-2 px-3 font-bold ${netCents >= 0 ? "text-[hsl(var(--success))]" : "text-destructive"}`}
                      >
                        {netCents >= 0 ? "+" : "-"}
                        {formatCents(Math.abs(netCents))}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 px-3 text-foreground">Annualized revenue impact</td>
                      <td className="text-right py-2 px-3 font-medium">{formatCents(gainedCents * 12)}</td>
                      <td className="text-right py-2 px-3 font-medium">{formatCents(lostCents * 12)}</td>
                      <td
                        className={`text-right py-2 px-3 font-bold ${netCents >= 0 ? "text-[hsl(var(--success))]" : "text-destructive"}`}
                      >
                        {netCents >= 0 ? "+" : "-"}
                        {formatCents(Math.abs(netCents) * 12)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-card rounded-xl border border-border p-5">
                  <h3 className="text-sm font-bold text-foreground mb-3">Why clients left</h3>
                  {reasons.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-6 text-center">No archived clients in this period.</p>
                  ) : (
                    <div className="space-y-2">
                      {reasons.map(([reason, v]) => (
                        <div key={reason} className="flex items-center justify-between text-sm">
                          <span className="text-foreground">{reason}</span>
                          <span className="text-muted-foreground">
                            {v.count} · <span className="font-semibold text-destructive">{formatCents(v.cents)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="bg-card rounded-xl border border-border p-5">
                  <h3 className="text-sm font-bold text-foreground mb-3">Where new clients came from</h3>
                  {sources.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-6 text-center">No new clients in this period.</p>
                  ) : (
                    <div className="space-y-2">
                      {sources.map(([src, v]) => (
                        <div key={src} className="flex items-center justify-between text-sm">
                          <span className="text-foreground">{src}</span>
                          <span className="text-muted-foreground">
                            {v.count} ·{" "}
                            <span className="font-semibold text-[hsl(var(--success))]">{formatCents(v.cents)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {view !== "compare" && (
            <div className="bg-card rounded-xl border border-border p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-foreground">
                  {view === "lost" ? "Routes lost" : "New routes added"} ({view === "lost" ? lost.length : gained.length} properties)
                </h3>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  onClick={() =>
                    download(
                      `${view === "lost" ? "archived" : "new"}-clients-${format(new Date(), "yyyy-MM-dd")}.csv`,
                      toCsv(view === "lost" ? lost : gained, view),
                    )
                  }
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </Button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="text-left py-2 px-3 text-muted-foreground font-semibold">Client</th>
                      <th className="text-left py-2 px-3 text-muted-foreground font-semibold">Property</th>
                      <th className="text-left py-2 px-3 text-muted-foreground font-semibold">
                        {view === "lost" ? "Lost on" : "Added on"}
                      </th>
                      <th className="text-left py-2 px-3 text-muted-foreground font-semibold">
                        {view === "lost" ? "Reason" : "Lead source"}
                      </th>
                      <th className="text-left py-2 px-3 text-muted-foreground font-semibold">
                        {view === "lost" ? "Notes" : "Service requested"}
                      </th>
                      <th className="text-right py-2 px-3 text-muted-foreground font-semibold">
                        {view === "lost" ? "Revenue lost" : "Monthly revenue"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {(view === "lost" ? lost : gained).map((r) => (
                      <tr key={`${r.locationId}-${r.at}`} className="hover:bg-muted/40">
                        <td className="py-2 px-3">
                          {r.customerId ? (
                            <Link to={`/customer/${r.customerId}`} className="font-semibold text-primary hover:underline">
                              {r.customerName}
                            </Link>
                          ) : (
                            <span className="font-semibold text-foreground">{r.customerName}</span>
                          )}
                        </td>
                        <td className="py-2 px-3">
                          <Link to={`/location/${r.locationId}`} className="text-foreground hover:underline">
                            {r.locationName}
                          </Link>
                          {r.address && <p className="text-xs text-muted-foreground">{r.address}</p>}
                        </td>
                        <td className="py-2 px-3 text-muted-foreground whitespace-nowrap">
                          {format(new Date(r.at), "MMM d, yyyy")}
                        </td>
                        <td className="py-2 px-3 text-foreground">
                          {(view === "lost" ? r.reason : r.leadSource) || (
                            <span className="text-muted-foreground">Not recorded</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-muted-foreground max-w-[280px] truncate">
                          {(view === "lost" ? r.notes : r.serviceRequested) || "—"}
                        </td>
                        <td
                          className={`text-right py-2 px-3 font-semibold ${view === "lost" ? "text-destructive" : "text-[hsl(var(--success))]"}`}
                        >
                          {formatCents(r.fee)}
                        </td>
                      </tr>
                    ))}
                    {(view === "lost" ? lost : gained).length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                          Nothing in this period.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}