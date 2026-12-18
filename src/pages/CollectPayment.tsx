import { useMemo, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  ArrowLeft, Banknote, ChevronsUpDown, CreditCard, Info, Landmark, Loader2, Mail,
} from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { logActivity } from "@/lib/activity-log";
import { parseDateOnly } from "@/lib/date-only";
import { cn } from "@/lib/utils";
import { DEFAULT_COMPANY_NAME } from "@/lib/company";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import PaymentReceiptEmailDialog from "@/components/PaymentReceiptEmailDialog";
import { ToastAction } from "@/components/ui/toast";
import { extractEdgeFunctionErrorDetails } from "@/lib/edge-errors";
// The statuses the office may take a payment on, shared with the invoice page
// and with manage-invoices collect_payment and auto_charge (IP-10). Why each
// status is in or out is written there.
import { OFFICE_PAYABLE_INVOICE_STATUSES } from "../../supabase/functions/_shared/invoice-payable";

type SortField = "invoice_number" | "due_date" | "amount_due" | "balance";

const formatCents = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Labels for the "create a payment record" half of the method picker. */
const RECORD_LABELS: Record<string, string> = {
  other: "Other",
  record_ach: "Bank Payment (ACH)",
  cash: "Cash",
  check: "Check",
  record_card: "Credit/Debit Card",
  cashapp: "Cash App",
  paypal: "PayPal",
  venmo: "Venmo",
  zelle: "Zelle",
};

export default function CollectPayment() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { isAdmin, isManager } = useAuth();
  const canAccess = isAdmin || isManager;

  const [paymentMethod, setPaymentMethod] = useState("card");
  const [nameOnCard, setNameOnCard] = useState("");
  const [saveCard, setSaveCard] = useState(false);
  const [charging, setCharging] = useState(false);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [sort, setSort] = useState<{ field: SortField; dir: "asc" | "desc" }>({ field: "due_date", dir: "asc" });
  const [receiptOpen, setReceiptOpen] = useState(false);
  // What Save & Email Receipt just recorded, and a key minted for that payment,
  // so the server can tell a second instalment of the same amount from a
  // repeated press of Send Email (IP-36).
  const [receipt, setReceipt] = useState<{ amountCents: number; key: string } | null>(null);

  // The invoice the user arrived from — it decides whose account we're on.
  const { data: anchor, isLoading: anchorLoading } = useQuery({
    queryKey: ["collect-payment-anchor", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("id, customer_id, customers(name, email, address, city, state, zip)")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: canAccess && !!id,
  });

  const customerId = anchor?.customer_id;

  const { data: outstanding, isLoading: invoicesLoading } = useQuery({
    queryKey: ["collect-payment-invoices", customerId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("id, invoice_number, due_date, amount_due, amount_paid, status, property_id, description")
        .eq("customer_id", customerId!)
        .in("status", [...OFFICE_PAYABLE_INVOICE_STATUSES]);
      if (error) throw error;
      return (data || [])
        .map((inv) => ({ ...inv, balance: Math.max(0, (inv.amount_due || 0) - (inv.amount_paid || 0)) }))
        .filter((inv) => inv.balance > 0);
    },
    enabled: !!customerId,
  });

  // Property addresses, resolved in one round trip rather than per row.
  const propertyIds = useMemo(
    () => [...new Set((outstanding || []).map((i) => i.property_id).filter(Boolean))] as string[],
    [outstanding],
  );
  const { data: locations } = useQuery({
    queryKey: ["collect-payment-locations", propertyIds],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("locations")
        .select("id, address, city, state, zip")
        .in("id", propertyIds);
      if (error) throw error;
      return Object.fromEntries((data || []).map((l) => [l.id, l]));
    },
    enabled: propertyIds.length > 0,
  });

  // The surcharge rate is what this screen SHOWS the operator and EMAILS the
  // customer. A receipt that overstates the charge is the document the customer
  // keeps, so the rate is a precondition of rendering a total — not something to
  // guess while the read is in flight.
  const {
    data: companySettings,
    isPending: settingsPending,
    isError: settingsUnavailable,
    error: settingsError,
    refetch: refetchSettings,
  } = useQuery({
    queryKey: ["company-settings"],
    queryFn: async () => {
      const { data, error } = await supabase.from("company_settings").select("*").single();
      if (error) throw error;
      return data;
    },
    staleTime: 1000 * 60 * 10,
    enabled: canAccess,
  });

  const { data: savedMethods } = useQuery({
    queryKey: ["collect-payment-methods", customerId],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "list_payment_methods", customer_id: customerId },
      });
      if (error) return [];
      return (data?.payment_methods || []) as Array<{
        id: string; payment_type: string; brand: string | null; last4: string | null;
      }>;
    },
    enabled: !!customerId,
  });

  if (!canAccess) return <Navigate to="/home" replace />;

  const isLoading = anchorLoading || invoicesLoading || settingsPending;
  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // Without the rate we cannot state a total honestly: 0% and 3% are both
  // plausible and the difference lands on a customer's receipt. Show nothing
  // and refuse the action rather than invent a number.
  if (settingsUnavailable || !companySettings) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <h1 className="text-lg font-bold text-heading">Payment settings unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The credit-card surcharge rate for this company could not be loaded, so the amount to
          charge cannot be shown. Nothing has been charged.
        </p>
        {settingsError instanceof Error && (
          <p className="mt-2 text-xs text-muted-foreground">{settingsError.message}</p>
        )}
        <div className="mt-6 flex items-center justify-center gap-2">
          <Button variant="outline" onClick={() => navigate(`/invoices/${id}`)}>
            Back to invoice
          </Button>
          <Button onClick={() => void refetchSettings()}>Retry</Button>
        </div>
      </div>
    );
  }

  if (!anchor) {
    return <div className="py-20 text-center text-sm text-muted-foreground">Invoice not found</div>;
  }

  const invoices = outstanding || [];
  const customer = anchor.customers as { name?: string; email?: string; address?: string; city?: string; state?: string; zip?: string } | null;
  const customerName = customer?.name || "Customer";

  // The screen opens with the invoice you came from ticked, matching the way
  // the button reads ("collect payment on THIS invoice") while still letting
  // the rest of the account balance be settled in the same charge.
  const selectedIds = selected ?? new Set(invoices.some((i) => i.id === id) ? [id!] : []);
  const amountFor = (invoiceId: string, balance: number) =>
    amounts[invoiceId] !== undefined ? amounts[invoiceId] : balance;

  const accountBalanceCents = invoices.reduce((s, i) => s + i.balance, 0);
  const baseCents = invoices
    .filter((i) => selectedIds.has(i.id))
    .reduce((s, i) => s + amountFor(i.id, i.balance), 0);

  // cc_surcharge_pct is NOT NULL DEFAULT 0 and the gate above guarantees the row
  // is loaded, so `?? 0` only covers a column that is genuinely absent. A rate
  // must never fall back to a hardcoded non-zero default — zero is a real
  // configured answer, and every tenant stores 0.00 today.
  const CC_SURCHARGE_PCT = Number((companySettings as { cc_surcharge_pct?: number }).cc_surcharge_pct ?? 0) / 100;
  const surchargePctLabel = (CC_SURCHARGE_PCT * 100).toFixed(2).replace(/\.?0+$/, "");
  // A tenant with no surcharge configured should not see "(+0% fee)" hung off
  // every card option — that reads as a bug, not as "there is no fee".
  const cardFeeSuffix = CC_SURCHARGE_PCT > 0 ? ` (+${surchargePctLabel}% fee)` : "";

  const savedMethod = paymentMethod.startsWith("pm:")
    ? savedMethods?.find((m) => m.id === paymentMethod.slice(3)) || null
    : null;
  const isCardMethod =
    paymentMethod === "card" || paymentMethod === "record_card" || savedMethod?.payment_type === "card";
  const isCheckoutMethod = paymentMethod === "card" || paymentMethod === "ach";
  const isRecordMethod = !isCheckoutMethod && !savedMethod;

  const surchargeCents = isCardMethod ? Math.round(baseCents * CC_SURCHARGE_PCT) : 0;
  const totalCents = baseCents + surchargeCents;

  const billingAddress = [
    customer?.address,
    [customer?.city, customer?.state].filter(Boolean).join(", "),
    customer?.zip,
  ]
    .filter(Boolean)
    .join("\n");

  const methodLabel = savedMethod
    ? `${savedMethod.brand || savedMethod.payment_type} •••• ${savedMethod.last4 || "----"}`
    : paymentMethod === "card"
      ? "Credit/Debit Card"
      : paymentMethod === "ach"
        ? "Bank Payment (ACH)"
        : RECORD_LABELS[paymentMethod] || paymentMethod;

  const sorted = [...invoices].sort((a, b) => {
    const dir = sort.dir === "asc" ? 1 : -1;
    switch (sort.field) {
      case "invoice_number":
        return ((a.invoice_number || 0) - (b.invoice_number || 0)) * dir;
      case "due_date":
        return ((a.due_date ? parseDateOnly(a.due_date).getTime() : 0) -
          (b.due_date ? parseDateOnly(b.due_date).getTime() : 0)) * dir;
      case "amount_due":
        return ((a.amount_due || 0) - (b.amount_due || 0)) * dir;
      default:
        return (a.balance - b.balance) * dir;
    }
  });

  const toggleSort = (field: SortField) =>
    setSort((s) => ({ field, dir: s.field === field && s.dir === "asc" ? "desc" : "asc" }));

  const toggleInvoice = (invoiceId: string) => {
    const next = new Set(selectedIds);
    if (next.has(invoiceId)) next.delete(invoiceId);
    else next.add(invoiceId);
    setSelected(next);
  };

  const isPastDue = (dueDate: string | null) =>
    !!dueDate && parseDateOnly(dueDate) < new Date(new Date().toDateString());

  const propertyAddress = (propertyId: string | null) => {
    const loc = propertyId ? locations?.[propertyId] : null;
    if (loc) {
      return [loc.address, loc.city, [loc.state, loc.zip].filter(Boolean).join(" ")]
        .filter(Boolean)
        .join(", ");
    }
    return [customer?.address, customer?.city, [customer?.state, customer?.zip].filter(Boolean).join(" ")]
      .filter(Boolean)
      .join(", ") || "—";
  };

  const handleCharge = async (emailReceipt = false) => {
    if (baseCents <= 0) {
      toast({ title: "Nothing to charge", description: "Select at least one invoice and enter an amount.", variant: "destructive" });
      return;
    }
    const allocations = invoices
      .filter((i) => selectedIds.has(i.id))
      .map((i) => ({ invoice_id: i.id, amount_cents: amountFor(i.id, i.balance) }))
      .filter((a) => a.amount_cents > 0);

    setCharging(true);
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: {
          action: "collect_payment",
          allocations,
          method: savedMethod ? "saved" : paymentMethod,
          payment_method_id: savedMethod?.id,
          // Card Checkout only. A tick made on card used to ride along after
          // switching to ACH or a saved method, and manage-invoices then kept a
          // bank account the office never chose to keep (QT-20).
          save_payment_method: paymentMethod === "card" && saveCard,
          origin: window.location.origin,
          note: nameOnCard ? `${methodLabel} — ${nameOnCard}` : undefined,
        },
      });
      if (error || data?.error) {
        // A tenant that has not finished Stripe Connect onboarding gets a 409
        // with a `code`, not a breakage. Show the actual reason and a way to
        // fix it — supabase-js otherwise surfaces only "Edge Function returned
        // a non-2xx status code", which tells the office nothing.
        const { message, code } = await extractEdgeFunctionErrorDetails(error, data);
        if (code === "not_connected" || code === "charges_disabled") {
          toast({
            title: code === "not_connected"
              ? "Connect a Stripe account first"
              : "Stripe account still verifying",
            description: message,
            variant: "destructive",
            action: (
              <ToastAction altText="Open payment settings" onClick={() => navigate("/settings?tab=payments")}>
                Set up
              </ToastAction>
            ),
          });
          return;
        }
        if (code === "payment_in_flight" || code === "in_flight_check_incomplete") {
          toast({
            title: "Charge not attempted",
            description: message,
            variant: "destructive",
          });
          return;
        }
        throw new Error(message);
      }

      // A Checkout redirect leaves the money uncollected until Stripe says
      // otherwise, so nothing is marked paid on this side of the trip.
      if (data?.url) {
        window.location.href = data.url;
        return;
      }

      // A saved bank account (ACH) debit returns "processing" and settles
      // asynchronously in stripe-webhook (IP-57). Show it as submitted, not
      // failed, and return to the invoice without reporting it as settled.
      if (data?.status === "processing" || data?.processing === true) {
        await queryClient.invalidateQueries({ queryKey: ["invoice", id] });
        await queryClient.invalidateQueries({ queryKey: ["invoices"] });
        await queryClient.invalidateQueries({ queryKey: ["payments-overview"] });

        const submittedCents = typeof data?.amount_cents === "number" ? data.amount_cents : totalCents;
        logActivity({
          action: "submitted",
          entityType: "invoice",
          entityId: id!,
          entityLabel: `Bank payment submitted for ${customerName}`,
          metadata: {
            amount_cents: submittedCents,
            method: methodLabel,
            invoices: allocations.length,
            status: "processing",
          },
        });
        toast({
          title: "Bank payment submitted",
          description: `${formatCents(submittedCents)} debit initiated across ${allocations.length} invoice${allocations.length === 1 ? "" : "s"}. It will be credited automatically once the bank clears it.`,
        });
        navigate(`/invoices/${id}`);
        return;
      }

      await queryClient.invalidateQueries({ queryKey: ["invoice", id] });
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      await queryClient.invalidateQueries({ queryKey: ["payments-overview"] });

      // manage-invoices recomputes the surcharge from company_settings and
      // returns the amount it actually settled. Report THAT — not this screen's
      // own arithmetic — so the toast, the activity log and the emailed receipt
      // can never overstate what the customer was charged.
      const settledCents = typeof data?.amount_cents === "number" ? data.amount_cents : totalCents;

      logActivity({
        action: "completed",
        entityType: "invoice",
        entityId: id!,
        entityLabel: `Payment from ${customerName}`,
        metadata: { amount_cents: settledCents, method: methodLabel, invoices: allocations.length },
      });

      toast({
        title: "Payment recorded",
        description: `${formatCents(settledCents)} applied across ${allocations.length} invoice${allocations.length === 1 ? "" : "s"}.`,
      });

      if (emailReceipt && customer?.email) {
        setReceipt({ amountCents: settledCents, key: crypto.randomUUID() });
        setReceiptOpen(true);
      } else {
        navigate(`/invoices/${id}`);
      }
    } catch (err) {
      toast({
        title: "Payment failed",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setCharging(false);
    }
  };

  const handleSendReceipt = async (subject: string, body: string) => {
    if (!customer?.email) throw new Error("No customer email");
    if (!id) throw new Error("No invoice to receipt");
    if (!receipt) throw new Error("No payment to receipt");

    // Was a direct enqueue_email RPC — a browser-chosen recipient and body
    // handed to Resend from the platform's verified domain. See
    // supabase/functions/send-payment-receipt/index.ts. The recipient now
    // comes from the invoice's customer row, server-side.
    const { data, error } = await supabase.functions.invoke("send-payment-receipt", {
      body: {
        invoice_id: id,
        amount_cents: receipt.amountCents,
        // One key per recorded payment. Pressing Send Email again for this
        // payment reuses it and still sends once.
        receipt_key: receipt.key,
        payment_method: methodLabel,
        subject,
        message: body,
      },
    });
    // invoke() flattens every non-2xx into a generic message; the function
    // answers with a specific one. Read the body back out so the office sees it.
    if (error) {
      const res = (error as { context?: Response }).context;
      if (res && typeof res.json === "function") {
        const detail = await res.json().catch(() => null);
        if (detail?.error) throw new Error(String(detail.error));
      }
      throw error;
    }
    if (data?.error) throw new Error(String(data.error));
    if (data?.suppressed) {
      toast({
        title: "Receipt not sent",
        description: `${customer.email} has unsubscribed from these emails.`,
        variant: "destructive",
      });
    } else {
      toast({ title: "Receipt emailed", description: `Receipt sent to ${customer.email}` });
    }
    navigate(`/invoices/${id}`);
  };

  const SortHeader = ({ field, label, align = "left" }: { field: SortField; label: string; align?: "left" | "right" }) => (
    <button
      type="button"
      onClick={() => toggleSort(field)}
      className={cn(
        "inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
        align === "right" && "justify-end",
      )}
    >
      {label}
      <ChevronsUpDown className={cn("h-3 w-3", sort.field === field && "text-primary")} />
    </button>
  );

  return (
    <div className="min-h-screen bg-background pb-[calc(8rem+env(safe-area-inset-bottom))] md:pb-28">
      {/* Brand rule across the top of the payment flow */}
      <div className="h-1 bg-primary" />

      <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 md:px-6">
        {/* ── Header ── */}
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={() => navigate(`/invoices/${id}`)} className="shrink-0">
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <CreditCard className="h-5 w-5 text-muted-foreground" />
          <h1 className="font-display text-xl font-bold text-heading md:text-2xl">
            New Payment from {customerName}
          </h1>
        </div>

        <div className="flex items-center gap-2 pl-1">
          <span className="text-3xl font-bold text-foreground md:text-4xl">{formatCents(totalCents)}</span>
          {surchargeCents > 0 && (
            <span className="rounded-full bg-brand-accent/25 px-2 py-0.5 text-xs font-semibold text-brand-accent-foreground">
              includes {surchargePctLabel}% card fee
            </span>
          )}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger className="text-muted-foreground transition-colors hover:text-foreground">
                <Info className="h-5 w-5" />
              </TooltipTrigger>
              <TooltipContent>
                The total of every amount entered below{surchargeCents > 0 ? ", plus the card processing fee" : ""}.
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>

        {/* ── Payment method ── */}
        <Card>
          <CardContent className="p-4 md:p-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Payment method</label>
                <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(savedMethods?.length ?? 0) > 0 && (
                      <>
                        <SelectItem value="__saved" disabled className="pointer-events-none py-1 text-xs font-semibold text-muted-foreground opacity-70">
                          Charge a method on file
                        </SelectItem>
                        {savedMethods!.map((m) => (
                          <SelectItem key={m.id} value={`pm:${m.id}`}>
                            {m.brand || (m.payment_type === "card" ? "Card" : "Bank")} •••• {m.last4 || "----"}
                            {m.payment_type === "card" ? cardFeeSuffix : " — No fee"}
                          </SelectItem>
                        ))}
                      </>
                    )}

                    <SelectItem value="__group1" disabled className="pointer-events-none mt-1 py-1 text-xs font-semibold text-muted-foreground opacity-70">
                      Collect a payment with Stripe
                    </SelectItem>
                    <SelectItem value="ach">Bank payment (ACH){CC_SURCHARGE_PCT > 0 ? " — No fee" : ""}</SelectItem>
                    <SelectItem value="card">Credit/debit card{cardFeeSuffix}</SelectItem>

                    <SelectItem value="__group2" disabled className="pointer-events-none mt-1 py-1 text-xs font-semibold text-muted-foreground opacity-70">
                      Create a payment record
                    </SelectItem>
                    {Object.entries(RECORD_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}{value === "record_card" ? cardFeeSuffix : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-3">
                <Input
                  placeholder="Name on card"
                  value={nameOnCard}
                  onChange={(e) => setNameOnCard(e.target.value)}
                  className="h-10"
                />
                {isCheckoutMethod ? (
                  <>
                    <div className="flex items-center gap-3 rounded-lg border border-border bg-background px-4 py-3">
                      {paymentMethod === "card"
                        ? <CreditCard className="h-4 w-4 shrink-0 text-muted-foreground" />
                        : <Landmark className="h-4 w-4 shrink-0 text-muted-foreground" />}
                      <span className="text-sm text-muted-foreground">
                        {paymentMethod === "card" ? "Card" : "Bank"} details are entered securely on Stripe
                      </span>
                    </div>
                    {paymentMethod === "card" && (
                      <div className="flex items-center gap-2">
                        <Checkbox id="save-card" checked={saveCard} onCheckedChange={(v) => setSaveCard(v === true)} />
                        <label htmlFor="save-card" className="cursor-pointer text-sm text-foreground">
                          Save card for future use
                        </label>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
                    <Banknote className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="text-sm text-muted-foreground">
                      {savedMethod
                        ? `${methodLabel} will be charged immediately.`
                        : "This creates a payment record. No online charge is processed."}
                    </span>
                  </div>
                )}
              </div>

              <div className="rounded-lg bg-muted/50 p-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="mb-1 text-xs font-semibold text-foreground">Billing Address</p>
                    <p className="whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
                      {billingAddress || "No address on file"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate(`/customer/${customerId}`)}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    Change
                  </button>
                </div>
              </div>
            </div>

            {surchargeCents > 0 && (
              <div className="mt-4 rounded-lg border border-border bg-secondary px-4 py-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-foreground">Subtotal</span>
                  <span className="font-medium text-foreground">{formatCents(baseCents)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-foreground">Credit Card Processing Fee ({surchargePctLabel}%)</span>
                  <span className="font-medium text-foreground">{formatCents(surchargeCents)}</span>
                </div>
                <div className="mt-1 flex items-center justify-between border-t border-border pt-1">
                  <span className="font-semibold text-foreground">Total charged</span>
                  <span className="font-bold text-foreground">{formatCents(totalCents)}</span>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">Switch to bank payment (ACH) to avoid this fee.</p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ── Outstanding invoices ── */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-border pt-6">
          <div>
            <h2 className="font-display text-lg font-bold text-heading">Outstanding invoices</h2>
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              Select the invoices you're paying and review the amounts before continuing.
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger><Info className="h-3.5 w-3.5" /></TooltipTrigger>
                  <TooltipContent>Enter a smaller amount on any row to take a partial payment.</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </p>
          </div>
          <div className="text-right">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Account balance</p>
            <p className="text-xl font-bold text-foreground md:text-2xl">{formatCents(accountBalanceCents)}</p>
          </div>
        </div>

        {invoices.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center text-sm text-muted-foreground">
              This client has no outstanding invoices.
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="flex items-center gap-3 text-sm">
              <span className="font-medium text-foreground">{selectedIds.size} selected</span>
              <button
                type="button"
                onClick={() => setSelected(selectedIds.size === invoices.length ? new Set() : new Set(invoices.map((i) => i.id)))}
                className="font-medium text-primary underline-offset-2 hover:underline"
              >
                {selectedIds.size === invoices.length ? "Deselect all" : "Select all"}
              </button>
            </div>

            {/* Desktop table */}
            <Card className="hidden overflow-hidden md:block">
              <CardContent className="p-0">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-border bg-muted/30">
                      <th className="w-12 px-4 py-3" />
                      <th className="px-4 py-3 text-left"><SortHeader field="invoice_number" label="Invoice #" /></th>
                      <th className="px-4 py-3 text-left"><SortHeader field="due_date" label="Due Date" /></th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">Property Address</th>
                      <th className="px-4 py-3 text-right"><SortHeader field="amount_due" label="Total" align="right" /></th>
                      <th className="px-4 py-3 text-right"><SortHeader field="balance" label="Balance" align="right" /></th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground">Enter Payment</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map((inv) => {
                      const checked = selectedIds.has(inv.id);
                      return (
                        <tr key={inv.id} className={cn("border-b border-border last:border-b-0", checked && "bg-accent/40")}>
                          <td className="px-4 py-3">
                            <Checkbox checked={checked} onCheckedChange={() => toggleInvoice(inv.id)} aria-label={`Select invoice ${inv.invoice_number}`} />
                          </td>
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => navigate(`/invoices/${inv.id}`)}
                              className="text-sm font-medium text-primary hover:underline"
                            >
                              #{inv.invoice_number || inv.id.slice(0, 6).toUpperCase()}
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            {isPastDue(inv.due_date) && (
                              <span className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-critical-surface px-2 py-0.5 text-xs font-semibold text-critical-on-surface">
                                <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
                                Past due
                              </span>
                            )}
                            <p className="text-sm text-muted-foreground">
                              {inv.due_date ? format(parseDateOnly(inv.due_date), "MMM d, yyyy") : "—"}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-sm text-foreground">{propertyAddress(inv.property_id)}</td>
                          <td className="px-4 py-3 text-right text-sm font-medium">{formatCents(inv.amount_due || 0)}</td>
                          <td className="px-4 py-3 text-right text-sm font-semibold">{formatCents(inv.balance)}</td>
                          <td className="px-4 py-3">
                            <div className="ml-auto w-32">
                              <MoneyInput
                                valueCents={amountFor(inv.id, inv.balance)}
                                // The field owns the cap so it can show it (IP-44);
                                // manage-invoices still refuses more than the balance.
                                maxCents={inv.balance}
                                onChangeCents={(cents) => setAmounts((a) => ({ ...a, [inv.id]: cents }))}
                                disabled={!checked}
                                className="h-9 text-right"
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            {/* Mobile cards */}
            <div className="space-y-3 md:hidden">
              {sorted.map((inv) => {
                const checked = selectedIds.has(inv.id);
                return (
                  <Card key={inv.id} className={cn(checked && "border-primary/40 bg-accent/30")}>
                    <CardContent className="space-y-3 p-4">
                      <div className="flex items-start gap-3">
                        <Checkbox checked={checked} onCheckedChange={() => toggleInvoice(inv.id)} className="mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => navigate(`/invoices/${inv.id}`)}
                              className="text-sm font-semibold text-primary hover:underline"
                            >
                              #{inv.invoice_number || inv.id.slice(0, 6).toUpperCase()}
                            </button>
                            <span className="text-sm font-semibold">{formatCents(inv.balance)}</span>
                          </div>
                          <p className="truncate text-xs text-muted-foreground">{propertyAddress(inv.property_id)}</p>
                          <p className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                            {isPastDue(inv.due_date) && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-critical-surface px-2 py-0.5 font-semibold text-critical-on-surface">
                                <span className="h-1.5 w-1.5 rounded-full bg-destructive" /> Past due
                              </span>
                            )}
                            {inv.due_date ? format(parseDateOnly(inv.due_date), "MMM d, yyyy") : "No due date"}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-xs text-muted-foreground">Enter payment</span>
                        <div className="w-32">
                          <MoneyInput
                            valueCents={amountFor(inv.id, inv.balance)}
                            maxCents={inv.balance}
                            onChangeCents={(cents) => setAmounts((a) => ({ ...a, [inv.id]: cents }))}
                            disabled={!checked}
                            className="h-9 text-right"
                          />
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* ── Action bar ──
          On a phone Cancel, Save & Email Receipt and Save Payment did not fit
          in one row, so Save Payment ran off the right edge. Below sm the
          receipt button shows only its icon (its name stays for screen
          readers), and a long total wraps under Cancel instead. */}
      <div className="fixed inset-x-0 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-0 z-30 border-t border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:flex-nowrap sm:gap-3 md:px-6">
          <Button variant="outline" onClick={() => navigate(`/invoices/${id}`)}>Cancel</Button>
          <div className="ml-auto flex gap-2">
            {isRecordMethod && (
              <Button
                variant="outline"
                onClick={() => handleCharge(true)}
                disabled={charging || baseCents <= 0 || !customer?.email}
                className="gap-2 px-3 sm:px-4"
              >
                <Mail className="h-4 w-4" />
                <span className="sr-only sm:not-sr-only">Save &amp; Email Receipt</span>
              </Button>
            )}
            <Button onClick={() => handleCharge(false)} disabled={charging || baseCents <= 0} className="gap-2 px-4 sm:px-6">
              {charging
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : paymentMethod === "ach"
                  ? <Landmark className="h-4 w-4" />
                  : isRecordMethod
                    ? <Banknote className="h-4 w-4" />
                    : <CreditCard className="h-4 w-4" />}
              {isRecordMethod ? "Save Payment" : "Charge"} {formatCents(totalCents)}
            </Button>
          </div>
        </div>
      </div>

      <PaymentReceiptEmailDialog
        open={receiptOpen}
        onOpenChange={(open) => {
          setReceiptOpen(open);
          if (!open) navigate(`/invoices/${id}`);
        }}
        onSend={handleSendReceipt}
        customerName={customerName}
        customerEmail={customer?.email || null}
        amountFormatted={formatCents(receipt?.amountCents ?? 0)}
        paymentMethod={methodLabel}
        invoiceNumber={0}
        companyName={companySettings?.company_name || DEFAULT_COMPANY_NAME}
        companyEmail={companySettings?.email}
      />
    </div>
  );
}
