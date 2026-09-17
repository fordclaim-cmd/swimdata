import { useState } from "react";
import { X, Loader2, Send, FileText, MoreHorizontal } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";

interface PaymentReceiptEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSend: (subject: string, body: string) => Promise<void>;
  customerName: string;
  customerEmail: string | null;
  amountFormatted: string;
  paymentMethod: string;
  invoiceNumber: number;
  companyName: string;
  companyEmail?: string | null;
}

export default function PaymentReceiptEmailDialog({
  open, onOpenChange, onSend,
  customerName, customerEmail,
  amountFormatted, paymentMethod, invoiceNumber,
  companyName, companyEmail,
}: PaymentReceiptEmailDialogProps) {
  const [sending, setSending] = useState(false);
  const [sendCopy, setSendCopy] = useState(false);

  const firstName = customerName.split(" ")[0];
  const today = new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });

  const defaultSubject = `Receipt for payment from ${companyName}  - ${today}`;
  const defaultBody = `Hi ${firstName},

This email has a receipt attached to it for your payment of ${amountFormatted}.

Please keep this email for your reference.

If you have any questions or concerns, please don't hesitate to get in touch with us${companyEmail ? ` at ${companyEmail}` : ""}.

Sincerely,

${companyName}`;

  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(defaultBody);

  // The message is written when the dialog OPENS, from the props it opens with.
  // Collect Payment mounts this with the page, before the payment exists, so
  // text written once at mount emailed the customer "your payment of $0.00"
  // (IP-36). Done during render rather than in an effect so the stale text is
  // never painted. Edits made while it is open are the office's and are kept.
  const [openedWith, setOpenedWith] = useState(open);
  if (open !== openedWith) {
    setOpenedWith(open);
    if (open) {
      setSubject(defaultSubject);
      setBody(defaultBody);
    }
  }

  const handleSend = async () => {
    setSending(true);
    try {
      await onSend(subject, body);
      onOpenChange(false);
    } catch {
      // error handled by parent
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[900px] p-0 gap-0 max-h-[90vh] overflow-hidden">
        <DialogHeader className="p-6 pb-4">
          <DialogTitle className="text-lg font-semibold">
            Payment receipt sent to {customerName}
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col md:flex-row overflow-y-auto max-h-[calc(90vh-140px)]">
          {/* Left: Email composition */}
          <div className="flex-1 px-6 pb-4 space-y-4 min-w-0">
            {/* To field */}
            <div className="flex items-center gap-2">
              <Label className="text-sm text-muted-foreground w-8 shrink-0">To</Label>
              <div className="flex-1 flex items-center gap-2 border border-border rounded-md px-3 py-2 bg-background">
                {customerEmail ? (
                  <Badge variant="secondary" className="gap-1 font-normal">
                    {customerEmail}
                    <X className="h-3 w-3 opacity-50" />
                  </Badge>
                ) : (
                  <span className="text-sm text-muted-foreground">No email on file</span>
                )}
              </div>
              <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </div>

            {/* Subject */}
            <div className="space-y-1.5">
              <Label htmlFor="receipt-subject" className="text-sm text-muted-foreground">Subject</Label>
              <Input
                id="receipt-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="text-sm"
              />
            </div>

            {/* Message */}
            <div className="space-y-1.5">
              <Label htmlFor="receipt-body" className="text-sm text-muted-foreground">Message</Label>
              <Textarea
                id="receipt-body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={10}
                className="text-sm resize-y"
              />
            </div>

            <p className="text-xs text-muted-foreground">
              Your client will see a button to view the schedule and location of their upcoming appointments in their Client Hub
            </p>

            {/* Send me a copy */}
            <div className="flex items-center gap-2">
              <Checkbox
                id="send-copy-receipt"
                checked={sendCopy}
                onCheckedChange={(v) => setSendCopy(!!v)}
              />
              <Label htmlFor="send-copy-receipt" className="text-sm font-normal cursor-pointer">
                Send me a copy
              </Label>
            </div>
          </div>

          {/* Right: Attachments panel */}
          <div className="w-full md:w-[280px] border-t md:border-t-0 md:border-l border-border px-4 py-4 space-y-3 shrink-0 bg-muted/20">
            <h3 className="font-semibold text-sm text-foreground">Attachments</h3>

            {/* Upload zone */}
            <div className="border-2 border-dashed border-border rounded-md p-4 text-center">
              <button className="text-primary text-sm font-medium hover:underline">Upload Files</button>
              <p className="text-xs text-muted-foreground mt-1">
                Select or drag files here to upload
              </p>
            </div>

            {/* Auto-generated receipt PDF */}
            <div className="flex items-center gap-2 p-2 rounded border border-border bg-background">
              <Checkbox id="attach-receipt-pdf" defaultChecked />
              <FileText className="h-5 w-5 text-destructive shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground truncate">
                  receipt.pdf
                </p>
                <p className="text-[10px] text-muted-foreground">0 Bytes</p>
              </div>
            </div>

            <p className="text-[10px] text-muted-foreground">
              You've attached 0.00 MB of the 10.00 MB limit.
            </p>
          </div>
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
            className="gap-1.5 bg-primary hover:bg-primary-hover text-white"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Send Email
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
