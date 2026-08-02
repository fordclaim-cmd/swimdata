import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2 } from "lucide-react";

interface DeleteConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  description?: string;
  onConfirm: () => void | Promise<void>;
}

/** Requires the user to type "delete" and press Enter (or click Delete) to confirm. */
export default function DeleteConfirmDialog({
  open,
  onOpenChange,
  title = "Delete permanently",
  description = "This cannot be undone. All related records will be removed.",
  onConfirm,
}: DeleteConfirmDialogProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) { setText(""); setBusy(false); }
  }, [open]);

  const valid = text.trim().toLowerCase() === "delete";

  const run = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {description} Type <span className="font-bold text-foreground">delete</span> and press Enter to confirm.
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={text}
          placeholder='Type "delete"'
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); run(); } }}
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" disabled={!valid || busy} onClick={run}>
            {busy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />} Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
