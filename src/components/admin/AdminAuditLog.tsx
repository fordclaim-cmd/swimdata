import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTechNames } from "@/hooks/useTechNames";
import { sanitizeOrFilterTerm } from "@/lib/postgrest-search";
import { format } from "date-fns";
import { useNavigate } from "react-router-dom";
import { Loader2, Search, ExternalLink, RefreshCw } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

interface ActivityRow {
  id: string;
  user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  entity_label: string | null;
  metadata: any;
  created_at: string;
}

const PAGE_SIZE = 50;

const ACTION_COLORS: Record<string, string> = {
  create: "bg-[hsl(var(--success)/0.15)] text-[hsl(var(--success))]",
  update: "bg-primary/10 text-primary",
  delete: "bg-destructive/10 text-destructive",
  archive: "bg-[hsl(var(--warning)/0.15)] text-[hsl(var(--warning))]",
  restore: "bg-[hsl(var(--success)/0.15)] text-[hsl(var(--success))]",
  send: "bg-primary/10 text-primary",
  pay: "bg-[hsl(var(--success)/0.15)] text-[hsl(var(--success))]",
  refund: "bg-destructive/10 text-destructive",
};

function actionTone(action: string): string {
  const a = action.toLowerCase();
  for (const key in ACTION_COLORS) {
    if (a.includes(key)) return ACTION_COLORS[key];
  }
  return "bg-muted text-muted-foreground";
}

function entityRoute(type: string, id: string | null): string | null {
  if (!id) return null;
  const t = type.toLowerCase();
  if (t.includes("customer")) return `/customers/${id}`;
  if (t.includes("location") || t.includes("pool")) return `/location/${id}`;
  if (t.includes("visit")) return `/visit/${id}`;
  if (t.includes("job")) return `/jobs/${id}`;
  if (t.includes("invoice")) return `/invoices/${id}`;
  if (t.includes("quote")) return `/quotes/${id}`;
  if (t.includes("request")) return `/requests/${id}`;
  if (t.includes("payment")) return `/payments/${id}`;
  if (t.includes("task")) return `/tasks`;
  if (t.includes("lead")) return `/leads/${id}`;
  if (t.includes("route")) return `/routes/builder`;
  return null;
}

export default function AdminAuditLog() {
  const navigate = useNavigate();
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [entityFilter, setEntityFilter] = useState<string>("all");
  const [actionFilter, setActionFilter] = useState<string>("all");
  const [userFilter, setUserFilter] = useState<string>("all");
  const [selected, setSelected] = useState<ActivityRow | null>(null);

  const { data: profiles } = useQuery({
    queryKey: ["audit-profiles"],
    queryFn: async () => {
      const { data, error: profilesError } = await supabase.from("profiles").select("user_id, full_name").order("full_name");
      if (profilesError) throw profilesError;
      return data || [];
    },
    staleTime: 5 * 60 * 1000,
  });

  const techNames = useTechNames();
  const profileMap = useMemo(() => {
    const m = new Map<string, string>();
    // shared cache first (instant), then anything only this page's list knows about
    Object.entries(techNames).forEach(([id, name]) => m.set(id, name));
    (profiles || []).forEach((p: any) => m.set(p.user_id, p.full_name || "—"));
    return m;
  }, [profiles, techNames]);

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["audit-log", page, entityFilter, actionFilter, userFilter, search],
    queryFn: async () => {
      let q = supabase
        .from("activity_log")
        .select("*", { count: "exact" })
        .order("created_at", { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);

      if (entityFilter !== "all") q = q.eq("entity_type", entityFilter);
      if (actionFilter !== "all") q = q.eq("action", actionFilter);
      if (userFilter !== "all") q = q.eq("user_id", userFilter);
      // Raw text in or= is filter grammar: a comma or parenthesis typed in the
      // search box rewrote the filter instead of being searched for.
      const term = sanitizeOrFilterTerm(search);
      if (term) {
        const s = `%${term}%`;
        q = q.or(`entity_label.ilike.${s},action.ilike.${s},entity_type.ilike.${s}`);
      }

      const { data, count, error } = await q;
      if (error) throw error;
      return { rows: (data || []) as ActivityRow[], total: count || 0 };
    },
  });

  const { data: distinctMeta } = useQuery({
    queryKey: ["audit-distinct"],
    queryFn: async () => {
      const { data, error: activityLogError } = await supabase
        .from("activity_log")
        .select("entity_type, action")
        .limit(1000);
      if (activityLogError) throw activityLogError;
      const types = new Set<string>();
      const actions = new Set<string>();
      (data || []).forEach((r: any) => {
        if (r.entity_type) types.add(r.entity_type);
        if (r.action) actions.add(r.action);
      });
      return {
        types: Array.from(types).sort(),
        actions: Array.from(actions).sort(),
      };
    },
    staleTime: 5 * 60 * 1000,
  });

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rows = data?.rows ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="text-xl font-bold text-foreground">Audit Log</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Read-only history of every tracked action across the system.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => refetch()}
          disabled={isFetching}
        >
          <RefreshCw className={`mr-1 h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search label, action, type..."
            value={search}
            onChange={(e) => { setPage(0); setSearch(e.target.value); }}
            className="h-9 pl-7 text-sm"
          />
        </div>
        <Select value={entityFilter} onValueChange={(v) => { setPage(0); setEntityFilter(v); }}>
          <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="All entity types" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All entity types</SelectItem>
            {(distinctMeta?.types || []).map((t) => (
              <SelectItem key={t} value={t}>{t}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={actionFilter} onValueChange={(v) => { setPage(0); setActionFilter(v); }}>
          <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="All actions" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All actions</SelectItem>
            {(distinctMeta?.actions || []).map((a) => (
              <SelectItem key={a} value={a}>{a}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={userFilter} onValueChange={(v) => { setPage(0); setUserFilter(v); }}>
          <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="All users" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All users</SelectItem>
            {(profiles || []).map((p: any) => (
              <SelectItem key={p.user_id} value={p.user_id}>{p.full_name || "—"}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Table */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        {isLoading ? (
          <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : rows.length === 0 ? (
          <div className="py-12 text-center text-sm text-muted-foreground">No activity matches these filters.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-xs uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="text-left px-3 py-2 font-semibold">When</th>
                  <th className="text-left px-3 py-2 font-semibold">User</th>
                  <th className="text-left px-3 py-2 font-semibold">Action</th>
                  <th className="text-left px-3 py-2 font-semibold">Type</th>
                  <th className="text-left px-3 py-2 font-semibold">Entity</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => {
                  const route = entityRoute(r.entity_type, r.entity_id);
                  return (
                    <tr
                      key={r.id}
                      className="hover:bg-muted/30 cursor-pointer"
                      onClick={() => setSelected(r)}
                    >
                      <td className="px-3 py-2 whitespace-nowrap text-xs text-muted-foreground">
                        {format(new Date(r.created_at), "MMM d, yyyy h:mm a")}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs">
                        {r.user_id
                          ? profileMap.get(r.user_id) || r.user_id.slice(0, 8)
                          : <span className="text-muted-foreground">System / automation</span>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <Badge className={`${actionTone(r.action)} font-medium`} variant="secondary">
                          {r.action}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs text-muted-foreground">
                        {r.entity_type}
                      </td>
                      <td className="px-3 py-2 text-xs max-w-[280px] truncate">
                        {r.entity_label || <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {route && (
                          <button
                            onClick={(e) => { e.stopPropagation(); navigate(route); }}
                            className="text-primary hover:underline inline-flex items-center gap-1 text-xs"
                          >
                            Open <ExternalLink className="h-3 w-3" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {total === 0 ? "0" : `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, total)}`} of {total}
        </span>
        <div className="flex gap-1">
          <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
            Previous
          </Button>
          <Button size="sm" variant="outline" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      </div>

      {/* Detail Dialog */}
      <Dialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Activity Detail</DialogTitle>
          </DialogHeader>
          {selected && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs text-muted-foreground">When</p>
                  <p className="font-medium">{format(new Date(selected.created_at), "PPpp")}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">User</p>
                  <p className="font-medium">{profileMap.get(selected.user_id) || selected.user_id}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Action</p>
                  <Badge className={`${actionTone(selected.action)} font-medium`} variant="secondary">
                    {selected.action}
                  </Badge>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Entity Type</p>
                  <p className="font-medium">{selected.entity_type}</p>
                </div>
              </div>
              {selected.entity_label && (
                <div>
                  <p className="text-xs text-muted-foreground">Entity</p>
                  <p className="font-medium">{selected.entity_label}</p>
                </div>
              )}
              {selected.entity_id && (
                <div>
                  <p className="text-xs text-muted-foreground">Entity ID</p>
                  <p className="font-mono text-xs break-all">{selected.entity_id}</p>
                </div>
              )}
              {selected.metadata && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Metadata</p>
                  <pre className="rounded-md bg-muted p-3 text-xs overflow-auto max-h-64">
                    {JSON.stringify(selected.metadata, null, 2)}
                  </pre>
                </div>
              )}
              {selected.entity_id && entityRoute(selected.entity_type, selected.entity_id) && (
                <div className="pt-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      const r = entityRoute(selected.entity_type, selected.entity_id);
                      if (r) navigate(r);
                      setSelected(null);
                    }}
                  >
                    <ExternalLink className="mr-1 h-3.5 w-3.5" /> Open record
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}