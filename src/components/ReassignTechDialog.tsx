import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Loader2, Users, AlertTriangle } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { logActivity } from "@/lib/activity-log";
import { parseDateOnly } from "@/lib/date-only";

/**
 * Admin-only: hand every stop a technician has on ONE day to another
 * technician. Only the visit rows for that date change — the recurring route
 * assignments keep their regular owner.
 */
export default function ReassignTechDialog({
  open,
  onOpenChange,
  fromTech,
  techs,
  dateStr,
  stopCount,
  onReassigned,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  fromTech: { user_id: string; full_name: string } | null;
  techs: { user_id: string; full_name: string }[];
  dateStr: string;
  stopCount: number;
  onReassigned?: () => void;
}) {
  const [toTechId, setToTechId] = useState("");
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [permanent, setPermanent] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) { setToTechId(""); setIncludeCompleted(false); setPermanent(false); }
  }, [open]);

  async function handleReassign() {
    if (!fromTech || !toTechId) return;
    setSaving(true);
    let q = supabase
      .from("visits")
      .update({ agent_id: toTechId })
      .eq("agent_id", fromTech.user_id)
      .eq("scheduled_date", dateStr)
      .neq("status", "cancelled");
    if (!includeCompleted) q = q.neq("status", "completed");
    // property_id. visits has no location_id column, so PostgREST rejected the
    // whole PATCH with 42703 and "Reassign all stops" could never do anything.
    const { data, error } = await q.select("id, property_id");
    if (error) { setSaving(false); toast.error(error.message); return; }

    const moved = data?.length ?? 0;

    // Optionally push the change into the recurring master route so Route
    // Builder / Route Assignments stay in sync with what techs actually run.
    let routesUpdated = 0;
    if (permanent) {
      // Reads property_id, matching what the select above now returns. The RPC
      // parameter is still named _location_id — that is the wire name of the
      // compat layer, and a property id is what it expects.
      const locationIds = Array.from(
        new Set(((data as any[]) || []).map((r) => r.property_id).filter(Boolean)),
      );
      for (const locId of locationIds) {
        const { error: rpcErr } = await (supabase as any).rpc("sync_assignment_from_visits", {
          _location_id: locId,
          _agent_id: toTechId,
          _day: parseDateOnly(dateStr).getDay(),
        });
        if (!rpcErr) routesUpdated++;
      }
    }
    setSaving(false);

    const toName = techs.find((t) => t.user_id === toTechId)?.full_name || "technician";
    toast.success(`Reassigned ${moved} stop${moved === 1 ? "" : "s"} to ${toName}`, {
      description: permanent
        ? `Recurring route updated for ${routesUpdated} pool${routesUpdated === 1 ? "" : "s"}.`
        : `${format(parseDateOnly(dateStr), "EEE, MMM d")} only — the recurring route is unchanged.`,
    });
    logActivity({
      action: "reassigned all stops",
      entityType: "route",
      entityId: fromTech.user_id,
      entityLabel: `${fromTech.full_name} → ${toName}`,
      metadata: { date: dateStr, stops: moved, include_completed: includeCompleted, permanent, routes_updated: routesUpdated },
    });
    onReassigned?.();
    onOpenChange(false);
  }

  const options = techs.filter((t) => t.user_id !== fromTech?.user_id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-4 w-4" strokeWidth={2.5} /> Reassign all stops
          </DialogTitle>
          <DialogDescription>
            Move every stop {fromTech ? <strong>{fromTech.full_name}</strong> : "this tech"} has on{" "}
            {format(parseDateOnly(dateStr), "EEE, MMM d")} to another technician. Future weeks keep their regular tech.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Reassign to <span className="text-destructive">*</span></Label>
            <Select value={toTechId} onValueChange={setToTechId}>
              <SelectTrigger><SelectValue placeholder="Select technician" /></SelectTrigger>
              <SelectContent>
                {options.map((t) => (
                  <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium">Include completed stops</p>
              <p className="text-xs text-muted-foreground">Off by default so finished work keeps its tech.</p>
            </div>
            <Switch checked={includeCompleted} onCheckedChange={setIncludeCompleted} />
          </div>

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div className="pr-3">
              <p className="text-sm font-medium">Make this permanent</p>
              <p className="text-xs text-muted-foreground">
                Also move these pools to the new tech on the recurring route, so Route Builder matches.
              </p>
            </div>
            <Switch checked={permanent} onCheckedChange={setPermanent} />
          </div>

          {stopCount === 0 && (
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">This technician has no stops on this date.</AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleReassign} disabled={saving || !toTechId}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" strokeWidth={2.5} />}
            <span className="ml-1.5">Reassign</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
