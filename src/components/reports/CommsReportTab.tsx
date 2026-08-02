import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Loader2, Phone, MessageSquare, PhoneMissed, Clock, Moon, Sparkles } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from "recharts";
import { useToast } from "@/hooks/use-toast";
import { Link } from "react-router-dom";

interface DailyPoint { date: string; calls: number; texts: number; }
interface TopCustomer { id: string; name: string; calls: number; texts: number; }
interface Aggregates {
  days: number;
  totalCalls: number; inboundCalls: number; outboundCalls: number; missedCalls: number; missedRate: number;
  totalTalkSec: number; avgTalkSec: number;
  totalMessages: number; inboundMsgs: number; outboundMsgs: number;
  afterHoursCalls: number; afterHoursRate: number;
  phoneNumberCount: number;
  dailySeries: DailyPoint[];
  topCustomers: TopCustomer[];
}

function fmtTalk(s: number) {
  if (!s) return "0s";
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
}

function renderMarkdown(md: string) {
  // Minimal markdown: bold, headings, bullets
  const html = md
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/^### (.+)$/gm, '<h3 class="text-sm font-bold text-foreground mt-3 mb-1">$1</h3>')
    .replace(/^## (.+)$/gm, '<h2 class="text-base font-bold text-foreground mt-4 mb-1">$1</h2>')
    .replace(/^# (.+)$/gm, '<h1 class="text-lg font-bold text-foreground mt-4 mb-2">$1</h1>')
    .replace(/\*\*(.+?)\*\*/g, '<strong class="font-semibold text-foreground">$1</strong>')
    .replace(/^- (.+)$/gm, '<li class="ml-4 list-disc text-sm text-foreground">$1</li>')
    .replace(/\n\n/g, '<div class="h-2"></div>');
  return html;
}

export default function CommsReportTab() {
  const { toast } = useToast();
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [data, setData] = useState<Aggregates | null>(null);
  const [insights, setInsights] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async (withInsights = false) => {
    if (withInsights) setInsightsLoading(true); else setLoading(true);
    setError(null);
    try {
      const { data: res, error: fnErr } = await supabase.functions.invoke("comms-report", {
        body: { days, withInsights },
      });
      if (fnErr) throw fnErr;
      if (res?.error) throw new Error(res.error);
      if (res?.aggregates) setData(res.aggregates);
      if (withInsights) setInsights(res?.insights || null);
    } catch (e: any) {
      setError(e.message || "Failed to load");
      toast({ title: "Error", description: e.message || "Failed to load", variant: "destructive" });
    } finally {
      setLoading(false);
      setInsightsLoading(false);
    }
  };

  useEffect(() => { load(false); /* eslint-disable-next-line */ }, [days]);

  if (loading && !data) {
    return <div className="flex items-center justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }

  if (error && !data) {
    return <div className="text-center py-12 text-sm text-destructive">{error}</div>;
  }

  if (!data) return null;

  const kpis = [
    { label: "Total Calls", value: data.totalCalls, sub: `${data.inboundCalls} in / ${data.outboundCalls} out`, icon: Phone, color: "text-primary" },
    { label: "Texts", value: data.totalMessages, sub: `${data.inboundMsgs} in / ${data.outboundMsgs} out`, icon: MessageSquare, color: "text-primary" },
    { label: "Missed Call Rate", value: `${data.missedRate}%`, sub: `${data.missedCalls} missed of ${data.inboundCalls}`, icon: PhoneMissed, color: data.missedRate > 20 ? "text-destructive" : "text-foreground" },
    { label: "Avg Talk Time", value: fmtTalk(data.avgTalkSec), sub: `Total ${fmtTalk(data.totalTalkSec)}`, icon: Clock, color: "text-foreground" },
    { label: "After-Hours", value: `${data.afterHoursRate}%`, sub: `${data.afterHoursCalls} calls outside 8a–6p`, icon: Moon, color: "text-foreground" },
  ];

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-card border border-border rounded-lg p-3">
        <div>
          <h2 className="text-base font-bold text-foreground">Communications</h2>
          <p className="text-xs text-muted-foreground">Calls and texts · last {data.days} days</p>
        </div>
        <div className="flex items-center gap-2">
          {[7, 14, 30, 60, 90].map(d => (
            <button
              key={d}
              onClick={() => setDays(d)}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold ${days === d ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/70"}`}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        {kpis.map(k => (
          <div key={k.label} className="bg-card border border-border rounded-lg p-3">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-semibold">
              <k.icon className="h-3.5 w-3.5" strokeWidth={2.5} />
              {k.label}
            </div>
            <div className={`text-xl font-bold mt-1 ${k.color}`}>{k.value}</div>
            <div className="text-[10px] text-muted-foreground mt-0.5">{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Daily volume chart */}
      <div className="bg-card border border-border rounded-lg p-3">
        <div className="text-sm font-bold text-foreground mb-2">Daily Volume</div>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data.dailySeries}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(d) => d.slice(5)} />
              <YAxis tick={{ fontSize: 10 }} />
              <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", fontSize: 12 }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line type="monotone" dataKey="calls" stroke="hsl(205, 85%, 42%)" strokeWidth={2} dot={false} name="Calls" />
              <Line type="monotone" dataKey="texts" stroke="hsl(160, 60%, 45%)" strokeWidth={2} dot={false} name="Texts" />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Top customers */}
      <div className="bg-card border border-border rounded-lg p-3">
        <div className="text-sm font-bold text-foreground mb-2">Top Customers by Comms Volume</div>
        {data.topCustomers.length === 0 ? (
          <div className="text-xs text-muted-foreground py-6 text-center">No customer matches found in this window.</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[11px] text-muted-foreground border-b border-border">
                <th className="text-left py-1.5">Customer</th>
                <th className="text-right py-1.5">Calls</th>
                <th className="text-right py-1.5">Texts</th>
                <th className="text-right py-1.5">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.topCustomers.map(c => (
                <tr key={c.id} className="border-b border-border last:border-0">
                  <td className="py-1.5">
                    <Link to={`/customer/${c.id}`} className="text-primary hover:underline font-medium">{c.name}</Link>
                  </td>
                  <td className="text-right py-1.5 text-foreground">{c.calls}</td>
                  <td className="text-right py-1.5 text-foreground">{c.texts}</td>
                  <td className="text-right py-1.5 font-semibold text-foreground">{c.calls + c.texts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* AI Insights */}
      <div className="bg-card border border-border rounded-lg p-3">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-4 w-4 text-primary" strokeWidth={2.5} />
            <div className="text-sm font-bold text-foreground">AI Insights</div>
          </div>
          <Button size="sm" onClick={() => load(true)} disabled={insightsLoading}>
            {insightsLoading ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> Analyzing…</> : (insights ? "Regenerate" : "Generate Insights")}
          </Button>
        </div>
        {insights ? (
          <div className="text-sm text-foreground prose prose-sm max-w-none" dangerouslySetInnerHTML={{ __html: renderMarkdown(insights) }} />
        ) : (
          <p className="text-xs text-muted-foreground">Click Generate to have AI summarize themes, sentiment, at-risk signals, and recommended actions from inbound texts.</p>
        )}
      </div>
    </div>
  );
}