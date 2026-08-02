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

interface QuoteEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSend: () => Promise<void>;
  customerName: string;
  customerEmail: string | null;
  quoteNumber: string;
  companyName: string;
  companyEmail?: string | null;
  totalFormatted: string;
}

export default function QuoteEmailDialog({
  open, onOpenChange, onSend,
  customerName, customerEmail, quoteNumber,
  companyName, companyEmail, totalFormatted,
}: QuoteEmailDialogProps) {
  const [sending, setSending] = useState(false);
  const [sendCopy, setSendCopy] = useState(false);

  const firstName = customerName.split(" ")[0];
  const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  const defaultSubject = `Quote from ${companyName}  - ${today}`;
  const defaultBody = `Hi ${firstName},

Thank you for asking us to quote on your project.

The quote total is ${totalFormatted} as of ${today}.

If you have any questions or concerns regarding this quote, please don't hesitate to get in touch with us${companyEmail ? ` at ${companyEmail}` : ""}.

Sincerely,

${companyName}`;

  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(defaultBody);

  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const toggleSection = (key: string) =>
    setExpandedSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const handleSend = async () => {
    setSending(true);
    try {
      await onSend();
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
            Email quote #{quoteNumber} to {customerName}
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
              <Label htmlFor="quote-email-subject" className="text-sm text-muted-foreground">Subject</Label>
              <Input
                id="quote-email-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="text-sm"
              />
            </div>

            {/* Message */}
            <div className="space-y-1.5">
              <Label className="text-sm text-muted-foreground">Message</Label>
              <Textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={12}
                className="text-sm resize-y"
              />
            </div>

            <p className="text-xs text-muted-foreground">
              Your client will see a button to view the schedule and location of their upcoming appointments in their Client Hub
            </p>

            {/* Send me a copy */}
            <div className="flex items-center gap-2">
              <Checkbox
                id="quote-send-copy"
                checked={sendCopy}
                onCheckedChange={(v) => setSendCopy(!!v)}
              />
              <Label htmlFor="quote-send-copy" className="text-sm font-normal cursor-pointer">
                Send me a copy
              </Label>
            </div>
          </div>

          {/* Right: Attachments panel */}
          <div className="w-full md:w-[280px] border-t md:border-t-0 md:border-l border-border px-4 py-4 space-y-3 shrink-0 bg-muted/20">
            <h3 className="font-semibold text-sm text-foreground">Attachments</h3>

            {/* Upload area */}
            <div className="border-2 border-dashed border-border rounded-md p-4 text-center">
              <Button variant="outline" size="sm" className="mb-1">Upload Files</Button>
              <p className="text-xs text-muted-foreground">
                Select or drag files here to upload
              </p>
            </div>

            {/* Auto-generated quote PDF */}
            <div className="flex items-center gap-2 p-2 rounded border border-border bg-background">
              <Checkbox id="attach-quote-pdf" defaultChecked />
              <FileText className="h-5 w-5 text-destructive shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground truncate">
                  quote_{quoteNumber}.pdf
                </p>
                <p className="text-[10px] text-muted-foreground">0 Bytes</p>
              </div>
            </div>

            {/* Client attachments */}
            <button
              onClick={() => toggleSection("client")}
              className="w-full flex items-center justify-between py-2.5 border-b border-border text-sm hover:bg-muted/40 rounded px-1 transition-colors"
            >
              <span className="font-medium text-foreground">Client attachments</span>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground bg-muted rounded-full px-2 py-0.5">0</span>
                {expandedSections.client ? (
                  <ChevronUp className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                )}
              </div>
            </button>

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
