import { useState } from "react";
import { Loader2, Send, Plus, Trash2, Copy, Mail, MessageSquare, CheckCircle2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import ProductServicePicker from "@/components/ProductServicePicker";

interface LineItem {
  name: string;
  unit_amount: number;
}

interface AutopayLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  leadId: string;
  leadName: string;
  leadEmail: string | null;
  leadPhone: string | null;
  companyName?: string;
}

export default function AutopayLinkDialog({
  open,
  onOpenChange,
  leadId,
  leadName,
  leadEmail,
  leadPhone,
  companyName = "us",
}: AutopayLinkDialogProps) {
  const [items, setItems] = useState<LineItem[]>([
    { name: "Pool Cleaning - Weekly", unit_amount: 150 },
  ]);
  const [channel, setChannel] = useState<"email" | "sms" | "both">(
    leadEmail ? "email" : leadPhone ? "sms" : "email"
  );
  const [generating, setGenerating] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);

  const total = items.reduce((s, i) => s + (Number(i.unit_amount) || 0), 0);

  const updateItem = (idx: number, patch: Partial<LineItem>) => {
    setItems((arr) => arr.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };
  const removeItem = (idx: number) => setItems((arr) => arr.filter((_, i) => i !== idx));
  const addBlank = () => setItems((arr) => [...arr, { name: "", unit_amount: 0 }]);

  const buildMessages = (url: string) => {
    const lines = items.map((i) => `• ${i.name} — $${Number(i.unit_amount).toFixed(2)}/mo`).join("\n");
    const emailSubject = `Set up Autopay with ${companyName}`;
    const emailBody =
      `Hi ${leadName.split(" ")[0] || "there"},\n\n` +
      `Here's a secure link to enroll in monthly autopay:\n\n${url}\n\n` +
      `Plan:\n${lines}\n\nTotal: $${total.toFixed(2)}/month\n\n` +
      `Thanks!\n${companyName}`;
    const smsBody =
      `Hi ${leadName.split(" ")[0] || "there"}, enroll in autopay with ${companyName} ($${total.toFixed(2)}/mo): ${url}`;
    return { emailSubject, emailBody, smsBody };
  };

  const handleGenerateAndSend = async () => {
    const validItems = items.filter((i) => i.name.trim() && Number(i.unit_amount) > 0);
    if (validItems.length === 0) {
      toast.error("Add at least one valid line item (name + price > 0)");
      return;
    }
    if ((channel === "email" || channel === "both") && !leadEmail) {
      toast.error("Lead has no email on file");
      return;
    }
    if ((channel === "sms" || channel === "both") && !leadPhone) {
      toast.error("Lead has no phone on file");
      return;
    }

    setGenerating(true);
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: {
          action: "create_lead_autopay_link",
          lead_id: leadId,
          items: validItems.map((i) => ({ name: i.name.trim(), unit_amount: Number(i.unit_amount) })),
        },
      });
      if (error) throw error;
      const url = (data as any)?.checkout_url;
      if (!url) throw new Error("No checkout link returned");
      setCheckoutUrl(url);

      const { emailSubject, emailBody, smsBody } = buildMessages(url);

      if (channel === "email" || channel === "both") {
        window.open(
          `mailto:${leadEmail}?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`,
          "_blank"
        );
      }
      if (channel === "sms" || channel === "both") {
        const phoneDigits = (leadPhone || "").replace(/[^\d+]/g, "");
        // small delay so both windows can open
        setTimeout(() => {
          window.open(`sms:${phoneDigits}?&body=${encodeURIComponent(smsBody)}`, "_blank");
        }, channel === "both" ? 400 : 0);
      }
      toast.success("Autopay link generated");
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to create autopay link");
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async () => {
    if (!checkoutUrl) return;
    await navigator.clipboard.writeText(checkoutUrl);
    toast.success("Link copied");
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setCheckoutUrl(null); }}>
      <DialogContent className="sm:max-w-[560px] p-0 gap-0 max-h-[90vh] overflow-hidden">
        <DialogHeader className="p-5 pb-3">
          <DialogTitle className="text-base font-semibold">
            Send Autopay Setup Link
          </DialogTitle>
          <p className="text-xs text-muted-foreground">
            One-click monthly billing enrollment for {leadName}
          </p>
        </DialogHeader>

        <div className="overflow-y-auto px-5 pb-4 space-y-4 max-h-[calc(90vh-180px)]">
          {/* Line items */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Products & Services
              </Label>
              <ProductServicePicker
                onSelect={(p) =>
                  setItems((arr) => [
                    ...arr,
                    { name: p.name, unit_amount: Number(p.unit_cost) || 0 },
                  ])
                }
              />
            </div>
            <div className="space-y-2">
              {items.map((it, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    value={it.name}
                    onChange={(e) => updateItem(idx, { name: e.target.value })}
                    placeholder="Service name"
                    className="flex-1 h-9 text-sm"
                  />
                  <div className="relative w-28">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">$</span>
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      value={it.unit_amount}
                      onChange={(e) => updateItem(idx, { unit_amount: parseFloat(e.target.value) || 0 })}
                      className="h-9 text-sm pl-5"
                    />
                  </div>
                  <span className="text-xs text-muted-foreground">/mo</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-muted-foreground hover:text-destructive"
                    onClick={() => removeItem(idx)}
                    disabled={items.length === 1}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
            <Button type="button" variant="outline" size="sm" onClick={addBlank} className="gap-1.5">
              <Plus className="h-3.5 w-3.5" /> Add line
            </Button>
          </div>

          <div className="flex items-center justify-between bg-muted/50 rounded-lg px-3 py-2">
            <span className="text-sm font-medium text-muted-foreground">Total monthly</span>
            <span className="text-base font-bold text-foreground">${total.toFixed(2)}/mo</span>
          </div>

          {/* Delivery channel */}
          <div className="space-y-2">
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Send via
            </Label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { id: "email", label: "Email", icon: Mail, disabled: !leadEmail },
                { id: "sms", label: "Text", icon: MessageSquare, disabled: !leadPhone },
                { id: "both", label: "Both", icon: Send, disabled: !leadEmail || !leadPhone },
              ] as const).map((opt) => {
                const Icon = opt.icon;
                const active = channel === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={opt.disabled}
                    onClick={() => setChannel(opt.id)}
                    className={`flex flex-col items-center gap-1 py-2.5 rounded-lg border text-xs font-medium transition-colors ${
                      active
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-card text-muted-foreground hover:bg-muted"
                    } ${opt.disabled ? "opacity-40 cursor-not-allowed" : ""}`}
                  >
                    <Icon className="h-4 w-4" />
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {!leadEmail && <p className="text-[11px] text-muted-foreground">No email on file</p>}
            {!leadPhone && <p className="text-[11px] text-muted-foreground">No phone on file</p>}
          </div>

          {checkoutUrl && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 space-y-2">
              <div className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400 font-medium">
                <CheckCircle2 className="h-4 w-4" /> Link ready
              </div>
              <div className="flex items-center gap-2">
                <Input value={checkoutUrl} readOnly className="h-8 text-xs" />
                <Button type="button" variant="outline" size="sm" onClick={handleCopy} className="gap-1.5 shrink-0">
                  <Copy className="h-3.5 w-3.5" /> Copy
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                When the client completes checkout, this lead will automatically convert to a client.
              </p>
            </div>
          )}
        </div>

        <Separator />
        <div className="flex items-center justify-end gap-2 p-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={generating}>
            Close
          </Button>
          <Button onClick={handleGenerateAndSend} disabled={generating} className="gap-1.5">
            {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {checkoutUrl ? "Resend" : "Generate & Send"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}