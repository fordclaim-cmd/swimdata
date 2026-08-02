import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Phone, Mail, Users, ArrowRight, Trash2, ChevronDown, ChevronRight, MapPin } from "lucide-react";
import { format } from "date-fns";

type Row = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  created_at: string;
  locations: number;
  invoices: number;
  jobs: number;
  quotes: number;
};

type Group = {
  type: "phone" | "email";
  key: string;
  rows: Row[];
};

const normPhone = (s?: string | null) => (s ?? "").replace(/\D/g, "");
const normEmail = (s?: string | null) => (s ?? "").trim().toLowerCase();

export default function AdminDuplicateCustomers() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [poolsByCustomer, setPoolsByCustomer] = useState<Record<string, Array<{ id: string; name: string | null; address: string | null; active: boolean | null }>>>({});
  const [poolsLoading, setPoolsLoading] = useState<Record<string, boolean>>({});

  const togglePools = async (customerId: string) => {
    const next = !expanded[customerId];
    setExpanded((s) => ({ ...s, [customerId]: next }));
    if (next && !poolsByCustomer[customerId]) {
      setPoolsLoading((s) => ({ ...s, [customerId]: true }));
      const { data, error } = await supabase
        .from("locations")
        .select("id, name, address, active")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false });
      if (!error) {
        setPoolsByCustomer((s) => ({ ...s, [customerId]: (data ?? []) as any }));
      }
      setPoolsLoading((s) => ({ ...s, [customerId]: false }));
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const { data: customers, error } = await supabase
        .from("customers")
        .select("id, name, email, phone, created_at");
      if (error) throw error;

      const ids = (customers ?? []).map((c) => c.id);
      // Fetch counts in parallel — only for tables that exist on this customer set
      const countFor = async (table: "locations" | "invoices" | "jobs" | "quotes") => {
        if (ids.length === 0) return new Map<string, number>();
        const { data } = await supabase.from(table).select("customer_id").in("customer_id", ids);
        const m = new Map<string, number>();
        (data ?? []).forEach((r: any) => m.set(r.customer_id, (m.get(r.customer_id) ?? 0) + 1));
        return m;
      };
      const [locs, invs, jbs, qts] = await Promise.all([
        countFor("locations"),
        countFor("invoices"),
        countFor("jobs"),
        countFor("quotes"),
      ]);

      const enriched: Row[] = (customers ?? []).map((c: any) => ({
        id: c.id,
        name: c.name,
        email: c.email,
        phone: c.phone,
        created_at: c.created_at,
        locations: locs.get(c.id) ?? 0,
        invoices: invs.get(c.id) ?? 0,
        jobs: jbs.get(c.id) ?? 0,
        quotes: qts.get(c.id) ?? 0,
      }));

      // Build duplicate groups
      const byPhone = new Map<string, Row[]>();
      const byEmail = new Map<string, Row[]>();
      for (const r of enriched) {
        const p = normPhone(r.phone);
        if (p && p.length >= 7) {
          const arr = byPhone.get(p) ?? [];
          arr.push(r);
          byPhone.set(p, arr);
        }
        const e = normEmail(r.email);
        if (e) {
          const arr = byEmail.get(e) ?? [];
          arr.push(r);
          byEmail.set(e, arr);
        }
      }

      const out: Group[] = [];
      for (const [k, rows] of byPhone) if (rows.length > 1) out.push({ type: "phone", key: k, rows });
      for (const [k, rows] of byEmail) if (rows.length > 1) out.push({ type: "email", key: k, rows });
      // Sort: groups with most-activity rows first
      out.sort((a, b) => {
        const score = (g: Group) =>
          g.rows.reduce((s, r) => s + r.invoices * 3 + r.jobs * 2 + r.quotes + r.locations, 0);
        return score(b) - score(a);
      });
      setGroups(out);
    } catch (e: any) {
      toast({ title: "Failed to load", description: e.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleMerge = async (keeperId: string, dupId: string) => {
    if (!confirm("Merge this record into the keeper? All pools, invoices, jobs, quotes, calls and messages will be re-pointed and the duplicate deleted. This cannot be undone.")) return;
    setBusy(dupId);
    try {
      const { data, error } = await supabase.rpc("merge_customers", {
        keeper_id: keeperId,
        dup_id: dupId,
      });
      if (error) throw error;
      toast({ title: "Merged", description: JSON.stringify(data) });
      await load();
    } catch (e: any) {
      toast({ title: "Merge failed", description: e.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (id: string, hasActivity: boolean) => {
    const msg = hasActivity
      ? "This record has related pools, invoices, jobs or quotes. Deleting will UNLINK those records (they will become orphaned, not removed). Merge is usually safer. Continue with delete anyway?"
      : "Delete this customer record? It has no pools, invoices, jobs or quotes.";
    if (!confirm(msg)) return;
    setBusy(id);
    try {
      const { error } = await supabase.from("customers").delete().eq("id", id);
      if (error) throw error;
      toast({ title: "Deleted" });
      await load();
    } catch (e: any) {
      toast({ title: "Delete failed", description: e.message, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (groups.length === 0) {
    return (
      <Card className="p-8 text-center">
        <Users className="h-10 w-10 mx-auto text-muted-foreground mb-3" strokeWidth={2.5} />
        <h3 className="text-lg font-bold text-foreground">No duplicates found</h3>
        <p className="text-sm text-muted-foreground mt-1">Your customer list is clean.</p>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-muted-foreground">
            {groups.length} duplicate group{groups.length === 1 ? "" : "s"} found by shared phone or email.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
      </div>

      {groups.map((g) => (
        <Card key={`${g.type}-${g.key}`} className="p-4 space-y-3 select-text">
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground select-text">
            {g.type === "phone" ? <Phone className="h-4 w-4" strokeWidth={2.5} /> : <Mail className="h-4 w-4" strokeWidth={2.5} />}
            <span>Shared {g.type}:</span>
            <span className="font-mono text-primary select-text">{g.key}</span>
            <Badge variant="secondary">{g.rows.length} records</Badge>
          </div>

          <div className="grid gap-2">
            {g.rows.map((r) => {
              const hasActivity = r.invoices + r.jobs + r.quotes + r.locations > 0;
              return (
                <div
                  key={r.id}
                  className="flex flex-col md:flex-row md:items-center gap-3 p-3 rounded-lg border border-border bg-card select-text"
                >
                  <div className="flex-1 min-w-0 select-text">
                    <div className="flex items-center gap-2 select-text">
                      <a
                        href={`/customer/${r.id}`}
                        className="font-semibold text-foreground hover:text-primary truncate select-text"
                      >
                        {r.name || "(no name)"}
                      </a>
                      <span className="text-xs text-muted-foreground select-text">
                        added {format(new Date(r.created_at), "MMM d, yyyy")}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground truncate select-text">
                      <span className="select-text">{r.email || "no email"}</span>
                      <span className="select-text"> • </span>
                      <span className="select-text">{r.phone || "no phone"}</span>
                    </div>
                    <div className="flex flex-wrap gap-1 mt-1.5 select-text">
                      <button
                        type="button"
                        onClick={() => togglePools(r.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-xs hover:bg-muted select-text"
                        title="Show attached pools"
                      >
                        {expanded[r.id] ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        <span className="select-text">{r.locations} pools</span>
                      </button>
                      <Badge variant="outline" className="text-xs select-text">{r.invoices} invoices</Badge>
                      <Badge variant="outline" className="text-xs select-text">{r.jobs} jobs</Badge>
                      <Badge variant="outline" className="text-xs select-text">{r.quotes} quotes</Badge>
                    </div>
                    {expanded[r.id] && (
                      <div className="mt-2 rounded-md border border-border bg-muted/30 p-2 select-text">
                        {poolsLoading[r.id] ? (
                          <div className="flex items-center gap-2 text-xs text-muted-foreground select-text">
                            <Loader2 className="h-3 w-3 animate-spin" /> Loading pools…
                          </div>
                        ) : (poolsByCustomer[r.id]?.length ?? 0) === 0 ? (
                          <div className="text-xs text-muted-foreground select-text">No pools attached.</div>
                        ) : (
                          <ul className="space-y-1 select-text">
                            {poolsByCustomer[r.id]!.map((p) => (
                              <li key={p.id} className="flex items-start gap-1.5 text-xs select-text">
                                <MapPin className="h-3 w-3 mt-0.5 text-muted-foreground shrink-0" strokeWidth={2.5} />
                                <a
                                  href={`/location/${p.id}`}
                                  className="text-foreground hover:text-primary truncate select-text"
                                >
                                  <span className="font-medium select-text">{p.name || "(unnamed pool)"}</span>
                                  {p.address ? <span className="text-muted-foreground select-text"> — {p.address}</span> : null}
                                </a>
                                {p.active === false && (
                                  <Badge variant="outline" className="text-[10px] py-0 h-4 select-text">inactive</Badge>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {g.rows
                      .filter((other) => other.id !== r.id)
                      .map((other) => (
                        <Button
                          key={other.id}
                          size="sm"
                          variant="default"
                          disabled={!!busy}
                          onClick={() => handleMerge(other.id, r.id)}
                          title={`Merge this into "${other.name || "(no name)"}"`}
                        >
                          {busy === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />}
                          <span className="ml-1 truncate max-w-[140px]">Merge into {other.name || "(no name)"}</span>
                        </Button>
                      ))}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!busy}
                      onClick={() => handleDelete(r.id, hasActivity)}
                      title={hasActivity ? "Has related records — Merge is safer, but you can force-delete" : "Delete this record"}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      ))}
    </div>
  );
}