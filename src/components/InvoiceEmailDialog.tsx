import { useState } from "react";
import { X, Loader2, Send, FileText, ChevronDown, ChevronUp, MoreHorizontal } from "lucide-react";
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

interface InvoiceEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Receives what the office actually composed.
   *
   * This used to be `() => Promise<void>` — the dialog gathered a subject, a
   * body and an attachment choice, and handed the caller nothing. Every send
   * delivered the stock template while the UI reported the composed message had
   * gone out.
   */
  onSend: (composed: { subject: string; body: string }) => Promise<void>;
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
  const [sendCopy, setSendCopy] = useState(false);

  const firstName = customerName.split(" ")[0];
  const dueLine = dueDate ? ` to be paid by ${dueDate}` : " to be paid by upon receipt";

  const defaultSubject = `Invoice from ${companyName}  - For Services Rendered`;
  const defaultBody = `Hi ${firstName},

Thank you for your recent business with us.

The invoice total is ${totalFormatted}, with ${balanceFormatted}${dueLine}.

If you have any questions or concerns regarding this invoice, please don't hesitate to get in touch with us${companyEmail ? ` at ${companyEmail}` : ""}.

Sincerely,

${companyName}`;

  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(defaultBody);

  // Attachment sections (expandable)
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const toggleSection = (key: string) =>
    setExpandedSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const attachmentSections = [
    { key: "invoice", label: "Invoice attachments", count: 0 },
    { key: "job", label: "Job attachments", count: 0 },
    { key: "quote", label: "Quote attachments", count: 0 },
    { key: "request", label: "Request attachments", count: 0 },
    { key: "client", label: "Client attachments", count: 0 },
  ];

  const handleSend = async () => {
    setSending(true);
    try {
      await onSend({ subject: subject.trim(), body: body.trim() });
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
            Email invoice #{invoiceNumber} to {customerName}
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
              <Label htmlFor="email-subject" className="text-sm text-muted-foreground">Subject</Label>
              <Input
                id="email-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="text-sm"
              />
            </div>

            {/* Body */}
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={12}
              className="text-sm resize-y"
            />

            {/* Send me a copy — not wired up yet.
                The transactional pipeline has no cc/bcc: send-transactional-email
                takes a single recipientEmail. This checkbox did nothing at all,
                so it is disabled and labelled rather than left looking functional.
                Enabling it means adding cc support to the send path. */}
            <div className="flex items-center gap-2">
              <Checkbox id="send-copy" checked={sendCopy} disabled aria-describedby="send-copy-note" />
              <Label htmlFor="send-copy" className="text-sm font-normal text-muted-foreground">
                Send me a copy
              </Label>
              <span id="send-copy-note" className="text-xs text-muted-foreground">(not available yet)</span>
            </div>
          </div>

          {/* Right: Attachments panel */}
          <div className="w-full md:w-[280px] border-t md:border-t-0 md:border-l border-border px-4 py-4 space-y-3 shrink-0 bg-muted/20">
            <h3 className="font-semibold text-sm text-foreground">Attachments</h3>

            {/* Drop zone */}
            <div className="border-2 border-dashed border-border rounded-md p-4 text-center">
              <p className="text-xs text-muted-foreground">
                Drag your files here or{" "}
                <button className="text-primary font-medium hover:underline">Select a File</button>
              </p>
            </div>

            {/* Auto-generated invoice PDF */}
            <div className="flex items-center gap-2 p-2 rounded border border-border bg-background">
              <Checkbox id="attach-pdf" defaultChecked />
              <FileText className="h-5 w-5 text-destructive shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground truncate">
                  invoice_{invoiceNumber}.pdf
                </p>
                <p className="text-[10px] text-muted-foreground">0 Bytes</p>
              </div>
            </div>

            {/* Attachment sections */}
            <div className="space-y-0">
              {attachmentSections.map((section) => (
                <button
                  key={section.key}
                  onClick={() => toggleSection(section.key)}
                  className="w-full flex items-center justify-between py-2.5 border-b border-border text-sm hover:bg-muted/40 rounded px-1 transition-colors"
                >
                  <span className="font-medium text-foreground">{section.label}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground bg-muted rounded-full px-2 py-0.5">
                      {section.count}
                    </span>
                    {expandedSections[section.key] ? (
                      <ChevronUp className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    )}
                  </div>
                </button>
              ))}
            </div>

            <p className="text-[10px] text-muted-foreground">
              You've attached 0.00 MB out of the 10 MB limit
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
