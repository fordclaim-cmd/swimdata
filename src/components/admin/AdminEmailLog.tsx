import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RefreshCw, Search } from "lucide-react";

type Row = {
  id: string;
  message_id: string | null;
  template_name: string | null;
  recipient_email: string | null;
  status: string | null;
  error_message: string | null;
  created_at: string;
};

const RANGES = [
  { id: "1", label: "Last 24h", days: 1 },
  { id: "7", label: "Last 7 days", days: 7 },
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "90", label: "Last 90 days", days: 90 },
];

const statusBadge = (status: string | null) => {
  const s = (status || "").toLowerCase();
  if (s === "sent") return <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">sent</Badge>;
  if (s === "pending") return <Badge variant="secondary">pending</Badge>;
  if (s === "suppressed" || s === "bounced" || s === "complained")
    return <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">{s}</Badge>;
  if (s === "dlq" || s === "failed")
    return <Badge variant="destructive">{s}</Badge>;
  return <Badge variant="outline">{s || "—"}</Badge>;
};

export default function AdminEmailLog() {
  const [rangeId, setRangeId] = useState("7");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [templateFilter, setTemplateFilter] = useState<string>("all");
  const [search, setSearch] = useState("");

  const days = RANGES.find((r) => r.id === rangeId)?.days ?? 7;

  // A send log only grows, so this window is capped on purpose — but at a
  // number the server will actually honour. The old .limit(2000) was a fiction:
  // PostgREST returns at most 1000 rows whatever the client asks for, so "last
  // 90 days" silently became "the most recent 1000 sends" with nothing on
  // screen saying so. Ask for the real ceiling, ask the database for the true
  // total alongside it, and say plainly when the two differ. Paging the whole
  // log instead would be the wrong trade: this is a diagnostic view with a
  // 500-row table, and the narrower range and status filters are the intended
  // way down to the rows you want.
  const PAGE_CAP = 1000;
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["email-send-log", days],
    queryFn: async () => {
      const since = new Date(Date.now() - days * 86400_000).toISOString();
      const { data, error, count } = await supabase
        .from("email_send_log")
        .select("id,message_id,template_name,recipient_email,status,error_message,created_at", { count: "exact" })
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(0, PAGE_CAP - 1);
      if (error) throw error;
      return { rows: (data || []) as Row[], total: count ?? (data || []).length };
    },
  });

  const rows = data?.rows;
  const windowTotal = data?.total ?? 0;
  const capped = windowTotal > (rows?.length ?? 0);

  // Deduplicate by message_id (keep latest)
  const latest = useMemo(() => {
    const map = new Map<string, Row>();
    for (const r of rows || []) {
      const key = r.message_id || r.id;
      if (!map.has(key)) map.set(key, r);
    }
    return Array.from(map.values());
  }, [rows]);

  const templates = useMemo(
    () => Array.from(new Set(latest.map((r) => r.template_name).filter(Boolean))) as string[],
    [latest]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return latest.filter((r) => {
      if (statusFilter !== "all" && (r.status || "").toLowerCase() !== statusFilter) return false;
      if (templateFilter !== "all" && r.template_name !== templateFilter) return false;
      if (q && !(r.recipient_email || "").toLowerCase().includes(q)) return false;
      return true;
    });
  }, [latest, statusFilter, templateFilter, search]);

  const stats = useMemo(() => {
    const s = { total: filtered.length, sent: 0, pending: 0, failed: 0, suppressed: 0 };
    for (const r of filtered) {
      const st = (r.status || "").toLowerCase();
      if (st === "sent") s.sent++;
      else if (st === "pending") s.pending++;
      else if (st === "dlq" || st === "failed") s.failed++;
      else if (st === "suppressed" || st === "bounced" || st === "complained") s.suppressed++;
    }
    return s;
  }, [filtered]);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div>
          <h2 className="text-xl font-bold text-foreground">Email Log</h2>
          <p className="text-sm text-muted-foreground">
            All transactional and auth emails sent from your account. Use this to confirm delivery and diagnose missing emails.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
          <RefreshCw className={`h-4 w-4 mr-1.5 ${isFetching ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* The stat cards count only what was loaded, so say so when that is not
          everything in the selected range — otherwise "Sent: 1000" reads as a
          fact about the range rather than about the first page of it. */}
      {capped && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
          Showing the {rows?.length ?? 0} most recent of {windowTotal.toLocaleString()} emails in this range — the counts
          below describe those only. Choose a shorter range to see the rest; the status, template and search filters
          narrow what was already loaded, so they will not reach older sends.
        </p>
      )}

      {/* Stat cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        {[
          { label: "Total", value: stats.total, tone: "text-foreground" },
          { label: "Sent", value: stats.sent, tone: "text-emerald-700" },
          { label: "Pending", value: stats.pending, tone: "text-muted-foreground" },
          { label: "Failed", value: stats.failed, tone: "text-destructive" },
          { label: "Suppressed", value: stats.suppressed, tone: "text-amber-700" },
        ].map((s) => (
          <Card key={s.label}>
            <CardContent className="p-3">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">{s.label}</p>
              <p className={`text-2xl font-bold ${s.tone}`}>{s.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-2">
        <Select value={rangeId} onValueChange={setRangeId}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            {RANGES.map((r) => <SelectItem key={r.id} value={r.id}>{r.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="sent">Sent</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="dlq">Failed (DLQ)</SelectItem>
            <SelectItem value="failed">Failed</SelectItem>
            <SelectItem value="suppressed">Suppressed</SelectItem>
            <SelectItem value="bounced">Bounced</SelectItem>
            <SelectItem value="complained">Complained</SelectItem>
          </SelectContent>
        </Select>
        <Select value={templateFilter} onValueChange={setTemplateFilter}>
          <SelectTrigger className="w-[180px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All templates</SelectItem>
            {templates.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search recipient email…"
            className="pl-8"
          />
        </div>
      </div>

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:text-left [&>th]:font-semibold">
                  <th>When</th>
                  <th>Template</th>
                  <th>Recipient</th>
                  <th>Status</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>
                ) : filtered.length === 0 ? (
                  <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">No emails match these filters.</td></tr>
                ) : (
                  filtered.slice(0, 500).map((r) => (
                    <tr key={r.id} className="border-t border-border hover:bg-muted/30">
                      <td className="px-3 py-2 whitespace-nowrap text-foreground">
                        {new Date(r.created_at).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-foreground">{r.template_name || "—"}</td>
                      <td className="px-3 py-2 font-mono text-xs select-all">{r.recipient_email || "—"}</td>
                      <td className="px-3 py-2">{statusBadge(r.status)}</td>
                      <td className="px-3 py-2 text-destructive text-xs max-w-[360px] truncate" title={r.error_message || ""}>
                        {r.error_message || ""}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {filtered.length > 500 && (
            <p className="text-xs text-muted-foreground p-2">Showing first 500 of {filtered.length}. Narrow the filters to see more.</p>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        "Sent" means our email provider accepted the message. If a recipient still doesn't see it, check their spam folder
        or their mail server's quarantine — especially when sending to addresses on the same root domain.
      </p>
    </div>
  );
}