import { useState, useMemo, useEffect, useRef } from "react";
import { useNavigate, Navigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { openExternal } from "@/lib/open-external";
import { toCents } from "@/lib/money";
import { useAuth } from "@/hooks/useAuth";
import { format, subDays, differenceInDays } from "date-fns";
import { Search, CreditCard, Banknote, CheckCircle2, ChevronDown, ExternalLink, UserPlus, Trash2, ToggleRight, ToggleLeft, Loader2, Building2, RefreshCw, XCircle, Link2, CalendarClock, Check, Calendar, Mail, AlertTriangle } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import SubscriptionLinkEmailDialog from "@/components/SubscriptionLinkEmailDialog";
import MobileHeader from "@/components/MobileHeader";
import PageHeader from "@/components/patterns/PageHeader";
import GradientPanelHeader from "@/components/patterns/GradientPanelHeader";
import { parseDateOnly } from "@/lib/date-only";

/** `payments.method` enum → what the office calls it. */
const METHOD_LABELS: Record<string, string> = {
  card: "Card",
  ach: "Bank (ACH)",
  cash: "Cash",
  check: "Check",
  other: "Other",
};

type PaymentRow = {
  id: string;
  customer_id: string;
  customer_name: string;
  amount_paid: number;
  amount_due: number;
  status: string;
  paid_at: string | null;
  created_at: string;
  due_date: string | null;
  description: string | null;
  /** Newest `payments.received_at` for this invoice — the date money actually moved. */
  last_payment_at: string | null;
  /** Method from the payments ledger (cash / check / card / ach / other). */
  last_method: string | null;
};

type PayoutRow = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  arrival_date: number;
  created: number;
  method: string;
  description: string | null;
  type: string;
};

type ChargeRow = {
  id: string;
  amount: number;
  amount_refunded: number;
  currency: string;
  status: string;
  paid: boolean;
  refunded: boolean;
  disputed: boolean;
  created: number;
  customer_name: string | null;
  customer_email: string | null;
  payment_method_type: string;
  card_brand: string | null;
  card_last4: string | null;
  description: string | null;
  // The CRM invoice the charge paid, from the payments ledger, not a Stripe in_ id.
  invoice_id: string | null;
  invoice_number: string | number | null;
  receipt_url: string | null;
  metadata: Record<string, string> | null;
};

const statusBadge = (status: string) => {
  // Jobber payment statuses: Succeeded (green), Pending (blue),
  // Refunded (amber), Failed/Disputed (red), Voided (grey).
  // NOTE: the backend writes three spellings for partially refunded —
  // "partial" (stripe-webhook), "partially_refunded" (refund_charge), and
  // "partial_refund" (filters) — normalize them all here.
  switch (status) {
    case "paid":
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-success-on-surface bg-success-surface border border-success/20 rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-success" />Succeeded</span>;
    case "open":
    case "sent":
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-info-on-surface bg-info-surface border border-info/20 rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-info" />Pending</span>;
    case "refunded":
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-warning-on-surface bg-warning-surface border border-warning/30 rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-warning" />Refunded</span>;
    case "partial":
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-info-on-surface bg-info-surface border border-info/20 rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-info" />Partial payment</span>;
    case "partial_refund":
    case "partially_refunded":
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-warning-on-surface bg-warning-surface border border-warning/30 rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-warning" />Partially refunded</span>;
    case "disputed":
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-critical-on-surface bg-critical-surface border border-destructive/20 rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-destructive" />In dispute</span>;
    case "failed":
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-critical-on-surface bg-critical-surface border border-destructive/20 rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-destructive" />Failed</span>;
    case "void":
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground bg-muted border border-border rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" />Voided</span>;
    default:
      return <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground bg-muted border border-border rounded-full px-2.5 py-0.5"><span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" />{status}</span>;
  }
};

const payoutStatusBadge = (status: string) => {
  switch (status) {
    case "paid":
      return <Badge variant="secondary" className="bg-success-surface text-success-on-surface border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-success" />Paid</Badge>;
    case "pending":
      return <Badge variant="secondary" className="bg-info-surface text-info-on-surface border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-info" />Pending</Badge>;
    case "in_transit":
      return <Badge variant="secondary" className="bg-warning-surface text-warning-on-surface border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-warning" />In Transit</Badge>;
    case "canceled":
      return <Badge variant="secondary" className="bg-critical-surface text-critical-on-surface border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-destructive" />Canceled</Badge>;
    case "failed":
      return <Badge variant="secondary" className="bg-critical-surface text-critical-on-surface border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-destructive" />Failed</Badge>;
    default:
      return <Badge variant="secondary">{status}</Badge>;
  }
};

const DATE_RANGE_OPTIONS = [
  { value: "30", label: "Last 30 days" },
  { value: "60", label: "Last 60 days" },
  { value: "90", label: "Last 90 days" },
  { value: "180", label: "Last 6 months" },
  { value: "365", label: "Last 12 months" },
];

export default function Payments() {
  const { isAdmin, isManager } = useAuth();
  const canAccess = isAdmin || isManager;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const activeTab = tabParam === "payouts" ? "payouts" : tabParam === "transactions" ? "transactions" : tabParam === "autopay" ? "autopay" : tabParam === "subscriptions" ? "subscriptions" : "overview";
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const [statusSearchQuery, setStatusSearchQuery] = useState("");
  const [payoutDateRange, setPayoutDateRange] = useState("30");
  const [txDateRange, setTxDateRange] = useState("30");
  const [txTypeFilter, setTxTypeFilter] = useState("all");
  const [txPaidWithFilter, setTxPaidWithFilter] = useState("all");
  const [txSearch, setTxSearch] = useState("");
  const [enrollDialogOpen, setEnrollDialogOpen] = useState(false);
  const [enrollCustomerId, setEnrollCustomerId] = useState("");
  const [enrollPaymentType, setEnrollPaymentType] = useState<"card" | "us_bank_account">("card");
  const [enrolling, setEnrolling] = useState(false);
  const [subDialogOpen, setSubDialogOpen] = useState(false);
  const [subCustomerId, setSubCustomerId] = useState("");
  const [subLocationId, setSubLocationId] = useState("");
  const [subPrice, setSubPrice] = useState("");
  const [subscribing, setSubscribing] = useState(false);
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkCustomerId, setLinkCustomerId] = useState("");
  const [linkLocationId, setLinkLocationId] = useState("");
  const [linkPrice, setLinkPrice] = useState("");
  const [generatingLink, setGeneratingLink] = useState(false);
  const [checkoutLink, setCheckoutLink] = useState("");
  const [linkEmailDialogOpen, setLinkEmailDialogOpen] = useState(false);
  const [linkEmailTemplate, setLinkEmailTemplate] = useState("");
  const [linkCompanyName, setLinkCompanyName] = useState("");
  // In-flight guards for Stripe mutations to prevent double-fire
  const [pendingAutopayId, setPendingAutopayId] = useState<string | null>(null);
  const [pendingDeletePmId, setPendingDeletePmId] = useState<string | null>(null);
  const [pendingCancelSubId, setPendingCancelSubId] = useState<string | null>(null);
  const [pendingSyncSubId, setPendingSyncSubId] = useState<string | null>(null);
  const [confirmDeletePmId, setConfirmDeletePmId] = useState<string | null>(null);
  const [confirmCancelSubId, setConfirmCancelSubId] = useState<string | null>(null);
  const setupHandledRef = useRef(false);
  const subSuccessHandledRef = useRef(false);
  const subCheckoutHandledRef = useRef(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: payments = [], isLoading, isError: paymentsError, refetch: refetchPayments } = useQuery({
    queryKey: ["payments-overview"],
    queryFn: async () => {
      const data = await paginateAll<any>((from, to) =>
        supabase
          .from("invoices")
          .select("id, customer_id, amount_paid, amount_due, status, paid_at, created_at, due_date, description, customers(name)")
          .order("created_at", { ascending: false })
          // created_at is not unique here — 194 of these invoices share a
          // timestamp with another, and two of them straddle the 1000-row page
          // boundary exactly. Range paging sorts each page independently, so
          // without a unique tiebreaker one of that pair can come back twice
          // and the other not at all.
          .order("id")
          .range(from, to)
      );
      // Only include invoices that represent actual payment activity.
      // Unpaid / sent invoices belong on the Invoices page, not Payments.
      const PAYMENT_STATUSES = new Set([
        "paid",
        "refunded",
        "partial_refund",
        "disputed",
        "failed",
      ]);
      const rows = (data || []).filter((inv: any) =>
        PAYMENT_STATUSES.has(inv.status) || (inv.amount_paid ?? 0) > 0
      );

      // This page is derived from invoices, so it only ever knew the invoice's
      // dates and totals. The payments ledger is what actually records money
      // moving — read it so a part-paid invoice shows the DATE and METHOD of
      // the payment instead of the invoice's creation date and a blank dash.
      const ledger = new Map<string, { received_at: string; method: string | null }>();
      // Chunked: `.in()` goes into the query string, and an unbounded id list
      // on a busy account would blow past the URL length limit.
      const ids = rows.map((r: any) => r.id);
      for (let i = 0; i < ids.length; i += 200) {
        const { data: payRows, error: payRowsError } = await supabase
          .from("payments")
          .select("invoice_id, received_at, method")
          .in("invoice_id", ids.slice(i, i + 200))
          .order("received_at", { ascending: false });
        // A dropped chunk doesn't blank the page, it makes the rows it covered
        // fall back to the invoice's created_at — a plausible-looking wrong
        // payment date on the money page. Fail the query instead.
        if (payRowsError) throw payRowsError;
        for (const pay of payRows || []) {
          // Ordered newest-first, so the first hit per invoice is the latest.
          if (pay.invoice_id && !ledger.has(pay.invoice_id)) {
            ledger.set(pay.invoice_id, { received_at: pay.received_at, method: pay.method });
          }
        }
      }

      return rows.map((inv: any) => ({
        id: inv.id,
        customer_id: inv.customer_id,
        customer_name: inv.customers?.name || "Unknown",
        amount_paid: inv.amount_paid,
        amount_due: inv.amount_due,
        status: inv.status,
        paid_at: inv.paid_at,
        created_at: inv.created_at,
        due_date: inv.due_date,
        description: inv.description,
        last_payment_at: ledger.get(inv.id)?.received_at ?? null,
        last_method: ledger.get(inv.id)?.method ?? null,
      })) as PaymentRow[];
    },
    enabled: canAccess,
  });

  // All customers for enrollment dropdown. Ranged like the payments list above:
  // a single select tops out at PostgREST's 1000 rows, and a client missing from
  // this dropdown cannot be enrolled in autopay at all.
  const { data: allCustomers = [] } = useQuery({
    queryKey: ["all-customers-for-autopay"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase
          .from("customers")
          .select("id, name, email, phone, status")
          .eq("status", "active")
          .order("name")
          .order("id")
          .range(from, to)
      ),
    enabled: canAccess,
  });

  const { data: payoutsData, isLoading: payoutsLoading, isError: payoutsErrorFlag, refetch: refetchPayouts } = useQuery({
    queryKey: ["stripe-payouts", payoutDateRange],
    queryFn: async () => {
      const daysAgo = parseInt(payoutDateRange);
      const createdGte = Math.floor(subDays(new Date(), daysAgo).getTime() / 1000);
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "list_payouts", limit: 100, created_gte: createdGte },
      });
      if (error) throw error;
      return data as { payouts: PayoutRow[]; has_more: boolean; balance: any };
    },
    enabled: canAccess,
  });

  const { data: chargesData, isLoading: chargesLoading, isError: chargesErrorFlag, refetch: refetchCharges } = useQuery({
    queryKey: ["stripe-charges", txDateRange],
    queryFn: async () => {
      const daysAgo = parseInt(txDateRange);
      const createdGte = Math.floor(subDays(new Date(), daysAgo).getTime() / 1000);
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "list_charges", limit: 100, created_gte: createdGte },
      });
      if (error) throw error;
      return data as { charges: ChargeRow[]; has_more: boolean };
    },
    enabled: canAccess,
  });

  // Autopay enrolled customers
  const { data: autopayCustomers = [], isLoading: autopayLoading, isError: autopayErrorFlag, refetch: refetchAutopay } = useQuery({
    queryKey: ["autopay-customers"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "list_autopay_customers" },
      });
      if (error) throw error;
      return data?.autopay_customers || [];
    },
    enabled: canAccess,
  });

  // Subscriptions
  const { data: subscriptions = [], isLoading: subsLoading, isError: subsErrorFlag, refetch: refetchSubs } = useQuery({
    queryKey: ["customer-subscriptions"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "list_subscriptions" },
      });
      if (error) throw error;
      return data?.subscriptions || [];
    },
    enabled: canAccess,
  });

  // Locations for subscription enrollment — same cap, same consequence: a
  // property absent here cannot be put on a recurring plan.
  const { data: allLocations = [] } = useQuery({
    queryKey: ["all-locations-for-subs"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase
          .from("locations")
          .select("id, name, address, customer_id, service_cost, customers(name)")
          .eq("active", true)
          .order("name")
          .order("id")
          .range(from, to)
      ),
    enabled: canAccess,
  });

  const handleEnrollAutopay = async () => {
    if (!enrollCustomerId) {
      toast({ title: "Select a customer", variant: "destructive" });
      return;
    }
    setEnrolling(true);
    try {
      // Step 1: Create setup intent
      const { data: setupData, error: setupErr } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "setup_payment_method", customer_id: enrollCustomerId, payment_type: enrollPaymentType },
      });
      if (setupErr) throw setupErr;
      if (setupData?.error) throw new Error(setupData.error);

      // For now, use Stripe Checkout to collect payment details
      // We'll create a checkout session in setup mode
      const stripeKey = setupData.client_secret;

      // Open Stripe-hosted page for payment method setup
      // We use the setup intent's client_secret with Stripe.js
      // Since we can't load Stripe.js in an edge function context, we'll use a Checkout Session approach instead
      // Let's redirect to Stripe Checkout in setup mode
      const { data: checkoutData, error: checkoutErr } = await supabase.functions.invoke("manage-invoices", {
        body: {
          action: "create_setup_checkout",
          customer_id: enrollCustomerId,
          stripe_customer_id: setupData.stripe_customer_id,
          payment_type: enrollPaymentType,
        },
      });
      if (checkoutErr) throw checkoutErr;
      if (checkoutData?.error) throw new Error(checkoutData.error);
      if (checkoutData?.url) {
        openExternal(checkoutData.url);
        toast({ title: "Stripe checkout opened", description: "Complete payment method setup in the new tab, then refresh this page." });
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
      // Keep the dialog open on failure so the client selection isn't discarded.
      setEnrolling(false);
      return;
    }
    setEnrolling(false);
    setEnrollDialogOpen(false);
  };

  const handleToggleAutopay = async (paymentMethodId: string, enabled: boolean) => {
    if (pendingAutopayId) return;
    setPendingAutopayId(paymentMethodId);
    try {
      const { error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "toggle_autopay", payment_method_id: paymentMethodId, enabled },
      });
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["autopay-customers"] });
      toast({ title: enabled ? "Autopay enabled" : "Autopay disabled" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setPendingAutopayId(null);
    }
  };

  const handleDeletePaymentMethod = async (paymentMethodId: string) => {
    if (pendingDeletePmId) return;
    setPendingDeletePmId(paymentMethodId);
    try {
      const { error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "delete_payment_method", payment_method_id: paymentMethodId },
      });
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["autopay-customers"] });
      toast({ title: "Payment method removed" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setPendingDeletePmId(null);
      setConfirmDeletePmId(null);
    }
  };

  // Subscription handlers
  const handleCreateSubscription = async () => {
    if (!subCustomerId || !subLocationId) {
      toast({ title: "Select a customer and location", variant: "destructive" });
      return;
    }
    setSubscribing(true);
    try {
      const priceOverride = subPrice ? parseFloat(subPrice) : undefined;
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "create_subscription", customer_id: subCustomerId, location_id: subLocationId, price_override: priceOverride },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      if (data?.checkout_url) {
        openExternal(data.checkout_url);
        toast({ title: "Checkout opened", description: "Client needs to complete payment setup in the new tab." });
      } else {
        toast({ title: "Subscription created!" });
        queryClient.invalidateQueries({ queryKey: ["customer-subscriptions"] });
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
      // Keep the dialog open on failure so form state isn't wiped.
      setSubscribing(false);
      return;
    }
    setSubscribing(false);
    setSubDialogOpen(false);
  };

  const handleGenerateLink = async () => {
    if (!linkCustomerId || !linkLocationId) {
      toast({ title: "Select a customer and location", variant: "destructive" });
      return;
    }
    setGeneratingLink(true);
    try {
      const priceOverride = linkPrice ? parseFloat(linkPrice) : undefined;
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "create_subscription_link", customer_id: linkCustomerId, location_id: linkLocationId, price_override: priceOverride },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setCheckoutLink(data.checkout_url);
      toast({ title: "Link generated! Copy and send to client." });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setGeneratingLink(false);
    }
  };

  const handleCancelSubscription = async (subId: string) => {
    if (pendingCancelSubId) return;
    setPendingCancelSubId(subId);
    try {
      const { error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "cancel_subscription", subscription_id: subId },
      });
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["customer-subscriptions"] });
      toast({ title: "Subscription canceled" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setPendingCancelSubId(null);
      setConfirmCancelSubId(null);
    }
  };

  const handleSyncSubscription = async (subId: string) => {
    if (pendingSyncSubId) return;
    setPendingSyncSubId(subId);
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "sync_subscription", subscription_id: subId },
      });
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["customer-subscriptions"] });
      toast({ title: `Status: ${data?.status}` });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setPendingSyncSubId(null);
    }
  };

  // Stats
  const paidPayments = payments.filter(p => p.status === "paid");
  const pendingPayments = payments.filter(p => p.status === "open" || p.status === "sent");

  const availableFunds = paidPayments
    .filter(p => p.paid_at && new Date(p.paid_at) >= subDays(new Date(), 7))
    .reduce((s, p) => s + p.amount_paid, 0);

  // Apply the label windows to the underlying data — the card copy says
  // "Past 30 days" / "Last 60 days" and now it actually means it.
  const avgPaymentDays = useMemo(() => {
    const cutoff = subDays(new Date(), 30);
    const recent = paidPayments.filter(p => p.paid_at && new Date(p.paid_at) >= cutoff);
    if (recent.length === 0) return 0;
    const totalDays = recent.reduce((s, p) => {
      return s + Math.max(0, differenceInDays(new Date(p.paid_at!), new Date(p.created_at)));
    }, 0);
    return Math.round(totalDays / recent.length);
  }, [paidPayments]);

  const paidOnTimeRate = useMemo(() => {
    const cutoff = subDays(new Date(), 60);
    const withDue = paidPayments.filter(p =>
      p.due_date && p.paid_at && new Date(p.paid_at) >= cutoff,
    );
    if (withDue.length === 0) return 0;
    const onTime = withDue.filter(p => new Date(p.paid_at!) <= parseDateOnly(p.due_date!));
    return Math.round((onTime.length / withDue.length) * 100);
  }, [paidPayments]);

  // Filtering
  const filtered = useMemo(() => {
    let result = payments;
    if (statusFilter === "paid") result = result.filter(p => p.status === "paid");
    else if (statusFilter === "pending") result = result.filter(p => p.status === "open" || p.status === "sent");
    else if (statusFilter === "failed") result = result.filter(p => p.status === "failed");
    else if (statusFilter === "disputed") result = result.filter(p => p.status === "disputed");
    else if (statusFilter === "refunded") result = result.filter(p => p.status === "refunded");
    else if (statusFilter === "partial_refund") result = result.filter(p => p.status === "partial_refund");

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(p => p.customer_name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
    }
    return result;
  }, [payments, statusFilter, search]);

  const formatCents = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  const formatStripeCents = (c: number, currency: string = "usd") => {
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: (currency || "usd").toUpperCase(),
      }).format((c || 0) / 100);
    } catch {
      // Fallback for unknown currency codes (e.g. sandbox returns odd values).
      return `$${((c || 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
    }
  };

  const payouts = payoutsData?.payouts || [];
  const payoutBalance = payoutsData?.balance;
  const charges = chargesData?.charges || [];

  const filteredCharges = useMemo(() => {
    let result = charges;
    if (txTypeFilter === "payment") result = result.filter(c => c.paid && !c.refunded);
    else if (txTypeFilter === "pending") result = result.filter(c => !c.paid && c.status === "pending");
    else if (txTypeFilter === "refund") result = result.filter(c => c.refunded || (c.amount_refunded ?? 0) > 0);

    if (txPaidWithFilter === "card") result = result.filter(c => c.payment_method_type === "card");
    else if (txPaidWithFilter === "ach") result = result.filter(c => c.payment_method_type === "us_bank_account" || c.payment_method_type === "ach_debit");

    if (txSearch.trim()) {
      const q = txSearch.toLowerCase();
      result = result.filter(c =>
        (c.customer_name || "").toLowerCase().includes(q) ||
        (c.customer_email || "").toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q)
      );
    }
    return result;
  }, [charges, txTypeFilter, txPaidWithFilter, txSearch]);

  // Handle setup success redirect
  useEffect(() => {
    if (setupHandledRef.current) return;
    const setup = searchParams.get("setup");
    const customerId = searchParams.get("customer_id");
    const stripeCustomerId = searchParams.get("stripe_customer_id");
    if (setup === "success" && customerId && stripeCustomerId) {
      setupHandledRef.current = true;
      // Save the payment method that was just set up
      (async () => {
        try {
          // List the customer's payment methods from Stripe and save the latest one
          const { data, error } = await supabase.functions.invoke("manage-invoices", {
            body: {
              action: "save_setup_checkout_result",
              customer_id: customerId,
              stripe_customer_id: stripeCustomerId,
            },
          });
          if (error) throw error;
          if (data?.error) throw new Error(data.error);
          toast({ title: "Autopay enrolled successfully!" });
          queryClient.invalidateQueries({ queryKey: ["autopay-customers"] });
        } catch (err: any) {
          toast({ title: "Autopay enrollment failed", description: err?.message || "Please verify in the autopay list and try again.", variant: "destructive" });
        }
        // Clean URL
        navigate("/payments?tab=autopay", { replace: true });
      })();
    }
  }, [searchParams]);

  // An office-started enrollment Checkout returns here. stripe-webhook records
  // the subscription in the background, so the list is refreshed now and once
  // more a few seconds later, and nothing is read from the URL but the flag.
  useEffect(() => {
    if (searchParams.get("sub_checkout") !== "complete" || subCheckoutHandledRef.current) return;
    subCheckoutHandledRef.current = true;
    toast({ title: "Enrollment received. It will appear in the list within a minute." });
    queryClient.invalidateQueries({ queryKey: ["customer-subscriptions"] });
    // Not cleared on unmount: the refresh is harmless if the page has gone.
    window.setTimeout(() => {
      queryClient.invalidateQueries({ queryKey: ["customer-subscriptions"] });
    }, 5_000);
    navigate("/payments?tab=subscriptions", { replace: true });
  }, [searchParams, navigate, queryClient, toast]);

  // Handle subscription success redirect.
  //
  // Only Checkout sessions created before stripe-webhook recorded enrollments
  // still return with sub_success (a session lives 24 hours); newer ones return
  // with sub_checkout above and carry nothing for this to act on. This can be
  // removed once those have expired.
  useEffect(() => {
    if (subSuccessHandledRef.current) return;
    const subSuccess = searchParams.get("sub_success");
    const customerId = searchParams.get("customer_id");
    const locationId = searchParams.get("location_id");
    if (subSuccess === "true" && customerId && locationId) {
      subSuccessHandledRef.current = true;
      (async () => {
        try {
          const { error } = await supabase.functions.invoke("manage-invoices", {
            body: { action: "save_subscription_result", customer_id: customerId, location_id: locationId },
          });
          if (error) throw error;
          toast({ title: "Subscription activated!" });
          queryClient.invalidateQueries({ queryKey: ["customer-subscriptions"] });
        } catch (err: any) {
          toast({ title: "Subscription activation failed", description: err?.message || "Please verify manually.", variant: "destructive" });
        }
        navigate("/payments?tab=subscriptions", { replace: true });
      })();
    }
  }, [searchParams]);

  if (!canAccess) return <Navigate to="/home" replace />;

  return (
    <div className="min-h-screen bg-background pb-[calc(5.75rem+env(safe-area-inset-bottom))]">
      <MobileHeader
        title="Payments"
        rightActions={
          <button onClick={() => navigate("/settings")} className="text-primary text-xs font-semibold px-3 py-2.5 min-h-[44px] rounded-lg hover:bg-muted transition-colors">Settings</button>
        }
      />

      {/* Desktop header */}
      <div className="hidden md:block w-full px-6 pt-6">
        <PageHeader
          title="Payments"
          subtitle="Deposits, transactions, autopay and subscriptions"
          className="mb-0"
          actions={
            <Button variant="outline" size="sm" onClick={() => navigate("/settings")}>Settings</Button>
          }
        />
      </div>

      <div className="w-full px-4 md:px-6 py-4 md:py-6 space-y-4 md:space-y-6">
        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={(v) => {
          const next = new URLSearchParams(searchParams);
          if (v === "overview") next.delete("tab"); else next.set("tab", v);
          setSearchParams(next, { replace: true });
        }}>
          <TabsList className="bg-transparent border-b border-border rounded-none w-full justify-start gap-0 px-0 overflow-x-auto flex-nowrap">
            <TabsTrigger value="overview" className="data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none bg-transparent px-3 md:px-4 pb-2 text-sm whitespace-nowrap shrink-0">
              Overview
            </TabsTrigger>
            <TabsTrigger value="payouts" className="data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none bg-transparent px-3 md:px-4 pb-2 text-sm whitespace-nowrap shrink-0">
              Payouts
            </TabsTrigger>
            <TabsTrigger value="transactions" className="data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none bg-transparent px-3 md:px-4 pb-2 text-sm whitespace-nowrap shrink-0">
              Transactions
            </TabsTrigger>
            <TabsTrigger value="autopay" className="data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none bg-transparent px-3 md:px-4 pb-2 text-sm whitespace-nowrap shrink-0">
              Autopay
            </TabsTrigger>
            <TabsTrigger value="subscriptions" className="data-[state=active]:border-b-2 data-[state=active]:border-primary data-[state=active]:shadow-none rounded-none bg-transparent px-3 md:px-4 pb-2 text-sm whitespace-nowrap shrink-0">
              Subscriptions
            </TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="space-y-6 mt-6">
            {/* Stats Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">Available funds</p>
                  <p className="text-3xl font-bold text-foreground">{formatCents(availableFunds)}</p>
                  <p className="text-xs text-muted-foreground mt-1">Ready for instant payout</p>
                </CardContent>
              </Card>

              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">Invoice payment time</p>
                  <p className="text-xs text-muted-foreground mb-2">Past 30 days</p>
                  <p className="text-3xl font-bold text-foreground">{avgPaymentDays} days</p>
                  <p className="text-xs text-muted-foreground mt-1">Residential</p>
                </CardContent>
              </Card>

              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">Invoices paid on time</p>
                  <p className="text-xs text-muted-foreground mb-2">Last 60 days</p>
                  <p className="text-3xl font-bold text-foreground">{paidOnTimeRate}%</p>
                  <p className="text-xs text-muted-foreground mt-1">Residential</p>
                </CardContent>
              </Card>
            </div>

            {/* Payments Table */}
            <div>
              <GradientPanelHeader className="space-y-3 mb-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-display font-bold text-heading tracking-normal">All payments</h2>
                    <span className="text-sm text-muted-foreground">({filtered.length} results)</span>
                  </div>
                  <div className="relative w-full sm:w-64">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
                    <input
                      type="text"
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder="Search payments..."
                      className="w-full rounded-full border border-transparent bg-muted/70 py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/20"
                    />
                  </div>
                </div>

                {/* Filters */}
                <div className="flex gap-2 flex-wrap">
                  <Popover open={statusPopoverOpen} onOpenChange={setStatusPopoverOpen}>
                    <PopoverTrigger asChild>
                      <Button variant="outline" className="gap-2 text-sm font-medium rounded-full bg-muted border-transparent text-foreground hover:bg-muted">
                        Status
                        <span className="text-muted-foreground/50">|</span>
                        <span>{statusFilter === "all" ? "All" : statusFilter === "paid" ? "Succeeded" : statusFilter === "pending" ? "Pending" : statusFilter === "disputed" ? "In dispute" : statusFilter === "refunded" ? "Refunded" : statusFilter === "partial_refund" ? "Partially refunded" : "Failed"}</span>
                      </Button>
                    </PopoverTrigger>
                  <PopoverContent className="w-64 p-0" align="start">
                    <div className="p-2 border-b border-border">
                      <Input
                        placeholder="Search statuses"
                        value={statusSearchQuery}
                        onChange={(e) => setStatusSearchQuery(e.target.value)}
                        className="h-8 text-sm"
                      />
                    </div>
                    <div className="py-1 max-h-64 overflow-y-auto">
                      {[
                        { value: "all", label: "All" },
                        { value: "pending", label: "Pending" },
                        { value: "paid", label: "Succeeded" },
                        { value: "disputed", label: "In dispute" },
                        { value: "refunded", label: "Refunded" },
                        { value: "partial_refund", label: "Partially refunded" },
                        { value: "failed", label: "Failed" },
                      ]
                        .filter(s => !statusSearchQuery || s.label.toLowerCase().includes(statusSearchQuery.toLowerCase()))
                        .map((s) => (
                        <button
                          key={s.value}
                          onClick={() => { setStatusFilter(s.value); setStatusPopoverOpen(false); setStatusSearchQuery(""); }}
                          className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm hover:bg-muted transition-colors text-left"
                        >
                          {statusFilter === s.value ? (
                            <Check className="h-4 w-4 text-foreground shrink-0" />
                          ) : (
                            <span className="h-4 w-4 shrink-0" />
                          )}
                          <span className="text-foreground">{s.label}</span>
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                  </Popover>

                  {/* Method filter and date-range button removed — neither had a handler. */}
                </div>
              </GradientPanelHeader>

              {/* Mobile payment cards */}
              <div className="md:hidden space-y-2">
                {isLoading ? (
                  <div className="space-y-2">{[1,2,3].map(i=><div key={i} className="h-20 rounded-2xl bg-muted animate-pulse"/>)}</div>
                ) : paymentsError ? (
                  <div className="text-center py-12 text-muted-foreground">
                    <AlertTriangle className="h-8 w-8 mx-auto mb-2 text-destructive" />
                    <p className="text-sm">Couldn't load payments</p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={() => refetchPayments()}>Retry</Button>
                  </div>
                ) : filtered.length === 0 ? (
                  <div className="text-center py-12 text-muted-foreground text-sm">No payments found</div>
                ) : filtered.map(p => (
                  <div key={p.id} className="bg-card rounded-2xl border border-border p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-foreground truncate">{p.customer_name}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {format(new Date(p.last_payment_at || p.paid_at || p.created_at), "MMM d, yyyy")}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="font-bold text-sm text-foreground">{formatCents(p.amount_paid > 0 ? p.amount_paid : p.amount_due)}</span>
                      {statusBadge(p.status)}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop table */}
              <div className="hidden md:block border border-border rounded-lg overflow-hidden bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-transparent hover:bg-transparent">
                      <TableHead className="text-xs font-medium text-muted-foreground">Client ↕</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Payment date ↕</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Payout date ↕</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Status ↕</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Method ↕</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground text-right">Amount ↕</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {isLoading ? (
                      <TableRow>
                        <TableCell colSpan={6} className="text-center py-10 text-muted-foreground">
                          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent mx-auto" />
                        </TableCell>
                      </TableRow>
                    ) : paymentsError ? (
                      <TableRow>
                        <TableCell colSpan={6} className="text-center py-10">
                          <AlertTriangle className="h-6 w-6 mx-auto mb-2 text-destructive" />
                          <p className="text-sm text-muted-foreground">Couldn't load payments</p>
                          <Button variant="outline" size="sm" className="mt-3" onClick={() => refetchPayments()}>Retry</Button>
                        </TableCell>
                      </TableRow>
                    ) : filtered.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={6} className="text-center py-10 text-muted-foreground">
                          No payments found
                        </TableCell>
                      </TableRow>
                    ) : (
                      filtered.map(p => (
                        <TableRow
                          key={p.id}
                          className="hover:bg-muted/30 cursor-pointer"
                          onClick={() => navigate(`/invoices/${p.id}`)}
                        >
                          <TableCell>
                            <div>
                              <p className="text-sm font-medium text-foreground">{p.customer_name}</p>
                              <button
                                onClick={(e) => { e.stopPropagation(); navigate(`/invoices/${p.id}`); }}
                                className="text-xs text-primary hover:underline"
                              >
                                Invoice #{p.id.slice(0, 4).toUpperCase()}
                              </button>
                            </div>
                          </TableCell>
                          <TableCell className="text-sm text-foreground">
                            {format(new Date(p.last_payment_at || p.paid_at || p.created_at), "MMM d, yyyy")}
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {p.status === "paid" ? "Manually deposited" : "Processing"}
                          </TableCell>
                          <TableCell>{statusBadge(p.status)}</TableCell>
                          <TableCell>
                            <span className="text-sm text-muted-foreground">
                              {p.last_method ? METHOD_LABELS[p.last_method] || p.last_method : "—"}
                            </span>
                          </TableCell>
                          <TableCell className="text-sm font-medium text-foreground text-right">
                            {formatCents(p.amount_paid > 0 ? p.amount_paid : p.amount_due)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="payouts" className="mt-6 space-y-6">
            {/* Summary Cards */}
            {(() => {
              const inTransitPayouts = payouts.filter(p => p.status === "in_transit" || p.status === "pending");
              const inTransitTotal = inTransitPayouts.reduce((s, p) => s + p.amount, 0);
              const paidPayoutsThisWeek = payouts.filter(p => {
                if (p.status !== "paid") return false;
                const arrival = new Date(p.arrival_date * 1000);
                const now = new Date();
                const startOfWeek = new Date(now);
                startOfWeek.setDate(now.getDate() - now.getDay());
                startOfWeek.setHours(0, 0, 0, 0);
                const endOfWeek = new Date(startOfWeek);
                endOfWeek.setDate(startOfWeek.getDate() + 6);
                endOfWeek.setHours(23, 59, 59, 999);
                return arrival >= startOfWeek && arrival <= endOfWeek;
              });
              const thisWeekTotal = paidPayoutsThisWeek.reduce((s, p) => s + p.amount, 0);
              const now = new Date();
              const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
              const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
              const paidPayoutsThisMonth = payouts.filter(p => {
                if (p.status !== "paid") return false;
                const arrival = new Date(p.arrival_date * 1000);
                return arrival >= startOfMonth && arrival <= endOfMonth;
              });
              const thisMonthTotal = paidPayoutsThisMonth.reduce((s, p) => s + p.amount, 0);

              const weekStart = new Date();
              weekStart.setDate(weekStart.getDate() - weekStart.getDay());
              const weekEnd = new Date(weekStart);
              weekEnd.setDate(weekStart.getDate() + 6);

              const nextExpectedPayout = inTransitPayouts.length > 0
                ? inTransitPayouts.sort((a, b) => a.arrival_date - b.arrival_date)[0]
                : null;

              return (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <Card>
                    <CardContent className="p-5">
                      <p className="text-sm font-medium text-muted-foreground">Available funds</p>
                      <p className="text-2xl font-bold text-foreground mt-1">
                        {payoutBalance?.available?.[0]?.amount != null
                          ? formatStripeCents(payoutBalance.available[0].amount, payoutBalance.available[0].currency)
                          : "$0"}
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">Ready for instant payout</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="p-5">
                      <p className="text-sm font-medium text-muted-foreground">On the way to your bank</p>
                      <p className="text-2xl font-bold text-foreground mt-1">
                        {formatStripeCents(inTransitTotal, "usd")}
                      </p>
                      <div className="flex items-center justify-between mt-2 text-xs text-muted-foreground">
                        <div>
                          <span className="text-muted-foreground">Amount</span>
                          <p className="text-foreground font-medium">{formatStripeCents(inTransitTotal, "usd")}</p>
                        </div>
                        <div className="text-right">
                          <span>Expected</span>
                          <p className="text-foreground font-medium">
                            {nextExpectedPayout
                              ? format(new Date(nextExpectedPayout.arrival_date * 1000), "MMM d, yyyy")
                              : "—"}
                          </p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="p-5">
                      <p className="text-sm font-medium text-muted-foreground">Deposited</p>
                      <p className="text-2xl font-bold text-foreground mt-1">
                        {formatStripeCents(thisWeekTotal, "usd")}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        This week ({format(weekStart, "MMM d")} - {format(weekEnd, "MMM d")})
                      </p>
                      <p className="text-xl font-bold text-foreground mt-2">
                        {formatStripeCents(thisMonthTotal, "usd")}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        This month ({format(startOfMonth, "MMM d")} - {format(endOfMonth, "MMM d")})
                      </p>
                    </CardContent>
                  </Card>
                </div>
              );
            })()}

            {/* Payouts count + filters */}
            <div>
              <p className="text-lg font-display font-bold text-heading tracking-normal">
                All payouts <span className="text-sm font-normal text-muted-foreground">({payouts.length} results)</span>
              </p>
              {payoutsData?.has_more && (
                <p className="text-xs text-muted-foreground mt-1">Showing first 100 payouts in this range.</p>
              )}
              <div className="flex flex-wrap items-center gap-2 mt-3">
                <Select value={payoutDateRange} onValueChange={setPayoutDateRange}>
                  <SelectTrigger className="w-44 h-9 rounded-full">
                    <Calendar className="h-3.5 w-3.5 mr-1.5" />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DATE_RANGE_OPTIONS.map(opt => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {/* Removed: dead Method popover, no-op Calendar button, and Email CSV button (no handler). */}
              </div>
            </div>

            {/* Payouts Table */}
            {payoutsLoading ? (
              <div className="flex justify-center py-16">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            ) : payoutsErrorFlag ? (
              <div className="text-center py-16 text-muted-foreground">
                <AlertTriangle className="h-8 w-8 mx-auto mb-2 text-destructive" />
                <p className="text-sm">Couldn't load payouts</p>
                <Button variant="outline" size="sm" className="mt-3" onClick={() => refetchPayouts()}>Retry</Button>
              </div>
            ) : payouts.length === 0 ? (
              <div className="text-center py-20 text-muted-foreground">
                <Banknote className="h-10 w-10 mx-auto mb-3 text-muted-foreground/40" />
                <p className="text-lg font-medium">No payouts yet</p>
                <p className="text-sm mt-1">Payouts will appear here once payments are processed.</p>
              </div>
            ) : (
              <div className="border border-border rounded-lg overflow-hidden bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/30">
                      <TableHead className="text-xs font-medium text-muted-foreground">Date ↕</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Type</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Status</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground text-right">Net ↕</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {payouts.map((payout) => (
                      <TableRow key={payout.id} className="hover:bg-muted/30 cursor-pointer" onClick={() => navigate(`/payments/payout/${payout.id}`)}>
                        <TableCell>
                          <div>
                            <p className="text-sm font-medium text-foreground">
                              {format(new Date(payout.arrival_date * 1000), "MMM d, yyyy")}
                            </p>
                            <p className="text-xs text-muted-foreground font-mono">{payout.id}</p>
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-foreground capitalize">{payout.type || "Standard"}</TableCell>
                        <TableCell>{payoutStatusBadge(payout.status)}</TableCell>
                        <TableCell className="text-sm font-medium text-foreground text-right">
                          {formatStripeCents(payout.amount, payout.currency)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="transactions" className="mt-6 space-y-6">
            {/* Transaction List Header */}
            <div>
              <h2 className="text-2xl font-display font-bold text-heading">Payments Transaction List</h2>
              {chargesData?.has_more && (
                <p className="text-xs text-muted-foreground mt-1">Showing first 100 transactions in this range.</p>
              )}
              <p className="text-sm text-muted-foreground mt-1">
                All payments, deposits, and refunds that have been processed through Online Payments are listed here. The payments you receive are grouped into payouts, which you can view in the{" "}
                <button onClick={() => navigate("/payments?tab=payouts")} className="text-primary hover:underline">Payouts Report</button>.
              </p>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-end gap-4">
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1">Entries within</p>
                <Select value={txDateRange} onValueChange={setTxDateRange}>
                  <SelectTrigger className="w-44 h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DATE_RANGE_OPTIONS.map(opt => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1">Type</p>
                <Select value={txTypeFilter} onValueChange={setTxTypeFilter}>
                  <SelectTrigger className="w-44 h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="payment">Payment</SelectItem>
                    <SelectItem value="pending">Payment (Pending)</SelectItem>
                    <SelectItem value="refund">Refund</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1">Paid with</p>
                <Select value={txPaidWithFilter} onValueChange={setTxPaidWithFilter}>
                  <SelectTrigger className="w-44 h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="card">Credit card</SelectItem>
                    <SelectItem value="ach">Bank payment (ACH)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Search */}
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={txSearch}
                onChange={e => setTxSearch(e.target.value)}
                placeholder="Search by client name..."
                className="pl-9 h-9"
              />
            </div>

            {/* Table */}
            {chargesLoading ? (
              <div className="flex justify-center py-16">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            ) : chargesErrorFlag ? (
              <div className="text-center py-16 text-muted-foreground">
                <AlertTriangle className="h-8 w-8 mx-auto mb-2 text-destructive" />
                <p className="text-sm">Couldn't load transactions</p>
                <Button variant="outline" size="sm" className="mt-3" onClick={() => refetchCharges()}>Retry</Button>
              </div>
            ) : filteredCharges.length === 0 ? (
              <div className="text-center py-20 text-muted-foreground">
                <CreditCard className="h-10 w-10 mx-auto mb-3 text-muted-foreground/40" />
                <p className="text-lg font-medium">No transactions found</p>
                <p className="text-sm mt-1">Transactions will appear here once payments are processed.</p>
              </div>
            ) : (
              <div className="border border-border rounded-lg overflow-hidden bg-card">
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-transparent hover:bg-transparent">
                        <TableHead className="text-xs font-semibold text-muted-foreground">Client name</TableHead>
                        <TableHead className="text-xs font-semibold text-muted-foreground">Date</TableHead>
                        <TableHead className="text-xs font-semibold text-muted-foreground">Type</TableHead>
                        <TableHead className="text-xs font-semibold text-muted-foreground">Paid with</TableHead>
                        <TableHead className="text-xs font-semibold text-muted-foreground">Paid through</TableHead>
                        <TableHead className="text-xs font-semibold text-muted-foreground text-right">Total $</TableHead>
                        <TableHead className="text-xs font-semibold text-muted-foreground text-right">Tip $</TableHead>
                        <TableHead className="text-xs font-semibold text-muted-foreground">Invoice #</TableHead>
                        <TableHead className="text-xs font-semibold text-muted-foreground w-10"></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredCharges.map(c => {
                        const isPending = !c.paid && c.status === "pending";
                        const isRefund = c.refunded;
                        const typeLabel = isRefund ? "Refund" : isPending ? "Payment (Pending)" : "Payment";
                        const isPartialRefund = !c.refunded && (c.amount_refunded ?? 0) > 0;
                        const paidWith = c.payment_method_type === "card"
                          ? `Credit card`
                          : c.payment_method_type === "us_bank_account" || c.payment_method_type === "ach_debit"
                          ? "Bank payment (ACH)"
                          : c.payment_method_type;
                        // Verified: no edge function writes a `tip` key today, and the
                        // checkout flow collects tips in dollars. Keep dollars as the
                        // contract and normalise to cents in one place for rendering.
                        const tipCents = c.metadata?.tip ? toCents(c.metadata.tip) : 0;

                        return (
                          <TableRow key={c.id} className="hover:bg-muted/30 cursor-pointer" onClick={() => navigate(`/payments/transaction/${c.id}`)}>
                            <TableCell className="text-sm font-medium text-foreground">
                              {(() => {
                                const name = c.customer_name || c.customer_email || "—";
                                // Prefer stable identifiers (customer_id in metadata, then
                                // email) to avoid linking to the wrong profile when two
                                // customers share a name. Fall back to name equality but
                                // flag those matches as fuzzy via a tooltip.
                                const metaCustomerId = (c.metadata || {}).customer_id;
                                let match = metaCustomerId
                                  ? allCustomers.find(cust => cust.id === metaCustomerId)
                                  : undefined;
                                let matchedBy: "id" | "email" | "name" | null = match ? "id" : null;
                                if (!match && c.customer_email) {
                                  match = allCustomers.find(cust => (cust.email || "").toLowerCase() === c.customer_email!.toLowerCase());
                                  if (match) matchedBy = "email";
                                }
                                if (!match && c.customer_name) {
                                  match = allCustomers.find(cust => cust.name === c.customer_name);
                                  if (match) matchedBy = "name";
                                }
                                if (match) {
                                  const btn = (
                                    <button
                                      className="text-primary hover:underline text-left"
                                      onClick={(e) => { e.stopPropagation(); navigate(`/customers/${match!.id}`); }}
                                    >
                                      {name}
                                    </button>
                                  );
                                  if (matchedBy === "name") {
                                    return (
                                      <TooltipProvider>
                                        <Tooltip>
                                          <TooltipTrigger asChild>{btn}</TooltipTrigger>
                                          <TooltipContent>matched by name</TooltipContent>
                                        </Tooltip>
                                      </TooltipProvider>
                                    );
                                  }
                                  return btn;
                                }
                                return name;
                              })()}
                            </TableCell>
                            <TableCell className="text-sm text-foreground">
                              {format(new Date(c.created * 1000), "MMM d, yyyy")}
                            </TableCell>
                            <TableCell className="text-sm text-foreground">
                              {typeLabel}
                              {isPartialRefund && (
                                <Badge variant="secondary" className="ml-2 bg-warning-surface text-warning-on-surface border-0">Partially refunded</Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-sm text-foreground">{paidWith}</TableCell>
                            <TableCell className="text-sm text-foreground">Client Hub</TableCell>
                            <TableCell className={`text-sm font-medium text-right hover:underline ${isRefund || isPartialRefund ? "text-destructive" : "text-primary"}`}>
                              {isRefund
                                ? `-${formatStripeCents(c.amount_refunded || c.amount)}`
                                : isPartialRefund
                                ? `${formatStripeCents(c.amount)} (-${formatStripeCents(c.amount_refunded)})`
                                : formatStripeCents(c.amount)}
                            </TableCell>
                            <TableCell className="text-sm text-foreground text-right">
                              {tipCents > 0 ? formatStripeCents(tipCents) : ""}
                            </TableCell>
                            <TableCell className="text-sm text-foreground">
                              {c.invoice_number != null ? `#${c.invoice_number}` : "—"}
                            </TableCell>
                            <TableCell>
                              {c.receipt_url && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigator.clipboard.writeText(c.receipt_url!);
                                    toast({ title: "Receipt link copied" });
                                  }}
                                  className="text-muted-foreground hover:text-foreground"
                                  title="Copy receipt link"
                                >
                                  <ExternalLink className="h-4 w-4" />
                                </button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </TabsContent>

          {/* Autopay Tab */}
          <TabsContent value="autopay" className="mt-6 space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-2xl font-display font-bold text-heading">Autopay Enrollment</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Manage clients enrolled in automatic payments. Enrolled clients will be charged automatically when invoices are created.
                </p>
              </div>
              <Button onClick={() => setEnrollDialogOpen(true)} className="gap-2">
                <UserPlus className="h-4 w-4" /> Enroll Client
              </Button>
            </div>

            {/* Stats */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">Enrolled clients</p>
                  <p className="text-3xl font-bold text-foreground">{autopayCustomers.length}</p>
                </CardContent>
              </Card>
              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">Card payments</p>
                  <p className="text-3xl font-bold text-foreground">
                    {autopayCustomers.filter((m: any) => m.payment_type === "card").length}
                  </p>
                </CardContent>
              </Card>
              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">ACH payments</p>
                  <p className="text-3xl font-bold text-foreground">
                    {autopayCustomers.filter((m: any) => m.payment_type === "us_bank_account").length}
                  </p>
                </CardContent>
              </Card>
            </div>

            {/* Autopay list */}
            {autopayLoading ? (
              <div className="flex justify-center py-16">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : autopayErrorFlag ? (
              <div className="text-center py-16 text-muted-foreground">
                <AlertTriangle className="h-8 w-8 mx-auto mb-2 text-destructive" />
                <p className="text-sm">Couldn't load autopay clients</p>
                <Button variant="outline" size="sm" className="mt-3" onClick={() => refetchAutopay()}>Retry</Button>
              </div>
            ) : autopayCustomers.length === 0 ? (
              <div className="text-center py-20 text-muted-foreground">
                <CreditCard className="h-10 w-10 mx-auto mb-3 text-muted-foreground/40" />
                <p className="text-lg font-medium">No clients enrolled in autopay</p>
                <p className="text-sm mt-1">Click "Enroll Client" to set up automatic payments for a customer.</p>
              </div>
            ) : (
              <div className="border border-border rounded-lg overflow-hidden bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-transparent hover:bg-transparent">
                      <TableHead className="text-xs font-medium text-muted-foreground">Client</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Payment Method</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Details</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Status</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Enrolled</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground w-20">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {autopayCustomers.map((m: any) => (
                      <TableRow key={m.id} className="hover:bg-muted/30">
                        <TableCell>
                          <p className="text-sm font-medium text-foreground">{m.customers?.name || "Unknown"}</p>
                          <p className="text-xs text-muted-foreground">{m.customers?.email || ""}</p>
                        </TableCell>
                        <TableCell>
                          <span className="inline-flex items-center gap-1.5 text-sm text-foreground">
                            {m.payment_type === "card" ? (
                              <><CreditCard className="h-3.5 w-3.5 text-muted-foreground" /> Card</>
                            ) : (
                              <><Building2 className="h-3.5 w-3.5 text-muted-foreground" /> ACH</>
                            )}
                          </span>
                        </TableCell>
                        <TableCell className="text-sm text-foreground">
                          {m.brand ? `${m.brand.charAt(0).toUpperCase() + m.brand.slice(1)} ` : ""}
                          {m.last4 ? `•••• ${m.last4}` : "—"}
                          {m.exp_month && m.exp_year ? ` (${m.exp_month}/${String(m.exp_year).slice(-2)})` : ""}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" className="bg-success-surface text-success-on-surface border-0 gap-1">
                            <span className="h-1.5 w-1.5 rounded-full bg-success" />
                            Active
                          </Badge>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {m.created_at ? format(new Date(m.created_at), "MMM d, yyyy") : "—"}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive"
                              onClick={() => setConfirmDeletePmId(m.id)}
                              disabled={pendingDeletePmId === m.id}
                              title="Remove payment method"
                            >
                              {pendingDeletePmId === m.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>

          {/* Subscriptions Tab */}
          <TabsContent value="subscriptions" className="mt-6 space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-2xl font-bold text-foreground">Subscriptions</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Manage recurring monthly subscriptions. Clients are charged automatically each month based on their location's service cost.
                </p>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => { setLinkDialogOpen(true); setCheckoutLink(""); setLinkCustomerId(""); setLinkLocationId(""); setLinkPrice(""); }} className="gap-2">
                  <Link2 className="h-4 w-4" /> Send Link
                </Button>
                <Button onClick={() => { setSubDialogOpen(true); setSubCustomerId(""); setSubLocationId(""); setSubPrice(""); }} className="gap-2">
                  <UserPlus className="h-4 w-4" /> Enroll Client
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">Active subscriptions</p>
                  <p className="text-3xl font-bold text-foreground">
                    {subscriptions.filter((s: any) => s.status === "active").length}
                  </p>
                </CardContent>
              </Card>
              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">Monthly recurring</p>
                  <p className="text-3xl font-bold text-foreground">
                    ${(subscriptions.filter((s: any) => s.status === "active").reduce((sum: number, s: any) => sum + (s.amount || 0), 0) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                  </p>
                </CardContent>
              </Card>
              <Card className="border-border">
                <CardContent className="p-5">
                  <p className="text-sm font-semibold text-foreground mb-1">Canceled</p>
                  <p className="text-3xl font-bold text-foreground">
                    {subscriptions.filter((s: any) => s.status === "canceled").length}
                  </p>
                </CardContent>
              </Card>
            </div>

            {subsLoading ? (
              <div className="flex justify-center py-16">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              </div>
            ) : subsErrorFlag ? (
              <div className="text-center py-16 text-muted-foreground">
                <AlertTriangle className="h-8 w-8 mx-auto mb-2 text-destructive" />
                <p className="text-sm">Couldn't load subscriptions</p>
                <Button variant="outline" size="sm" className="mt-3" onClick={() => refetchSubs()}>Retry</Button>
              </div>
            ) : subscriptions.length === 0 ? (
              <div className="text-center py-20 text-muted-foreground">
                <CalendarClock className="h-10 w-10 mx-auto mb-3 text-muted-foreground/40" />
                <p className="text-lg font-medium">No subscriptions yet</p>
                <p className="text-sm mt-1">Click "Enroll Client" to create a monthly subscription, or "Send Link" to let the client sign up themselves.</p>
              </div>
            ) : (
              <div className="border border-border rounded-lg overflow-hidden bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-transparent hover:bg-transparent">
                      <TableHead className="text-xs font-medium text-muted-foreground">Client</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Location</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Amount</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Status</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground">Next billing</TableHead>
                      <TableHead className="text-xs font-medium text-muted-foreground w-24">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {subscriptions.map((s: any) => (
                      <TableRow key={s.id} className="hover:bg-muted/30">
                        <TableCell>
                          <p className="text-sm font-medium text-foreground">{s.customers?.name || "Unknown"}</p>
                          <p className="text-xs text-muted-foreground">{s.customers?.email || ""}</p>
                        </TableCell>
                        <TableCell className="text-sm text-foreground">
                          {s.locations?.name || s.locations?.address || "—"}
                        </TableCell>
                        <TableCell className="text-sm font-medium text-foreground">
                          ${((s.amount || 0) / 100).toFixed(2)}/mo
                        </TableCell>
                        <TableCell>
                          {s.status === "active" ? (
                            <Badge variant="secondary" className="bg-success-surface text-success-on-surface border-0 gap-1">
                              <span className="h-1.5 w-1.5 rounded-full bg-success" />Active
                            </Badge>
                          ) : s.status === "canceled" ? (
                            <Badge variant="secondary" className="bg-critical-surface text-critical-on-surface border-0 gap-1">
                              <span className="h-1.5 w-1.5 rounded-full bg-destructive" />Canceled
                            </Badge>
                          ) : (
                            <Badge variant="secondary">{s.status}</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {s.current_period_end ? format(new Date(s.current_period_end), "MMM d, yyyy") : "—"}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground" onClick={() => handleSyncSubscription(s.id)} disabled={pendingSyncSubId === s.id} title="Sync status">
                              {pendingSyncSubId === s.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                            </Button>
                            {s.status === "active" && (
                              <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" onClick={() => setConfirmCancelSubId(s.id)} disabled={pendingCancelSubId === s.id} title="Cancel subscription">
                                {pendingCancelSubId === s.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* Enroll Client Dialog */}
      <Dialog open={enrollDialogOpen} onOpenChange={setEnrollDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Enroll Client in Autopay</DialogTitle>
            <DialogDescription>
              Set up automatic payments for a client using their credit card or bank account (ACH).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Client</Label>
              <Select value={enrollCustomerId} onValueChange={setEnrollCustomerId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a client..." />
                </SelectTrigger>
                <SelectContent>
                  {allCustomers.map((c: any) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Payment Method</Label>
              <Select value={enrollPaymentType} onValueChange={(v) => setEnrollPaymentType(v as any)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="card">
                    <span className="flex items-center gap-2"><CreditCard className="h-4 w-4" /> Credit / Debit Card</span>
                  </SelectItem>
                  <SelectItem value="us_bank_account">
                    <span className="flex items-center gap-2"><Building2 className="h-4 w-4" /> Bank Account (ACH)</span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEnrollDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleEnrollAutopay} disabled={enrolling}>
              {enrolling ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Set Up Payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Subscription Dialog */}
      <Dialog open={subDialogOpen} onOpenChange={setSubDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create Monthly Subscription</DialogTitle>
            <DialogDescription>
              Enroll a client in automatic monthly billing using their location's service cost. If they have a saved payment method, they'll be charged automatically. Otherwise, a checkout link will open.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Client</Label>
              <Select value={subCustomerId} onValueChange={(v) => { setSubCustomerId(v); setSubLocationId(""); }}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a client..." />
                </SelectTrigger>
                <SelectContent>
                  {allCustomers.map((c: any) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {subCustomerId && (
              <div className="space-y-2">
                <Label>Location</Label>
                <Select value={subLocationId} onValueChange={(v) => {
                  setSubLocationId(v);
                  const loc = allLocations.find((l: any) => l.id === v);
                  // service_cost is stored in cents — the price input below is dollars.
                  setSubPrice(loc?.service_cost ? (Number(loc.service_cost) / 100).toFixed(2) : "");
                }}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a location..." />
                  </SelectTrigger>
                  <SelectContent>
                    {allLocations.filter((l: any) => l.customer_id === subCustomerId).map((l: any) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.name || l.address} — ${((Number(l.service_cost) || 0) / 100).toFixed(2)}/mo
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {subLocationId && (
              <div className="space-y-2">
                <Label>Monthly Price ($)</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={subPrice}
                  onChange={(e) => setSubPrice(e.target.value)}
                  placeholder="0.00"
                />
                {!subPrice && (
                  <p className="text-xs text-destructive">This location has no service cost set. Enter a price to continue.</p>
                )}
                <p className="text-xs text-muted-foreground">
                  Pre-filled from the location's service cost. Change it here to override — this will also update the location.
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSubDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleCreateSubscription} disabled={subscribing}>
              {subscribing ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Create Subscription
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Send Subscription Link Dialog */}
      <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Send Subscription Link</DialogTitle>
            <DialogDescription>
              Generate a checkout link that the client can use to self-enroll in monthly billing.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Client</Label>
              <Select value={linkCustomerId} onValueChange={(v) => { setLinkCustomerId(v); setLinkLocationId(""); setCheckoutLink(""); }}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a client..." />
                </SelectTrigger>
                <SelectContent>
                  {allCustomers.map((c: any) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {linkCustomerId && (
              <div className="space-y-2">
                <Label>Location</Label>
                <Select value={linkLocationId} onValueChange={(v) => {
                  setLinkLocationId(v);
                  setCheckoutLink("");
                  const loc = allLocations.find((l: any) => l.id === v);
                  // service_cost is stored in cents — the price input below is dollars.
                  setLinkPrice(loc?.service_cost ? (Number(loc.service_cost) / 100).toFixed(2) : "");
                }}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a location..." />
                  </SelectTrigger>
                  <SelectContent>
                    {allLocations.filter((l: any) => l.customer_id === linkCustomerId).map((l: any) => (
                      <SelectItem key={l.id} value={l.id}>
                        {l.name || l.address} — ${((Number(l.service_cost) || 0) / 100).toFixed(2)}/mo
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {linkLocationId && (
              <div className="space-y-2">
                <Label>Monthly Price ($)</Label>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={linkPrice}
                  onChange={(e) => setLinkPrice(e.target.value)}
                  placeholder="0.00"
                />
                {!linkPrice && (
                  <p className="text-xs text-destructive">This location has no service cost set. Enter a price to continue.</p>
                )}
                <p className="text-xs text-muted-foreground">This will also save as the location's service cost.</p>
              </div>
            )}
            {checkoutLink && (
              <div className="space-y-2">
                <Label>Checkout Link</Label>
                <Input value={checkoutLink} readOnly className="text-xs" />
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" className="gap-1" onClick={() => { navigator.clipboard.writeText(checkoutLink); toast({ title: "Link copied!" }); }}>
                    <Link2 className="h-4 w-4" /> Copy Link
                  </Button>
                  <Button variant="outline" size="sm" className="gap-1" onClick={async () => {
                    try {
                      const { data: settings, error: settingsError } = await supabase.from("company_settings").select("subscription_email_template, company_name").limit(1).single();
                      if (settingsError) console.error("Couldn't read company_settings", settingsError);
                      setLinkEmailTemplate((settings as any)?.subscription_email_template || "Here is your subscription link: {checkout_link}");
                      setLinkCompanyName((settings as any)?.company_name || "");
                      setLinkEmailDialogOpen(true);
                    } catch {
                      toast({ title: "Error", description: "Could not load email template.", variant: "destructive" });
                    }
                  }}>
                    <Mail className="h-4 w-4" /> Email Link
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">Send this link to the client via email or text.</p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLinkDialogOpen(false)}>Close</Button>
            {!checkoutLink && (
              <Button onClick={handleGenerateLink} disabled={generatingLink}>
                {generatingLink ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Generate Link
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Subscription Link Email Dialog */}
      <SubscriptionLinkEmailDialog
        open={linkEmailDialogOpen}
        onOpenChange={setLinkEmailDialogOpen}
        customerName={allCustomers.find((c: any) => c.id === linkCustomerId)?.name || ""}
        customerEmail={allCustomers.find((c: any) => c.id === linkCustomerId)?.email || null}
        locationName={allLocations.find((l: any) => l.id === linkLocationId)?.name || allLocations.find((l: any) => l.id === linkLocationId)?.address || ""}
        checkoutLink={checkoutLink}
        companyName={linkCompanyName}
        emailTemplate={linkEmailTemplate}
      />

      <AlertDialog open={!!confirmDeletePmId} onOpenChange={(o) => !o && setConfirmDeletePmId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this payment method?</AlertDialogTitle>
            <AlertDialogDescription>The client will no longer be charged automatically. This can't be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!pendingDeletePmId}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={!!pendingDeletePmId}
              onClick={(e) => { e.preventDefault(); if (confirmDeletePmId) handleDeletePaymentMethod(confirmDeletePmId); }}
            >
              {pendingDeletePmId ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!confirmCancelSubId} onOpenChange={(o) => !o && setConfirmCancelSubId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this subscription?</AlertDialogTitle>
            <AlertDialogDescription>Recurring billing will stop immediately in Stripe. This can't be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!pendingCancelSubId}>Keep active</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={!!pendingCancelSubId}
              onClick={(e) => { e.preventDefault(); if (confirmCancelSubId) handleCancelSubscription(confirmCancelSubId); }}
            >
              {pendingCancelSubId ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Cancel subscription
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
