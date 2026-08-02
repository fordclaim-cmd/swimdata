import { useState, useMemo } from "react";
import { X, Loader2, Send } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";

interface QuoteSmsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerName: string;
  customerPhone: string | null;
  quoteNumber: string;
  companyName: string;
  onSent?: () => void | Promise<void>;
}

export default function QuoteSmsDialog({
  open, onOpenChange,
  customerName, customerPhone, quoteNumber, companyName, onSent,
}: QuoteSmsDialogProps) {
  const { toast } = useToast();
  const [sending, setSending] = useState(false);

  const defaultMessage = `Hi ${customerName}, here's your quote from ${companyName} .`;
  const [message, setMessage] = useState(defaultMessage);

  const previewMessage = useMemo(() => {
    return `${message}\n\nView your quote here https://pay.example.com/q/${quoteNumber}`;
  }, [message, quoteNumber]);

  const charCount = message.length;

  const handleSend = async () => {
    if (!customerPhone) {
      toast({ title: "No phone number", description: "This customer has no phone on file.", variant: "destructive" });
      return;
    }
    toast({
      title: "SMS sending isn't configured",
      description: "No SMS provider is connected to this workspace. Nothing was sent. Ask an admin to configure an SMS backend.",
      variant: "destructive",
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[700px] p-0 gap-0">
        <DialogHeader className="p-6 pb-4">
          <DialogTitle className="text-lg font-semibold">
            Send quote #{quoteNumber} to {customerName} as a text message
          </DialogTitle>
        </DialogHeader>

        <div className="px-6 pb-4 space-y-4">
          {/* To field */}
          <div className="flex items-center gap-3">
            <Label className="text-sm text-muted-foreground w-8 shrink-0">To</Label>
            <div className="flex-1 flex items-center gap-2 border border-border rounded-md px-3 py-2 bg-background">
              {customerPhone ? (
                <Badge variant="secondary" className="gap-1 font-normal">
                  {customerPhone}
                  <X className="h-3 w-3 opacity-50" />
                </Badge>
              ) : (
                <span className="text-sm text-muted-foreground">No phone number on file</span>
              )}
              <input
                type="text"
                placeholder="Type or select mobile number"
                className="flex-1 bg-transparent border-none outline-none text-sm placeholder:text-muted-foreground/50"
              />
            </div>
          </div>

          {/* Message + Preview side by side */}
          <div className="flex gap-4">
            <div className="flex-1 space-y-1.5">
              <Label className="text-sm text-muted-foreground">Message</Label>
              <Textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={6}
                className="text-sm resize-y"
              />
              <div className="flex items-center justify-between">
                <button className="text-xs text-primary hover:underline font-medium">
                  Customize your default templates
                </button>
                <span className="text-xs text-muted-foreground">{charCount}</span>
              </div>
            </div>

            <div className="flex-1 flex flex-col gap-2">
              <div className="bg-muted rounded-xl rounded-tr-sm p-3 text-sm whitespace-pre-wrap text-foreground">
                {previewMessage}
              </div>
              <p className="text-xs text-muted-foreground">
                Your client can view the schedule and location of their upcoming appointments in their Client Hub.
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
            disabled
            title="SMS sending isn't configured"
            className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Send
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
