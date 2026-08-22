import { useState } from "react";
import { productPrice } from "@/hooks/use-products-services";
import { Loader2, Send, Plus, Trash2, Copy, Mail, MessageSquare, CheckCircle2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import ProductServicePicker from "@/components/ProductServicePicker";
import { logActivity } from "@/lib/activity-log";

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
  const [paymentOptions, setPaymentOptions] = useState<"both" | "card" | "ach">("both");
  const [achDiscountPct, setAchDiscountPct] = useState<number>(2);
  const [generating, setGenerating] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [cardUrl, setCardUrl] = useState<string | null>(null);
  const [achUrl, setAchUrl] = useState<string | null>(null);

  const total = items.reduce((s, i) => s + (Number(i.unit_amount) || 0), 0);
  const achTotal = paymentOptions === "card" ? total : total * (1 - achDiscountPct / 100);

  const resetLinks = () => {
    setCheckoutUrl(null);
    setCardUrl(null);
    setAchUrl(null);
  };

  const updateItem = (idx: number, patch: Partial<LineItem>) => {
    setItems((arr) => arr.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
    resetLinks();
  };
  const removeItem = (idx: number) => { setItems((arr) => arr.filter((_, i) => i !== idx)); resetLinks(); };
  const addBlank = () => setItems((arr) => [...arr, { name: "", unit_amount: 0 }]);

  const handleGenerateAndSend = async () => {
    const validItems = items.filter((i) => i.name.trim() && Number(i.unit_amount) > 0);
    if (validItems.length === 0) {
      toast.error("Add at least one valid line item (name + price > 0)");
      return;
    }
    if ((channel === "email" || channel === "both") && !leadEmail) {
      toast.error("No email on file");
      return;
    }
    if ((channel === "sms" || channel === "both") && !leadPhone) {
      toast.error("No phone on file");
      return;
    }

    setGenerating(true);
    try {
      let card = cardUrl;
      let ach = achUrl;
      if (!card && !ach) {
        const { data, error } = await supabase.functions.invoke("manage-invoices", {
          body: {
            action: "create_lead_autopay_link",
            lead_id: leadId,
            payment_options: paymentOptions,
            ach_discount_pct: paymentOptions === "card" ? 0 : achDiscountPct,
            items: validItems.map((i) => ({ name: i.name.trim(), unit_amount: Number(i.unit_amount) })),
          },
        });
        if (error) throw error;
        card = (data as any)?.card_checkout_url ?? null;
        ach = (data as any)?.ach_checkout_url ?? null;
        const primary = card || ach;
        if (!primary) throw new Error("No checkout link returned");
        setCardUrl(card);
        setAchUrl(ach);
        setCheckoutUrl(primary);
      }

      const { data: sendData, error: sendError } = await supabase.functions.invoke(
        "send-autopay-link",
        {
          body: {
            customer_id: leadId,
            checkout_url: card || ach,
            card_checkout_url: card,
            ach_checkout_url: ach,
            ach_discount_pct: paymentOptions === "card" ? 0 : achDiscountPct,
            ach_total: Number(achTotal.toFixed(2)),
            channel,
            items: validItems.map((i) => ({ name: i.name.trim(), unit_amount: Number(i.unit_amount) })),
            origin: window.location.origin,
          },
        }
      );
      if (sendError) throw sendError;
      if ((sendData as any)?.error) throw new Error((sendData as any).error);

      logActivity({
        action: "sent",
        entityType: "subscription_link",
        entityId: leadId,
        entityLabel: `Autopay link — $${total.toFixed(2)}/mo via ${channel}`,
        metadata: { amount: total, channel, payment_options: paymentOptions, ach_discount_pct: achDiscountPct },
      });
      toast.success(
        channel === "sms"
          ? "Autopay link texted"
          : channel === "both"
          ? "Autopay link emailed and texted"
          : "Autopay link emailed"
      );
    } catch (e: any) {
      console.error(e);
      toast.error(e.message || "Failed to send autopay link");
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async (url: string) => {
    await navigator.clipboard.writeText(url);
    toast.success("Link copied");
  };



  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) resetLinks(); }}>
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
                    { name: p.name, unit_amount: productPrice(p) },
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

          {/* Payment options */}
          <div className="space-y-2">
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Payment options offered
            </Label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { id: "both", label: "Card + Bank" },
                { id: "card", label: "Card only" },
                { id: "ach", label: "Bank only" },
              ] as const).map((opt) => {
                const active = paymentOptions === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => { setPaymentOptions(opt.id); resetLinks(); }}
                    className={`py-2.5 rounded-lg border text-xs font-medium transition-colors ${
                      active
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-card text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {paymentOptions !== "card" && (
              <div className="flex items-center gap-2">
                <Label className="text-xs text-muted-foreground whitespace-nowrap">Bank (ACH) discount</Label>
                <div className="relative w-24">
                  <Input
                    type="number"
                    min={0}
                    max={50}
                    step="0.5"
                    value={achDiscountPct}
                    onChange={(e) => { setAchDiscountPct(Math.max(0, Math.min(50, parseFloat(e.target.value) || 0))); resetLinks(); }}
                    className="h-9 text-sm pr-6"
                  />
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-lg bg-muted/50 px-3 py-2 space-y-1">
            {paymentOptions !== "ach" && (
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-muted-foreground">Credit card</span>
                <span className="text-base font-bold text-foreground">${total.toFixed(2)}/mo</span>
              </div>
            )}
            {paymentOptions !== "card" && (
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-muted-foreground">
                  Bank / ACH{achDiscountPct > 0 ? ` (${achDiscountPct}% off)` : ""}
                </span>
                <span className="text-base font-bold text-foreground">${achTotal.toFixed(2)}/mo</span>
              </div>
            )}
          </div>

          {paymentOptions !== "card" && (
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground space-y-1">
              <p>
                <span className="font-semibold text-foreground">Bank debit compliance:</span> the client
                accepts the ACH authorization on the secure Stripe page and Stripe emails them a copy —
                no separate form or signature needed. A billing email is required for bank enrollment.
              </p>
              <p>
                Never take routing or account numbers by phone or on a work order — phone-authorized
                debits are not permitted for recurring billing. Always send this link.
              </p>
            </div>
          )}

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
                <CheckCircle2 className="h-4 w-4" /> Links ready
              </div>
              {([
                { label: "Bank / ACH", url: achUrl },
                { label: "Credit card", url: cardUrl },
              ] as const)
                .filter((l) => l.url)
                .map((l) => (
                  <div key={l.label} className="space-y-1">
                    <p className="text-[11px] font-medium text-muted-foreground">{l.label}</p>
                    <div className="flex items-center gap-2">
                      <Input value={l.url!} readOnly className="h-8 text-xs" />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleCopy(l.url!)}
                        className="gap-1.5 shrink-0"
                      >
                        <Copy className="h-3.5 w-3.5" /> Copy
                      </Button>
                    </div>
                  </div>
                ))}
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