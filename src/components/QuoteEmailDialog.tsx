import { useState } from "react";
import { Copy, Loader2, MailWarning } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";

interface QuoteEmailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerName: string;
  customerEmail: string | null;
  quoteNumber: string;
  /** Records that the quote was sent by hand — it does not send anything. */
  onMarkSent?: () => Promise<void>;
  /** Legacy alias for onMarkSent, kept so existing callers still compile. */
  onSend?: () => Promise<void>;
  /** Unused — kept so existing callers still compile. */
  companyName?: string;
  companyEmail?: string | null;
  totalFormatted?: string;
}

/**
 * There is no quote template in the server-side transactional email registry
 * (only visit-report, invoice-portal-link and the payment templates), so there
 * is nothing to send. This dialog says so instead of quietly flipping the quote
 * to "sent" and pretending an email went out.
 */
export default function QuoteEmailDialog({
  open, onOpenChange,
  customerName, customerEmail, quoteNumber,
  onMarkSent, onSend,
}: QuoteEmailDialogProps) {
  const { toast } = useToast();
  const [marking, setMarking] = useState(false);

  const markSent = onMarkSent || onSend;

  const handleMarkSent = async () => {
    if (!markSent) return;
    setMarking(true);
    try {
      await markSent();
      onOpenChange(false);
    } catch {
      // error handled by parent
    } finally {
      setMarking(false);
    }
  };

  const copyEmail = () => {
    if (!customerEmail) return;
    navigator.clipboard.writeText(customerEmail);
    toast({ title: "Email address copied" });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px] p-0 gap-0">
        <DialogHeader className="p-6 pb-3">
          <DialogTitle className="text-lg font-semibold">
            Email quote #{quoteNumber} to {customerName}
          </DialogTitle>
        </DialogHeader>

        <div className="px-6 pb-5 space-y-4">
          <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40 p-4 space-y-1.5">
            <div className="flex items-center gap-2">
              <MailWarning className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                Quote email isn't set up yet
              </p>
            </div>
            <p className="text-xs text-amber-900/80 dark:text-amber-200/80">
              Swimdata can email invoices and visit reports, but there is no quote email template
              on the server, so nothing would reach {customerName.split(" ")[0]}. This quote has
              not been marked as sent.
            </p>
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">What an owner needs to set up</p>
            <ul className="list-disc pl-4 space-y-1 text-xs text-muted-foreground">
              <li>
                Add a quote template to the transactional email registry
                (<code className="text-[11px]">supabase/functions/_shared/transactional-email-templates</code>).
              </li>
              <li>
                Add a send action that mints a client-portal link for the quote — the client portal
                already serves quotes, so only the send path is missing.
              </li>
            </ul>
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">In the meantime</p>
            <p className="text-xs text-muted-foreground">
              Use Print / PDF to save the quote, send it from your own email, then record it here.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {customerEmail ? (
                <Button variant="outline" size="sm" className="gap-1.5" onClick={copyEmail}>
                  <Copy className="h-3.5 w-3.5" /> {customerEmail}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">No email on file for this customer.</span>
              )}
            </div>
          </div>
        </div>

        <Separator />

        <div className="flex items-center justify-end gap-2 p-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={marking}>
            Close
          </Button>
          {markSent && (
            <Button onClick={handleMarkSent} disabled={marking} className="gap-1.5">
              {marking && <Loader2 className="h-4 w-4 animate-spin" />}
              I sent it myself — mark as sent
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
