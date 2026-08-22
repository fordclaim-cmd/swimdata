import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Archive, Loader2, AlertTriangle } from "lucide-react";
import { ARCHIVE_REASONS } from "@/lib/archive-customer";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Number of clients being archived (for copy only). */
  count?: number;
  onConfirm: (reason: string, notes: string) => Promise<void> | void;
}

/**
 * Two-step archive flow:
 *  1. Why is this client cancelling? (stored for reporting)
 *  2. Confirm the cascade — archiving always pulls their pools off active
 *     routes and closes open work orders, so this step is a hard gate.
 */
export default function ArchiveCustomerDialog({ open, onOpenChange, count = 1, onConfirm }: Props) {
  const [step, setStep] = useState<1 | 2>(1);
  const [reason, setReason] = useState("");
  const [other, setOther] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);

  useEffect(() => {
    if (!open) {
      setStep(1); setReason(""); setOther(""); setNotes(""); setBusy(false); setDeclined(false);
    }
  }, [open]);

  const finalReason = reason === "Other" ? other.trim() : reason;
  const canContinue = finalReason.length > 0;

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm(finalReason, notes.trim());
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  const label = count > 1 ? `${count} Clients` : "Client";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        {step === 1 ? (
          <>
            <DialogHeader>
              <DialogTitle>Archive {label}</DialogTitle>
              <DialogDescription>
                Why are they leaving? This is saved on the record so you can report on cancellation reasons.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <Label className="text-xs font-semibold text-muted-foreground">
                  Reason <span className="text-destructive">*</span>
                </Label>
                <Select value={reason} onValueChange={setReason}>
                  <SelectTrigger className="mt-1.5"><SelectValue placeholder="Select a reason" /></SelectTrigger>
                  <SelectContent>
                    {ARCHIVE_REASONS.map((r) => (
                      <SelectItem key={r} value={r}>{r}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {reason === "Other" && (
                <Input autoFocus placeholder="Describe the reason" value={other} onChange={(e) => setOther(e.target.value)} />
              )}
              <div>
                <Label className="text-xs font-semibold text-muted-foreground">Notes (optional)</Label>
                <Textarea className="mt-1.5" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Any extra detail..." />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button disabled={!canContinue} onClick={() => setStep(2)}>Continue</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Archive their properties too?</DialogTitle>
              <DialogDescription>
                Do you want to archive this client&apos;s properties, remove them from active routes, and close
                their open work orders and jobs?
              </DialogDescription>
            </DialogHeader>
            <ul className="text-sm text-muted-foreground list-disc pl-5 space-y-1">
              <li>Properties set to inactive and unassigned from their tech</li>
              <li>Route assignments deactivated and upcoming stops removed</li>
              <li>Open work orders archived, open jobs cancelled</li>
            </ul>
            {declined && (
              <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 p-3 text-sm text-amber-800 dark:text-amber-200">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  An archived client can&apos;t keep active pools on live routes. Choose <strong>Yes, archive
                  everything</strong> to continue, or cancel and keep the client active.
                </span>
              </div>
            )}
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setDeclined(true)}>No</Button>
              <Button variant="destructive" onClick={run} disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Archive className="h-4 w-4 mr-1" />}
                Yes, archive everything
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
