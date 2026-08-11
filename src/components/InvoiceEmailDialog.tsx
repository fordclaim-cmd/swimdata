import { useState } from "react";
import { Loader2, Send } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";

interface InvoiceEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Receives the note the user typed so the caller can forward it to
   * manage-invoices as `custom_message`. Callers that ignore the payload will
   * send the template's stock wording instead.
   */
  onSend: (payload: { message: string }) => Promise<void>;
  customerName: string;
  customerEmail: string | null;
  invoiceNumber: string;
  companyName: string;
  companyEmail?: string | null;
  totalFormatted: string;
  balanceFormatted: string;
  dueDate?: string | null;
}

export default function InvoiceEmailDialog({
  open, onOpenChange, onSend,
  customerName, customerEmail, invoiceNumber,
  companyName, companyEmail,
  totalFormatted, balanceFormatted, dueDate,
}: InvoiceEmailDialogProps) {
  const [sending, setSending] = useState(false);

  const dueLine = dueDate ? ` to be paid by ${dueDate}` : " to be paid upon receipt";

  // The template renders its own greeting, sign-off and Pay button, so this is
  // only the middle of the letter — matches invoice-portal-link.tsx.
  const defaultBody = `Thank you for your recent business with us.

The invoice total is ${totalFormatted}, with ${balanceFormatted}${dueLine}.`;

  const [body, setBody] = useState(defaultBody);

  // Mirrors the subject built by the invoice-portal-link template server-side.
  const subjectPreview = `Invoice #${invoiceNumber} from ${companyName}`;

  const handleSend = async () => {
    setSending(true);
    try {
      await onSend({ message: body.trim() });
      onOpenChange(false);
    } catch {
      // error handled by parent
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[640px] p-0 gap-0 max-h-[90vh] overflow-hidden">
        <DialogHeader className="p-6 pb-4">
          <DialogTitle className="text-lg font-semibold">
            Email invoice #{invoiceNumber} to {customerName}
          </DialogTitle>
        </DialogHeader>

        <div className="px-6 pb-4 space-y-4 overflow-y-auto max-h-[calc(90vh-180px)]">
          {/* To field — the recipient is resolved server-side from the customer
              record, so it is shown rather than edited here. */}
          <div className="flex items-center gap-2">
            <Label className="text-sm text-muted-foreground w-8 shrink-0">To</Label>
            <div className="flex-1 flex items-center gap-2 border border-border rounded-md px-3 py-2 bg-background">
              {customerEmail ? (
                <Badge variant="secondary" className="font-normal">{customerEmail}</Badge>
              ) : (
                <span className="text-sm text-muted-foreground">
                  No email on file — add one on the customer record first
                </span>
              )}
            </div>
          </div>

          {/* Subject — fixed by the server-side template, shown read-only */}
          <div className="space-y-1.5">
            <Label className="text-sm text-muted-foreground">Subject</Label>
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">
              {subjectPreview}
            </div>
            <p className="text-xs text-muted-foreground">
              Set by the invoice email template and can't be changed here.
            </p>
          </div>

          {/* Message */}
          <div className="space-y-1.5">
            <Label htmlFor="invoice-email-body" className="text-sm text-muted-foreground">Message</Label>
            <Textarea
              id="invoice-email-body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={8}
              className="text-sm resize-y"
            />
            <p className="text-xs text-muted-foreground">
              Your company's branding, a greeting for {customerName.split(" ")[0]}, a Pay Invoice
              button{companyEmail ? `, your reply address (${companyEmail})` : ""} and the sign-off
              are added by the template — write only the body of the note.
            </p>
          </div>

          <p className="text-xs text-muted-foreground">
            {customerName.split(" ")[0]} will be able to view and pay this invoice in their client portal.
          </p>
        </div>

        <Separator />

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 p-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>
            Cancel
          </Button>
          <Button
            onClick={handleSend}
            disabled={sending || !customerEmail}
            className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Send Email
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
