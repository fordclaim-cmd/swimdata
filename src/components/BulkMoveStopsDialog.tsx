import { useEffect, useState } from "react";
import { format } from "date-fns";
import { AlertTriangle, Loader2, MoveRight } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { toDateOnlyString, parseDateOnly } from "@/lib/date-only";

export interface BulkMoveStop {
  id: string;
  property_id: string | null;
  scheduled_date: string;
  agent_id?: string | null;
  locations?: { name?: string } | null;
}

const KEEP_TECH = "__keep__";

/**
 * Moves the SELECTED visit rows only. Recurring route_assignments are never
 * touched, so the rest of the series keeps its normal day and technician.
 */
export default function BulkMoveStopsDialog({
  open,
  onOpenChange,
  stops,
  techs,
  defaultDate,
  onMoved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  stops: BulkMoveStop[];
  techs: { user_id: string; full_name: string }[];
  defaultDate: string;
  onMoved?: () => void;
}) {
  const [newDate, setNewDate] = useState(defaultDate);
  const [techId, setTechId] = useState<string>(KEEP_TECH);
  const [saving, setSaving] = useState(false);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [conflictCheckFailed, setConflictCheckFailed] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (open) { setNewDate(defaultDate); setTechId(KEEP_TECH); setConflicts([]); }
  }, [open, defaultDate]);

  // Warn when the target tech/date already has a visit for the same pool.
  useEffect(() => {
    if (!open || !newDate || !stops.length) { setConflicts([]); return; }
    let cancelled = false;
    (async () => {
      setChecking(true);
      const locIds = stops.map((s) => s.property_id).filter(Boolean) as string[];
      // Embeds `properties`, not the `locations` compat view: PostgREST resolves
      // embeds from foreign keys and a view has none, so `locations(name)` could
      // never have joined. `name` is likewise a view-only alias — the underlying
      // column is nickname, falling back to the street line.
      const { data, error } = await supabase
        .from("visits")
        .select("id, property_id, properties(nickname, line1)")
        .eq("scheduled_date", newDate)
        .in("property_id", locIds.length ? locIds : ["00000000-0000-0000-0000-000000000000"])
        .neq("status", "cancelled");
      if (cancelled) return;
      // This is a warning, and an unbound failure made it fail open: no rows
      // came back, so the dialog reported "no conflicts" and the move went
      // through, double-booking the pool. "Couldn't check" has to look
      // different from "checked, nothing found".
      if (error) {
        console.error("Duplicate-visit check failed", error);
        setConflicts([]);
        setConflictCheckFailed(true);
        setChecking(false);
        return;
      }
      setConflictCheckFailed(false);
      const movingIds = new Set(stops.map((s) => s.id));
      const dupes = (data || [])
        .filter((v: any) => !movingIds.has(v.id))
        .map((v: any) => v.properties?.nickname?.trim() || v.properties?.line1 || "Pool");
      setConflicts(Array.from(new Set(dupes)));
      setChecking(false);
    })();
    return () => { cancelled = true; };
  }, [open, newDate, stops]);

  async function handleMove() {
    if (!stops.length || !newDate) return;
    // Jobs and work orders live in other tables and are surfaced with synthetic
    // ids ("job-…", "request-…"); moving them here would silently no-op.
    const movable = stops.filter((s) => !/^(job|request)-/.test(String(s.id)));
    const skipped = stops.length - movable.length;
    if (movable.length === 0) {
      toast.error("These stops can't be moved here", {
        description: "Jobs and work orders are rescheduled from their own page.",
      });
      return;
    }
    setSaving(true);
    const patch: { scheduled_date: string; agent_id?: string } =
      techId !== KEEP_TECH ? { scheduled_date: newDate, agent_id: techId } : { scheduled_date: newDate };

    let moved = 0;
    const failures: string[] = [];
    for (const stop of movable) {
      const { error } = await supabase.from("visits").update(patch).eq("id", stop.id);
      if (error) {
        failures.push(
          `${stop.locations?.name || "Stop"}: ${(error as any).code === "23505"
            ? "already has a visit that day"
            : error.message}`
        );
      } else {
        moved++;
      }
    }
    setSaving(false);

    if (moved) {
      toast.success(
        `Moved ${moved} stop${moved > 1 ? "s" : ""} to ${format(parseDateOnly(newDate), "EEE, MMM d")}`,
        { description: "The recurring route was not changed." }
      );
    }
    if (failures.length) {
      toast.error(`${failures.length} stop${failures.length > 1 ? "s" : ""} could not be moved`, {
        description: failures.slice(0, 3).join(" · "),
      });
    }
    if (skipped) {
      toast.warning(`${skipped} job/work order skipped`, {
        description: "Reschedule those from the job or work order page.",
      });
    }
    if (moved) { onMoved?.(); onOpenChange(false); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move {stops.length} stop{stops.length === 1 ? "" : "s"}</DialogTitle>
          <DialogDescription>
            Only these visits move. The recurring route keeps its regular day and technician.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="bulk-move-date">New date <span className="text-destructive">*</span></Label>
            <Input
              id="bulk-move-date"
              type="date"
              value={newDate}
              onChange={(e) => setNewDate(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>Technician</Label>
            <Select value={techId} onValueChange={setTechId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={KEEP_TECH}>Keep current technician</SelectItem>
                {techs.map((t) => (
                  <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="rounded-lg border bg-muted/40 p-3 max-h-32 overflow-y-auto">
            <p className="text-xs font-semibold text-muted-foreground mb-1">Selected stops</p>
            <ul className="text-xs space-y-0.5">
              {stops.map((s) => (
                <li key={s.id} className="truncate">• {s.locations?.name || "Unnamed stop"}</li>
              ))}
            </ul>
          </div>

          {!checking && conflicts.length > 0 && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">
                {conflicts.slice(0, 3).join(", ")} already {conflicts.length === 1 ? "has" : "have"} a visit on{" "}
                {format(parseDateOnly(newDate), "EEE, MMM d")}. Those moves will be rejected.
              </AlertDescription>
            </Alert>
          )}

          {!checking && conflictCheckFailed && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">
                Couldn't check for existing visits on {format(parseDateOnly(newDate), "EEE, MMM d")}. Move anyway
                and any double-booked stop will be rejected on save.
              </AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleMove} disabled={saving || !newDate || !stops.length}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoveRight className="h-4 w-4" strokeWidth={2.5} />}
            <span className="ml-1.5">Move stops</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
