import { useState, useEffect, useMemo } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface OptimizeStop {
  id: string;
  index: number; // 1-based
  locationName: string;
  address: string;
  status: string;
}

interface OptimizeRouteSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  techName: string;
  dateLabel: string;
  completed: number;
  total: number;
  stops: OptimizeStop[];
  onOptimize: (opts: { startId: string; endId: string; includeFinished: boolean }) => Promise<void> | void;
}

export default function OptimizeRouteSheet({
  open, onOpenChange, techName, dateLabel, completed, total, stops, onOptimize,
}: OptimizeRouteSheetProps) {
  const pct = total > 0 ? (completed / total) * 100 : 0;
  const firstId = stops[0]?.id ?? "";
  const lastId = stops[stops.length - 1]?.id ?? "";
  const [startId, setStartId] = useState(firstId);
  const [endId, setEndId] = useState(lastId);
  const [includeFinished, setIncludeFinished] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setStartId(firstId);
      setEndId(lastId);
      setIncludeFinished(false);
    }
  }, [open, firstId, lastId]);

  const label = (id: string) => {
    const s = stops.find((x) => x.id === id);
    return s ? `${s.index}. ${s.locationName}` : "Select stop";
  };

  const handleRun = async () => {
    if (!startId || !endId) return;
    setBusy(true);
    try {
      await onOptimize({ startId, endId, includeFinished });
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md p-0 overflow-hidden gap-0">
        <div className="bg-primary text-primary-foreground px-4 py-3 flex items-center justify-between">
          <span className="text-base font-bold">Optimize Route</span>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="text-primary-foreground/90 text-sm font-medium px-2 py-1 rounded hover:bg-white/10"
          >
            Cancel
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Header card */}
          <div className="rounded-xl border border-border bg-card p-3 flex items-center gap-3">
            <div className="relative h-14 w-14 shrink-0">
              <svg className="h-full w-full -rotate-90" viewBox="0 0 36 36">
                <circle cx="18" cy="18" r="15" fill="none" strokeWidth="2.5" className="stroke-muted" />
                <circle
                  cx="18" cy="18" r="15" fill="none" strokeWidth="2.5"
                  className="stroke-primary"
                  strokeDasharray={`${pct} ${100 - pct}`}
                  strokeLinecap="round"
                />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="text-xs font-extrabold text-primary">{completed}/{total}</span>
              </div>
            </div>
            <div className="min-w-0">
              <p className="font-bold text-card-foreground truncate text-lg leading-tight">{techName}</p>
              <p className="text-xs text-muted-foreground">{dateLabel}</p>
            </div>
          </div>

          {/* Start from */}
          <div>
            <label className="text-xs font-semibold text-primary uppercase tracking-wide">Start from</label>
            <Select value={startId} onValueChange={setStartId}>
              <SelectTrigger className="mt-1.5 h-auto py-2.5 border-primary text-primary font-semibold">
                <SelectValue placeholder="Select start">{label(startId)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {stops.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.index}. {s.locationName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* End at */}
          <div>
            <label className="text-xs font-semibold text-primary uppercase tracking-wide">End at</label>
            <Select value={endId} onValueChange={setEndId}>
              <SelectTrigger className="mt-1.5 h-auto py-2.5 border-primary text-primary font-semibold">
                <SelectValue placeholder="Select end">{label(endId)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {stops.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.index}. {s.locationName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-3 pt-1">
            <Switch checked={includeFinished} onCheckedChange={setIncludeFinished} />
            <span className="text-sm font-medium">Include Finished Stops</span>
          </div>

          <Button
            type="button"
            onClick={handleRun}
            disabled={busy || stops.length < 2}
            className="w-full h-11 text-base font-bold"
          >
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : "Optimize Route"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}