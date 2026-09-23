import { useState } from "react";
import { logActivity } from "@/lib/activity-log";
import { openExternal } from "@/lib/open-external";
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

/**
 * "Does this invoice description record a deposit against THIS quote?" — the
 * ONE implementation, shared with the two Deno edge functions that ask the same
 * question (client-portal, collect-deposit) and with stripe-webhook.
 *
 * This screen used to carry its own hand-copied version of the rule; so did
 * client-portal and collect-deposit, with nothing anywhere asserting the three
 * agreed. That agreement IS the defence against charging a deposit twice, so a
 * one-line edit to any one copy silently reopened the defect and the way you
 * found out was a customer being billed again.
 *
 * The module lives under supabase/functions/_shared/ because that is the one
 * directory BOTH build systems can reach — `supabase functions deploy` bundles
 * `../_shared/*` with a function, and Vite/tsc load it as a plain dependency of
 * this file. See its header for why it must never grow an import.
 */
import {
  DEPOSIT_DESCRIPTION_PREFILTER,
  depositDescriptionMatcher,
} from "../../supabase/functions/_shared/deposit-matcher";
// Imports nothing either, for the same reason: it is the paid-figure rule the
// edge functions apply, and this screen has to reach the same answer.
import { reconcileDepositPaid } from "../../supabase/functions/_shared/deposit-reconciliation";

/**
 * A deposit payment that has been DEBITED and has not SETTLED.
 *
 * public.quote_deposit_holds is fenced by RLS to the caller's own tenant and
 * is SELECT-only from the browser: this screen may see a hold, and may not
 * place, release or delete one. A guard the guarded client can drop is not a
 * guard.
 */
type InFlightDepositHold = {
  amount_cents: number;
  stripe_object_id: string;
  stripe_object_kind: string;
  source: string;
  created_at: string;
  expires_at: string;
};

/**
 * Called on the client, never through a copy of `supabase.rpc`. rpc() is a
 * method that reaches through `this` to the client's REST layer, so a detached
 * copy threw before any request went out — and from 2026-08-27, when the call
 * was written that way to get past a types.ts that did not yet name this
 * function, every quote showed "Deposit history unavailable" and no deposit
 * could be collected from the office. types.ts carries the function now, so the
 * typed call needs no cast, and schema:audit can check its name.
 */
function readInFlightDepositHolds(quoteId: string) {
  // p_company_id is deliberately NOT passed. Under the browser's JWT the
  // function runs SECURITY INVOKER and the table's tenant_select policy applies,
  // so the fence is the database's rather than this component's.
  return supabase.rpc("quote_deposit_holds_in_flight", { p_quote_id: quoteId });
}

export default function CollectDeposit() {
  const { id } = useParams<{ id: string }>();
  const { isAdmin, isManager } = useAuth();
  const canAccess = isAdmin || isManager;
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [paymentMethod, setPaymentMethod] = useState("ach");
  const [saveCard, setSaveCard] = useState(false);
  const [charging, setCharging] = useState(false);
  const [enteredAmount, setEnteredAmount] = useState<number | null>(null);
  const [receiptDialogOpen, setReceiptDialogOpen] = useState(false);
  const [savedInvoice, setSavedInvoice] = useState<{ id: string; invoice_number: number; amount_cents: number } | null>(null);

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
  // Narrowed with the same prefilter collect-deposit, client-portal and
  // stripe-webhook apply, so this screen reconciles over exactly the rows they
  // do. It used to read every invoice for the customer, which was harmless
  // while the paid figure was a plain max() that could only go up. It is not
  // any more: a matched invoice that records a refund LOWERS the paid figure,
  // and the matcher accepts the quote's id prefix anywhere in a description. A
  // refunded invoice that merely mentions the quote would then have this screen
  // offer a deposit the server refuses. The JS matcher is still the authority;
  // the ILIKE only makes the set the same.
  //
  // `status` is the one field that says money went back to the customer.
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
        .select("amount_paid, status, description")
        .eq("customer_id", quote.customer_id)
        .ilike("description", DEPOSIT_DESCRIPTION_PREFILTER);
      if (error) throw error;
      return (data ?? []) as Array<{ amount_paid: number | null; status: string | null; description: string | null }>;
    },
    enabled: canAccess && !!quote?.customer_id,
  });

  // ── The THIRD record: money debited and still clearing ──
  //
  // Both records above only exist once the money has SETTLED. An ACH deposit —
  // this screen's own "Bank payment (ACH)" option asks Stripe for
  // us_bank_account — leaves the customer's bank immediately and settles days
  // later, and for that whole window quotes.deposit_paid_cents reads 0 and no
  // deposit invoice exists. The only trace used to be a line of prose appended
  // to quotes.notes, which nothing here parses, so this screen showed the FULL
  // deposit outstanding on a deposit the customer had already paid — and
  // handleManualPayment would take it again.
  //
  // Bound to error and pending like the other two, for the same reason: a read
  // that has not landed must not be treated as "nothing is clearing".
  const {
    data: depositHolds,
    isPending: depositHoldsPending,
    isError: depositHoldsUnavailable,
    error: depositHoldsError,
    refetch: refetchDepositHolds,
  } = useQuery({
    queryKey: ["quote-deposit-holds", id],
    queryFn: async () => {
      const { data, error } = await readInFlightDepositHolds(id!);
      if (error) throw new Error(error.message);
      return (data ?? []) as InFlightDepositHold[];
    },
    enabled: canAccess && !!id,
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
  if (depositInvoicesPending || depositHoldsPending) {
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
  if (depositInvoicesUnavailable || depositHoldsUnavailable) {
    const readError = depositInvoicesUnavailable ? depositInvoicesError : depositHoldsError;
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <h1 className="text-lg font-bold text-foreground">Deposit history unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          What has already been paid against this quote — or what is still clearing — could not be
          read, so this deposit cannot be collected right now. Nothing has been charged or recorded.
        </p>
        {readError instanceof Error && (
          <p className="mt-2 text-xs text-muted-foreground">{readError.message}</p>
        )}
        <div className="mt-6 flex items-center justify-center gap-2">
          <Button variant="outline" onClick={() => navigate(`/quotes/${id}`)}>
            Back to quote
          </Button>
          <Button
            onClick={() => {
              void refetchDepositInvoices();
              void refetchDepositHolds();
            }}
          >
            Retry
          </Button>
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
  // The same rule over the same rows as collect-deposit and client-portal:
  // the larger of the ledger and the matched deposit invoices, EXCEPT when one
  // of those invoices records a refund. A refund the webhook could not tie to
  // the quote leaves the ledger credited, so after it the ledger is the larger
  // figure and the wrong one; taking it here showed "paid in full" on a deposit
  // collect-deposit would take again. Integer cents throughout.
  const reconciled = reconcileDepositPaid(
    quote.deposit_paid_cents,
    (depositInvoices ?? []).filter((i) => matchesThisQuote(i.description)),
  );
  const depositPaidCents = reconciled.paidCents;
  // NOT added to depositPaidCents. It is not paid — the bank can still return
  // it — so it must never reach a figure the rest of the app reads as money
  // received. It only reduces what may be collected right now.
  const inFlightCents = (depositHolds ?? []).reduce((sum, h) => sum + (Number(h.amount_cents) || 0), 0);
  const outstandingCents = Math.max(0, displayDepositCents - depositPaidCents - inFlightCents);
  const alreadyPaidInFull = outstandingCents <= 0;
  // SETTLED money alone. The banner below must not tell the office a deposit
  // has "been paid in full" on the strength of a debit that can still be
  // returned by the bank — that is the in-flight banner's job to say, in its
  // own words.
  const settledInFull = depositPaidCents >= displayDepositCents;
  // Settled money is judged first, as collect-deposit's refuseIfNothingRemains
  // and client-portal both do. When it already covers the deposit, a hold still
  // pending on top of it is not what blocks the charge, and the bank returning
  // it would not make anything collectable.
  const blockedByInFlight = !settledInFull && outstandingCents <= 0 && inFlightCents > 0;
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
    if (blockedByInFlight) {
      // A DIFFERENT fact from "already paid", and the office must not be told
      // the money has landed when it has not. It is also recoverable: if the
      // bank returns the debit the hold is released and this becomes
      // collectable again.
      toast({
        title: "A payment is still clearing",
        description: `${formatCents(inFlightCents)} has been debited for this deposit and has not settled yet. Nothing further can be collected until it lands or is returned.`,
        variant: "destructive",
      });
      return false;
    }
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
        description: inFlightCents > 0
          ? `${formatCents(depositPaidCents)} has been collected and ${formatCents(inFlightCents)} is still clearing, so at most ${formatCents(outstandingCents)} can be taken now.`
          : `${formatCents(depositPaidCents)} has already been collected on this quote, so at most ${formatCents(outstandingCents)} remains.`,
        variant: "destructive",
      });
      return false;
    }
    return true;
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
          // Offered for a card to a client with an email on file only; a tick
          // left over from before switching to ACH asks for nothing (QT-20).
          save_payment_method: paymentMethod === "card" && saveCard && !!quote.customers?.email,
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
        openExternal(data.url);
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

  /**
   * Record a payment taken outside Stripe — cash, a cheque, a card run on the
   * office's own terminal.
   *
   * THIS NOW GOES THROUGH THE EDGE FUNCTION, and that is the most important
   * change on this screen.
   *
   * It used to insert the paid invoice, its line items and the quote's deposit
   * credit straight from the browser through RLS. Every guard on that path ran
   * in the component that was about to do the writing: validateAmount() judged
   * the rendered numbers, and a readFreshDepositState() helper re-read the
   * database first to close the stale-cache window. Both were honest attempts
   * and neither was a boundary. A client that is out of date, that has been
   * tampered with, or that simply has React Query cache from before the
   * customer paid in the portal could write all three rows, and nothing
   * downstream would notice. handleStripeCharge never had that problem, because
   * collect-deposit recomputes required / paid / in-flight / remaining itself
   * and answers 409 whatever the browser believes.
   *
   * A client-side guard is a convenience. The server is the boundary. So the
   * manual path is now answered by the same function, judged by the same
   * arithmetic, on the same read, in the same request — and the deposit is
   * written by the service role rather than by whatever the browser could
   * persuade RLS to accept.
   *
   * validateAmount() stays. It gives the office an instant, specific message
   * instead of a round trip, and it is now purely that: if it and the server
   * ever disagree, the server wins and the write does not happen.
   *
   * readFreshDepositState() is GONE. Its whole purpose was to make the last
   * client-side read as fresh as possible before an unguarded write; the write
   * is guarded now, and the server does its own read in the same transaction of
   * work. Keeping it would have been a fourth place the "what is already paid"
   * answer lives.
   */
  const handleManualPayment = async (emailReceipt: boolean) => {
    if (!surchargeRateIsKnown()) return;
    if (!validateAmount()) return;
    setCharging(true);
    try {
      const { data, error } = await supabase.functions.invoke("collect-deposit", {
        body: {
          action: "record_manual_deposit",
          quote_id: id,
          amount_cents: chargeAmountCents,
          // The METHOD KEY, not the label. The function derives the label from
          // a closed set of its own, because the label lands in invoices.notes
          // and caller-supplied text does not belong on a financial record.
          payment_method: paymentMethod,
        },
      });
      // The function refuses an over-collection, an already-paid deposit and a
      // payment that is still clearing with a 409 and a specific message.
      // invoke() flattens every non-2xx into "Edge Function returned a non-2xx
      // status code", which tells the office nothing and reads as a system
      // fault rather than as the guard doing its job. Read the body back out.
      if (error) {
        const res = (error as { context?: Response }).context;
        if (res && typeof res.json === "function") {
          const detail = await res.json().catch(() => null);
          if (detail?.error) throw new Error(String(detail.error));
        }
        throw error;
      }
      if (!data?.recorded || !data?.invoice_id) {
        throw new Error("The deposit was not recorded; nothing has been charged.");
      }
      const invoice = {
        id: String(data.invoice_id),
        invoice_number: Number(data.invoice_number),
      };
      const recordedCents = Number(data.amount_cents) || chargeAmountCents;

      // Every cached answer to "what has been paid on this quote" is now stale,
      // including the in-flight holds — refresh all three before anything reads
      // them again.
      await queryClient.invalidateQueries({ queryKey: ["quote", id] });
      await refetchDepositInvoices();
      await refetchDepositHolds();

      logActivity({
        action: "created",
        entityType: "invoice",
        entityId: invoice.id,
        entityLabel: `Deposit Invoice #${invoice.invoice_number}`,
        // Cents, under the key CollectPayment uses: the activity feed reads a
        // bare `amount` as dollars.
        metadata: { deposit: true, amount_cents: recordedCents },
      });

      if (emailReceipt) {
        // The refetch above has already zeroed what is outstanding, so the
        // receipt cannot be worded from the recomputed screen. It carries what
        // collect-deposit recorded, which is what the invoice says was paid.
        setSavedInvoice({ ...invoice, amount_cents: recordedCents });
        setReceiptDialogOpen(true);
        toast({ title: "Payment recorded", description: `Payment of ${formatCents(recordedCents)} saved as Invoice #${invoice.invoice_number}.` });
      } else {
        toast({
          title: "Payment recorded",
          description: `Payment of ${formatCents(recordedCents)} saved as Invoice #${invoice.invoice_number}.`,
        });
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
    if (!savedInvoice?.id) throw new Error("No invoice to receipt");

    // This used to call the enqueue_email RPC straight from the browser,
    // handing `to` and a body through to Resend — an authenticated user could
    // send anything to anyone from the platform's verified domain. That grant
    // is revoked. send-payment-receipt resolves the recipient from the
    // invoice's own customer row and renders a fixed template, so the address
    // is no longer ours to choose here.
    //
    // It also never worked: queue_name "email_queue" is not one the function
    // accepts, so every send raised 'unknown queue' and this screen reported
    // success anyway.
    const { data, error } = await supabase.functions.invoke("send-payment-receipt", {
      body: {
        invoice_id: savedInvoice.id,
        amount_cents: savedInvoice.amount_cents,
        payment_method: paymentMethodLabel(paymentMethod),
        subject,
        message: body,
      },
    });
    // Same reason as the charge call above: invoke() flattens every non-2xx
    // into "Edge Function returned a non-2xx status code". The function answers
    // with a specific message ("That customer has no email address on file",
    // "That invoice is voided"), so read the body back out.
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
        description: `${quote.customers.email} has unsubscribed from these emails.`,
        variant: "destructive",
      });
    } else {
      toast({ title: "Receipt email sent", description: `Receipt emailed to ${quote.customers.email}` });
    }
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
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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

              {/* No "Name on card" field (QT-20): nothing read it, Stripe
                  Checkout collects the cardholder's name itself, and sending a
                  typed name would rename the client's Stripe customer. */}

              {/* Billing address */}
              <div className="bg-muted/50 rounded-lg p-3 text-sm">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-semibold text-foreground text-xs mb-1">Billing Address</p>
                    <p className="text-muted-foreground whitespace-pre-line text-xs leading-relaxed">
                      {billingAddress.trim() || "No address on file"}
                    </p>
                  </div>
                  {/* Opens the client record, as on Collect Payment. The address
                      is the client's and is not sent to Stripe (QT-20). */}
                  <button
                    type="button"
                    onClick={() => navigate(`/customer/${quote.customer_id}`)}
                    className="text-primary text-xs font-medium hover:underline"
                  >
                    Change
                  </button>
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
                {/* Stripe keeps the card on the client's Stripe customer, which
                    is found by the email on file; with no email there is nobody
                    to keep it on. Never offered for a bank payment (QT-20). */}
                {paymentMethod === "card" && !!quote.customers?.email && (
                  <div className="mt-4 flex items-center gap-2">
                    <Checkbox id="save-card" checked={saveCard} onCheckedChange={(v) => setSaveCard(v === true)} />
                    <label htmlFor="save-card" className="text-sm text-foreground cursor-pointer">
                      Save card for future use
                    </label>
                  </div>
                )}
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
              settledInFull ? "border-primary/40 bg-primary/5" : "border-border bg-muted/30"
            }`}
          >
            <FileCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div className="text-sm">
              <p className="font-medium text-foreground">
                {settledInFull
                  ? `This deposit has already been paid in full (${formatCents(depositPaidCents)}).`
                  : `${formatCents(depositPaidCents)} has already been collected on this quote.`}
              </p>
              <p className="text-muted-foreground">
                {settledInFull
                  ? "Nothing further can be collected here. Charging it again would take the deposit twice."
                  : `At most ${formatCents(outstandingCents)} remains to be collected.`}
              </p>
            </div>
          </div>
        )}

        {/* Money that has LEFT the customer's bank and has not landed.
            Its own banner, in its own words: this is not "paid", and the office
            must not be told it is. An ACH debit takes days to settle and the
            bank can still return it — at which point the hold is released and
            this quote becomes collectable again, by itself, with nobody having
            to remember to do anything. */}
        {inFlightCents > 0 && (
          <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div className="text-sm">
              <p className="font-medium text-amber-900">
                {formatCents(inFlightCents)} has been debited for this deposit and is still clearing.
              </p>
              <p className="text-amber-800">
                {blockedByInFlight
                  ? "It has not settled yet, so nothing further can be collected here. If the bank returns it, this deposit becomes collectable again on its own."
                  : settledInFull
                    ? "The deposit is already paid in full without it, so nothing further can be collected here."
                    : `It has not settled yet, so at most ${formatCents(outstandingCents)} can be taken now.`}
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

      {/* The dialog writes its message when it opens (IP-36). Keyed on the
          saved invoice as well, so a second deposit recorded from this page
          starts from a fresh dialog built from the amount recorded, not from
          whatever was outstanding when the page first rendered. */}
      <PaymentReceiptEmailDialog
        key={savedInvoice?.id ?? "pending"}
        open={receiptDialogOpen}
        onOpenChange={(open) => {
          setReceiptDialogOpen(open);
          if (!open) navigate(`/quotes/${id}`);
        }}
        onSend={handleSendReceipt}
        customerName={customerName}
        customerEmail={quote?.customers?.email || null}
        amountFormatted={formatCents(savedInvoice?.amount_cents ?? chargeAmountCents)}
        paymentMethod={paymentMethodLabel(paymentMethod)}
        invoiceNumber={savedInvoice?.invoice_number || 0}
        companyName={companySettings?.company_name || DEFAULT_COMPANY_NAME}
        companyEmail={companySettings?.email}
      />
    </div>
  );
}
