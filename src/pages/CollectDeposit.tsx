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

const escapeForRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Does this invoice description record a deposit against THIS quote?
 *
 * Four routes record a deposit and each writes its own description:
 *   office  (this file)                    `Deposit for Quote #<first 8 of the id>`
 *   portal  (client-portal)                `Deposit for Quote <first 8 of the id>`
 *   webhook (stripe-webhook, both paths)   `Deposit for Quote #<quote_number> (<first 8 of the id>)`
 *
 * The quote-number form is anchored on the right: `#30` is a substring of
 * `#302`, and the volume tenant's quote numbers run 1..302 today with 100
 * prefix pairs among them — an unanchored includes() reported a deposit as
 * already paid on a quote that had never been paid at all.
 *
 * THIS IS THE THIRD COPY of this rule (client-portal/index.ts:61 and
 * collect-deposit/index.ts:98 are the other two). It is duplicated rather than
 * shared because those two are Deno edge functions and this is the browser
 * bundle, and there is no module all three import today. They must agree; a
 * shared source both builds pull from is the right fix and is a separate change.
 */
function depositDescriptionMatcher(quoteId: string, quoteNumber: unknown): (d: string | null) => boolean {
  const idPrefix = String(quoteId).slice(0, 8).toUpperCase();
  const numberRe =
    quoteNumber === null || quoteNumber === undefined || String(quoteNumber) === ""
      ? null
      : new RegExp(`#${escapeForRegExp(String(quoteNumber))}(?!\\d)`);
  return (description: string | null) => {
    const d = (description || "").toUpperCase();
    return d.includes(idPrefix) || (numberRe !== null && numberRe.test(d));
  };
}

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

  // The card surcharge is READ, never assumed. This screen writes money — an
  // invoice marked paid, a fee line item, and a credit against the quote — so
  // the settings row is a precondition of the page, not a decoration on it.
  // Every state flag is bound because the failure this closes is precisely
  // "the read had not landed and the UI carried on with a guess anyway".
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

  // ── The OTHER record of what has already been collected ──
  //
  // Two independent records of the same fact, and either one can be missing on
  // its own:
  //   quotes.deposit_paid_cents — the ledger QuoteDetail, JobDetail and
  //     InvoiceCreate treat as authoritative. Both webhook deposit paths credit
  //     it LAST, after the deposit invoice is inserted, and both log-and-answer
  //     200 when that credit fails or matches no rows. So it can read 0 with
  //     the money genuinely collected and invoiced.
  //   the deposit invoices themselves — written by all four routes.
  //
  // collect-deposit:88-133 and client-portal:800-836 both take the LARGER of
  // the two for exactly that reason. This screen took the ledger ALONE, so in
  // the one state where the ledger credit was lost it showed the FULL deposit
  // outstanding — while collect-deposit, called from the same screen, answered
  // 409 deposit_already_paid. Proven live on the volume tenant against quote
  // #294: with a $100.00 deposit invoice present and deposit_paid_cents forced
  // to 0, the edge functions computed 0 remaining and this screen computed
  // 10000. handleStripeCharge survived because the edge function refused it;
  // handleManualPayment calls no edge function and would have taken it again.
  //
  // No `.ilike("description", "%Deposit for Quote%")` prefilter, on purpose.
  // The JS matcher is the authority in the other two routes as well
  // (collect-deposit says so in as many words: filter in JS "rather than
  // assembling a PostgREST .or() out of values that could contain its
  // delimiters"), one customer's invoice list is small, and two columns come
  // back.
  const {
    data: depositInvoices,
    isPending: depositInvoicesPending,
    isError: depositInvoicesUnavailable,
    error: depositInvoicesError,
    refetch: refetchDepositInvoices,
  } = useQuery({
    queryKey: ["quote-deposit-invoices", id, quote?.customer_id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("amount_paid, description")
        .eq("customer_id", quote.customer_id);
      if (error) throw error;
      return (data ?? []) as Array<{ amount_paid: number | null; description: string | null }>;
    },
    enabled: canAccess && !!quote?.customer_id,
  });

  if (!canAccess) return <Navigate to="/home" replace />;

  // The surcharge rate gates the page as hard as the quote does. Rendering the
  // payment controls before it lands is what let a pending read be treated as a
  // loaded one.
  if (isLoading || settingsPending) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  // The rate could not be read, so we do not know whether this tenant charges
  // 0% or 3% — and this screen WRITES whatever it believes onto a homeowner's
  // invoice. It refuses to take a payment rather than substitute a number.
  // A rate is never allowed a hardcoded non-zero default: zero is a real,
  // configured answer here, so a fallback of 3 cannot be defended as "sensible".
  if (settingsUnavailable || !companySettings) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <h1 className="text-lg font-bold text-foreground">Payment settings unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The credit-card surcharge rate for this company could not be loaded, so this deposit
          cannot be collected right now. Nothing has been charged or recorded.
        </p>
        {settingsError instanceof Error && (
          <p className="mt-2 text-xs text-muted-foreground">{settingsError.message}</p>
        )}
        <div className="mt-6 flex items-center justify-center gap-2">
          <Button variant="outline" onClick={() => navigate(`/quotes/${id}`)}>
            Back to quote
          </Button>
          <Button onClick={() => void refetchSettings()}>Retry</Button>
        </div>
      </div>
    );
  }

  if (!quote) {
    return <div className="text-center py-20 text-muted-foreground">Quote not found</div>;
  }

  // Still reading what has already been paid. Rendering the payment controls
  // now would show a full deposit outstanding for a moment — the exact wrong
  // number, and the one the office would act on.
  if (depositInvoicesPending) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  // The prior-deposit read failed, so we do not know what has already been
  // collected. There is no safe amount to charge in that state — this is the
  // same refusal collect-deposit and client-portal already make on the server
  // ("Could not confirm what has already been paid on this quote"), and it
  // matters more here because handleManualPayment has no server behind it.
  if (depositInvoicesUnavailable) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <h1 className="text-lg font-bold text-foreground">Deposit history unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          What has already been paid against this quote could not be read, so this deposit cannot
          be collected right now. Nothing has been charged or recorded.
        </p>
        {depositInvoicesError instanceof Error && (
          <p className="mt-2 text-xs text-muted-foreground">{depositInvoicesError.message}</p>
        )}
        <div className="mt-6 flex items-center justify-center gap-2">
          <Button variant="outline" onClick={() => navigate(`/quotes/${id}`)}>
            Back to quote
          </Button>
          <Button onClick={() => void refetchDepositInvoices()}>Retry</Button>
        </div>
      </div>
    );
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

  // quotes.deposit_paid_cents is the deposit LEDGER. The client portal and the
  // Stripe-checkout webhook both credit it; this screen credits it too, at the
  // bottom of handleManualPayment. Until now it was written here and read
  // nowhere — "Outstanding Deposit" was a plain alias for the CONFIGURED
  // deposit, so a homeowner who had already paid through the portal was shown
  // the full amount still owing and the office took it a second time.
  const matchesThisQuote = depositDescriptionMatcher(id!, quote.quote_number);
  const ledgerPaidCents = Number(quote.deposit_paid_cents || 0);
  const invoicePaidCents = (depositInvoices ?? [])
    .filter((i) => matchesThisQuote(i.description))
    .reduce((sum, i) => sum + (Number(i.amount_paid) || 0), 0);
  // The LARGER of the two, exactly as collect-deposit:133 and
  // client-portal:836 do it. Taking the larger can only ever REDUCE what is
  // charged, which is the safe direction for a number that becomes a charge.
  const depositPaidCents = Math.max(ledgerPaidCents, invoicePaidCents);
  const outstandingCents = Math.max(0, displayDepositCents - depositPaidCents);
  const alreadyPaidInFull = outstandingCents <= 0;
  const chargeAmountCents = enteredAmount !== null ? Math.round(enteredAmount * 100) : outstandingCents;

  // Credit-card surcharge — configurable in Admin → Settings; card payments only.
  // company_settings.cc_surcharge_pct is NOT NULL DEFAULT 0 and the gate above
  // guarantees the row is loaded, so `?? 0` can only stand in for a column that
  // is genuinely absent. It must never be a non-zero literal.
  const CC_SURCHARGE_PCT = Number((companySettings as any).cc_surcharge_pct ?? 0) / 100;
  const surchargePctLabel = (CC_SURCHARGE_PCT * 100).toFixed(2).replace(/\.?0+$/, "");
  // "(+0% fee)" hung off every card option reads as a bug rather than as
  // "there is no fee", so the suffix disappears when nothing is charged.
  const cardFeeSuffix = CC_SURCHARGE_PCT > 0 ? ` (+${surchargePctLabel}% fee)` : "";
  const isCardMethod = paymentMethod === "card" || paymentMethod === "record_card";
  const surchargeCents = isCardMethod ? Math.round(chargeAmountCents * CC_SURCHARGE_PCT) : 0;
  const totalWithSurchargeCents = chargeAmountCents + surchargeCents;

  // NOT quotes.quote_number — the first 8 characters of the quote id. It is
  // named quoteRef because it was named quoteNumber, and three separate
  // readers of `Deposit for Quote #${...}` (this file's own comments, the
  // collect-deposit matcher, and a review of all three deposit routes) each
  // concluded from the name that this screen writes the quote NUMBER. It does
  // not; the Stripe webhook is the only route that does.
  const quoteRef = id?.slice(0, 8).toUpperCase() || "";
  const customerName = quote.customers?.name || "Customer";
  const propertyAddress = quote.locations
    ? `${quote.locations.address}${quote.locations.city ? `, ${quote.locations.city}` : ""}${quote.locations.state ? `, ${quote.locations.state}` : ""} ${quote.locations.zip || ""}`
    : quote.customers?.address || "—";
  const billingAddress = quote.customers
    ? `${quote.customers.address || ""}${quote.customers.city ? `\n${quote.customers.city}` : ""}${quote.customers.state ? `, ${quote.customers.state}` : ""} ${quote.customers.zip || ""}`
    : "";

  const isStripeMethod = (paymentMethod === "card" || paymentMethod === "ach");

  // Belt and braces behind the render gate. React Query can flip a query into
  // an error state after a first success (a background refetch that 401s), and
  // this is the last point before money is written or charged.
  const surchargeRateIsKnown = () => {
    if (settingsPending || settingsUnavailable || !companySettings) {
      toast({
        title: "Card fee setting unavailable",
        description: "The surcharge rate could not be read. Reload the page before taking a payment.",
        variant: "destructive",
      });
      return false;
    }
    return true;
  };

  const validateAmount = () => {
    // The ledger gate. It comes first because "nothing is outstanding" is a
    // different answer from "you typed a bad number", and the office needs to
    // be told which. The edge function enforces the same cap independently —
    // this screen is the convenience, that function is the boundary.
    if (alreadyPaidInFull) {
      toast({
        title: "Deposit already paid",
        description: `${formatCents(depositPaidCents)} has already been collected on this quote. There is nothing outstanding to charge.`,
        variant: "destructive",
      });
      return false;
    }
    if (chargeAmountCents <= 0) {
      toast({ title: "Invalid amount", description: "Enter a valid payment amount.", variant: "destructive" });
      return false;
    }
    // Capped on what REMAINS, not on the quote total. Capping on the total is
    // what let the full deposit be taken again after it had already been paid.
    if (chargeAmountCents > outstandingCents) {
      toast({
        title: "Amount exceeds what is outstanding",
        description: `${formatCents(depositPaidCents)} has already been collected on this quote, so at most ${formatCents(outstandingCents)} remains.`,
        variant: "destructive",
      });
      return false;
    }
    return true;
  };

  /**
   * Re-read what has already been paid, from the database, right now.
   *
   * THE SERVER IS THE BOUNDARY AND THIS PATH DOES NOT HAVE ONE.
   * handleStripeCharge is answered by collect-deposit, which recomputes
   * required / paid / remaining itself and refuses with 409 — whatever this
   * component believes, that function decides. handleManualPayment inserts the
   * paid invoice and credits the ledger straight from the browser through RLS,
   * so what this component last rendered IS the only guard, and React Query
   * hands it a cache that can be minutes old — during which the same deposit
   * can have been paid in the client portal.
   *
   * This closes the stale-cache window. It does NOT make this path as safe as
   * the Stripe path: a tampered or out-of-date client can still write these
   * rows directly. The real fix is a record_manual_deposit action on
   * collect-deposit that does the same requiredCents / paidCents /
   * remainingCents arithmetic server-side and performs the writes itself; that
   * is a change to an edge function, not to this screen.
   *
   * Returns null when the read failed. There is no safe amount to record
   * against prior payments we could not read, so the caller must record nothing.
   */
  const readFreshDepositState = async (): Promise<{ paidCents: number; outstandingCents: number } | null> => {
    const { data: freshQuote, error: freshQuoteErr } = await supabase
      .from("quotes")
      .select("quote_number, deposit_paid_cents")
      .eq("id", id!)
      .maybeSingle();
    if (freshQuoteErr || !freshQuote) {
      toast({
        title: "Could not confirm what has already been paid",
        description: "This quote's deposit balance could not be re-read, so nothing was recorded. Try again.",
        variant: "destructive",
      });
      return null;
    }
    const { data: freshInvoices, error: freshInvoicesErr } = await supabase
      .from("invoices")
      .select("amount_paid, description")
      .eq("customer_id", quote.customer_id);
    if (freshInvoicesErr) {
      toast({
        title: "Could not confirm what has already been paid",
        description: "This customer's deposit invoices could not be read, so nothing was recorded. Try again.",
        variant: "destructive",
      });
      return null;
    }
    const matches = depositDescriptionMatcher(id!, freshQuote.quote_number);
    const paidCents = Math.max(
      Number(freshQuote.deposit_paid_cents || 0),
      (freshInvoices ?? [])
        .filter((i: { description: string | null }) => matches(i.description))
        .reduce((sum: number, i: { amount_paid: number | null }) => sum + (Number(i.amount_paid) || 0), 0),
    );
    return { paidCents, outstandingCents: Math.max(0, displayDepositCents - paidCents) };
  };

  const handleStripeCharge = async () => {
    if (!surchargeRateIsKnown()) return;
    if (!validateAmount()) return;
    setCharging(true);
    try {
      const { data, error } = await supabase.functions.invoke("collect-deposit", {
        body: {
          quote_id: id,
          amount_cents: chargeAmountCents,
          customer_email: quote.customers?.email || null,
          customer_name: customerName,
          description: `Deposit for Quote #${quoteRef}`,
          payment_method_type: paymentMethod === "ach" ? "us_bank_account" : "card",
        },
      });
      // The function refuses an over-collection with a 409 and a specific
      // message ("deposit already paid", "only N cents remain"). invoke()
      // flattens every non-2xx into "Edge Function returned a non-2xx status
      // code", which tells the office nothing and reads as a system fault
      // rather than as the guard doing its job. Read the body back out.
      if (error) {
        const res = (error as { context?: Response }).context;
        if (res && typeof res.json === "function") {
          const detail = await res.json().catch(() => null);
          if (detail?.error) throw new Error(String(detail.error));
        }
        throw error;
      }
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
    if (!surchargeRateIsKnown()) return;
    if (!validateAmount()) return;
    setCharging(true);
    try {
      // The last check before a write with no server behind it — see
      // readFreshDepositState. validateAmount() above judged the RENDERED
      // numbers; this judges the ones in the database at this instant.
      const fresh = await readFreshDepositState();
      if (!fresh) return;
      if (fresh.outstandingCents <= 0) {
        toast({
          title: "Deposit already paid",
          description: `${formatCents(fresh.paidCents)} has already been collected on this quote. Nothing was recorded.`,
          variant: "destructive",
        });
        await queryClient.invalidateQueries({ queryKey: ["quote", id] });
        await refetchDepositInvoices();
        return;
      }
      if (chargeAmountCents > fresh.outstandingCents) {
        toast({
          title: "Amount exceeds what is outstanding",
          description: `${formatCents(fresh.paidCents)} has already been collected on this quote, so at most ${formatCents(fresh.outstandingCents)} remains. Nothing was recorded.`,
          variant: "destructive",
        });
        await queryClient.invalidateQueries({ queryKey: ["quote", id] });
        await refetchDepositInvoices();
        return;
      }

      // Create an invoice for this deposit
      const { data: invoice, error: invoiceErr } = await supabase.from("invoices").insert({
        customer_id: quote.customer_id,
        property_id: quote.property_id,
        amount_due: totalWithSurchargeCents,
        amount_paid: totalWithSurchargeCents,
        status: "paid",
        paid_at: new Date().toISOString(),
        issued_at: new Date().toISOString(),
        description: `Deposit for Quote #${quoteRef}`,
        notes: `Manual payment via ${paymentMethodLabel(paymentMethod)}`,
        created_by: (await supabase.auth.getUser()).data.user?.id,
      }).select("id, invoice_number").single();

      if (invoiceErr) throw invoiceErr;

      // Add line item. The error is bound and thrown: an unchecked insert here
      // leaves an invoice whose total nobody can account for, and it reads to
      // the office as a successful payment.
      const { error: lineErr } = await supabase.from("invoice_line_items").insert({
        invoice_id: invoice.id,
        description: `Deposit for Quote #${quoteRef}`,
        quantity: 1,
        unit_amount: chargeAmountCents,
        amount: chargeAmountCents,
      });
      if (lineErr) throw new Error(`Invoice #${invoice.invoice_number} saved but its line item did not: ${lineErr.message}`);

      // Add credit-card surcharge as a separate line item when applicable
      if (surchargeCents > 0) {
        const { error: feeErr } = await supabase.from("invoice_line_items").insert({
          invoice_id: invoice.id,
          description: `Credit Card Processing Fee (${surchargePctLabel}%)`,
          quantity: 1,
          unit_amount: surchargeCents,
          amount: surchargeCents,
        });
        if (feeErr) throw new Error(`Invoice #${invoice.invoice_number} saved but its card-fee line item did not: ${feeErr.message}`);
      }

      // Invoices carry no quote_id, so the quote row itself is the ledger for
      // how much deposit has been collected. Credit it once the invoice is
      // complete, and fail loudly — a silent miss shows the quote as unpaid.
      //
      // The BASE deposit, not base + card surcharge. The surcharge is a
      // processor fee, not credit against what the quote asks for: the portal
      // credits metadata.base_amount_cents and stripe-webhook credits
      // `Number(metadata.base_amount_cents) || session.amount_total` with a
      // comment saying exactly that, while this screen alone credited
      // totalWithSurchargeCents. Every figure the ledger is compared against —
      // outstandingCents here, requiredCents in collect-deposit, `required` in
      // client-portal — is a base figure, so crediting base + fee reads as
      // OVER-paid: at 3% a $100.00 deposit credited 10300 against a 10000
      // requirement, and InvoiceCreate (which deducts deposit_paid_cents from
      // the job total) then discounted the job by the $3.00 fee the customer
      // had already paid. Dormant only because every tenant is at 0.00 today.
      //
      // Credited from the RECONCILED figure (fresh.paidCents), not from
      // quotes.deposit_paid_cents alone. When the ledger is behind the deposit
      // invoices — the state this whole fallback exists for — adding to the
      // stale column would leave it stale for ever, and every later reader that
      // trusts it (InvoiceCreate deducts it from the job total) would
      // under-credit the customer. Writing max(ledger, invoices) + this payment
      // repairs the column on the way past.
      const { error: depositErr } = await supabase
        .from("quotes")
        .update({ deposit_paid_cents: fresh.paidCents + chargeAmountCents })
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
                    <SelectItem value="ach">Bank payment (ACH){CC_SURCHARGE_PCT > 0 ? " — No fee" : ""}</SelectItem>
                    <SelectItem value="card">Credit/debit card{cardFeeSuffix}</SelectItem>

                    <SelectItem value="__group2" disabled className="text-xs font-semibold text-muted-foreground pointer-events-none opacity-70 py-1 mt-2">
                      Create a payment record
                    </SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                    <SelectItem value="record_ach">Bank payment (ACH)</SelectItem>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="check">Check</SelectItem>
                    <SelectItem value="record_card">Credit/debit card{cardFeeSuffix}</SelectItem>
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

        {/* The ledger, said out loud. A homeowner can pay through the client
            portal or a Stripe checkout link, and the office had no way to see
            it from this screen — every control below read as "still owing". */}
        {depositPaidCents > 0 && (
          <div
            className={`flex items-start gap-3 rounded-lg border px-4 py-3 ${
              alreadyPaidInFull ? "border-primary/40 bg-primary/5" : "border-border bg-muted/30"
            }`}
          >
            <FileCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div className="text-sm">
              <p className="font-medium text-foreground">
                {alreadyPaidInFull
                  ? `This deposit has already been paid in full (${formatCents(depositPaidCents)}).`
                  : `${formatCents(depositPaidCents)} has already been collected on this quote.`}
              </p>
              <p className="text-muted-foreground">
                {alreadyPaidInFull
                  ? "Nothing further can be collected here. Charging it again would take the deposit twice."
                  : `At most ${formatCents(outstandingCents)} remains to be collected.`}
              </p>
            </div>
          </div>
        )}

        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30">
                  <TableHead className="w-24">Quote #</TableHead>
                  <TableHead>Property Address</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right">{hasConfiguredDeposit ? "Required Deposit" : "Full Amount Due"}</TableHead>
                  <TableHead className="text-right">Already Paid</TableHead>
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
                      #{quoteRef}
                    </button>
                  </TableCell>
                  <TableCell className="text-sm text-foreground">{propertyAddress}</TableCell>
                  <TableCell className="text-right font-medium">{formatCents(quote.amount_total)}</TableCell>
                  <TableCell className="text-right font-medium">{formatCents(displayDepositCents)}</TableCell>
                  <TableCell className="text-right font-medium text-muted-foreground">
                    {formatCents(depositPaidCents)}
                  </TableCell>
                  <TableCell className="text-right font-semibold">{formatCents(outstandingCents)}</TableCell>
                  <TableCell className="text-right">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      disabled={alreadyPaidInFull}
                      className="text-right w-28 ml-auto h-8"
                      placeholder={formatCents(outstandingCents)}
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
              disabled={charging || alreadyPaidInFull || chargeAmountCents <= 0}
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
                disabled={charging || alreadyPaidInFull || chargeAmountCents <= 0}
                className="gap-2"
              >
                {charging ? <Loader2 className="h-4 w-4 animate-spin" /> : <Banknote className="h-4 w-4" />}
                Save Payment
              </Button>
              <Button
                onClick={() => handleManualPayment(true)}
                disabled={charging || alreadyPaidInFull || chargeAmountCents <= 0}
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
