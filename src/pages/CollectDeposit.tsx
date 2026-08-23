import { useState } from "react";
import { logActivity } from "@/lib/activity-log";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, Navigate } from "react-router-dom";
import { ArrowLeft, CreditCard, Building, Info, Loader2, Banknote, CircleDollarSign, FileCheck, Smartphone, Wallet, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import PaymentReceiptEmailDialog from "@/components/PaymentReceiptEmailDialog";
import { DEFAULT_COMPANY_NAME } from "@/lib/company";

export default function CollectDeposit() {
  const { id } = useParams<{ id: string }>();
  const { isAdmin, isManager } = useAuth();
  const canAccess = isAdmin || isManager;
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [paymentMethod, setPaymentMethod] = useState("ach");
  const [charging, setCharging] = useState(false);
  const [enteredAmount, setEnteredAmount] = useState<number | null>(null);
  const [receiptDialogOpen, setReceiptDialogOpen] = useState(false);
  const [savedInvoice, setSavedInvoice] = useState<{ id: string; invoice_number: number } | null>(null);

  const { data: quote, isLoading } = useQuery({
    queryKey: ["quote", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("quotes")
        .select("*, customers(name, email, phone, address, city, state, zip), locations(name, address, city, state, zip)")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data as any;
    },
    enabled: canAccess && !!id,
  });

  const { data: companySettings } = useQuery({
    queryKey: ["company-settings"],
    queryFn: async () => {
      const { data, error } = await supabase.from("company_settings").select("*").single();
      if (error) throw error;
      return data;
    },
    staleTime: 1000 * 60 * 10,
    enabled: canAccess,
  });

  if (!canAccess) return <Navigate to="/home" replace />;

  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!quote) {
    return <div className="text-center py-20 text-muted-foreground">Quote not found</div>;
  }

  const formatCents = (cents: number) =>
    `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

  const depositMode = quote.deposit_mode || "none";
  const depositType = quote.deposit_type || "percent";
  const depositValue = Number(quote.deposit_value || 0);
  const depositAmountCents =
    depositMode === "deposit" && depositValue > 0
      ? depositType === "percent"
        ? Math.round(quote.amount_total * depositValue / 100)
        : Math.round(depositValue * 100)
      : 0;

  // When no deposit is configured this screen collects the FULL quote total —
  // it must not be labelled as a "required deposit".
  const hasConfiguredDeposit = depositAmountCents > 0;
  const displayDepositCents = hasConfiguredDeposit ? depositAmountCents : quote.amount_total;
  const outstandingCents = displayDepositCents;
  const chargeAmountCents = enteredAmount !== null ? Math.round(enteredAmount * 100) : displayDepositCents;

  // Credit-card surcharge — configurable in Admin → Settings; applies to card payments only
  const CC_SURCHARGE_PCT = Number((companySettings as any)?.cc_surcharge_pct ?? 3) / 100;
  const surchargePctLabel = (CC_SURCHARGE_PCT * 100).toFixed(2).replace(/\.?0+$/, "");
  const isCardMethod = paymentMethod === "card" || paymentMethod === "record_card";
  const surchargeCents = isCardMethod ? Math.round(chargeAmountCents * CC_SURCHARGE_PCT) : 0;
  const totalWithSurchargeCents = chargeAmountCents + surchargeCents;

  const quoteNumber = id?.slice(0, 8).toUpperCase() || "";
  const customerName = quote.customers?.name || "Customer";
  const propertyAddress = quote.locations
    ? `${quote.locations.address}${quote.locations.city ? `, ${quote.locations.city}` : ""}${quote.locations.state ? `, ${quote.locations.state}` : ""} ${quote.locations.zip || ""}`
    : quote.customers?.address || "—";
  const billingAddress = quote.customers
    ? `${quote.customers.address || ""}${quote.customers.city ? `\n${quote.customers.city}` : ""}${quote.customers.state ? `, ${quote.customers.state}` : ""} ${quote.customers.zip || ""}`
    : "";

  const isStripeMethod = (paymentMethod === "card" || paymentMethod === "ach");

  const validateAmount = () => {
    if (chargeAmountCents <= 0) {
      toast({ title: "Invalid amount", description: "Enter a valid payment amount.", variant: "destructive" });
      return false;
    }
    if (chargeAmountCents > quote.amount_total) {
      toast({ title: "Amount exceeds total", description: "Payment cannot exceed the quote total.", variant: "destructive" });
      return false;
    }
    return true;
  };

  const handleStripeCharge = async () => {
    if (!validateAmount()) return;
    setCharging(true);
    try {
      const { data, error } = await supabase.functions.invoke("collect-deposit", {
        body: {
          quote_id: id,
          amount_cents: chargeAmountCents,
          customer_email: quote.customers?.email || null,
          customer_name: customerName,
          description: `Deposit for Quote #${quoteNumber}`,
          payment_method_type: paymentMethod === "ach" ? "us_bank_account" : "card",
        },
      });
      if (error) throw error;
      if (data?.url) {
        window.open(data.url, "_blank");
        toast({ title: "Checkout opened", description: `A Stripe ${paymentMethod === "ach" ? "ACH bank payment" : "card payment"} checkout has been opened.` });
      } else {
        throw new Error("No checkout URL returned");
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setCharging(false);
    }
  };

  const handleManualPayment = async (emailReceipt: boolean) => {
    if (!validateAmount()) return;
    setCharging(true);
    try {
      // Create an invoice for this deposit
      const { data: invoice, error: invoiceErr } = await supabase.from("invoices").insert({
        customer_id: quote.customer_id,
        property_id: quote.property_id,
        amount_due: totalWithSurchargeCents,
        amount_paid: totalWithSurchargeCents,
        status: "paid",
        paid_at: new Date().toISOString(),
        issued_at: new Date().toISOString(),
        description: `Deposit for Quote #${quoteNumber}`,
        notes: `Manual payment via ${paymentMethodLabel(paymentMethod)}`,
        created_by: (await supabase.auth.getUser()).data.user?.id,
      }).select("id, invoice_number").single();

      if (invoiceErr) throw invoiceErr;

      // Add line item
      await supabase.from("invoice_line_items").insert({
        invoice_id: invoice.id,
        description: `Deposit for Quote #${quoteNumber}`,
        quantity: 1,
        unit_amount: chargeAmountCents,
        amount: chargeAmountCents,
      });

      // Add credit-card surcharge as a separate line item when applicable
      if (surchargeCents > 0) {
        await supabase.from("invoice_line_items").insert({
          invoice_id: invoice.id,
          description: `Credit Card Processing Fee (${surchargePctLabel}%)`,
          quantity: 1,
          unit_amount: surchargeCents,
          amount: surchargeCents,
        });
      }

      // Invoices carry no quote_id, so the quote row itself is the ledger for
      // how much deposit has been collected. Credit it once the invoice is
      // complete, and fail loudly — a silent miss shows the quote as unpaid.
      const { error: depositErr } = await supabase
        .from("quotes")
        .update({ deposit_paid_cents: Number(quote.deposit_paid_cents || 0) + totalWithSurchargeCents })
        .eq("id", id!);
      if (depositErr) throw depositErr;

      if (emailReceipt) {
        // Save invoice reference and open email dialog
        setSavedInvoice(invoice);
        setReceiptDialogOpen(true);
        toast({ title: "Payment recorded", description: `Payment of ${formatCents(chargeAmountCents)} saved as Invoice #${invoice.invoice_number}.` });
        logActivity({ action: "created", entityType: "invoice", entityId: invoice.id, entityLabel: `Deposit Invoice #${invoice.invoice_number}`, metadata: { deposit: true, amount: chargeAmountCents } });
      } else {
        toast({
          title: "Payment recorded",
          description: `Payment of ${formatCents(chargeAmountCents)} saved as Invoice #${invoice.invoice_number}.`,
        });
        logActivity({ action: "created", entityType: "invoice", entityId: invoice.id, entityLabel: `Deposit Invoice #${invoice.invoice_number}`, metadata: { deposit: true, amount: chargeAmountCents } });
        // Refresh deposit data before QuoteDetail renders — otherwise it shows
        // a stale (pre-payment) deposit balance from the fresh cache entry.
        await queryClient.invalidateQueries({ queryKey: ["quote", id] });
        navigate(`/quotes/${id}`);
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setCharging(false);
    }
  };

  const handleSendReceipt = async (subject: string, body: string) => {
    if (!quote.customers?.email) throw new Error("No customer email");
    // rpc returns {data, error} rather than throwing — check it, or a failed
    // queue insert still reports "Receipt email sent".
    const { error: rpcError } = await supabase.rpc("enqueue_email", {
      queue_name: "email_queue",
      payload: {
        to: quote.customers.email,
        subject,
        template: "payment_receipt",
        data: {
          customer_name: customerName,
          amount: formatCents(chargeAmountCents),
          payment_method: paymentMethodLabel(paymentMethod),
          invoice_number: savedInvoice?.invoice_number,
          date: new Date().toLocaleDateString(),
          body,
        },
      },
    });
    if (rpcError) throw new Error(rpcError.message);
    toast({ title: "Receipt email sent", description: `Receipt emailed to ${quote.customers.email}` });
    navigate(`/quotes/${id}`);
  };

  const paymentMethodLabel = (method: string) => {
    const labels: Record<string, string> = {
      other: "Other", record_ach: "Bank Payment (ACH)", cash: "Cash",
      check: "Check", record_card: "Credit/Debit Card", cashapp: "Cash App",
      paypal: "PayPal", venmo: "Venmo", zelle: "Zelle",
    };
    return labels[method] || method;
  };

  return (
    <div className="min-h-screen bg-background">
      {/* Blue top border matching Jobber */}
      <div className="h-1 bg-primary" />

      <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 space-y-6">
        {/* Header */}
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => navigate(`/quotes/${id}`)} className="gap-1.5">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-muted-foreground" />
            <h1 className="text-xl md:text-2xl font-bold text-foreground">
              Collect Deposit for {customerName}
            </h1>
          </div>
        </div>

        {/* Amount display */}
        <div className="flex items-center gap-2">
          <span className="text-3xl md:text-4xl font-bold text-foreground">
            {formatCents(totalWithSurchargeCents)}
          </span>
          {surchargeCents > 0 && (
            <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-medium">
              includes {surchargePctLabel}% card fee
            </span>
          )}
          <button className="text-muted-foreground hover:text-foreground" title="This is the deposit amount for this quote">
            <Info className="h-5 w-5" />
          </button>
        </div>

        {/* Payment method card */}
        <Card>
          <CardContent className="p-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Payment method selector */}
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">Payment method</label>
                <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__group1" disabled className="text-xs font-semibold text-muted-foreground pointer-events-none opacity-70 py-1">
                      Collect a payment with Stripe
                    </SelectItem>
                    <SelectItem value="ach">Bank payment (ACH) — No fee</SelectItem>
                    <SelectItem value="card">Credit/debit card (+{surchargePctLabel}% fee)</SelectItem>

                    <SelectItem value="__group2" disabled className="text-xs font-semibold text-muted-foreground pointer-events-none opacity-70 py-1 mt-2">
                      Create a payment record
                    </SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                    <SelectItem value="record_ach">Bank payment (ACH)</SelectItem>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="check">Check</SelectItem>
                    <SelectItem value="record_card">Credit/debit card (+{surchargePctLabel}% fee)</SelectItem>
                    <SelectItem value="cashapp">Cash App</SelectItem>
                    <SelectItem value="paypal">PayPal</SelectItem>
                    <SelectItem value="venmo">Venmo</SelectItem>
                    <SelectItem value="zelle">Zelle</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Name on card */}
              <div>
                <Input placeholder="Name on card" defaultValue={customerName} className="h-10" />
              </div>

              {/* Billing address */}
              <div className="bg-muted/50 rounded-lg p-3 text-sm">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-semibold text-foreground text-xs mb-1">Billing Address</p>
                    <p className="text-muted-foreground whitespace-pre-line text-xs leading-relaxed">
                      {billingAddress.trim() || "No address on file"}
                    </p>
                  </div>
                  <button className="text-primary text-xs font-medium hover:underline">Change</button>
                </div>
              </div>
            </div>

            {/* Surcharge breakdown */}
            {surchargeCents > 0 && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-amber-900">Subtotal</span>
                  <span className="font-medium text-amber-900">{formatCents(chargeAmountCents)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-amber-900">Credit Card Processing Fee ({surchargePctLabel}%)</span>
                  <span className="font-medium text-amber-900">{formatCents(surchargeCents)}</span>
                </div>
                <div className="mt-1 pt-1 border-t border-amber-200 flex items-center justify-between">
                  <span className="font-semibold text-amber-900">Total charged</span>
                  <span className="font-bold text-amber-900">{formatCents(totalWithSurchargeCents)}</span>
                </div>
                <p className="mt-2 text-xs text-amber-800">
                  Switch to Bank (ACH) to avoid this fee.
                </p>
              </div>
            )}

            {/* Stripe payment methods show secure entry note */}
            {(paymentMethod === "card" || paymentMethod === "ach") && (
              <>
                <div className="mt-4">
                  <div className="border border-border rounded-lg px-4 py-3 flex items-center gap-3 bg-background">
                    {paymentMethod === "card" ? <CreditCard className="h-4 w-4 text-muted-foreground" /> : <Building className="h-4 w-4 text-muted-foreground" />}
                    <span className="text-muted-foreground text-sm">
                      {paymentMethod === "card" ? "Card" : "Bank"} details will be entered securely via Stripe Checkout
                    </span>
                  </div>
                </div>
                <div className="mt-4 flex items-center gap-2">
                  <Checkbox id="save-card" />
                  <label htmlFor="save-card" className="text-sm text-foreground cursor-pointer">
                    Save card for future use
                  </label>
                </div>
              </>
            )}

            {/* Manual record methods show a simple note */}
            {!["card", "ach"].includes(paymentMethod) && (
              <div className="mt-4">
                <div className="border border-border rounded-lg px-4 py-3 flex items-center gap-3 bg-muted/30">
                  <Banknote className="h-4 w-4 text-muted-foreground" />
                  <span className="text-muted-foreground text-sm">
                    This will create a manual payment record. No online charge will be processed.
                  </span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Deposit details table */}
        <div className="space-y-2">
          <h2 className="text-lg font-bold text-foreground">Enter deposit details</h2>
          <p className="text-sm text-muted-foreground">
            Fill in and confirm the deposit amount to create a payment record.
          </p>
        </div>

        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30">
                  <TableHead className="w-24">Quote #</TableHead>
                  <TableHead>Property Address</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">{hasConfiguredDeposit ? "Required Deposit" : "Full Amount Due"}</TableHead>
                  <TableHead className="text-right">Outstanding Deposit</TableHead>
                  <TableHead className="text-right w-36">Enter Payment</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>
                    <button
                      className="text-primary hover:underline font-medium text-sm"
                      onClick={() => navigate(`/quotes/${id}`)}
                    >
                      #{quoteNumber}
                    </button>
                  </TableCell>
                  <TableCell className="text-sm text-foreground">{propertyAddress}</TableCell>
                  <TableCell className="text-right font-medium">{formatCents(quote.amount_total)}</TableCell>
                  <TableCell className="text-right font-medium">{formatCents(displayDepositCents)}</TableCell>
                  <TableCell className="text-right font-semibold">{formatCents(outstandingCents)}</TableCell>
                  <TableCell className="text-right">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      className="text-right w-28 ml-auto h-8"
                      placeholder={formatCents(displayDepositCents)}
                      value={enteredAmount !== null ? enteredAmount : ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEnteredAmount(val === "" ? null : parseFloat(val));
                      }}
                    />
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Separator />

        {/* Action buttons */}
        <div className="flex items-center justify-between">
          <Button variant="outline" onClick={() => navigate(`/quotes/${id}`)}>
            Cancel
          </Button>
          {isStripeMethod ? (
            <Button
              onClick={handleStripeCharge}
              disabled={charging || chargeAmountCents <= 0}
              className="gap-2 bg-primary hover:bg-primary-hover text-white px-6"
            >
              {charging ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : paymentMethod === "ach" ? (
                <Building className="h-4 w-4" />
              ) : (
                <CreditCard className="h-4 w-4" />
              )}
              {paymentMethod === "ach" ? "Charge via ACH" : "Charge"} {formatCents(totalWithSurchargeCents)}
            </Button>
          ) : (
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() => handleManualPayment(false)}
                disabled={charging || chargeAmountCents <= 0}
                className="gap-2"
              >
                {charging ? <Loader2 className="h-4 w-4 animate-spin" /> : <Banknote className="h-4 w-4" />}
                Save Payment
              </Button>
              <Button
                onClick={() => handleManualPayment(true)}
                disabled={charging || chargeAmountCents <= 0}
                className="gap-2 bg-primary hover:bg-primary-hover text-white"
              >
                {charging ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                Save & Email Receipt
              </Button>
            </div>
          )}
        </div>
      </div>

      <PaymentReceiptEmailDialog
        open={receiptDialogOpen}
        onOpenChange={(open) => {
          setReceiptDialogOpen(open);
          if (!open) navigate(`/quotes/${id}`);
        }}
        onSend={handleSendReceipt}
        customerName={customerName}
        customerEmail={quote?.customers?.email || null}
        amountFormatted={formatCents(chargeAmountCents)}
        paymentMethod={paymentMethodLabel(paymentMethod)}
        invoiceNumber={savedInvoice?.invoice_number || 0}
        companyName={companySettings?.company_name || DEFAULT_COMPANY_NAME}
        companyEmail={companySettings?.email}
      />
    </div>
  );
}
