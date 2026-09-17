import { useParams, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Navigate } from "react-router-dom";
import { format } from "date-fns";
import { ArrowLeft, MoreHorizontal, FileText, RefreshCw, CheckCircle2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { openExternal } from "@/lib/open-external";
import { edgeFunctionErrorBody } from "@/lib/edge-errors";
import { useCompanyName } from "@/lib/company";
import PaymentReceiptEmailDialog from "@/components/PaymentReceiptEmailDialog";

const formatCents = (c: number) =>
  `$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

export default function PaymentDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { isAdmin, isManager } = useAuth();
  const canAccess = isAdmin || isManager;
  const { toast } = useToast();
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundAmount, setRefundAmount] = useState("");
  const [refunding, setRefunding] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);
  // The tenant's own name for the receipt's sign-off. Never DEFAULT_COMPANY_NAME:
  // that is another tenant of this platform (see src/lib/company.ts).
  const companyName = useCompanyName();

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["payment-detail", id],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "get_charge_detail", charge_id: id },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      return data as {
        charge: {
          id: string;
          amount: number;
          amount_refunded: number;
          currency: string;
          status: string;
          paid: boolean;
          refunded: boolean;
          created: number;
          customer_name: string | null;
          customer_email: string | null;
          customer_phone: string | null;
          customer_address: string | null;
          payment_method_type: string;
          card_brand: string | null;
          card_last4: string | null;
          card_exp_month: number | null;
          card_exp_year: number | null;
          card_name: string | null;
          description: string | null;
          invoice_id: string | null;
          invoice_number: string | null;
          receipt_url: string | null;
          billing_address: string | null;
          metadata: Record<string, string> | null;
        };
      };
    },
    enabled: !!id && canAccess,
  });

  if (!canAccess) return <Navigate to="/home" replace />;

  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  const charge = data?.charge;

  if (!charge) {
    return (
      <div className="p-6">
        <p className="text-muted-foreground">Payment not found.</p>
      </div>
    );
  }

  const isSucceeded = charge.paid && charge.status === "succeeded";
  const isPending = !charge.paid && charge.status === "pending";
  const isFailed = charge.status === "failed";
  const isRefunded = charge.refunded;
  const remainingRefundable = Math.max(0, charge.amount - (charge.amount_refunded || 0));

  const openRefundDialog = () => {
    setRefundAmount((remainingRefundable / 100).toFixed(2));
    setRefundOpen(true);
  };

  const submitRefund = async () => {
    const dollars = parseFloat(refundAmount);
    if (!Number.isFinite(dollars) || dollars <= 0) {
      toast({ title: "Invalid amount", variant: "destructive" });
      return;
    }
    const cents = Math.round(dollars * 100);
    if (cents > remainingRefundable) {
      toast({ title: "Amount exceeds refundable balance", variant: "destructive" });
      return;
    }
    setRefunding(true);
    try {
      const { data: res, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "refund_charge", charge_id: charge.id, amount_cents: cents },
      });
      // requires_reconciliation means the money DID go back at Stripe but the
      // invoice could not be written down. Reporting that as "Refund failed"
      // invites the obvious response — issue it again — and refund the customer
      // twice. Say plainly that it succeeded and needs a human.
      //
      // refund_charge sends that flag with a 500, and supabase-js leaves `res`
      // null for every non-2xx, so the body has to be read off the error. Read
      // from `res` alone, the flag never arrived and this branch never ran.
      const detail = (res ?? (error ? await edgeFunctionErrorBody(error) : null) ?? {}) as {
        error?: string;
        requires_reconciliation?: boolean;
        refund?: { amount?: number };
      };
      if (detail.requires_reconciliation) {
        const refundedCents = typeof detail.refund?.amount === "number" ? detail.refund.amount : cents;
        // The amount is in the TITLE and the description carries no digits.
        // use-toast humanizes the description of every destructive toast, and
        // friendly-errors' status-code rules match digits inside an amount
        // ($500.00, $401.xx, $403.xx, $404.xx, $429.xx), which would replace
        // "Do NOT refund again" with "please try again". The title is left alone
        // whenever a string description exists.
        toast({
          title: `Refund sent — but not recorded (${formatCents(refundedCents)})`,
          description:
            "Stripe returned the money, but the invoice could not be updated. " +
            "Do NOT refund again; correct the invoice by hand.",
          variant: "destructive",
        });
        setRefundOpen(false);
        refetch();
        return;
      }
      if (error) throw error;
      if (detail.error) throw new Error(detail.error);
      toast({ title: "Refund issued", description: `$${(cents / 100).toFixed(2)} refunded.` });
      setRefundOpen(false);
      refetch();
    } catch (err: any) {
      // A refund can land at Stripe and its answer still be lost on the way
      // back. Refetching shows it in amount_refunded and lowers the dialog's
      // refundable cap, so a second attempt cannot exceed what is left.
      refetch();
      toast({ title: "Refund failed", description: err.message || "Unknown error", variant: "destructive" });
    } finally {
      setRefunding(false);
    }
  };

  // Send Receipt used to open Stripe's receipt page, the same thing Download PDF
  // does, and send the customer nothing (IP-25). The server builds the receipt
  // from this tenant's payments rows for the charge, so the page names the
  // charge and nothing else: no amount, no recipient.
  const sendReceipt = async (subject: string, body: string) => {
    const { data: sent, error } = await supabase.functions.invoke("send-payment-receipt", {
      body: { charge_id: charge.id, subject, message: body },
    });
    if (error || sent?.error) {
      const detail = error ? await edgeFunctionErrorBody(error) : null;
      const reason = String(detail?.error ?? sent?.error ?? error?.message ?? "The receipt could not be sent");
      toast({ title: "Receipt not sent", description: reason, variant: "destructive" });
      // Thrown so the dialog stays open with what the office typed.
      throw new Error(reason);
    }
    if (sent?.suppressed) {
      toast({
        title: "Receipt not sent",
        description: `${sent.recipient} has unsubscribed from these emails.`,
        variant: "destructive",
      });
    } else {
      toast({ title: "Receipt emailed", description: `Receipt sent to ${sent?.recipient ?? charge.customer_email}` });
    }
  };

  const statusLabel = isRefunded
    ? "Refunded"
    : isSucceeded
    ? "Succeeded"
    : isPending
    ? "Pending"
    : isFailed
    ? "Failed"
    : charge.status;

  const statusColor = isRefunded
    ? "bg-amber-100 text-amber-800"
    : isSucceeded
    ? "bg-success-surface text-success-on-surface"
    : isPending
    ? "bg-blue-100 text-blue-800"
    : "bg-red-100 text-red-800";

  const paidWithLabel =
    charge.payment_method_type === "card"
      ? "Credit card"
      : charge.payment_method_type === "us_bank_account" || charge.payment_method_type === "ach_debit"
      ? "Bank payment (ACH)"
      : charge.payment_method_type || "—";

  const cardNumber = charge.card_last4
    ? `•••• •••• •••• ${charge.card_last4} ${(charge.card_brand || "").charAt(0).toUpperCase() + (charge.card_brand || "").slice(1)}`
    : "—";

  const expiry =
    charge.card_exp_month && charge.card_exp_year
      ? `${String(charge.card_exp_month).padStart(2, "0")}/${String(charge.card_exp_year).slice(-2)}`
      : "—";

  return (
    <div className="min-h-screen bg-background">
      <div className="w-full px-4 md:px-6 py-6">
        {/* Top bar with blue accent */}
        

        <div className="flex flex-col lg:flex-row gap-6">
          {/* Main content */}
          <div className="flex-1 space-y-6">
            {/* Header card */}
            <Card>
              <CardContent className="p-6">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                      <FileText className="h-5 w-5 text-muted-foreground" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <Badge className={`${statusColor} border-0 gap-1`}>
                          <span className="h-1.5 w-1.5 rounded-full bg-current" />
                          {statusLabel}
                        </Badge>
                      </div>
                      <p className="text-4xl font-bold text-foreground mt-2">
                        {formatCents(charge.amount)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="outline" size="sm" className="gap-1.5">
                          <MoreHorizontal className="h-4 w-4" />
                          More
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {charge.receipt_url && (
                          <DropdownMenuItem onClick={() => openExternal(charge.receipt_url!)}>
                            <FileText className="h-4 w-4 mr-2" />
                            Download PDF
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          disabled={remainingRefundable <= 0}
                          onClick={openRefundDialog}
                        >
                          <RefreshCw className="h-4 w-4 mr-2" />
                          Issue a Refund
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>

                    {/* Kept immediately after More: the refund e2e test finds More as this button's preceding sibling. */}
                    <Button
                      size="sm"
                      className=""
                      disabled={!isSucceeded || isRefunded}
                      onClick={() => setReceiptOpen(true)}
                    >
                      Send Receipt
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Customer info card */}
            <Card>
              <CardContent className="p-6">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="text-lg font-semibold text-foreground">
                        {charge.customer_name || "Unknown Customer"}
                      </p>
                      {isSucceeded && (
                        <span className="h-2.5 w-2.5 rounded-full bg-success" />
                      )}
                    </div>
                    {charge.customer_address && (
                      <p className="text-sm text-muted-foreground mt-1">
                        {charge.customer_address}
                      </p>
                    )}
                    <div className="mt-2 space-y-0.5">
                      {charge.customer_phone && (
                        <p className="text-sm text-foreground">{charge.customer_phone}</p>
                      )}
                      {charge.customer_email && (
                        <a
                          href={`mailto:${charge.customer_email}`}
                          className="text-sm text-primary hover:underline"
                        >
                          {charge.customer_email}
                        </a>
                      )}
                    </div>
                  </div>
                  <Button variant="ghost" size="icon" className="h-8 w-8">
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Payment summary */}
            <Card>
              <CardContent className="p-6 space-y-3">
                <h3 className="text-base font-semibold text-foreground">Payment summary</h3>
                <Separator />
                <div className="flex items-center justify-between py-1">
                  <span className="text-sm text-muted-foreground">Payment amount</span>
                  <span className="text-sm font-medium text-foreground">
                    {formatCents(charge.amount)}
                  </span>
                </div>
                <Separator />
                <div className="flex items-center justify-between py-1">
                  <span className="text-sm font-semibold text-foreground">Paid</span>
                  <span className="text-sm font-bold text-foreground">
                    {formatCents(charge.amount - charge.amount_refunded)}
                  </span>
                </div>
              </CardContent>
            </Card>

            {/* Details */}
            <Card>
              <CardContent className="p-6">
                <h3 className="text-xl font-bold text-foreground mb-4">Details</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-x-8 gap-y-4">
                  <div>
                    <p className="text-sm text-muted-foreground">Transaction date</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">
                      {format(new Date(charge.created * 1000), "MMM d, yyyy")}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Method</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">{paidWithLabel}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Card number</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">{cardNumber}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Expiry</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">{expiry}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Name on card</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">
                      {charge.card_name || charge.customer_name || "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Billing address</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">
                      {charge.billing_address || charge.customer_address || "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Paid through</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">Client Online Payment</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Transaction number</p>
                    <p className="text-sm font-mono text-foreground mt-0.5">{charge.id}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Details</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">
                      {charge.invoice_number
                        ? `Payment applied to Invoice #${charge.invoice_number}`
                        : charge.description || "Payment"}
                    </p>
                  </div>
                  {charge.invoice_id && (
                    <div>
                      <p className="text-sm text-muted-foreground">Applied to</p>
                      <button
                        onClick={() => navigate(`/invoices/${charge.invoice_id}`)}
                        className="text-sm text-primary hover:underline mt-0.5"
                      >
                        Invoice #{charge.invoice_number || charge.invoice_id?.replace("in_", "").slice(0, 6)}
                      </button>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Timeline sidebar */}
          <div className="w-full lg:w-64 shrink-0">
            <h3 className="text-xl font-bold text-foreground mb-4">Timeline</h3>
            <div className="space-y-4">
              {/* Collected */}
              <div className="flex items-start gap-3">
                <div className={`h-6 w-6 rounded-full flex items-center justify-center shrink-0 ${
                  isSucceeded ? "bg-success-surface text-success-on-surface" : "bg-muted text-muted-foreground"
                }`}>
                  {isSucceeded && <CheckCircle2 className="h-4 w-4" />}
                </div>
                <div>
                  <p className="text-sm font-medium text-foreground">Collected</p>
                  {isSucceeded && (
                    <p className="text-xs text-muted-foreground">
                      {format(new Date(charge.created * 1000), "MMM d, yyyy, h:mm a")}
                    </p>
                  )}
                </div>
              </div>

              {/* On the way */}
              <div className="flex items-start gap-3">
                <div className="h-6 w-6 rounded-full bg-muted shrink-0" />
                <p className="text-sm text-muted-foreground">On the way</p>
              </div>

              {/* Deposited */}
              <div className="flex items-start gap-3">
                <div className="h-6 w-6 rounded-full bg-muted shrink-0" />
                <p className="text-sm text-muted-foreground">Deposited</p>
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* Mounted only while open: the dialog builds its message once, when it
          mounts, so it must mount after the charge and the company name load. */}
      {receiptOpen && (
        <PaymentReceiptEmailDialog
          open
          onOpenChange={setReceiptOpen}
          onSend={sendReceipt}
          customerName={charge.customer_name || "Customer"}
          customerEmail={charge.customer_email}
          amountFormatted={formatCents(charge.amount)}
          paymentMethod={paidWithLabel}
          invoiceNumber={Number(charge.invoice_number) || 0}
          companyName={companyName}
        />
      )}
      <Dialog open={refundOpen} onOpenChange={setRefundOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Issue a Refund</DialogTitle>
            <DialogDescription>
              Refunds are processed through Stripe. Remaining refundable balance:{" "}
              <span className="font-semibold text-foreground">{formatCents(remainingRefundable)}</span>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="refund-amount">Amount ($)</Label>
            <Input
              id="refund-amount"
              value={refundAmount}
              onChange={(e) => setRefundAmount(e.target.value)}
              placeholder="0.00"
              inputMode="decimal"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRefundOpen(false)} disabled={refunding}>Cancel</Button>
            <Button onClick={submitRefund} disabled={refunding}>
              {refunding ? "Refunding…" : "Confirm Refund"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
