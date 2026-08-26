import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { formatCents } from "@/lib/money";
import { historicalActiveCount, HISTORICAL_MONTHLY_FEE_CENTS } from "@/lib/historical-monthly";
import { format, startOfWeek, addWeeks, endOfWeek } from "date-fns";
import { Loader2, TrendingUp, Users, DollarSign, CalendarRange, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";

const WEEK_OPTIONS = [
  { value: "8", label: "Last 8 weeks" },
  { value: "13", label: "Last 13 weeks" },
  { value: "26", label: "Last 26 weeks" },
  { value: "52", label: "Last 52 weeks" },
];

interface MonthlyLoc {
  id: string;
  service_cost: number | null;
  monthly_service_client: boolean | null;
  created_at: string;
}

async function fetchMonthlyLocations() {
  // Monthly status is derived from the active service agreement's rate type, so
  // there are no activation/deactivation stamps to page through — a pool counts
  // as monthly from the day its property record was created.
  // 1078 rows is two pages, and range paging is offset paging: without a unique
  // ORDER BY the two pages are independent scans of a planner-chosen order, so a
  // pool can arrive twice while another never arrives at all. That lands
  // directly on MRR — the headline number would drift between refreshes with no
  // data change. Order by the pool id; it is the only unique key in the select.
  return paginateAll<MonthlyLoc>((from, to) =>
    supabase
      .from("locations")
      .select("id, service_cost, monthly_service_client, created_at")
      .eq("monthly_service_client", true)
      .order("id")
      .range(from, to),
  );
}

export default function MonthlyForecastTab() {
  const [weeks, setWeeks] = useState("13");

  const { data, isLoading } = useQuery({
    queryKey: ["monthly-forecast-locations"],
    queryFn: fetchMonthlyLocations,
    staleTime: 5 * 60 * 1000,
  });

  const rows = useMemo(() => {
    const locs = data ?? [];
    const n = Number(weeks);
    const thisWeekStart = startOfWeek(new Date(), { weekStartsOn: 0 });
    const out: { weekStart: Date; weekEnd: Date; count: number; cents: number }[] = [];

    for (let i = n - 1; i >= 0; i--) {
      const ws = addWeeks(thisWeekStart, -i);
      const we = endOfWeek(ws, { weekStartsOn: 0 });
      const cutoff = we.toISOString();
      let count = 0;
      let cents = 0;
      locs.forEach((l) => {
        // Rows flagged monthly count as active since the property was created.
        const effStart = l.monthly_service_client ? l.created_at : null;
        if (!effStart || effStart > cutoff) return;
        count += 1;
        cents += Number(l.service_cost) || 0;
      });
      // Pre-CRM history: the CRM was loaded mid-2026, so fall back to the
      // owner's recorded pool counts (at the standard fee) whenever they are
      // higher than what the live data can account for.
      const hist = historicalActiveCount(we);
      if (hist > count) {
        count = hist;
        cents = hist * HISTORICAL_MONTHLY_FEE_CENTS;
      }
      out.push({ weekStart: ws, weekEnd: we, count, cents });
    }
    return out;
  }, [data, weeks]);

  const latest = rows[rows.length - 1];
  const first = rows[0];
  const prev = rows[rows.length - 2];

  const chartData = rows.map((r) => ({
    week: format(r.weekStart, "MMM d"),
    revenue: r.cents / 100,
    clients: r.count,
  }));

  const exportCsv = () => {
    const head = ["Week starting", "Active monthly pools", "Net new pools", "Monthly recurring revenue", "Net revenue change"];
    const body = rows.map((r, i) => {
      const p = rows[i - 1];
      return [
        format(r.weekStart, "yyyy-MM-dd"),
        r.count,
        p ? r.count - p.count : 0,
        (r.cents / 100).toFixed(2),
        p ? ((r.cents - p.cents) / 100).toFixed(2) : "0.00",
      ];
    });
    const csv = [head, ...body].map((c) => c.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `monthly-revenue-forecast-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-foreground">Monthly Revenue Forecast</h2>
          <p className="text-xs text-muted-foreground">
            Active monthly service pools and their combined monthly fees, measured at the end of each week
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-9 gap-1.5 text-xs" onClick={exportCsv}>
            <Download className="h-3.5 w-3.5" /> Export CSV
          </Button>
          <Select value={weeks} onValueChange={setWeeks}>
            <SelectTrigger className="w-[150px] h-9 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WEEK_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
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
            <div className="bg-card rounded-xl border border-border p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-muted-foreground">Active Monthly Pools</p>
                <Users className="h-4 w-4 text-primary" />
              </div>
              <p className="text-2xl font-bold mt-1 text-foreground">{latest?.count ?? 0}</p>
              <p className="text-xs text-muted-foreground mt-0.5">as of this week</p>
            </div>
            <div className="bg-card rounded-xl border border-border p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-muted-foreground">Monthly Recurring Revenue</p>
                <DollarSign className="h-4 w-4 text-primary" />
              </div>
              <p className="text-2xl font-bold mt-1 text-foreground">{formatCents(latest?.cents ?? 0)}</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {formatCents((latest?.cents ?? 0) * 12)} annualized
              </p>
            </div>
            <div className="bg-card rounded-xl border border-border p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-muted-foreground">Week over Week</p>
                <TrendingUp className="h-4 w-4 text-[hsl(var(--success))]" />
              </div>
              <p className="text-2xl font-bold mt-1 text-foreground">
                {latest && prev ? `${latest.count - prev.count >= 0 ? "+" : ""}${latest.count - prev.count}` : "0"}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {latest && prev
                  ? `${latest.cents - prev.cents >= 0 ? "+" : "-"}${formatCents(Math.abs(latest.cents - prev.cents))}/mo`
                  : "—"}
              </p>
            </div>
            <div className="bg-card rounded-xl border border-border p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-muted-foreground">Growth in Period</p>
                <CalendarRange className="h-4 w-4 text-primary" />
              </div>
              <p className="text-2xl font-bold mt-1 text-foreground">
                {latest && first ? `${latest.count - first.count >= 0 ? "+" : ""}${latest.count - first.count}` : "0"}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {latest && first
                  ? `${latest.cents - first.cents >= 0 ? "+" : "-"}${formatCents(Math.abs(latest.cents - first.cents))}/mo`
                  : "—"}
              </p>
            </div>
          </div>

          <div className="bg-card rounded-xl border border-border p-5">
            <h3 className="text-sm font-bold text-foreground mb-4">Monthly recurring revenue by week</h3>
            <div className="h-[280px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis dataKey="week" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                  <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                  <Tooltip
                    formatter={(v: number, name: string) =>
                      name === "revenue" ? [`$${v.toLocaleString()}`, "MRR"] : [v, "Active pools"]
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="revenue"
                    stroke="hsl(var(--primary))"
                    fill="hsl(var(--primary) / 0.15)"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-card rounded-xl border border-border p-5">
            <h3 className="text-sm font-bold text-foreground mb-3">Week by week</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-left py-2 px-3 text-muted-foreground font-semibold">Week</th>
                    <th className="text-right py-2 px-3 text-muted-foreground font-semibold">Active monthly pools</th>
                    <th className="text-right py-2 px-3 text-muted-foreground font-semibold">Net new</th>
                    <th className="text-right py-2 px-3 text-muted-foreground font-semibold">Monthly fees</th>
                    <th className="text-right py-2 px-3 text-muted-foreground font-semibold">Change</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows
                    .map((r, i) => ({ r, p: rows[i - 1] }))
                    .reverse()
                    .map(({ r, p }) => {
                      const dc = p ? r.count - p.count : 0;
                      const dm = p ? r.cents - p.cents : 0;
                      return (
                        <tr key={r.weekStart.toISOString()} className="hover:bg-muted/40">
                          <td className="py-2 px-3 text-foreground whitespace-nowrap">
                            {format(r.weekStart, "MMM d")} – {format(r.weekEnd, "MMM d, yyyy")}
                          </td>
                          <td className="text-right py-2 px-3 font-medium text-foreground">{r.count}</td>
                          <td
                            className={`text-right py-2 px-3 font-semibold ${dc > 0 ? "text-[hsl(var(--success))]" : dc < 0 ? "text-destructive" : "text-muted-foreground"}`}
                          >
                            {dc > 0 ? "+" : ""}
                            {dc}
                          </td>
                          <td className="text-right py-2 px-3 font-medium text-foreground">{formatCents(r.cents)}</td>
                          <td
                            className={`text-right py-2 px-3 font-semibold ${dm > 0 ? "text-[hsl(var(--success))]" : dm < 0 ? "text-destructive" : "text-muted-foreground"}`}
                          >
                            {dm === 0 ? "—" : `${dm > 0 ? "+" : "-"}${formatCents(Math.abs(dm))}`}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  );
}
