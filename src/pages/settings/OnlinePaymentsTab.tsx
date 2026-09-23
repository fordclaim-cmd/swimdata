import { useEffect, useState, useMemo, useRef } from "react";
import PhoneInput from "@/components/PhoneInput";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchProfile, AGENT_TYPE_LABELS } from "@/lib/pool-data";
import { openExternal } from "@/lib/open-external";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { StorageImage } from "@/components/StorageImage";
import { compressImage } from "@/lib/image-compress";
import {
  CheckCircle2, LogOut, Save, Link2, Unlink, RefreshCw, Users, SlidersHorizontal,
  Bell, DatabaseBackup, UserCircle, Plug, Building2, Palette, Briefcase, Package,
  CreditCard, Receipt, Bot, CircleDot, Plus, Search, X, ChevronLeft, ChevronRight, Upload, Download, Pencil, Trash2,
  History, Eye, ExternalLink, Mail,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import AdminUsersTable from "@/components/admin/AdminUsersTable";
import AdminCustomFields from "@/components/admin/AdminCustomFields";
import AdminImportExport from "@/components/admin/AdminImportExport";
import AdminDuplicateCustomers from "@/components/admin/AdminDuplicateCustomers";
import PhotoCompressionBackfill from "@/components/admin/PhotoCompressionBackfill";
import LocationCoordsBackfill from "@/components/admin/LocationCoordsBackfill";
import AdminAuditLog from "@/components/admin/AdminAuditLog";
import AdminEmailLog from "@/components/admin/AdminEmailLog";
import MobileHeader from "@/components/MobileHeader";
import CustomerCombobox from "@/components/CustomerCombobox";
import { useIsMobile } from "@/hooks/use-mobile";
import BrandingTab from "@/pages/settings/BrandingTab";
import ExpenseTrackingTab from "@/pages/settings/ExpenseTrackingTab";
// What a customer is still asked to pay: the portal's shared rule (IP-50).
import { PAYABLE_INVOICE_STATUSES } from "../../../supabase/functions/_shared/invoice-payable";
import { outstandingReceivables } from "@/lib/invoice-list-status";


function SubscriptionEmailTemplateCard() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const DEFAULT_TEMPLATE = `Hi {customer_name},

Here is your secure link to enroll in monthly billing for your pool service at {location_name}:

{checkout_link}

Click the link above to set up your payment method. If you have any questions, feel free to reach out.

Thank you!`;

  const { data: settings } = useQuery({
    queryKey: ["company-settings-email-tpl"],
    queryFn: async () => {
      const { data, error: companySettingsError } = await supabase.from("company_settings").select("subscription_email_template").maybeSingle();
      if (companySettingsError) throw companySettingsError;
      return data;
    },
    staleTime: 1000 * 60 * 30,
  });


  const [template, setTemplate] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settings) {
      setTemplate(settings.subscription_email_template || DEFAULT_TEMPLATE);
    }
  }, [settings]);

  const handleSave = async () => {
    setSaving(true);
    try {
      // Per-tenant singleton keyed on company_id, which defaults to the caller's tenant.
      const { error } = await supabase
        .from("company_settings")
        .upsert({ subscription_email_template: template }, { onConflict: "company_id" });
      if (error) throw error;
      queryClient.invalidateQueries({ queryKey: ["company-settings-email-tpl"] });
      toast({ title: "Saved", description: "Subscription email template updated." });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold">Subscription Link Email</CardTitle>
        <CardDescription className="text-xs">
          Default email body when emailing a subscription checkout link to a client. Use {"{customer_name}"}, {"{location_name}"}, and {"{checkout_link}"} as placeholders.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Textarea
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
          rows={8}
          className="text-sm font-mono"
        />
        <div className="flex gap-2">
          <Button size="sm" onClick={handleSave} disabled={saving}>
            {saving ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            Save
          </Button>
          <Button size="sm" variant="outline" onClick={() => setTemplate(DEFAULT_TEMPLATE)}>
            Reset to Default
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function OnlinePaymentsContent() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [acceptQuotePayments, setAcceptQuotePayments] = useState(true);
  const [allowDeposits, setAllowDeposits] = useState(true);
  const [defaultDepositType, setDefaultDepositType] = useState<"percent" | "flat">("percent");
  const [defaultDepositValue, setDefaultDepositValue] = useState<number>(0);
  const [acceptInvoicePayments, setAcceptInvoicePayments] = useState(true);
  const [defaultPaymentOption, setDefaultPaymentOption] = useState<"both" | "card" | "ach">("both");
  const [paymentNotificationEmail, setPaymentNotificationEmail] = useState("");
  const [sendReceipts, setSendReceipts] = useState(true);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  // Load failure guard: never save defaults over settings we couldn't read.
  const [settingsLoadError, setSettingsLoadError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [stripeConnected, setStripeConnected] = useState<boolean | null>(null);
  const [stripeInfo, setStripeInfo] = useState<{ key_type?: string; mode?: string; warning?: string } | null>(null);
  const [checkingStripe, setCheckingStripe] = useState(true);

  // Live payout/receivable totals for the summary cards. Previously these were
  // hardcoded "$0.00" rendered as if they were real figures.
  const { data: payoutTotals } = useQuery({
    queryKey: ["online-payments-totals"],
    enabled: stripeConnected === true,
    queryFn: async () => {
      const monthStart = new Date();
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);
      const createdGte = Math.floor(monthStart.getTime() / 1000);

      const { data: payoutData, error: payoutErr } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "list_payouts", limit: 100, created_gte: createdGte },
      });
      if (payoutErr || payoutData?.error) throw new Error(payoutData?.error || payoutErr?.message || "Stripe error");

      const payouts: any[] = payoutData?.payouts || [];
      const deposited = payouts.filter((p) => p.status === "paid").reduce((s, p) => s + (p.amount || 0), 0);
      const depositedThisMonth = payouts
        .filter((p) => p.status === "paid" && p.created >= createdGte)
        .reduce((s, p) => s + (p.amount || 0), 0);
      const upcomingList = payouts.filter((p) => ["pending", "in_transit"].includes(p.status));
      const upcoming = upcomingList.reduce((s, p) => s + (p.amount || 0), 0);

      // Receivables come from our invoices table — outstanding balances only,
      // by the portal's payable rule, so a part-refunded invoice still owing
      // counts (IP-50).
      const { data: invs, error: invErr } = await supabase
        .from("invoices")
        .select("amount_due, amount_paid")
        .in("status", [...PAYABLE_INVOICE_STATUSES]);
      if (invErr) throw invErr;
      // Count only the invoices that still owe money: most part-refunded ones owe nothing.
      const receivables = outstandingReceivables(invs || []);

      return {
        deposited,
        depositedThisMonth,
        upcoming,
        upcomingCount: upcomingList.length,
        receivables: receivables.cents,
        receivableCount: receivables.count,
      };
    },
  });

  const formatCents = (c: number | undefined) =>
    c === undefined ? "…" : `$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

  const runStripeCheck = async () => {
    setCheckingStripe(true);
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "check_stripe" },
      });
      if (!error && data?.connected) {
        setStripeConnected(true);
        setStripeInfo({ key_type: data.key_type, mode: data.mode, warning: data.warning });
        return true;
      } else {
        setStripeConnected(false);
        setStripeInfo(null);
        return data?.reason || error?.message || "Unknown error";
      }
    } catch {
      setStripeConnected(false);
      return "Unable to verify connection";
    } finally {
      setCheckingStripe(false);
    }
  };

  useEffect(() => { runStripeCheck(); }, []);

  // Load persisted online-payments settings
  useEffect(() => {
    (async () => {
      const { data, error } = await supabase
        .from("company_settings")
        .select("default_payment_option, accept_online_invoice_payments, accept_online_quote_deposits, allow_deposits, default_deposit_type, default_deposit_value, payment_notification_email, send_payment_receipts")
        .maybeSingle();
      // On load failure keep Save disabled: a failed read followed by save
      // would overwrite the real payment settings with the defaults below.
      if (error) setSettingsLoadError(error.message);
      if (data) {
        setDefaultPaymentOption((data.default_payment_option as any) || "both");
        setAcceptInvoicePayments(data.accept_online_invoice_payments ?? true);
        setAcceptQuotePayments(data.accept_online_quote_deposits ?? true);
        setAllowDeposits(data.allow_deposits ?? true);
        setDefaultDepositType((data.default_deposit_type as any) || "percent");
        setDefaultDepositValue(Number(data.default_deposit_value ?? 0));
        setPaymentNotificationEmail(data.payment_notification_email || "");
        setSendReceipts(data.send_payment_receipts ?? true);
      }
      setSettingsLoaded(true);
    })();
  }, []);

  const savePaymentSettings = async () => {
    setSavingSettings(true);
    // Upsert (not update) so a missing singleton row can't silently no-op,
    // and invalidate company-settings — InvoiceCreate/CollectDeposit read the
    // accept_* flags from that key and were going stale for up to 5 minutes.
    const { error } = await supabase
      .from("company_settings")
      .upsert({
        default_payment_option: defaultPaymentOption,
        accept_online_invoice_payments: acceptInvoicePayments,
        accept_online_quote_deposits: acceptQuotePayments,
        allow_deposits: allowDeposits,
        default_deposit_type: defaultDepositType,
        default_deposit_value: defaultDepositValue,
        payment_notification_email: paymentNotificationEmail.trim(),
        send_payment_receipts: sendReceipts,
      }, { onConflict: "company_id" });
    setSavingSettings(false);
    if (error) toast({ title: "Save failed", description: error.message, variant: "destructive" });
    else {
      await queryClient.invalidateQueries({ queryKey: ["company-settings"] });
      toast({ title: "Payment settings saved" });
    }
  };

  if (checkingStripe && stripeConnected === null) {
    return (
      <div className="flex justify-center py-12">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!stripeConnected) {
    return (
      <div className="space-y-6">
        <h2 className="text-xl font-bold text-foreground">Online Payments</h2>
        <Card className="border-border">
          <CardContent className="pt-8 pb-8 flex flex-col items-center text-center space-y-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted">
              <CreditCard className="h-7 w-7 text-muted-foreground" />
            </div>
            <div className="space-y-1">
              <h3 className="text-lg font-semibold text-foreground">Connect a payment provider</h3>
              <p className="text-sm text-muted-foreground max-w-md">
                Connect your Stripe account to accept online payments from clients, send invoices, and manage payouts — all from one place.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3">
              <Button
                onClick={async () => {
                  const result = await runStripeCheck();
                  if (result === true) {
                    toast({ title: "Stripe connected!", description: "Your account is verified and ready to use." });
                  } else {
                    toast({ title: "Not connected", description: String(result), variant: "destructive" });
                  }
                }}
                disabled={checkingStripe}
                className="gap-2"
              >
                <Plug className="h-4 w-4" />
                {checkingStripe ? "Checking..." : "Connect Existing Account"}
              </Button>
              <Button
                variant="outline"
                className="gap-2"
                onClick={() => {
                  navigator.clipboard.writeText("https://dashboard.stripe.com/register");
                  toast({ title: "Link copied to clipboard", description: "Paste https://dashboard.stripe.com/register into a new browser tab to create your Stripe account." });
                }}
              >
                <Plus className="h-4 w-4" />
                Create New Account
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-foreground">Online Payments</h2>
        <div className="flex items-center gap-2">
          <Badge variant="secondary" className="gap-1 text-xs">
            <CheckCircle2 className="h-3 w-3 text-green-500" />
            {stripeInfo?.mode === "live" ? "Live" : "Test"} mode
            {stripeInfo?.key_type?.startsWith("restricted") && " (Restricted key)"}
          </Badge>
        </div>
      </div>

      {stripeInfo?.warning && (
        <Card className="border-yellow-500/30 bg-yellow-500/5">
          <CardContent className="pt-4 pb-4">
            <p className="text-sm text-yellow-700 dark:text-yellow-400">⚠️ {stripeInfo.warning}</p>
          </CardContent>
        </Card>
      )}

      {/* Payout Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="border-border">
          <CardContent className="pt-5">
            <p className="text-xs text-muted-foreground">Deposited payouts</p>
            <p className="text-2xl font-bold text-foreground mt-1">{formatCents(payoutTotals?.deposited)}</p>
            <p className="text-xs text-muted-foreground mt-1">This month: {formatCents(payoutTotals?.depositedThisMonth)}</p>
            <Button
              variant="default"
              size="sm"
              className="w-full mt-3"
              onClick={() => {
                window.location.href = "/payments?tab=payouts";
              }}
            >
              View bank payouts
            </Button>
            <button
              className="text-xs text-primary mt-2 w-full text-center hover:underline"
              onClick={() => { window.location.href = "/payments?tab=transactions"; }}
            >
              View transactions
            </button>
          </CardContent>
        </Card>
        <Card className="border-border">
          <CardContent className="pt-5">
            <p className="text-xs text-muted-foreground">Upcoming payouts</p>
            <p className="text-2xl font-bold text-foreground mt-1">{formatCents(payoutTotals?.upcoming)}</p>
            <p className="text-xs text-muted-foreground mt-1">{payoutTotals?.upcomingCount ?? 0} payout{payoutTotals?.upcomingCount === 1 ? "" : "s"} on the way</p>
          </CardContent>
        </Card>
        <Card className="border-border">
          <CardContent className="pt-5">
            <p className="text-xs text-muted-foreground">Receivables</p>
            <p className="text-2xl font-bold text-foreground mt-1">{formatCents(payoutTotals?.receivables)}</p>
            <p className="text-xs text-muted-foreground mt-1">{payoutTotals?.receivableCount ?? 0} outstanding invoice{payoutTotals?.receivableCount === 1 ? "" : "s"}</p>
          </CardContent>
        </Card>
      </div>

      {/* Payment Options */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Payment options</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">ACH bank transfer</p>
            <p className="text-xs text-muted-foreground">1%</p>
          </div>
          <Separator />
          <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">Accepted credit cards</p>
            <div className="flex items-center gap-2 mt-1">
              {["Visa", "MC", "Amex", "Disc"].map((c) => (
                <span key={c} className="text-xs font-medium px-2 py-1 rounded bg-muted text-muted-foreground">{c}</span>
              ))}
            </div>
            <div className="text-xs text-muted-foreground space-y-0.5 mt-2">
              <p>2.9% + $0.30</p>
              <p>2.9% + $0.30 · Tap to Pay/Card Reader</p>
            </div>
          </div>
          <Separator />
          <button className="flex items-center justify-between w-full text-left py-2" onClick={() => openExternal("https://dashboard.stripe.com/settings/payment_methods")}>
            <span className="text-sm text-foreground">ACH bank payment limits</span>
            <ExternalLink className="h-4 w-4 text-muted-foreground" />
          </button>
          <button className="flex items-center justify-between w-full text-left py-2" onClick={() => openExternal("https://dashboard.stripe.com/settings/payment_methods")}>
            <span className="text-sm text-foreground">Card payment limits</span>
            <ExternalLink className="h-4 w-4 text-muted-foreground" />
          </button>
        </CardContent>
      </Card>

      {/* Quotes Preferences */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Quotes preferences</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <Label className="text-sm">Accept online deposits on client hub</Label>
            <Switch checked={acceptQuotePayments} onCheckedChange={setAcceptQuotePayments} />
          </div>
          <div className="flex items-center justify-between">
            <Label className="text-sm">Allow deposits on quotes</Label>
            <Switch checked={allowDeposits} onCheckedChange={setAllowDeposits} />
          </div>
          {allowDeposits && (
            <div className="space-y-2">
              <p className="text-sm font-medium text-foreground">Default deposit</p>
              <div className="flex items-center gap-2">
                <select
                  className="rounded-md border border-input bg-background px-2 py-1 text-sm"
                  value={defaultDepositType}
                  onChange={(e) => setDefaultDepositType(e.target.value as any)}
                >
                  <option value="percent">Percent</option>
                  <option value="flat">Flat amount</option>
                </select>
                <Input
                  type="number"
                  min={0}
                  step={defaultDepositType === "percent" ? 1 : 0.01}
                  max={defaultDepositType === "percent" ? 100 : undefined}
                  value={defaultDepositValue || ""}
                  onChange={(e) => setDefaultDepositValue(Number(e.target.value) || 0)}
                  placeholder={defaultDepositType === "percent" ? "0%" : "$0.00"}
                  className="w-32"
                />
              </div>
              <p className="text-xs text-muted-foreground">Used as the default when adding a deposit to a new quote.</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Invoices Preferences */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Invoices preferences</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <Label className="text-sm">Accept online payments on client hub</Label>
            <Switch checked={acceptInvoicePayments} onCheckedChange={setAcceptInvoicePayments} />
          </div>
          <Separator />
          <div className="space-y-3">
            <p className="text-sm font-medium text-foreground">Set your default payment options</p>
            {[
              { value: "both", label: "Accept credit card payments (ACH)", tag: "Recommended" },
              { value: "card", label: "Accept card payments only" },
              { value: "ach", label: "Accept bank payments (ACH) only" },
            ].map((opt) => (
              <label key={opt.value} className="flex items-center gap-2 text-sm cursor-pointer">
                <input type="radio" name="invoicePayment" value={opt.value} checked={defaultPaymentOption === opt.value} onChange={() => setDefaultPaymentOption(opt.value as any)} className="accent-primary" />
                <span className="text-foreground">{opt.label}</span>
                {opt.tag && <Badge variant="secondary" className="text-[10px]">{opt.tag}</Badge>}
              </label>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Notifications */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Notifications</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <Label className="text-sm">Payment notification email</Label>
            <Input
              type="email"
              value={paymentNotificationEmail}
              onChange={(e) => setPaymentNotificationEmail(e.target.value)}
              placeholder="alerts@yourcompany.com"
            />
            <p className="text-xs text-muted-foreground">
              We'll email this address whenever a client payment succeeds. Leave blank to disable.
            </p>
          </div>
          <div className="flex items-center justify-between">
            <Label className="text-sm">Send email receipts to clients</Label>
            <Switch checked={sendReceipts} onCheckedChange={setSendReceipts} />
          </div>
        </CardContent>
      </Card>

      {/* Payment Permissions */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Payment permissions</CardTitle>
          <CardDescription className="text-xs">Team access to collect payments is managed inside your Stripe account.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            variant="outline"
            size="sm"
            onClick={() => openExternal("https://dashboard.stripe.com/settings/team")}
          >
            Manage in Stripe
          </Button>
        </CardContent>
      </Card>

      {/* Tap to Pay */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Tap to Pay</CardTitle>
          <CardDescription className="text-xs">Tap to Pay is available on compatible iPhone and Android devices.</CardDescription>
        </CardHeader>
        <CardContent>
          <button className="text-xs text-primary hover:underline" onClick={() => toast({ title: "Tap to Pay", description: "Available on compatible iPhone and Android devices via the published app." })}>Learn more</button>
        </CardContent>
      </Card>

      {/* Subscription Link Email Template */}
      <SubscriptionEmailTemplateCard />

      <div className="sticky bottom-0 -mx-4 -mb-4 flex justify-end gap-2 border-t border-border bg-background px-4 py-3">
        {settingsLoadError && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            Couldn't load your current payment settings ({settingsLoadError}). Saving is disabled so your real settings aren't overwritten with defaults — reload the page to retry.
          </div>
        )}
        <Button onClick={savePaymentSettings} disabled={savingSettings || !settingsLoaded || !!settingsLoadError}>
          {savingSettings ? "Saving..." : "Save payment settings"}
        </Button>
      </div>

      {/* Card Reader */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Card Reader</CardTitle>
          <CardDescription className="text-xs">Get paid in person with a Card Reader. Swipe for fees, Tap or Chip transaction. Same low rate at 2.9% + $0.30.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" size="sm" onClick={() => openExternal("https://shop.stripe.com/products/stripe-reader")}>Buy Card Reader</Button>
        </CardContent>
      </Card>
    </div>
  );
}

export default OnlinePaymentsContent;
