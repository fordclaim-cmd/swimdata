import { useState } from "react";
import { X, Loader2, Send, MoreHorizontal } from "lucide-react";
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
import { useToast } from "@/hooks/use-toast";

interface SubscriptionLinkEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerName: string;
  customerEmail: string | null;
  locationName: string;
  checkoutLink: string;
  companyName: string;
  companyEmail?: string | null;
  emailTemplate: string;
}

export default function SubscriptionLinkEmailDialog({
  open, onOpenChange,
  customerName, customerEmail,
  locationName, checkoutLink,
  companyName, companyEmail,
  emailTemplate,
}: SubscriptionLinkEmailDialogProps) {
  const { toast } = useToast();
  const [sending, setSending] = useState(false);
  const [sendCopy, setSendCopy] = useState(false);

  const populatedBody = emailTemplate
    .replace(/\{customer_name\}/g, customerName || "")
    .replace(/\{location_name\}/g, locationName || "")
    .replace(/\{checkout_link\}/g, checkoutLink);

  const defaultSubject = `Monthly Billing Enrollment – ${companyName}`;

  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(populatedBody);

  const handleSend = async () => {
    if (!customerEmail) {
      toast({ title: "No email on file", description: "This customer has no email address.", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      const email = customerEmail;
      const mailtoSubject = encodeURIComponent(subject);
      const mailtoBody = encodeURIComponent(body);
      window.open(`mailto:${email}?subject=${mailtoSubject}&body=${mailtoBody}`, "_blank");
      toast({ title: "Email client opened" });
      onOpenChange(false);
    } catch {
      toast({ title: "Error", description: "Could not open email client.", variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[640px] p-0 gap-0 max-h-[90vh] overflow-hidden">
        <DialogHeader className="p-6 pb-4">
          <DialogTitle className="text-lg font-semibold">
            Email subscription link to {customerName}
          </DialogTitle>
        </DialogHeader>

        <div className="overflow-y-auto max-h-[calc(90vh-140px)]">
          <div className="px-6 pb-4 space-y-4">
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
              <Label htmlFor="sub-email-subject" className="text-sm text-muted-foreground">Subject</Label>
              <Input
                id="sub-email-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="text-sm"
              />
            </div>

            {/* Body */}
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={10}
              className="text-sm resize-y"
            />

            {/* Send me a copy */}
            <div className="flex items-center gap-2">
              <Checkbox
                id="sub-send-copy"
                checked={sendCopy}
                onCheckedChange={(v) => setSendCopy(!!v)}
              />
              <Label htmlFor="sub-send-copy" className="text-sm font-normal cursor-pointer">
                Send me a copy
              </Label>
            </div>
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
            className="gap-1.5"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Send Email
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
