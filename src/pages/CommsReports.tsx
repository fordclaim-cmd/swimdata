import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import CommsReportTab from "@/components/reports/CommsReportTab";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Navigate, Link } from "react-router-dom";
import { Loader2, ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";

interface MessageRow {
  id: string;
  direction: string;
  body: string | null;
  from_number: string | null;
  to_numbers: string[] | null;
  created_at: string;
  customer_id: string | null;
  customer_phone_normalized: string | null;
}

const PAGE_SIZE = 50;

function MessagesTab() {
  const [loading, setLoading] = useState(true);
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [customers, setCustomers] = useState<Record<string, string>>({});
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);

  const load = async (p: number) => {
    setLoading(true);
    const from = p * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const { data, error: commMessagesError } = await supabase
      .from("comm_messages")
      .select("id,direction,body,from_number,to_numbers,created_at,customer_id,customer_phone_normalized")
      .order("created_at", { ascending: false })
      .range(from, to);
    if (commMessagesError) console.error("Couldn't read comm_messages", commMessagesError);
    const rows = (data || []) as MessageRow[];
    setMessages(rows);
    setHasMore(rows.length === PAGE_SIZE);
    const ids = Array.from(new Set(rows.map(r => r.customer_id).filter(Boolean))) as string[];
    if (ids.length) {
      const { data: cs, error: csError } = await supabase.from("customers").select("id,name").in("id", ids);
      if (csError) console.error("Couldn't read customers", csError);
      const map: Record<string, string> = {};
      (cs || []).forEach((c: any) => { map[c.id] = c.name; });
      setCustomers(map);
    } else setCustomers({});
    setLoading(false);
  };

  useEffect(() => { load(page); }, [page]);

  if (loading && messages.length === 0) {
    return <div className="flex items-center justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="space-y-3">
      <div className="bg-card border border-border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/40">
            <tr className="text-[11px] text-muted-foreground">
              <th className="text-left px-3 py-2 w-8"></th>
              <th className="text-left px-3 py-2">Customer</th>
              <th className="text-left px-3 py-2">Phone</th>
              <th className="text-left px-3 py-2">Message</th>
              <th className="text-right px-3 py-2 whitespace-nowrap">When</th>
            </tr>
          </thead>
          <tbody>
            {messages.map(m => {
              const inbound = m.direction === "incoming";
              const phone = inbound ? m.from_number : (m.to_numbers?.[0] ?? "");
              return (
                <tr key={m.id} className="border-t border-border align-top">
                  <td className="px-3 py-2">
                    {inbound
                      ? <ArrowDownLeft className="h-4 w-4 text-emerald-600" strokeWidth={2.5} />
                      : <ArrowUpRight className="h-4 w-4 text-primary" strokeWidth={2.5} />}
                  </td>
                  <td className="px-3 py-2 font-medium">
                    {m.customer_id && customers[m.customer_id]
                      ? <Link to={`/customer/${m.customer_id}`} className="text-primary hover:underline">{customers[m.customer_id]}</Link>
                      : <span className="text-muted-foreground">Unknown</span>}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{phone}</td>
                  <td className="px-3 py-2 text-foreground">{m.body || <span className="italic text-muted-foreground">(no body)</span>}</td>
                  <td className="px-3 py-2 text-right text-muted-foreground whitespace-nowrap">{format(new Date(m.created_at), "MMM d, h:mma")}</td>
                </tr>
              );
            })}
            {messages.length === 0 && (
              <tr><td colSpan={5} className="text-center text-muted-foreground py-8 text-xs">No messages yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between">
        <Button size="sm" variant="outline" disabled={page === 0 || loading} onClick={() => setPage(p => Math.max(0, p - 1))}>Previous</Button>
        <span className="text-xs text-muted-foreground">Page {page + 1}</span>
        <Button size="sm" variant="outline" disabled={!hasMore || loading} onClick={() => setPage(p => p + 1)}>Next</Button>
      </div>
    </div>
  );
}

export default function CommsReports() {
  const { isAdmin, isManager, loading } = useAuth();
  const [tab, setTab] = useState("overview");
  if (loading) return null;
  if (!isAdmin) return <Navigate to="/home" replace />;
  return (
    <div className="container w-full px-4 py-6">
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-foreground">Comms</h1>
        <p className="text-sm text-muted-foreground">Calls and texts across your team.</p>
      </div>
      <Tabs value={tab} onValueChange={setTab} className="w-full">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="messages">Messages</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="mt-4">
          <CommsReportTab />
        </TabsContent>
        <TabsContent value="messages" className="mt-4">
          <MessagesTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
