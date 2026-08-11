import { Copy, MessageSquareOff } from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";

interface InvoiceSmsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerName: string;
  customerPhone: string | null;
  invoiceNumber: string;
  companyName: string;
  totalFormatted: string;
}

/**
 * No outbound SMS path exists in this workspace — the OpenPhone integration is
 * inbound only (webhook + backfill). Rather than show a composer behind a
 * permanently disabled Send button, this explains what is missing.
 */
export default function InvoiceSmsDialog({
  open, onOpenChange,
  customerName, customerPhone, invoiceNumber,
}: InvoiceSmsDialogProps) {
  const { toast } = useToast();

  const copyPhone = () => {
    if (!customerPhone) return;
    navigator.clipboard.writeText(customerPhone);
    toast({ title: "Phone number copied" });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px] p-0 gap-0">
        <DialogHeader className="p-6 pb-3">
          <DialogTitle className="text-lg font-semibold">
            Text invoice #{invoiceNumber} to {customerName}
          </DialogTitle>
        </DialogHeader>

        <div className="px-6 pb-5 space-y-4">
          <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40 p-4 space-y-1.5">
            <div className="flex items-center gap-2">
              <MessageSquareOff className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                Text messaging isn't set up yet
              </p>
            </div>
            <p className="text-xs text-amber-900/80 dark:text-amber-200/80">
              Swimdata can receive texts through OpenPhone, but nothing can be sent from here yet.
            </p>
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">What an owner needs to set up</p>
            <ul className="list-disc pl-4 space-y-1 text-xs text-muted-foreground">
              <li>An SMS provider account with a number approved for business messaging.</li>
              <li>The provider's API key stored as a Supabase secret.</li>
              <li>An outbound send function, plus a public pay link to put in the message.</li>
            </ul>
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">In the meantime</p>
            <p className="text-xs text-muted-foreground">
              Email the invoice instead — that path works and includes a Pay Invoice button. Or text{" "}
              {customerName.split(" ")[0]} from your own phone.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {customerPhone ? (
                <Button variant="outline" size="sm" className="gap-1.5" onClick={copyPhone}>
                  <Copy className="h-3.5 w-3.5" /> {customerPhone}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">No phone number on file for this customer.</span>
              )}
            </div>
          </div>
        </div>

        <Separator />

        <div className="flex items-center justify-end gap-2 p-4">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
