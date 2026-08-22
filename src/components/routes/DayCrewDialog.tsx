import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, ArrowRightLeft, UserMinus, UserPlus, CalendarDays } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { logActivity } from "@/lib/activity-log";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const UNASSIGNED_TECH = "unassigned";

type Tech = { user_id: string; full_name: string };
type Crew = { day: number; agentId: string | null; stops: number };

export function DayCrewDialog({
  open, onOpenChange, techs, onChanged,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  techs: Tech[];
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [assignTarget, setAssignTarget] = useState<Record<number, string>>({});
  const [swapA, setSwapA] = useState("");
  const [swapB, setSwapB] = useState("");

  const today = new Date().toISOString().slice(0, 10);
  const { data: crews = [], refetch, isFetching } = useQuery<Crew[]>({
    queryKey: ["route-builder", "day-crews"],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("route_assignments")
        .select("agent_id, day_of_week")
        .eq("active", true)
        .or(`end_date.is.null,end_date.gte.${today}`)
        .limit(5000);
      if (error) throw error;
      const map = new Map<string, Crew>();
      for (const r of (data as any[]) || []) {
        const key = `${r.day_of_week}:${r.agent_id ?? "none"}`;
        const cur = map.get(key) || { day: r.day_of_week, agentId: r.agent_id ?? null, stops: 0 };
        cur.stops += 1;
        map.set(key, cur);
      }
      return Array.from(map.values()).sort(
        (a, b) => a.day - b.day || (a.agentId ? 1 : 0) - (b.agentId ? 1 : 0),
      );
    },
  });

  const nameOf = (id: string | null) =>
    id ? techs.find((t) => t.user_id === id)?.full_name || "Unknown tech" : "Unassigned stops";

  const crewKey = (c: Crew) => `${c.day}:${c.agentId ?? UNASSIGNED_TECH}`;
  const crewOptions = useMemo(
    () => crews.filter((c) => !!c.agentId).map((c) => ({ value: crewKey(c), label: `${DAYS[c.day]} — ${nameOf(c.agentId)} (${c.stops})` })),
    [crews, techs],
  );

  const byDay = useMemo(() => {
    const g = new Map<number, Crew[]>();
    for (const c of crews) g.set(c.day, [...(g.get(c.day) || []), c]);
    return g;
  }, [crews]);

  const done = async (msg: string) => {
    toast.success(msg);
    await refetch();
    onChanged?.();
  };

  async function handleUnassign(c: Crew) {
    if (!c.agentId) return;
    setBusy(crewKey(c));
    const { data, error } = await supabase.rpc("unassign_route_day", { _agent: c.agentId, _day: c.day });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    logActivity({
      action: "unassigned tech from day",
      entityType: "route",
      entityId: c.agentId,
      entityLabel: `${nameOf(c.agentId)} — ${DAYS[c.day]}`,
      metadata: { stops: data },
    });
    await done(`${data} stop${data === 1 ? "" : "s"} stayed on ${DAYS[c.day]} with no tech`);
  }

  async function handleAssign(day: number) {
    const agent = assignTarget[day];
    if (!agent) return;
    setBusy(`assign:${day}`);
    const { data, error } = await supabase.rpc("assign_route_day_tech", { _day: day, _new_agent: agent });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    logActivity({
      action: "assigned tech to day",
      entityType: "route",
      entityId: agent,
      entityLabel: `${nameOf(agent)} — ${DAYS[day]}`,
      metadata: { stops: data },
    });
    await done(`${nameOf(agent)} now works ${data} ${DAYS[day]} stop${data === 1 ? "" : "s"}`);
  }

  async function handleSwap() {
    if (!swapA || !swapB || swapA === swapB) return;
    const [dayA, agentA] = swapA.split(":");
    const [dayB, agentB] = swapB.split(":");
    setBusy("swap");
    const { error } = await supabase.rpc("swap_route_day_techs", {
      _agent_a: agentA, _day_a: Number(dayA), _agent_b: agentB, _day_b: Number(dayB),
    });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    logActivity({
      action: "swapped day technicians",
      entityType: "route",
      entityId: agentA,
      entityLabel: `${nameOf(agentA)} ${DAYS[+dayA]} ⇄ ${nameOf(agentB)} ${DAYS[+dayB]}`,
    });
    setSwapA(""); setSwapB("");
    await done("Technicians swapped — stops stayed on their days");
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4" strokeWidth={2.5} /> Day crews
          </DialogTitle>
          <DialogDescription>
            Stops belong to the day. Clear a technician and the stops stay put as unassigned, or swap which tech works which day.
          </DialogDescription>
        </DialogHeader>

        {/* Swap */}
        <div className="rounded-lg border p-3 space-y-2">
          <Label className="text-xs font-semibold uppercase text-muted-foreground">Swap technicians between days</Label>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <Select value={swapA} onValueChange={setSwapA}>
              <SelectTrigger className="flex-1"><SelectValue placeholder="Day / tech" /></SelectTrigger>
              <SelectContent>
                {crewOptions.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <ArrowRightLeft className="h-4 w-4 shrink-0 mx-auto text-muted-foreground" strokeWidth={2.5} />
            <Select value={swapB} onValueChange={setSwapB}>
              <SelectTrigger className="flex-1"><SelectValue placeholder="Day / tech" /></SelectTrigger>
              <SelectContent>
                {crewOptions.filter((o) => o.value !== swapA).map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button onClick={handleSwap} disabled={!swapA || !swapB || busy === "swap"}>
              {busy === "swap" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Swap"}
            </Button>
          </div>
        </div>

        {/* Per-day crews */}
        <div className="space-y-3">
          {isFetching && crews.length === 0 && (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          )}
          {DAYS.map((label, day) => {
            const rows = byDay.get(day) || [];
            if (rows.length === 0) return null;
            return (
              <div key={day} className="rounded-lg border">
                <div className="px-3 py-2 border-b bg-muted/40 text-sm font-semibold">{label}</div>
                <div className="divide-y">
                  {rows.map((c) => (
                    <div key={crewKey(c)} className="flex items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0">
                        <p className={`text-sm font-medium truncate ${c.agentId ? "" : "text-muted-foreground"}`}>{nameOf(c.agentId)}</p>
                        <p className="text-xs text-muted-foreground">{c.stops} stop{c.stops === 1 ? "" : "s"}</p>
                      </div>
                      {c.agentId ? (
                        <Button
                          size="sm" variant="outline" className="gap-1.5 shrink-0"
                          onClick={() => handleUnassign(c)}
                          disabled={busy === crewKey(c)}
                        >
                          {busy === crewKey(c) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserMinus className="h-3.5 w-3.5" strokeWidth={2.5} />}
                          Clear tech
                        </Button>
                      ) : (
                        <div className="flex items-center gap-2 shrink-0">
                          <Select
                            value={assignTarget[day] || ""}
                            onValueChange={(v) => setAssignTarget((p) => ({ ...p, [day]: v }))}
                          >
                            <SelectTrigger className="h-9 w-[170px]"><SelectValue placeholder="Assign tech" /></SelectTrigger>
                            <SelectContent>
                              {techs.map((t) => <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          <Button
                            size="sm" className="gap-1.5"
                            onClick={() => handleAssign(day)}
                            disabled={!assignTarget[day] || busy === `assign:${day}`}
                          >
                            {busy === `assign:${day}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" strokeWidth={2.5} />}
                            Assign
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default DayCrewDialog;
