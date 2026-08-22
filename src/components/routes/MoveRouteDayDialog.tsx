import { useEffect, useMemo, useState } from "react";
import { format, addDays, nextDay, startOfDay } from "date-fns";
import { ArrowRightLeft, Loader2, AlertTriangle } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

const DAYS = [
  { value: "0", label: "Sunday" },
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
];

type Mode = "once" | "permanent";

interface Preview {
  target_date: string;
  from_date: string;
  stops?: number;
  existing_target_stops?: number;
  future_visits_rescheduled?: number;
  visits_moved?: number;
  conflicts?: number;
  protected_visits?: number;
  visits_created?: number;
  visits_removed?: number;
}

export function MoveRouteDayDialog({
  open,
  onOpenChange,
  techs,
  defaultTechId,
  defaultDay,
  onMoved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  techs: { user_id: string; full_name: string }[];
  defaultTechId?: string;
  defaultDay?: string;
  onMoved?: () => void;
}) {
  const [techId, setTechId] = useState(defaultTechId || "");
  const [fromDay, setFromDay] = useState(defaultDay || "");
  const [toDay, setToDay] = useState("");
  const [mode, setMode] = useState<Mode>("permanent");
  const [fromDate, setFromDate] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (open) {
      setTechId(defaultTechId || "");
      setFromDay(defaultDay || "");
      setToDay("");
      setMode("permanent");
      setPreview(null);
    }
  }, [open, defaultTechId, defaultDay]);

  // Upcoming occurrences of the source weekday
  const dateOptions = useMemo(() => {
    if (fromDay === "") return [];
    const dayNum = parseInt(fromDay);
    const today = startOfDay(new Date());
    const first = today.getDay() === dayNum ? today : nextDay(today, dayNum as 0 | 1 | 2 | 3 | 4 | 5 | 6);
    return Array.from({ length: 12 }, (_, i) => {
      const d = addDays(first, i * 7);
      const prefix = i === 0 ? "This week — " : i === 1 ? "Next week — " : "";
      return { value: format(d, "yyyy-MM-dd"), label: prefix + format(d, "EEEE, MMM d, yyyy") };
    });
  }, [fromDay]);

  useEffect(() => {
    if (dateOptions.length && !dateOptions.some((o) => o.value === fromDate)) {
      setFromDate(dateOptions[0].value);
    }
  }, [dateOptions]);

  const ready = !!techId && fromDay !== "" && toDay !== "" && fromDay !== toDay && !!fromDate;

  async function call(dryRun: boolean) {
    const { data, error } = await supabase.rpc("move_route_day", {
      _agent: techId,
      _from_day: Number(fromDay),
      _to_day: Number(toDay),
      _from_date: fromDate,
      _mode: mode,
      _dry_run: dryRun,
    });
    if (error) throw error;
    return data as unknown as Preview;
  }

  async function handlePreview() {
    if (!ready) return;
    setLoading(true);
    setPreview(null);
    try {
      setPreview(await call(true));
    } catch (e) {
      toast.error("Could not preview the move", { description: (e as Error).message });
    } finally {
      setLoading(false);
    }
  }

  // Auto-refresh the preview when inputs change
  useEffect(() => {
    if (open && ready) handlePreview();
    else setPreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, techId, fromDay, toDay, fromDate, mode]);

  async function handleRun() {
    if (!ready) return;
    setRunning(true);
    try {
      const res = await call(false);
      toast.success(
        mode === "once"
          ? `Moved ${res.visits_moved ?? 0} stop${res.visits_moved === 1 ? "" : "s"} to ${format(new Date(res.target_date + "T12:00:00"), "EEE, MMM d")}`
          : `Moved ${res.stops ?? 0} stop${res.stops === 1 ? "" : "s"} to ${DAYS[Number(toDay)].label}s`,
        {
          description: mode === "once"
            ? "One-time change — the recurring route is unchanged."
            : `${res.visits_created ?? 0} future visits regenerated.`,
        } as any,
      );
      onMoved?.();
      onOpenChange(false);
    } catch (e) {
      toast.error("Move failed", { description: (e as Error).message });
    } finally {
      setRunning(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Move an entire day's route</DialogTitle>
          <DialogDescription>
            Shift every stop for one technician from one weekday to another. Stops merge in after
            any stops that already exist on the target day.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Technician <span className="text-destructive">*</span></Label>
            <Select value={techId} onValueChange={setTechId}>
              <SelectTrigger><SelectValue placeholder="Choose tech" /></SelectTrigger>
              <SelectContent>
                {techs.map((t) => (
                  <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>From day <span className="text-destructive">*</span></Label>
              <Select value={fromDay} onValueChange={setFromDay}>
                <SelectTrigger><SelectValue placeholder="Day" /></SelectTrigger>
                <SelectContent>
                  {DAYS.map((d) => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>To day <span className="text-destructive">*</span></Label>
              <Select value={toDay} onValueChange={setToDay}>
                <SelectTrigger><SelectValue placeholder="Day" /></SelectTrigger>
                <SelectContent>
                  {DAYS.filter((d) => d.value !== fromDay).map((d) => (
                    <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Starting with <span className="text-destructive">*</span></Label>
            <Select value={fromDate} onValueChange={setFromDate}>
              <SelectTrigger><SelectValue placeholder="Pick a date" /></SelectTrigger>
              <SelectContent>
                {dateOptions.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Type of change <span className="text-destructive">*</span></Label>
            <Select value={mode} onValueChange={(v) => setMode(v as Mode)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="once">One time only — just this week's stops</SelectItem>
                <SelectItem value="permanent">Permanent — this week and all future weeks</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="rounded-lg border bg-muted/40 p-3 text-xs space-y-1">
            <p className="font-semibold text-muted-foreground">Preview</p>
            {loading && <p className="flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking…</p>}
            {!loading && !preview && <p className="text-muted-foreground">Pick a tech, both days and a date.</p>}
            {!loading && preview && (
              <ul className="space-y-0.5">
                <li>New date: <strong>{format(new Date(preview.target_date + "T12:00:00"), "EEEE, MMM d, yyyy")}</strong></li>
                {mode === "once" ? (
                  <>
                    <li>Stops moving: <strong>{preview.visits_moved ?? 0}</strong></li>
                    {!!preview.conflicts && <li className="text-destructive">Skipped (already scheduled that day): {preview.conflicts}</li>}
                  </>
                ) : (
                  <>
                    <li>Recurring stops moving: <strong>{preview.stops ?? 0}</strong></li>
                    <li>Stops already on the target day: <strong>{preview.existing_target_stops ?? 0}</strong></li>
                    <li>Future visits regenerated: <strong>{preview.future_visits_rescheduled ?? 0}</strong></li>
                  </>
                )}
                {!!preview.protected_visits && (
                  <li className="text-muted-foreground">{preview.protected_visits} completed/skipped visit(s) left untouched</li>
                )}
              </ul>
            )}
          </div>

          {mode === "permanent" && (
            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">
                Permanent moves change the recurring route and regenerate future visits. Past dates
                and completed work are never touched.
              </AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={running}>Cancel</Button>
          <Button onClick={handleRun} disabled={!ready || running || loading}>
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRightLeft className="h-4 w-4" strokeWidth={2.5} />}
            <span className="ml-1.5">Move route</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
