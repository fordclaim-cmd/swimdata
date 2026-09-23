import { RecordProvenance } from "@/components/RecordProvenance";
import { useEffect, useState } from "react";
import { MobileLineItem } from "@/components/MobileLineItem";
import { useIsMobile } from "@/hooks/use-mobile";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import { cn } from "@/lib/utils";
import { logActivity } from "@/lib/activity-log";
import { useParams, useNavigate, Navigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  ArrowLeft, MoreHorizontal, Mail, CheckCircle, Eye, Download, Printer,
  Ban, Send, Loader2, FileText, Pencil, MessageSquare, CreditCard, AlertTriangle,
} from "lucide-react";
import { ClientPreviewDialog } from "@/components/ClientPreviewDialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { PRINT_UNAVAILABLE_TOAST, printCurrentPage } from "@/lib/print-document";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import MobileHeader from "@/components/MobileHeader";
import StatusStripe from "@/components/patterns/StatusStripe";
import InvoiceEmailDialog from "@/components/InvoiceEmailDialog";
import InvoiceSmsDialog from "@/components/InvoiceSmsDialog";
import { DocumentCompanyHeader } from "@/components/DocumentCompanyHeader";
import { useOfflineSync } from "@/hooks/useOfflineSync";
import { WifiOff } from "lucide-react";
import { parseDateOnly } from "@/lib/date-only";
import { extractEdgeFunctionError, extractEdgeFunctionErrorDetails } from "@/lib/edge-errors";
import { syncResultToast } from "@/lib/invoice-sync-toast";
import { autoChargeOutcome } from "@/lib/auto-charge-outcome";
import { finalizeOutcomeToast } from "@/lib/invoice-finalize-outcome";
// Which invoices the office may take money on, and which a customer is still
// asked to pay: the rules manage-invoices and the portal enforce.
import { isOfficePayableInvoiceStatus, isPayableInvoiceStatus, PAYABLE_INVOICE_STATUSES } from "../../supabase/functions/_shared/invoice-payable";
// Which invoices may be voided, shared with the list and manage-invoices (IP-22).
import { officeOffersVoid } from "../../supabase/functions/_shared/invoice-void";

const STATUS_CONFIG: Record<string, { label: string; dotColor: string; bgColor: string }> = {
  draft: { label: "Draft", dotColor: "bg-muted-foreground", bgColor: "bg-muted" },
  sent: { label: "Awaiting Payment", dotColor: "bg-warning", bgColor: "bg-warning-surface" },
  open: { label: "Awaiting Payment", dotColor: "bg-warning", bgColor: "bg-warning-surface" },
  // `partial` is a real invoice_status, written whenever a payment covers only
  // part of the balance. Without an entry here it fell through to the `draft`
  // fallback, so a part-paid invoice displayed as "Draft".
  partial: { label: "Partially Paid", dotColor: "bg-warning", bgColor: "bg-warning-surface" },
  bad_debt: { label: "Bad Debt", dotColor: "bg-destructive", bgColor: "bg-critical-surface text-critical-on-surface" },
  paid: { label: "Paid", dotColor: "bg-success", bgColor: "bg-success-surface text-success-on-surface" },
  void: { label: "Void", dotColor: "bg-destructive", bgColor: "bg-critical-surface text-critical-on-surface" },
  uncollectible: { label: "Uncollectible", dotColor: "bg-destructive", bgColor: "bg-critical-surface text-critical-on-surface" },
  // Added with the refund paths. Line ~311 falls back to STATUS_CONFIG.draft for
  // anything unmapped, so without these a refunded invoice was titled "Draft" —
  // the same trap the `partial` comment above was written about.
  refunded: { label: "Refunded", dotColor: "bg-muted-foreground", bgColor: "bg-muted" },
  partially_refunded: { label: "Partially Refunded", dotColor: "bg-warning", bgColor: "bg-warning-surface" },
};

export default function InvoiceDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { isAdmin, isManager } = useAuth();
  const canAccess = isAdmin || isManager;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const { isOnline } = useOfflineSync();
  const keyboardVisible = useKeyboardVisible();
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [smsDialogOpen, setSmsDialogOpen] = useState(false);
  const [autoChargeLoading, setAutoChargeLoading] = useState(false);
  // The invoice whose charge was submitted and is still clearing (IP-11). Keyed
  // by id so moving to another invoice without unmounting does not carry it.
  const [chargeSubmittedFor, setChargeSubmittedFor] = useState<string | null>(null);
  const [clientPreviewOpen, setClientPreviewOpen] = useState(false);
  // Void is destructive — confirm first.
  const [confirmVoidOpen, setConfirmVoidOpen] = useState(false);
  // Writing off is not voiding — see the dialog copy below for why the two are
  // kept separate rather than merged into one "cancel" action.
  const [writeOffOpen, setWriteOffOpen] = useState(false);
  const [writeOffReason, setWriteOffReason] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();

  // Stripe Checkout sends the user back here after Collect Payment. The invoice
  // is credited by the webhook, which can land a beat later than the redirect,
  // so refetch rather than trusting whatever the cache already holds.
  useEffect(() => {
    if (searchParams.get("payment") !== "success") return;
    toast({
      title: "Payment received",
      description: "The invoice will update as soon as Stripe confirms the charge.",
    });
    queryClient.invalidateQueries({ queryKey: ["invoice", id] });
    queryClient.invalidateQueries({ queryKey: ["invoices"] });
    searchParams.delete("payment");
    setSearchParams(searchParams, { replace: true });
  }, [searchParams, setSearchParams, queryClient, id, toast]);

  const { data: invoice, isLoading } = useQuery({
    queryKey: ["invoice", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("*, customers(name, email, phone, customer_type, business_name), invoice_line_items(*)")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: canAccess && !!id && isOnline,
    retry: isOnline ? 2 : false,
  });

  // Declines and disputes Stripe reported for this invoice (XC-10). The webhook
  // writes them into the invoice's internal-notes column once it exists; until
  // the held migration adds it, they land in activity_log instead, and this is
  // the only place on the invoice the office sees a dispute's respond-by date.
  // RLS keeps activity_log to the viewer's company.
  const { data: paymentProblems = [] } = useQuery({
    queryKey: ["invoice-payment-problems", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activity_log")
        .select("id, entity_label, created_at")
        .eq("entity_type", "invoice")
        .eq("entity_id", id!)
        .eq("action", "invoice_payment_problem")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: canAccess && !!id && isOnline,
    retry: isOnline ? 2 : false,
  });

  // Fetch invoice disclaimer from document settings
  const { data: docSettings } = useQuery({
    queryKey: ["document-settings-for-invoice-detail"],
    queryFn: async () => {
      const { data, error } = await supabase.from("document_settings").select("invoice_contract_disclaimer, invoice_show_qty, invoice_show_unit_price, invoice_show_total_cost, invoice_show_paid_date, invoice_late_stamp, invoice_return_stub, invoice_show_account_balance").maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  // Company remit-to address (for the tear-off return stub) + customer
  // outstanding balance (for the account balance block).
  const { data: companyRemit } = useQuery({
    queryKey: ["company-settings-remit"],
    queryFn: async () => {
      const { data, error: companySettingsError } = await supabase
        .from("company_settings")
        .select("company_name, street1, street2, city, state, zip")
        .maybeSingle();
      if (companySettingsError) throw companySettingsError;
      return data;
    },
    enabled: !!docSettings?.invoice_return_stub,
    staleTime: 1000 * 60 * 30,
  });

  const { data: accountBalanceCents } = useQuery({
    queryKey: ["customer-account-balance", invoice?.customer_id, invoice?.id],
    queryFn: async () => {
      // IP-50. What the customer still owes is the portal's own payable rule,
      // so a partially refunded invoice with a balance counts. A failed read
      // throws, which hides the line instead of printing $0.00 owed.
      const { data, error } = await supabase
        .from("invoices")
        .select("id, amount_due, amount_paid, status")
        .eq("customer_id", invoice!.customer_id)
        .in("status", [...PAYABLE_INVOICE_STATUSES]);
      if (error) throw error;
      return (data || [])
        .filter((r: any) => r.id !== invoice!.id)
        .reduce((sum: number, r: any) => sum + Math.max(0, (r.amount_due || 0) - (r.amount_paid || 0)), 0);
    },
    enabled: !!invoice?.customer_id && !!docSettings?.invoice_show_account_balance,
    staleTime: 1000 * 60 * 5,
  });

  // Check if customer has autopay
  const { data: autopayMethod } = useQuery({
    queryKey: ["customer-autopay", invoice?.customer_id],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "list_payment_methods", customer_id: invoice!.customer_id },
      });
      if (error) return null;
      const methods = data?.payment_methods || [];
      return methods.find((m: any) => m.autopay_enabled) || null;
    },
    enabled: !!invoice?.customer_id,
  });

  // IP-11. auto_charge answers 200 for a charge that did not succeed, and an
  // ACH debit normally comes back "processing" and clears days later. This used
  // to toast "Payment collected successfully!" and log a completed payment for
  // every 200. The outcome decides the words, and only money collected is
  // logged as a payment.
  const handleAutoCharge = async () => {
    if (!id) return;
    setAutoChargeLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "auto_charge", invoice_id: id },
      });
      if (error || data?.error) {
        const { message, code } = await extractEdgeFunctionErrorDetails(error, data);
        if (code === "payment_in_flight") {
          // The server found an earlier payment for this invoice still clearing,
          // or one that went through and is not recorded yet, and charged
          // nothing. Not a failure the office should retry.
          setChargeSubmittedFor(id);
          toast({ title: "Not charged: a payment for this invoice is already in progress", description: message });
          return;
        }
        if (code === "in_flight_check_incomplete") {
          // Stripe or the payments ledger could not be read, so the server did
          // not charge. The button stays free: the check may succeed next time.
          toast({ title: "Charge not attempted", description: message, variant: "destructive" });
          return;
        }
        throw new Error(message);
      }
      const outcome = autoChargeOutcome(data, { isCard: autopayMethod?.payment_type === "card" });
      toast({
        title: outcome.title,
        description: outcome.description,
        variant: outcome.kind === "not_collected" ? "destructive" : undefined,
      });
      // A submitted debit leaves the balance owed until it clears, so the
      // button would invite a second debit. The server refuses that too; this
      // only spares the office the refusal for the rest of the visit.
      if (outcome.kind === "submitted") setChargeSubmittedFor(id);
      if (outcome.kind === "collected") {
        logActivity({ action: "completed", entityType: "invoice", entityId: id, entityLabel: `Invoice #${invoice?.invoice_number}`, metadata: { payment: true } });
      }
    } catch (err: any) {
      toast({ title: "Auto-charge failed", description: err.message, variant: "destructive" });
    } finally {
      // Every outcome can have changed the invoice: a charge on a draft issues
      // it first, whether or not the money has arrived.
      queryClient.invalidateQueries({ queryKey: ["invoice", id] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      setAutoChargeLoading(false);
    }
  };

  // Fetch location if linked
  const { data: location } = useQuery({
    queryKey: ["invoice-location", invoice?.property_id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("locations")
        .select("name, address, city, state, zip")
        .eq("id", invoice!.property_id!)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!invoice?.property_id,
  });

  // Fetch company settings
  const { data: company } = useQuery({
    queryKey: ["company-settings"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("company_settings")
        .select("*")
        .limit(1)
        .single();
      if (error) return null;
      return data;
    },
  });

  if (!canAccess) return <Navigate to="/home" replace />;

  if (!isOnline && !invoice) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3 px-6 text-center">
        <WifiOff className="h-10 w-10 text-muted-foreground/40" strokeWidth={2.5} />
        <p className="text-sm font-semibold">You're offline</p>
        <p className="text-xs text-muted-foreground max-w-xs">
          Invoices need an internet connection to load. Reconnect and try again.
        </p>
        <Button variant="outline" size="sm" onClick={() => navigate(-1)}>
          Go back
        </Button>
      </div>
    );
  }

  const handleAction = async (action: "finalize" | "sync" | "void") => {
    setActionLoading(action);
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        // finalize from this page is Mark as: Sent, so mark_only has the
        // function finalize a Stripe twin without Stripe emailing it (IP-38).
        body: { action, invoice_id: id, ...(action === "finalize" ? { mark_only: true } : {}) },
      });
      // The function's own words ("The Stripe copy of this invoice has a
      // different total...", "This invoice changed while it was syncing..."),
      // and a refused void's reason (IP-22), not the SDK's "Edge Function
      // returned a non-2xx status code".
      if (error || data?.error) throw new Error(await extractEdgeFunctionError(error, data));
      if (action === "sync") {
        // What the sync did, not "Status synced" for an invoice with nothing to
        // sync (IP-39).
        toast(syncResultToast(data));
      } else if (action === "finalize") {
        // "Marked as sent", not "Invoice sent": with mark_only the function
        // emails nobody and answers emailed: false. A deployment older than
        // mark_only has Stripe email a draft with a Stripe invoice, and answers
        // without emailed, so the row's stripe_invoice_id stands in (IP-24).
        toast(finalizeOutcomeToast(data, invoice?.stripe_invoice_id, "No email was sent — use Send to email the customer."));
      } else {
        toast({ title: "Invoice voided" });
      }
      queryClient.invalidateQueries({ queryKey: ["invoice", id] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setActionLoading(null);
    }
  };

  const handleWriteOff = async () => {
    const reason = writeOffReason.trim();
    if (!reason) {
      toast({ title: "A reason is required", variant: "destructive" });
      return;
    }
    setActionLoading("write_off");
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "write_off", invoice_id: id, reason },
      });
      // The function's refusal ("This invoice changed while it was being
      // written off..."), not the SDK's non-2xx status line.
      if (error || data?.error) throw new Error(await extractEdgeFunctionError(error, data));
      toast({
        title: "Written off as bad debt",
        description: `${formatCents(data?.written_off_cents ?? balance)} recorded as uncollectible.`,
      });
      setWriteOffOpen(false);
      setWriteOffReason("");
      queryClient.invalidateQueries({ queryKey: ["invoice", id] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
    } catch (err: any) {
      toast({ title: "Could not write off", description: err.message, variant: "destructive" });
    } finally {
      setActionLoading(null);
    }
  };

  const formatCents = (cents: number) =>
    `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

  // The iOS app ignores window.print(), so say so there rather than nothing (XC-28).
  const handlePrint = () => {
    if (printCurrentPage() === "unavailable") toast(PRINT_UNAVAILABLE_TOAST);
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!invoice) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3">
        <FileText className="h-10 w-10 text-muted-foreground/30" />
        <p className="text-sm text-muted-foreground">Invoice not found</p>
        <Button variant="outline" size="sm" onClick={() => navigate("/invoices")}>
          Back to Invoices
        </Button>
      </div>
    );
  }

  const lineItems = invoice.invoice_line_items || [];
  const subtotal = lineItems.reduce((s: number, li: any) => s + (li.amount || 0), 0);
  const balance = invoice.amount_due - invoice.amount_paid;
  const status = invoice.status || "draft";
  // IP-10. Both payment buttons checked only "not paid or void", so an invoice
  // written off as bad debt, or refunded, offered Charge Card and Collect
  // Payment. The office rule is the one auto_charge and collect_payment enforce.
  const canTakePayment = balance > 0 && isOfficePayableInvoiceStatus(status);
  // The invoice's own contract when it has one ("" is none), else the company
  // default (IP-18). Before the contract_text column exists the key is absent,
  // and every invoice prints the default as it always did.
  const contractText = invoice.contract_text ?? docSettings?.invoice_contract_disclaimer ?? "";
  const statusConfig = STATUS_CONFIG[status] || STATUS_CONFIG.draft;
  const isDraft = status === "draft";
  // A part-paid invoice is still an open, actionable invoice — it can be
  // voided, re-sent and previewed like any other unpaid one.
  const isSentOrOpen = ["sent", "open", "partial"].includes(status);
  // Void is offered where manage-invoices allows it: a sent or part-paid
  // invoice whose payments do not already cover it (IP-22).
  const offersVoid = officeOffersVoid(invoice);
  const customerAddress = location
    ? `${location.address}${location.city ? `, ${location.city}` : ""}${location.state ? `, ${location.state}` : ""} ${location.zip || ""}`
    : null;

  return (
    <div className="min-h-screen bg-background pb-20">
      <MobileHeader
        title="Invoice"
        subtitle={`#${invoice.invoice_number || invoice.id.slice(0, 6).toUpperCase()} — ${invoice.customers?.name || ""}`}
        showBack
      />

      <div className="p-4 md:p-6 lg:p-8 pb-24 max-w-5xl mx-auto space-y-6">
        <StatusStripe status={status} className="-mt-2 md:-mt-3 print:hidden" />

        {/* Top bar. None of it belongs on the printed invoice (IP-33). */}
        <div className="flex items-center justify-between gap-3 print:hidden">
          <div className="hidden md:flex items-center gap-3">
            <Button variant="ghost" size="icon" onClick={() => navigate(-1)} className="shrink-0 hidden md:flex">
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div className="hidden md:block">
              <p className="text-xs text-muted-foreground">
                {company?.company_name || "Your Company"} &rsaquo; Invoice for {invoice.customers?.name}
              </p>
            </div>
          </div>

          {/* Wraps on a phone, so a long "Charge Card •••• 4242" stays on screen (IP-31). */}
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            {/* Collect payment — the primary action while money is still owed */}
            {/* Not disabled while a charge is in progress: recording cash or a
                check there cannot take the money twice. See the warning below. */}
            {canTakePayment && (
              <Button
                onClick={() => navigate(`/invoices/${id}/collect-payment`)}
                title={chargeSubmittedFor === id ? "A payment for this invoice is already in progress" : undefined}
                className="gap-1.5"
              >
                <CreditCard className="h-4 w-4" />
                Collect Payment
              </Button>
            )}
            {/* Auto-charge button if customer has autopay and the invoice can still take a payment */}
            {autopayMethod && canTakePayment && (
              <Button
                onClick={handleAutoCharge}
                disabled={autoChargeLoading || chargeSubmittedFor === id}
                title={chargeSubmittedFor === id ? "A payment for this invoice is still clearing" : undefined}
                className="gap-1.5 bg-card"
                variant="outline"
              >
                {autoChargeLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
                Charge {autopayMethod.payment_type === "card" ? "Card" : "ACH"} •••• {autopayMethod.last4}
              </Button>
            )}
            {/* Send Text Message, Edit and More Actions are desktop-only: on a
                phone the sticky bar's Send Invoice and its menu hold the same
                actions, and this row ran off the screen (IP-31). */}
            {isDraft && (
              <Button
                onClick={() => setSmsDialogOpen(true)}
                disabled={!!actionLoading}
                variant="outline"
                className="gap-1.5 hidden md:inline-flex"
              >
                <MessageSquare className="h-4 w-4" />
                Send Text Message
              </Button>
            )}
            <Button variant="outline" size="sm" className="gap-1.5 bg-card hidden md:inline-flex" onClick={() => navigate(`/invoices/new?edit=${id}`)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1.5 bg-card hidden md:inline-flex">
                  <MoreHorizontal className="h-4 w-4" /> More Actions
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Send as...</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setEmailDialogOpen(true)}>
                  <Mail className="h-4 w-4 mr-2" /> Email
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setSmsDialogOpen(true)}>
                  <MessageSquare className="h-4 w-4 mr-2" /> Text Message
                </DropdownMenuItem>

                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Mark as...</DropdownMenuLabel>
                {/* Shown for a DRAFT, and it calls finalize.
                    It was gated on isSentOrOpen — offering "mark as sent" only
                    for invoices already sent — and called `sync`, which for an
                    invoice with no Stripe counterpart reads nothing and changes
                    nothing, then toasted "Status synced". So the one control for
                    "I gave this to the customer myself, record it" did nothing,
                    and a draft could only ever leave draft by emailing.
                    finalize is the no-send path: status='sent' + issued_at. */}
                {status === "draft" && (
                  <DropdownMenuItem onClick={() => handleAction("finalize")} disabled={!!actionLoading}>
                    {/* With a Stripe invoice, finalize has Stripe email the customer (IP-24). */}
                    <CheckCircle className="h-4 w-4 mr-2" /> {invoice.stripe_invoice_id ? "Sent (Stripe emails the customer)" : "Sent"}
                  </DropdownMenuItem>
                )}

                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handlePrint}>
                  <Printer className="h-4 w-4 mr-2" /> Print
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handlePrint}>
                  <Download className="h-4 w-4 mr-2" /> Download PDF
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setClientPreviewOpen(true)}>
                  <Eye className="h-4 w-4 mr-2" /> View as Client
                </DropdownMenuItem>

                {(offersVoid || (isSentOrOpen && balance > 0)) && (
                  <>
                    <DropdownMenuSeparator />
                    {offersVoid && (
                      <DropdownMenuItem
                        onClick={() => setConfirmVoidOpen(true)}
                        disabled={!!actionLoading}
                        className="text-destructive focus:text-destructive"
                      >
                        <Ban className="h-4 w-4 mr-2" /> Void Invoice
                      </DropdownMenuItem>
                    )}
                    {isSentOrOpen && balance > 0 && (
                      <DropdownMenuItem
                        onClick={() => setWriteOffOpen(true)}
                        disabled={!!actionLoading}
                        className="text-destructive focus:text-destructive"
                      >
                        <Ban className="h-4 w-4 mr-2" /> Write Off as Bad Debt
                      </DropdownMenuItem>
                    )}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* IP-11. Charge is locked once a payment for this invoice is found in
            progress, but Collect Payment runs no such check yet (IP-57): a saved
            method or a payment link there would take the money a second time. */}
        {chargeSubmittedFor === id && canTakePayment && (
          <div
            role="status"
            data-testid="payment-in-progress-warning"
            className="rounded-xl border border-warning-surface bg-warning-surface/40 p-4 flex gap-3 print:hidden"
          >
            <AlertTriangle className="h-5 w-5 text-warning-on-surface shrink-0 mt-0.5" />
            <p className="text-sm text-foreground">
              A payment for this invoice is already in progress. You can still record cash or a check with Collect
              Payment, but don't charge a saved card or bank account or send a payment link until the balance updates.
            </p>
          </div>
        )}

        {/* Invoice document card — Jobber: plain white sheet, no accent stripe */}
        <Card className="border-border overflow-hidden print:shadow-none print:border-0">
          <CardContent className="p-6 md:p-8 space-y-8">
            {/* Company header */}
            <DocumentCompanyHeader />

            {/* Header row */}
            <div className="flex items-start justify-between flex-wrap gap-4">
              <div className="space-y-2">
                {/* Status badge */}
                <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${statusConfig.bgColor}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${statusConfig.dotColor}`} />
                  {statusConfig.label}
                </span>
                <h1 className="text-3xl md:text-4xl font-bold text-foreground">
                  {invoice.customers?.customer_type === "commercial" && invoice.customers?.business_name && (
                    <span className="block text-lg font-semibold text-muted-foreground mb-1">{invoice.customers.business_name}</span>
                  )}
                  {invoice.customers?.name || "Unknown Client"}
                </h1>
                {invoice.description && (
                  <p className="text-base text-muted-foreground font-medium">{invoice.description}</p>
                )}
              </div>

              {/* Invoice details sidebar */}
              <div className="text-sm space-y-2 min-w-[200px]">
                <h3 className="font-semibold text-foreground mb-2">Invoice details</h3>
                <div className="flex justify-between gap-6">
                  <span className="text-muted-foreground">Issued</span>
                  <span className="text-foreground">
                    {invoice.issued_at ? format(new Date(invoice.issued_at), "MMM dd, yyyy") : "Not sent yet"}
                  </span>
                </div>
                <div className="flex justify-between gap-6">
                  <span className="text-muted-foreground">Due</span>
                  <span className="text-foreground">
                    {invoice.due_date ? format(parseDateOnly(invoice.due_date), "MMM dd, yyyy") : "—"}
                  </span>
                </div>
                <div className="flex justify-between gap-6">
                  <span className="text-muted-foreground">Invoice #</span>
                  <span className="text-foreground">#{invoice.invoice_number || invoice.id.slice(0, 6).toUpperCase()}</span>
                </div>
                {docSettings?.invoice_show_paid_date !== false && invoice.paid_at && (
                  <div className="flex justify-between gap-6">
                    <span className="text-muted-foreground">Paid</span>
                    <span className="text-foreground font-medium">
                      {format(new Date(invoice.paid_at), "MMM dd, yyyy")}
                    </span>
                  </div>
                )}
                {/* Past Due only on an invoice the customer is still asked to pay.
                    "Not paid or void" stamped written-off and refunded invoices
                    too (IP-20). */}
                {docSettings?.invoice_late_stamp && invoice.due_date && isPayableInvoiceStatus(invoice.status) && parseDateOnly(invoice.due_date) < new Date() && (
                  <div className="mt-2 inline-block bg-destructive/10 text-destructive text-xs font-bold uppercase px-2.5 py-1 rounded border border-destructive/20">
                    Past Due
                  </div>
                )}
              </div>
            </div>

            {/* Address row */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
              <div>
                <h4 className="font-semibold text-foreground mb-1">Billing address</h4>
                <p className="text-muted-foreground">
                  {customerAddress || "No address on file"}
                </p>
              </div>
              <div>
                <h4 className="font-semibold text-foreground mb-1">Property Address</h4>
                <p className="text-muted-foreground">
                  {customerAddress ? "(Same as billing address)" : "—"}
                </p>
              </div>
              <div>
                <h4 className="font-semibold text-foreground mb-1">Contact details</h4>
                <p className="text-muted-foreground">{invoice.customers?.phone || "—"}</p>
                <p className="text-muted-foreground">{invoice.customers?.email || "—"}</p>
              </div>
            </div>

            <Separator />

            {/* Line items */}
            <div>
              {lineItems.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No line items</p>
              ) : isMobile ? (
                <div>
                  {lineItems.map((li: any) => (
                    <MobileLineItem
                      key={li.id}
                      name={li.description}
                      quantity={li.quantity}
                      unitAmount={li.unit_amount}
                      totalAmount={li.amount}
                    />
                  ))}
                </div>
              ) : (
                <>
                  <div className={`grid gap-2 pb-2 border-b border-border text-xs font-medium text-muted-foreground ${
                    [true, docSettings?.invoice_show_qty !== false, docSettings?.invoice_show_unit_price !== false, docSettings?.invoice_show_total_cost !== false].filter(Boolean).length === 4
                      ? 'grid-cols-[1fr_80px_100px_100px]'
                      : [true, docSettings?.invoice_show_qty !== false, docSettings?.invoice_show_unit_price !== false, docSettings?.invoice_show_total_cost !== false].filter(Boolean).length === 3
                      ? 'grid-cols-[1fr_80px_100px]'
                      : [true, docSettings?.invoice_show_qty !== false, docSettings?.invoice_show_unit_price !== false, docSettings?.invoice_show_total_cost !== false].filter(Boolean).length === 2
                      ? 'grid-cols-[1fr_100px]'
                      : 'grid-cols-[1fr]'
                  }`}>
                    <span>Product / Service</span>
                    {(docSettings?.invoice_show_qty !== false) && <span className="text-right">Qty.</span>}
                    {(docSettings?.invoice_show_unit_price !== false) && <span className="text-right">Unit Price</span>}
                    {(docSettings?.invoice_show_total_cost !== false) && <span className="text-right">Total</span>}
                  </div>
                  {lineItems.map((li: any) => (
                    <div key={li.id} className={`grid gap-2 py-3 border-b border-border last:border-b-0 text-sm ${
                      [true, docSettings?.invoice_show_qty !== false, docSettings?.invoice_show_unit_price !== false, docSettings?.invoice_show_total_cost !== false].filter(Boolean).length === 4
                        ? 'grid-cols-[1fr_80px_100px_100px]'
                        : [true, docSettings?.invoice_show_qty !== false, docSettings?.invoice_show_unit_price !== false, docSettings?.invoice_show_total_cost !== false].filter(Boolean).length === 3
                        ? 'grid-cols-[1fr_80px_100px]'
                        : [true, docSettings?.invoice_show_qty !== false, docSettings?.invoice_show_unit_price !== false, docSettings?.invoice_show_total_cost !== false].filter(Boolean).length === 2
                        ? 'grid-cols-[1fr_100px]'
                        : 'grid-cols-[1fr]'
                    }`}>
                      <div>
                        <p className="font-medium text-foreground">{li.description}</p>
                      </div>
                      {(docSettings?.invoice_show_qty !== false) && <p className="text-right text-muted-foreground">{li.quantity}</p>}
                      {(docSettings?.invoice_show_unit_price !== false) && <p className="text-right text-muted-foreground">{formatCents(li.unit_amount)}</p>}
                      {(docSettings?.invoice_show_total_cost !== false) && <p className="text-right font-medium text-foreground">{formatCents(li.amount)}</p>}
                    </div>
                  ))}
                </>
              )}
            </div>

            {/* Totals — Jobber style: right-aligned block, green Total due */}
            <div className="flex md:justify-end">
              <div className="w-full md:w-64 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="font-medium text-foreground">{formatCents(subtotal)}</span>
                </div>
                <Separator />
                <div className="flex justify-between text-base">
                  <span className="font-bold text-foreground">Total</span>
                  <span className="font-bold text-foreground">{formatCents(invoice.amount_due)}</span>
                </div>
                {invoice.amount_paid > 0 && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Paid</span>
                    <span className="text-foreground font-medium">-{formatCents(invoice.amount_paid)}</span>
                  </div>
                )}
                {balance > 0 && balance !== invoice.amount_due && (
                  <>
                    <Separator />
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Balance due</span>
                      <span className="font-bold text-foreground">{formatCents(balance)}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Notes */}
            {invoice.notes && (
              <>
                <Separator />
                <div>
                  <h4 className="font-semibold text-foreground text-sm mb-1">Notes</h4>
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">{invoice.notes}</p>
                </div>
              </>
            )}

            {/* Contract / Disclaimer */}
            {contractText && (
              <>
                <Separator />
                <div>
                  <h4 className="font-semibold text-foreground text-sm mb-1">Contract / Disclaimer</h4>
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">{contractText}</p>
                </div>
              </>
            )}

            {/* Account balance (customer's outstanding across other invoices) */}
            {docSettings?.invoice_show_account_balance && typeof accountBalanceCents === "number" && (
              <>
                <Separator />
                <div>
                  <h4 className="font-semibold text-foreground text-sm mb-1">Account balance</h4>
                  <p className="text-sm text-muted-foreground">
                    Outstanding balance on other invoices:{" "}
                    <span className="font-semibold text-foreground">{formatCents(accountBalanceCents)}</span>
                  </p>
                </div>
              </>
            )}

            {/* Return payment stub (tear-off for #8 envelopes). Not on a
                written-off or refunded invoice, which asks for no payment. */}
            {docSettings?.invoice_return_stub && (invoice.status === "draft" || isPayableInvoiceStatus(invoice.status)) && (
              <>
                <Separator />
                <div className="border-t-2 border-dashed border-border pt-4">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Return with payment</p>
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <p className="text-xs text-muted-foreground">Remit to</p>
                      <p className="font-medium text-foreground">{companyRemit?.company_name || ""}</p>
                      {companyRemit?.street1 && <p className="text-muted-foreground">{companyRemit.street1}</p>}
                      {companyRemit?.street2 && <p className="text-muted-foreground">{companyRemit.street2}</p>}
                      {(companyRemit?.city || companyRemit?.state || companyRemit?.zip) && (
                        <p className="text-muted-foreground">
                          {[companyRemit?.city, companyRemit?.state].filter(Boolean).join(", ")} {companyRemit?.zip || ""}
                        </p>
                      )}
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-muted-foreground">Invoice #</p>
                      <p className="font-medium text-foreground">#{invoice.invoice_number || invoice.id.slice(0, 6).toUpperCase()}</p>
                      <p className="text-xs text-muted-foreground mt-2">Amount due</p>
                      <p className="font-bold text-foreground">{formatCents(balance)}</p>
                    </div>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* The office's own notes (IP-14). Outside the document card and hidden
            in print: they were saved into notes, which prints, shows in View
            as Client and reaches the portal. */}
        {(invoice.internal_notes || paymentProblems.length > 0) && (
          <Card className="border-border print:hidden">
            <CardContent className="p-4 md:p-6 space-y-1">
              <h4 className="font-semibold text-foreground text-sm">Internal notes</h4>
              <p className="text-xs text-muted-foreground">
                Only your team sees these: not printed, not in View as Client, not in the customer portal.
              </p>
              {invoice.internal_notes && (
                <p className="text-sm text-foreground whitespace-pre-wrap pt-1">{invoice.internal_notes}</p>
              )}
              {paymentProblems.length > 0 && (
                <div className="pt-2 space-y-1.5">
                  <h5 className="text-xs font-semibold text-foreground">Payment problems reported by Stripe</h5>
                  {paymentProblems.map((p) => (
                    <div key={p.id} className="text-sm">
                      <p className="text-foreground whitespace-pre-wrap">{p.entity_label}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {format(new Date(p.created_at), "MMM dd, yyyy h:mm a")}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <RecordProvenance record={invoice as any} className="px-1 print:hidden" />
      </div>

      {/* Mobile sticky action bar */}
      <div className={cn(
        "md:hidden print:hidden fixed bottom-0 left-0 right-0 z-50 bg-card/95 backdrop-blur-sm border-t border-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] flex gap-2 items-stretch",
        keyboardVisible && "hidden"
      )}>
        {isDraft && (
          <Button
            className="flex-1 h-11 gap-2 text-sm font-semibold"
            onClick={() => setSmsDialogOpen(true)}
            disabled={!!actionLoading}
          >
            <Send className="h-4 w-4" /> Send Invoice
          </Button>
        )}
        {isSentOrOpen && (
          <Button
            variant="outline"
            className="flex-1 h-11 gap-2 text-sm font-semibold"
            onClick={() => handleAction("sync")}
            disabled={!!actionLoading}
          >
            {actionLoading === "sync" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
            Sync Status
          </Button>
        )}
        {status === "paid" && (
          <Button variant="outline" className="flex-1 h-11 gap-2" onClick={handlePrint}>
            <Download className="h-4 w-4" /> Download PDF
          </Button>
        )}
        {status === "void" && (
          <Button variant="outline" className="flex-1 h-11 gap-2 text-muted-foreground" disabled>
            <Ban className="h-4 w-4" /> Voided
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" className="h-11 w-11 shrink-0">
              <MoreHorizontal className="h-5 w-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Send as…</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => setEmailDialogOpen(true)}>
              <Mail className="h-4 w-4 mr-2" /> Email
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setSmsDialogOpen(true)}>
              <MessageSquare className="h-4 w-4 mr-2" /> Text Message
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => navigate(`/invoices/new?edit=${id}`)}>
              <Pencil className="h-4 w-4 mr-2" /> Edit
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handlePrint}>
              <Printer className="h-4 w-4 mr-2" /> Print / PDF
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setClientPreviewOpen(true)}>
              <Eye className="h-4 w-4 mr-2" /> View as Client
            </DropdownMenuItem>
            {/* The same Mark as Sent and Write Off the desktop menu has: the
                top row's More Actions is hidden on a phone (IP-31). */}
            {status === "draft" && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Mark as…</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => handleAction("finalize")} disabled={!!actionLoading}>
                  <CheckCircle className="h-4 w-4 mr-2" /> {invoice.stripe_invoice_id ? "Sent (Stripe emails the customer)" : "Sent"}
                </DropdownMenuItem>
              </>
            )}
            {(offersVoid || (isSentOrOpen && balance > 0)) && (
              <>
                <DropdownMenuSeparator />
                {offersVoid && (
                  <DropdownMenuItem
                    onClick={() => setConfirmVoidOpen(true)}
                    disabled={!!actionLoading}
                    className="text-destructive focus:text-destructive"
                  >
                    <Ban className="h-4 w-4 mr-2" /> Void Invoice
                  </DropdownMenuItem>
                )}
                {isSentOrOpen && balance > 0 && (
                  <DropdownMenuItem
                    onClick={() => setWriteOffOpen(true)}
                    disabled={!!actionLoading}
                    className="text-destructive focus:text-destructive"
                  >
                    <Ban className="h-4 w-4 mr-2" /> Write Off as Bad Debt
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>


      {/* Void confirmation */}
      <AlertDialog open={writeOffOpen} onOpenChange={setWriteOffOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Write off {formatCents(balance)} as bad debt?</AlertDialogTitle>
            <AlertDialogDescription>
              Use this when the invoice was correct but you have given up collecting it. It stays
              on the books as a loss, which keeps your collection figures honest and the amount
              deductible. To cancel an invoice that should never have been raised, void it instead.
              Any payments already received are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            <Label htmlFor="write-off-reason">Reason</Label>
            <Textarea
              id="write-off-reason"
              value={writeOffReason}
              onChange={(e) => setWriteOffReason(e.target.value)}
              placeholder="e.g. Customer unreachable after six attempts; account closed"
              rows={3}
            />
            <p className="text-xs text-muted-foreground">
              Recorded against the invoice. Required — an unexplained write-off is impossible to
              reconstruct at year end.
            </p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!actionLoading}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!!actionLoading || !writeOffReason.trim()}
              onClick={(e) => { e.preventDefault(); handleWriteOff(); }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Write Off
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmVoidOpen} onOpenChange={setConfirmVoidOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Void this invoice?</AlertDialogTitle>
            <AlertDialogDescription>
              The invoice will be voided and the customer will no longer be able to pay it. Payments already recorded stay on the books. This can't be undone from the app.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!actionLoading}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!!actionLoading}
              onClick={(e) => {
                e.preventDefault();
                setConfirmVoidOpen(false);
                handleAction("void");
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Void Invoice
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <InvoiceEmailDialog
        open={emailDialogOpen}
        onOpenChange={setEmailDialogOpen}
        onSend={async ({ subject, body }) => {
          // The composed subject and message travel with the send. This called
          // the right action already, but passed neither — so whatever the
          // office wrote in the dialog was replaced by the stock template.
          const { data, error } = await supabase.functions.invoke("manage-invoices", {
            body: {
              action: "send_portal_email",
              invoice_id: id,
              custom_subject: subject || undefined,
              custom_message: body || undefined,
            },
          });
          // A refusal (a void or written-off invoice) comes back as a 409 with
          // the reason in its body; show that, not the SDK's status line.
          if (error || data?.error) {
            const message = await extractEdgeFunctionError(error, data);
            toast({ title: "Error", description: message, variant: "destructive" });
            throw new Error(message);
          }
          // The email is out, but something after it did not land (the
          // invoice could not be marked sent). Not an error: the customer has
          // the link. The office is told what to do.
          if (data?.warning) {
            toast({ title: "Email sent", description: data.warning });
          } else {
            toast({ title: "Invoice sent" });
          }
          queryClient.invalidateQueries({ queryKey: ["invoice", id] });
          queryClient.invalidateQueries({ queryKey: ["invoices"] });
        }}
        customerName={invoice.customers?.name || "Customer"}
        customerEmail={invoice.customers?.email || null}
        invoiceNumber={String(invoice.invoice_number || invoice.id.slice(0, 6).toUpperCase())}
        companyName={company?.company_name || "Your Company"}
        companyEmail={company?.email}
        totalFormatted={formatCents(invoice.amount_due)}
        balanceFormatted={formatCents(balance)}
        dueDate={invoice.due_date ? format(parseDateOnly(invoice.due_date), "MMM dd, yyyy") : null}
      />

      <InvoiceSmsDialog
        open={smsDialogOpen}
        onOpenChange={setSmsDialogOpen}
        customerName={invoice.customers?.name || "Customer"}
        customerPhone={invoice.customers?.phone || null}
        invoiceNumber={String(invoice.invoice_number || invoice.id.slice(0, 6).toUpperCase())}
        invoiceId={invoice.id}
        companyName={company?.company_name || "Your Company"}
        totalFormatted={formatCents(invoice.amount_due)}
        onSent={() => {
          // send-document-sms moves a draft to sent; refetch so the page stops offering Send Invoice again (IP-43).
          queryClient.invalidateQueries({ queryKey: ["invoice", id] });
          queryClient.invalidateQueries({ queryKey: ["invoices"] });
        }}
      />

      <ClientPreviewDialog
        open={clientPreviewOpen}
        onOpenChange={setClientPreviewOpen}
        type="invoice"
        data={invoice}
        docSettings={docSettings}
      />
    </div>
  );
}
