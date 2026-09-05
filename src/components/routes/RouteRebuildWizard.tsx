import { useState } from "react";
import { format, addDays } from "date-fns";
import { Loader2, Wand2, AlertTriangle, CheckCircle2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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

export interface RouteRebuildWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  techs: { user_id: string; full_name: string }[];
  defaultTechId?: string;
  defaultDay?: string;
  /** Called after a successful rebuild so the caller can refetch. */
  onRebuilt?: () => void;
}

type Preview = {
  active_stops: number;
  protected_visits: number;
  stale_visits: number;
  visits_to_create: number;
  start_date: string;
  end_date: string;
};

type Result = {
  stale_visits_removed: number;
  visits_created: number;
  visits_relinked: number;
  orders_synced: number;
  protected_visits: number;
};

/**
 * Admin/manager wizard: preview then regenerate one tech-day route across a
 * date range, relinking scheduled visits to their live route assignments.
 * Completed / in-progress / skipped work and past dates are never touched.
 */
export function RouteRebuildWizard({
  open, onOpenChange, techs, defaultTechId, defaultDay, onRebuilt,
}: RouteRebuildWizardProps) {
  const today = format(new Date(), "yyyy-MM-dd");
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [techId, setTechId] = useState(defaultTechId ?? "");
  const [day, setDay] = useState(defaultDay ?? String(new Date().getDay()));
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(format(addDays(new Date(), 27), "yyyy-MM-dd"));
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const reset = () => {
    setStep(1); setPreview(null); setResult(null); setBusy(false);
  };

  const close = (next: boolean) => {
    if (busy) return;
    onOpenChange(next);
    if (!next) setTimeout(reset, 200);
  };

  const run = async (dryRun: boolean) => {
    if (!techId || !day) {
      toast.error("Pick a technician and a day first");
      return;
    }
    if (endDate < startDate) {
      toast.error("End date must be after the start date");
      return;
    }
    setBusy(true);
    const { data, error } = await supabase.rpc("rebuild_route_day", {
      _agent: techId,
      _day: Number(day),
      _start: startDate,
      _end: endDate,
      _dry_run: dryRun,
    });
    setBusy(false);
    if (error) {
      toast.error(error.message || "Rebuild failed");
      return;
    }
    if (dryRun) {
      setPreview(data as unknown as Preview);
      setStep(2);
    } else {
      setResult(data as unknown as Result);
      setStep(3);
      toast.success("Route rebuilt");
      onRebuilt?.();
    }
  };

  const techName = techs.find((t) => t.user_id === techId)?.full_name || "technician";
  const dayName = DAYS.find((d) => d.value === day)?.label || "";

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Wand2 className="h-4 w-4 text-primary" />
            Rebuild route
          </SheetTitle>
          <SheetDescription>
            Regenerate a technician&apos;s stops for one weekday across a date range, then relink
            visits to their route assignments. Completed work and past dates are never changed.
          </SheetDescription>
        </SheetHeader>

        {step === 1 && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Technician</Label>
                <Select value={techId} onValueChange={setTechId}>
                  <SelectTrigger><SelectValue placeholder="Choose tech" /></SelectTrigger>
                  <SelectContent>
                    {techs.map((t) => (
                      <SelectItem key={t.user_id} value={t.user_id}>{t.full_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Route day</Label>
                <Select value={day} onValueChange={setDay}>
                  <SelectTrigger><SelectValue placeholder="Choose day" /></SelectTrigger>
                  <SelectContent>
                    {DAYS.map((d) => (
                      <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rebuild-start">Start date</Label>
                <Input id="rebuild-start" type="date" min={today} value={startDate}
                  onChange={(e) => setStartDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rebuild-end">End date</Label>
                <Input id="rebuild-end" type="date" min={startDate} value={endDate}
                  onChange={(e) => setEndDate(e.target.value)} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Anything before today is ignored, so the current week in progress stays intact.
            </p>
          </div>
        )}

        {step === 2 && preview && (
          <div className="space-y-3">
            <p className="text-sm text-foreground">
              <span className="font-semibold">{techName}</span> — {dayName}s from{" "}
              {preview.start_date} to {preview.end_date}
            </p>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <Stat label="Active stops on route" value={preview.active_stops} />
              <Stat label="Visits to create" value={preview.visits_to_create} tone="good" />
              <Stat label="Stale visits to remove" value={preview.stale_visits} tone={preview.stale_visits ? "warn" : undefined} />
              <Stat label="Protected (not touched)" value={preview.protected_visits} />
            </div>
            {preview.active_stops === 0 && (
              <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                This tech has no active stops on {dayName}s. Rebuilding will only clean up leftovers.
              </div>
            )}
          </div>
        )}

        {step === 3 && result && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <CheckCircle2 className="h-4 w-4 text-primary" /> Rebuild complete
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <Stat label="Visits created" value={result.visits_created} tone="good" />
              <Stat label="Visits relinked" value={result.visits_relinked} />
              <Stat label="Stale visits removed" value={result.stale_visits_removed} />
              <Stat label="Stop numbers synced" value={result.orders_synced} />
            </div>
          </div>
        )}

        <SheetFooter className="gap-2">
          {step === 1 && (
            <>
              <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
              <Button onClick={() => run(true)} disabled={busy}>
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                Preview changes
              </Button>
            </>
          )}
          {step === 2 && (
            <>
              <Button variant="outline" onClick={() => setStep(1)} disabled={busy}>Back</Button>
              <Button onClick={() => run(false)} disabled={busy}>
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                Rebuild route
              </Button>
            </>
          )}
          {step === 3 && <Button onClick={() => close(false)}>Done</Button>}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "good" | "warn" }) {
  const toneClass =
    tone === "good" ? "text-primary" : tone === "warn" ? "text-destructive" : "text-foreground";
  return (
    <div className="rounded-md border border-border bg-card px-3 py-2">
      <div className={`text-lg font-bold ${toneClass}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}
