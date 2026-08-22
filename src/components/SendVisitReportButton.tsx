import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { Loader2, Mail, Info, FileText } from "lucide-react";

interface Props {
  visitId: string;
  optedIn: boolean;
  customerEmail: string | null;
}

export default function SendVisitReportButton({
  visitId,
  optedIn,
  customerEmail,
}: Props) {
  const [open, setOpen] = useState(false);
  const [recipient, setRecipient] = useState(customerEmail || "");
  const [sending, setSending] = useState(false);
  const [drafting, setDrafting] = useState(false);

  if (!optedIn && !customerEmail) {
    // Show nothing if pool isn't opted in and we have no email
    return (
      <div className="mt-3 rounded-lg border border-dashed border-border bg-muted/30 p-3 text-xs text-muted-foreground inline-flex items-start gap-2">
        <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
        <span>
          Visit reports aren't enabled for this pool. Turn on "Send visit
          reports" on the pool to email summaries to the customer.
        </span>
      </div>
    );
  }

  const send = async () => {
    if (!recipient.trim() || !/^.+@.+\..+$/.test(recipient.trim())) {
      toast.error("Please enter a valid email address");
      return;
    }
    setSending(true);
    const { data, error } = await supabase.functions.invoke(
      "send-visit-report",
      { body: { visit_id: visitId, recipient_email: recipient.trim() } }
    );
    setSending(false);
    if (error || (data as any)?.error) {
      toast.error("Could not send report", {
        description: (data as any)?.error || error?.message,
      });
      return;
    }
    toast.success("Visit report sent", {
      description: `Email queued for ${recipient.trim()}`,
    });
    setOpen(false);
  };

  const createDraft = async () => {
    setDrafting(true);
    const { data, error } = await supabase.functions.invoke(
      "create-visit-report-draft",
      { body: { visit_id: visitId } }
    );
    setDrafting(false);
    if (error || (data as any)?.error) {
      toast.error("Could not create draft", {
        description: (data as any)?.error || error?.message,
      });
      return;
    }
    if ((data as any)?.existed) {
      toast.info("A draft already exists for this visit", {
        description: "Find it under Customer Reports → Drafts.",
      });
      return;
    }
    toast.success("Draft created", {
      description: "Review and send it from Customer Reports → Drafts.",
    });
  };

  return (
    <>
      <div className="mt-3 flex items-center gap-2 flex-wrap">
        <Button
          size="sm"
          variant="outline"
          onClick={createDraft}
          disabled={!optedIn || drafting}
          title={!optedIn ? "Enable visit reports for this pool first" : undefined}
        >
          {drafting ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <FileText className="h-4 w-4 mr-2" strokeWidth={2.5} />
          )}
          Create Draft for Review
        </Button>
        <Button
          size="sm"
          variant="default"
          onClick={() => setOpen(true)}
          disabled={!optedIn}
          title={!optedIn ? "Enable visit reports for this pool first" : undefined}
        >
          <Mail className="h-4 w-4 mr-2" strokeWidth={2.5} />
          Send Visit Report to Customer
        </Button>
        {!optedIn && (
          <span className="text-[11px] text-amber-600 font-medium inline-flex items-center gap-1">
            <Info className="h-3 w-3" /> Pool is not opted in
          </span>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Send Visit Report</DialogTitle>
            <DialogDescription>
              The customer will receive a branded email with the service date,
              the technician's notes, and the photos taken on that visit.
              Wording adjusts automatically for past service days.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label className="text-xs">Recipient email</Label>
            <Input
              type="email"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder="customer@example.com"
            />
            {!customerEmail && (
              <p className="text-[11px] text-amber-600">
                No email on file for this customer — the address you enter here
                is one-time only and won't be saved to the profile.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={sending}>
              Cancel
            </Button>
            <Button onClick={send} disabled={sending}>
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Mail className="h-4 w-4 mr-2" strokeWidth={2.5} />
              )}
              Send Report
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}