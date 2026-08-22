import { useState, useEffect } from "react";
import { Loader2, Send } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { FunctionsHttpError } from "@supabase/supabase-js";

interface InvoiceSmsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerName: string;
  customerPhone: string | null;
  invoiceNumber: string;
  companyName: string;
  totalFormatted: string;
  invoiceId?: string | null;
  onSent?: () => void | Promise<void>;
}

export default function InvoiceSmsDialog({
  open, onOpenChange,
  customerName, customerPhone, invoiceNumber,
  companyName, totalFormatted, invoiceId, onSent,
}: InvoiceSmsDialogProps) {
  const [sending, setSending] = useState(false);
  const firstName = customerName.split(" ")[0];
  const defaultMessage = `Hi ${firstName}, friendly reminder about your invoice from ${companyName} for ${totalFormatted}.`;
  const [message, setMessage] = useState(defaultMessage);

  useEffect(() => {
    if (open) setMessage(defaultMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customerName, companyName, totalFormatted]);

  const previewMessage = `${message}\n\n[secure link to view and pay]`;

  const handleSend = async () => {
    if (!customerPhone) {
      toast.error("No phone number", { description: "This customer has no phone on file." });
      return;
    }
    if (!invoiceId) {
      toast.error("Save the invoice first", { description: "The invoice must be saved before it can be texted." });
      return;
    }
    if (!message.trim()) {
      toast.error("Message is empty");
      return;
    }
    setSending(true);
    try {
      const { data, error } = await supabase.functions.invoke("send-document-sms", {
        body: {
          doc_type: "invoice",
          doc_id: invoiceId,
          message: message.trim(),
          phone: customerPhone,
          origin: window.location.origin,
        },
      });
      if (error) {
        const details = error instanceof FunctionsHttpError
          ? await error.context.text()
          : error.message;
        let msg = details;
        try { msg = JSON.parse(details)?.error || details; } catch { /* raw */ }
        throw new Error(msg);
      }
      if (data?.error) throw new Error(data.error);
      toast.success("Text message sent", { description: `Sent to ${customerPhone}` });
      await onSent?.();
      onOpenChange(false);
    } catch (e: any) {
      toast.error("Could not send text", { description: e.message });
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[700px] p-0 gap-0">
        <DialogHeader className="p-6 pb-4">
          <DialogTitle className="text-lg font-semibold">
            Send invoice #{invoiceNumber} to {customerName} as a text message
          </DialogTitle>
        </DialogHeader>

        <div className="px-6 pb-4 space-y-4">
          <div className="flex items-center gap-3">
            <Label className="text-sm text-muted-foreground w-8 shrink-0">To</Label>
            <div className="flex-1 flex items-center gap-2 border border-border rounded-md px-3 py-2 bg-background">
              {customerPhone ? (
                <Badge variant="secondary" className="gap-1 font-normal">{customerPhone}</Badge>
              ) : (
                <span className="text-sm text-muted-foreground">No phone number on file</span>
              )}
            </div>
          </div>

          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 space-y-1.5">
              <Label className="text-sm text-muted-foreground">Message</Label>
              <Textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={6}
                className="text-sm resize-y"
              />
              <div className="flex items-center justify-end">
                <span className="text-xs text-muted-foreground">{message.length}</span>
              </div>
            </div>

            <div className="flex-1 flex flex-col gap-2">
              <div className="bg-muted rounded-xl rounded-tr-sm p-3 text-sm whitespace-pre-wrap text-foreground">
                {previewMessage}
              </div>
              <p className="text-xs text-muted-foreground">
                A secure link to view and pay the invoice is added automatically.
              </p>
            </div>
          </div>
        </div>

        <Separator />

        <div className="flex items-center justify-end gap-2 p-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>
            Cancel
          </Button>
          <Button
            onClick={handleSend}
            disabled={sending || !customerPhone || !invoiceId}
            className="gap-1.5"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Send
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
