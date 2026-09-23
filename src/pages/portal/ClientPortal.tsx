import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTelHref } from "@/hooks/use-phone-href";
import { useParams, useSearchParams, Link } from "react-router-dom";

import { Loader2, FileText, Calendar, Inbox, Wallet, Phone, LogOut, ThumbsUp, Plus, ArrowLeft, FileCheck, Printer, CreditCard, Landmark, Trash2, Lock, ShieldCheck, Clock, MapPin, Copy } from "lucide-react";
import { loadStripe, Stripe } from "@stripe/stripe-js";
import { Elements, PaymentElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { parseDateOnly } from "@/lib/date-only";
import {
  type PortalInvoiceListGroup,
  type PortalPaymentMethod,
  portalInvoiceListGroup,
  portalInvoiceStanding,
  portalMethodsOffered,
  portalPaymentMethods,
} from "../../../supabase/functions/_shared/invoice-payable";
import { portalDepositPanel, portalQuoteDepositStanding } from "../../../supabase/functions/_shared/quote-deposit-open";
import {
  portalQuoteAnswerable,
  portalQuoteDepositOnFile,
  portalQuoteHidden,
  portalQuoteListGroup,
} from "../../../supabase/functions/_shared/portal-quote-answer";
import { quoteDisplayNumber, quoteLineParts, quoteTotalsBreakdown } from "../../../supabase/functions/_shared/quote-lines";

const FN_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/client-portal`;
const ANON = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

/**
 * A refusal from client-portal, with the body's `code` and the HTTP status, so a
 * caller can tell an answer it should explain (a payment already clearing) from
 * a failure it should report.
 */
class PortalCallError extends Error {
  readonly code: string | null;
  readonly status: number;
  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.name = "PortalCallError";
    this.status = status;
    this.code = code;
  }
}

async function call(token: string, action: string, extra: Record<string, unknown> = {}) {
  const r = await fetch(FN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: ANON, Authorization: `Bearer ${ANON}` },
    body: JSON.stringify({ token, action, ...extra }),
  });
  const j = await r.json();
  if (!r.ok) throw new PortalCallError(j.error || "Request failed", r.status, typeof j.code === "string" ? j.code : null);
  return j;
}

/**
 * What Stripe.js reported for a confirmed payment: settled, a bank debit still
 * clearing, or ("verifying") a bank payment Stripe holds until microdeposits
 * verify the account. For "verifying" no money has moved yet and no confirm
 * action runs, but the payment is still live, so nothing more is offered either.
 */
type PayOutcome = "succeeded" | "processing" | "verifying";

/** How long to wait before asking a lost payment confirmation once more. */
const CONFIRM_RETRY_DELAY_MS = 1000;

/**
 * Tell client-portal about a payment Stripe.js reports as moving money, asking
 * once more if the answer is lost (IP-07 review). For an invoice this is also
 * what cancels the invoice's other open payment forms, so a confirm lost to a
 * throttle, a failed read or a dropped connection left a second tab able to pay
 * again. Both confirm actions are idempotent, so a second ask cannot credit
 * twice. A refusal the server means (a 4xx other than 429) is not asked again.
 */
async function confirmMovedPayment(token: string, action: string, intentId: string) {
  try {
    await call(token, action, { payment_intent_id: intentId });
  } catch (e: unknown) {
    const lost = !(e instanceof PortalCallError) || e.status === 429 || e.status >= 500;
    if (!lost) throw e;
    await new Promise((r) => setTimeout(r, CONFIRM_RETRY_DELAY_MS));
    await call(token, action, { payment_intent_id: intentId });
  }
}

const BANK_PAYMENT_PROCESSING =
  "Your bank payment is processing. Bank payments can take a few business days to clear, so there's nothing more to pay.";

/**
 * How a quote deposit may be paid in the portal (QT-11). Quotes have no Card or
 * Bank switches of their own, and the office's Collect Deposit already takes
 * both, so both are offered, bank first as on an invoice so the no-fee method is
 * the default. The deposit page asked for its intent with no method at all, so
 * the server built a card intent with the tenant's surcharge while the page
 * showed the deposit alone.
 */
const DEPOSIT_METHODS: PortalPaymentMethod[] = ["us_bank_account", "card"];

type Tab = "invoices" | "quotes" | "appointments" | "requests" | "wallet" | "contact" | "refer";

export default function ClientPortal() {
  const { token = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const [bootstrap, setBootstrap] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loggedOut, setLoggedOut] = useState(false);
  const initialInvoice = params.get("invoice");
  const initialQuote = params.get("quote");
  const [activeTab, setActiveTab] = useState<Tab>(initialQuote ? "quotes" : "invoices");
  const [openInvoiceId, setOpenInvoiceId] = useState<string | null>(initialInvoice);
  const [openQuoteId, setOpenQuoteId] = useState<string | null>(initialQuote);
  // Whether Stripe refused a bank payment form for this company (QT-11). Learned
  // once per portal session, here and not in each view, because a token's
  // documents all belong to one company's Stripe account and the views unmount on
  // Back: asking again for every invoice or deposit opened spent two of the
  // ten-per-ten-minutes payment-form budget each time. Not kept past a reload, so
  // a company that turns bank payments on shows Bank in the next session.
  const [bankRefused, setBankRefused] = useState(false);
  const refuseBank = useCallback(() => setBankRefused(true), []);
  const stripePromise = useMemo(() => {
    if (!bootstrap?.stripe_publishable_key) return null;
    // { stripeAccount } is required, not optional. The payment intents this
    // portal confirms are minted on the pool company's CONNECTED account, and
    // Stripe.js loaded against the bare platform key cannot see them — it fails
    // with "No such payment_intent". This was missing, so the customer-pays leg
    // would have stayed broken even once Connect onboarding was finished.
    const acct = bootstrap.stripe_account;
    return loadStripe(
      bootstrap.stripe_publishable_key,
      acct ? { stripeAccount: acct } : undefined,
    );
  }, [bootstrap?.stripe_publishable_key, bootstrap?.stripe_account]);

  useEffect(() => {
    if (!token) return;
    call(token, "bootstrap").then(setBootstrap).catch((e) => setError(e.message));
  }, [token]);

  if (loggedOut) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <h1 className="text-xl font-bold mb-2">You're signed out</h1>
        <p className="text-sm text-muted-foreground">You can close this tab. Use the link in your email anytime to come back.</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <h1 className="text-xl font-bold mb-2">Link unavailable</h1>
        <p className="text-sm text-muted-foreground">{error}</p>
      </div>
    );
  }
  if (!bootstrap) {
    return <div className="min-h-screen flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }

  const { customer, company } = bootstrap;
  const nav: Array<{ key: Tab; label: string; icon: any }> = [
    { key: "requests", label: "Requests", icon: Inbox },
    { key: "quotes", label: "Quotes", icon: FileCheck },
    { key: "appointments", label: "Appointments", icon: Calendar },
    { key: "invoices", label: "Invoices", icon: FileText },
    { key: "wallet", label: "Wallet", icon: Wallet },
    { key: "contact", label: "Contact Us", icon: Phone },
  ];

  const switchTab = (t: Tab) => {
    setActiveTab(t);
    setOpenInvoiceId(null);
    setOpenQuoteId(null);
    if (params.get("invoice") || params.get("quote")) {
      params.delete("invoice");
      params.delete("quote");
      setParams(params, { replace: true });
    }
  };

  return (
    <div className="min-h-screen flex bg-muted/30">
      {/* Sidebar */}
      <aside className="hidden md:flex w-60 shrink-0 flex-col border-r bg-background">
        <div className="p-5 border-b">
          {company?.logo_url && (
            <img
              src={company.logo_url}
              alt={company?.company_name || "Company logo"}
              className="mb-3 h-12 w-auto max-w-[10rem] object-contain"
            />
          )}
          <div className="text-sm font-bold text-foreground">{company?.company_name || "Client Portal"}</div>
          <div className="text-xs text-muted-foreground mt-0.5">{customer?.business_name || customer?.name}</div>
        </div>
        <div className="p-3">
          <Button onClick={() => switchTab("requests")} className="w-full gap-2 bg-primary hover:bg-primary-hover text-white">
            <Plus className="h-4 w-4" /> New Request
          </Button>
        </div>
        <nav className="flex-1 px-2 space-y-0.5">
          {nav.map((n) => (
            <button
              key={n.key}
              onClick={() => switchTab(n.key)}
              className={`w-full flex items-center gap-3 px-3 py-2 rounded-md text-sm transition ${
                activeTab === n.key ? "bg-muted text-foreground font-semibold" : "text-muted-foreground hover:bg-muted/60"
              }`}
            >
              <n.icon className="h-4 w-4" strokeWidth={2.25} />
              {n.label}
            </button>
          ))}
        </nav>
        <div className="p-2 border-t space-y-0.5">
          <button
            onClick={() => setLoggedOut(true)}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-md text-sm text-muted-foreground hover:bg-muted/60"
          >
            <LogOut className="h-4 w-4" /> Log Out
          </button>
          <button
            onClick={() => switchTab("refer")}
            className="w-full flex items-center gap-3 px-3 py-2 rounded-md text-sm text-primary font-semibold hover:bg-accent"
          >
            <ThumbsUp className="h-4 w-4" /> Refer a Friend
          </button>
        </div>
      </aside>

      {/* Mobile top bar */}
      <div className="md:hidden fixed top-0 inset-x-0 z-20 bg-background border-b">
        <div className="flex items-center gap-2 px-3 pt-2">
          {company?.logo_url && (
            <img src={company.logo_url} alt="" className="h-6 w-auto max-w-[6rem] object-contain" />
          )}
          <span className="truncate text-sm font-bold text-foreground">
            {company?.company_name || "Client Portal"}
          </span>
        </div>
        <div className="flex items-center gap-2 overflow-x-auto px-2 py-2 text-xs">
          {nav.map((n) => (
            <button
              key={n.key}
              onClick={() => switchTab(n.key)}
              className={`px-3 py-1.5 rounded-full whitespace-nowrap ${activeTab === n.key ? "bg-foreground text-background" : "bg-muted text-foreground"}`}
            >
              {n.label}
            </button>
          ))}
        </div>
      </div>

      {/* pt clears the mobile bar, which is now two rows tall (brand + tabs) */}
      <main className="flex-1 min-w-0 p-4 md:p-8 pt-24 md:pt-8">
        {activeTab === "invoices" && (
          openInvoiceId ? (
            <InvoiceView token={token} invoiceId={openInvoiceId} onBack={() => setOpenInvoiceId(null)} company={company} stripePromise={stripePromise} bankRefused={bankRefused} onBankRefused={refuseBank} />
          ) : (
            <InvoicesList token={token} onOpen={setOpenInvoiceId} />
          )
        )}
        {activeTab === "quotes" && (
          openQuoteId ? (
            <QuoteView token={token} quoteId={openQuoteId} onBack={() => setOpenQuoteId(null)} company={company} stripePromise={stripePromise} bankRefused={bankRefused} onBankRefused={refuseBank} />
          ) : (
            <QuotesList token={token} onOpen={setOpenQuoteId} />
          )
        )}
        {activeTab === "appointments" && <Appointments token={token} />}
        {activeTab === "requests" && <Requests token={token} />}
        {activeTab === "wallet" && <WalletView token={token} company={company} stripePromise={stripePromise} />}
        {activeTab === "contact" && <Contact company={company} />}
        {activeTab === "refer" && <ReferFriend token={token} company={company} />}
      </main>
    </div>
  );
}

function money(cents: number | null | undefined, currency = "usd") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: (currency || "usd").toUpperCase() }).format((cents || 0) / 100);
}

/**
 * The percentage is only ever rendered from a rate the server sent back.
 * `null` means "not read yet" and must NOT collapse to a number — labelling a
 * $0.00 fee as "3% Card Fee" on a homeowner's invoice is a money statement,
 * not a placeholder.
 */
function pctLabel(pct: number | null) {
  return pct === null ? null : Number(pct).toFixed(2).replace(/\.?0+$/, "");
}

function InvoicesList({ token, onOpen }: { token: string; onOpen: (id: string) => void }) {
  const [items, setItems] = useState<any[] | null>(null);
  const [customer, setCustomer] = useState<any>(null);
  useEffect(() => {
    call(token, "list_invoices").then((r) => setItems(r.invoices));
    call(token, "bootstrap").then((b) => setCustomer(b.customer)).catch(() => {});
  }, [token]);
  if (!items) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;

  // Filed by the same standing the invoice page uses (IP-19). This judged the
  // balance alone, so a written-off invoice, or a refunded one whose
  // amount_paid went back to 0, was listed under Open or Past due at full value.
  const now = Date.now();
  const groups: Record<PortalInvoiceListGroup, any[]> = { past_due: [], open: [], paid: [], closed: [] };
  items.forEach((inv) => {
    const group = portalInvoiceListGroup(inv, inv.due_date ? parseDateOnly(inv.due_date).getTime() : null, now);
    if (group) groups[group].push(inv);
  });

  const addr = customer
    ? [customer.address, [customer.city, customer.state].filter(Boolean).join(", "), customer.zip].filter(Boolean).join(" · ")
    : null;
  const addrLine1 = customer?.address || "";
  const addrLine2 = [customer?.city && `${customer.city},`, customer?.state, customer?.zip].filter(Boolean).join(" ");

  const Card = ({ inv }: { inv: any }) => {
    // A card that is still owed shows what is owed. It showed the invoice
    // total, so a part-paid invoice read as if nothing had been paid.
    const standing = portalInvoiceStanding(inv);
    return (
      <button
        onClick={() => onOpen(inv.id)}
        className="w-full text-left bg-card border rounded-xl p-5 hover:border-foreground/30 transition"
      >
        <div className="flex items-start justify-between gap-4">
          <h3 className="text-lg font-bold">{inv.description || "For Services Rendered"}</h3>
          <div className="text-sm text-muted-foreground">#{inv.invoice_number || inv.id.slice(0, 4).toUpperCase()}</div>
        </div>
        <div className="mt-3 space-y-2 text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4" strokeWidth={2.25} />
            <span>
              Sent {inv.issued_at ? new Date(inv.issued_at).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }) : new Date(inv.created_at).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" })}
              {inv.due_date && (
                <>
                  {" | "}Due {parseDateOnly(inv.due_date).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" })}
                </>
              )}
            </span>
          </div>
          {addrLine1 && (
            <div className="flex items-start gap-2">
              <MapPin className="h-4 w-4 mt-0.5" strokeWidth={2.25} />
              <div className="leading-tight">
                <div>{addrLine1}</div>
                {addrLine2 && <div>{addrLine2}</div>}
              </div>
            </div>
          )}
        </div>
        <div className="mt-4 pt-3 border-t flex items-end justify-end">
          {standing.kind === "payable" ? (
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Balance due</div>
              <div className="text-xl font-bold">{money(standing.remainingCents, inv.currency)}</div>
              {(inv.amount_paid || 0) > 0 && (
                <div className="text-xs text-muted-foreground">of {money(inv.amount_due, inv.currency)} total</div>
              )}
            </div>
          ) : (
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Total</div>
              <div className="text-xl font-bold">{money(inv.amount_due, inv.currency)}</div>
            </div>
          )}
        </div>
      </button>
    );
  };

  return (
    <div className="max-w-3xl mx-auto">
      <h1 className="text-3xl font-bold mb-6">Your invoices</h1>
      {items.length === 0 && <p className="text-sm text-muted-foreground">No invoices yet.</p>}

      {groups.past_due.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-bold text-destructive mb-3">Past due</h2>
          <div className="space-y-3">{groups.past_due.map((inv) => <Card key={inv.id} inv={inv} />)}</div>
        </section>
      )}
      {groups.open.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-bold text-warning-on-surface mb-3">Open</h2>
          <div className="space-y-3">{groups.open.map((inv) => <Card key={inv.id} inv={inv} />)}</div>
        </section>
      )}
      {groups.paid.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-bold text-success mb-3">Paid</h2>
          <div className="space-y-3">{groups.paid.map((inv) => <Card key={inv.id} inv={inv} />)}</div>
        </section>
      )}
      {/* Written off, refunded, or otherwise not open for payment. "Closed" is
          the invoice page's own label for the same standing. */}
      {groups.closed.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-bold text-muted-foreground mb-3">Closed</h2>
          <div className="space-y-3">{groups.closed.map((inv) => <Card key={inv.id} inv={inv} />)}</div>
        </section>
      )}
    </div>
  );
}

/**
 * Bank or card, for an invoice and for a quote deposit alike. Only the methods
 * passed are offered, bank first so the no-fee method is the default. It is
 * disabled while a payment is being confirmed: choosing asks for a new intent,
 * and that unmounts the form stripe.confirmPayment is still using.
 */
function MethodPicker({ methods, payMethod, onChoose, surchargePct, disabled }: {
  methods: PortalPaymentMethod[];
  payMethod: PortalPaymentMethod | null;
  onChoose: (method: PortalPaymentMethod) => void;
  surchargePct: number | null;
  disabled: boolean;
}) {
  return (
    <div className={`grid ${methods.length > 1 ? "grid-cols-2" : "grid-cols-1"} gap-2 mb-3`}>
      {methods.includes("us_bank_account") && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChoose("us_bank_account")}
          className={`text-left rounded-lg border px-3 py-2 text-xs transition disabled:cursor-not-allowed disabled:opacity-60 ${payMethod === "us_bank_account" ? "border-primary bg-accent" : "border-border hover:border-foreground/30"}`}
        >
          <div className="font-semibold">Bank (ACH)</div>
          <div className="text-success font-medium">No fee</div>
        </button>
      )}
      {methods.includes("card") && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChoose("card")}
          className={`text-left rounded-lg border px-3 py-2 text-xs transition disabled:cursor-not-allowed disabled:opacity-60 ${payMethod === "card" ? "border-warning bg-warning-surface" : "border-border hover:border-foreground/30"}`}
        >
          <div className="font-semibold">Credit/Debit Card</div>
          <div className="text-warning-on-surface font-medium">
            {surchargePct === null
              ? "Fee shown before you pay"
              : surchargePct > 0
                ? `+${pctLabel(surchargePct)}% fee`
                : "No fee"}
          </div>
        </button>
      )}
    </div>
  );
}

/** What is being paid, the card fee on top of it, and the total charged, from the intent the server minted. */
function CardFeeBreakdown({ baseLabel, baseCents, surchargeCents, surchargePct, totalCents, currency }: {
  baseLabel: string;
  baseCents: number;
  surchargeCents: number;
  surchargePct: number | null;
  totalCents: number;
  currency?: string;
}) {
  return (
    <div className="mb-3 rounded-lg border border-border bg-secondary px-3 py-2 text-xs space-y-0.5">
      <div className="flex justify-between"><span>{baseLabel}</span><span>{money(baseCents, currency)}</span></div>
      <div className="flex justify-between"><span>{surchargePct === null ? "Card Fee" : `${pctLabel(surchargePct)}% Card Fee`}</span><span>{money(surchargeCents, currency)}</span></div>
      <div className="flex justify-between font-semibold border-t border-border pt-0.5 mt-0.5"><span>Total</span><span>{money(totalCents, currency)}</span></div>
    </div>
  );
}

/**
 * "Save payment method for future services". It sits above the pay form, not in
 * it (IP-37): the form mounts only once an intent exists, and whether to save is
 * decided when the intent is created, so a box inside the form could never reach
 * Stripe. Changing it asks for a new intent, so it is disabled while a payment is
 * being confirmed.
 */
function SaveMethodCheckbox({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled: boolean }) {
  return (
    <label className="flex items-center gap-2 text-sm mb-3">
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={(v) => onChange(!!v)} />
      Save payment method for future services
    </label>
  );
}

/** Why Bank is missing from the picker once Stripe refused it for this company (QT-11). */
function BankUnavailableNote({ company }: { company: any }) {
  return (
    <p className="text-xs text-muted-foreground mb-3">
      Bank payments aren't available online for {company?.company_name || "us"} yet.
    </p>
  );
}

/**
 * A bank payment Stripe holds until two small deposits verify the account (QT-11).
 * Portal bank payments ask for instant verification now, so this is only reached
 * by a form minted before that, or if Stripe does not honour it. The payment is
 * still live and goes through once the homeowner verifies, so nothing here offers
 * another way to pay: a card payment now would take the money twice.
 */
function BankVerificationPending({ url, company }: { url: string | null; company: any }) {
  return (
    <div className="text-sm space-y-1">
      <p className="font-semibold">
        This bank payment hasn't gone through yet. Your bank account has to be verified first: two small deposits will reach it within 1–2 business days.
      </p>
      {url ? (
        <p>
          <a href={url} target="_blank" rel="noopener noreferrer" className="underline">Verify your bank account</a>
          {" "}once they arrive, and the payment will then go through.
        </p>
      ) : (
        <p>Contact {company?.company_name || "us"} if you don't receive instructions.</p>
      )}
    </div>
  );
}

function InvoiceView({ token, invoiceId, onBack, company, stripePromise, bankRefused, onBankRefused }: { token: string; invoiceId: string; onBack: () => void; company: any; stripePromise: Promise<Stripe | null> | null; bankRefused: boolean; onBankRefused: () => void }) {
  const [data, setData] = useState<any>(null);
  // A draft opened by its link answers 404 now, and a failed read 503. The
  // rejection used to go unhandled and the spinner never stopped.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [savedMethod, setSavedMethod] = useState(false);
  const [intentId, setIntentId] = useState<string | null>(null);
  // Which request for an intent is the latest. A toggle or a method switch made
  // while an earlier request is still out asks again (IP-37), and only the
  // latest answer may reach the form: an older one landing last would show a
  // form for the choice the homeowner just changed.
  const intentSeq = useRef(0);
  // True while PayForm is confirming a payment. Asking for a new intent then
  // would unmount the form stripe.confirmPayment is still using, so nothing
  // that asks for one can be used and the effect below does not run.
  const [paying, setPaying] = useState(false);
  // What the homeowner clicked, if anything. The method actually used is derived
  // below from what the invoice accepts, so a choice the invoice does not allow
  // can never reach create_payment_intent.
  const [chosenMethod, setChosenMethod] = useState<PortalPaymentMethod | null>(null);
  const [surchargeCents, setSurchargeCents] = useState(0);
  // Starts UNKNOWN, not 3. The old seed showed "+3% fee" on the card button
  // before any server response, for tenants that charge nothing.
  const [surchargePct, setSurchargePct] = useState<number | null>(null);
  const [totalCents, setTotalCents] = useState(0);
  // The base the server minted the intent for. It is less than the balance when
  // part of it is already clearing (IP-07).
  const [baseCents, setBaseCents] = useState<number | null>(null);
  // Once a payment went through, or the server says one is already clearing,
  // the pay form is replaced by the message and no further intent is asked for,
  // so a method switch cannot mint a second charge (IP-07).
  const [outcome, setOutcome] = useState<PayOutcome | null>(null);
  // Stripe's page for verifying the bank account, when a payment is "verifying".
  const [verifyUrl, setVerifyUrl] = useState<string | null>(null);
  const [inFlightNotice, setInFlightNotice] = useState(false);

  useEffect(() => {
    setLoadError(null);
    call(token, "get_invoice", { invoice_id: invoiceId })
      .then(setData)
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : "Could not load this invoice"));
  }, [token, invoiceId]);

  // The invoice's own Card and Bank switches (IP-21). The picker offered both
  // whatever the office had switched off. Read from the invoice row, so it holds
  // against any deployment of get_invoice that returns the two columns. Bank
  // stays first, so an invoice that takes both still defaults to the no-fee
  // method. Bank is dropped once Stripe refused it for this company (QT-11); the
  // intent effect then asks for card, and a bank-only invoice says online payment
  // isn't available.
  const accepted: PortalPaymentMethod[] = data ? portalPaymentMethods(data.invoice) : [];
  const methods = portalMethodsOffered(accepted, bankRefused);
  const payMethod: PortalPaymentMethod | null =
    chosenMethod && methods.includes(chosenMethod) ? chosenMethod : methods[0] ?? null;

  const ensureIntent = async () => {
    // Every figure from the previous intent goes first, so a request that fails
    // cannot leave the other method's fee and total on screen.
    const seq = ++intentSeq.current;
    setClientSecret(null);
    setIntentId(null);
    setSurchargeCents(0);
    setSurchargePct(null);
    setTotalCents(0);
    setBaseCents(null);
    try {
      const r = await call(token, "create_payment_intent", {
        invoice_id: invoiceId,
        save_method: savedMethod,
        payment_method_type: payMethod,
      });
      if (seq !== intentSeq.current) return;
      setClientSecret(r.client_secret);
      setIntentId(r.payment_intent_id);
      setSurchargeCents(r.surcharge_cents || 0);
      // client-portal always returns surcharge_pct; anything else is unknown,
      // and unknown is shown as unknown rather than as an invented 3%.
      setSurchargePct(typeof r.surcharge_pct === "number" ? r.surcharge_pct : null);
      setTotalCents(r.total_amount_cents || 0);
      setBaseCents(typeof r.base_amount_cents === "number" ? r.base_amount_cents : null);
    } catch (e: unknown) {
      if (seq !== intentSeq.current) return;
      // Not a failure: a bank payment for this invoice is still clearing, and
      // there is nothing more to pay until it does.
      if (e instanceof PortalCallError && e.code === "invoice_payment_in_flight") {
        setInFlightNotice(true);
        return;
      }
      // Not a failure either: this company's Stripe account cannot take bank
      // payments. The whole session offers card from now on (QT-11).
      if (e instanceof PortalCallError && e.code === "payment_method_unavailable") {
        onBankRefused();
        return;
      }
      toast({ title: "Error", description: e instanceof Error ? e.message : "Could not start this payment", variant: "destructive" });
    }
  };
  // Stripe refused to confirm this form because the server cancelled its intent:
  // a payment from another tab or device already covers the invoice (IP-07
  // review). The dead form goes at once, and the invoice is read again. The
  // intent effect below then asks for a new intent, which answers that a payment
  // is clearing or mints one for what is still owed, and a paid invoice simply
  // shows as paid. If the read fails, ask for the intent anyway.
  const refreshAfterStaleIntent = () => {
    intentSeq.current += 1;
    setClientSecret(null);
    setIntentId(null);
    call(token, "get_invoice", { invoice_id: invoiceId })
      .then(setData)
      .catch(() => ensureIntent());
  };
  // The same rule get_invoice and create_payment_intent use (IP-01). This page
  // judged `amount_due - amount_paid` alone, and voiding keeps both, so a void
  // or draft invoice opened by its link got Bank and Card and asked Stripe for
  // an intent the moment it loaded. Judged from the invoice row itself, so it
  // holds whatever `computed` a given deployment of the function sends.
  const standing = data ? portalInvoiceStanding(data.invoice) : null;
  const payable = standing?.kind === "payable";
  // savedMethod is a dependency (IP-37): whether to save is fixed when the intent
  // is created, so a change asks for a new one. This used to guard on a request
  // already being out, which dropped a change made while one was.
  useEffect(() => {
    if (data && payable && payMethod && !outcome && !inFlightNotice && !paying) ensureIntent();
  }, [data, payMethod, payable, savedMethod]); // eslint-disable-line react-hooks/exhaustive-deps

  const unavailable = (
    <div className="max-w-xl">
      <button onClick={onBack} className="mb-3 text-sm inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Back
      </button>
      <div className="bg-card border rounded-xl p-6">
        <h1 className="text-lg font-bold">This invoice isn't available</h1>
        {loadError && loadError !== "Invoice not found" && (
          <p className="text-sm text-muted-foreground mt-1">{loadError}</p>
        )}
        <p className="text-sm text-muted-foreground mt-1">
          If you expected to see it, contact {company?.company_name || "us"}.
        </p>
      </div>
    </div>
  );
  if (loadError) return unavailable;
  if (!data) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  // A server from before the status gate still returns drafts.
  if (standing?.kind === "hidden") return unavailable;
  const inv = data.invoice;
  const cust = data.customer || {};
  const remaining = standing?.kind === "payable" ? standing.remainingCents : 0;
  const paid = standing?.kind === "paid";
  const voided = standing?.kind === "void";
  const closed = standing?.kind === "closed";
  const pastDue = payable && (data.computed?.is_past_due ?? false);
  const statusLabel = paid ? "Paid" : voided ? "Voided" : closed ? "Closed" : pastDue ? "Past Due" : "Open";
  const statusClass = paid
    ? "bg-success-surface text-success-on-surface"
    : voided || closed
    ? "bg-muted text-muted-foreground"
    : pastDue
    ? "bg-critical-surface text-critical-on-surface"
    : "bg-warning-surface text-warning-on-surface";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-6 max-w-6xl">
      <div>
        <div className="flex items-center justify-between mb-3">
          <button onClick={onBack} className="text-sm inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
          <Button variant="outline" size="sm" onClick={() => window.print()} className="gap-2">
            <Printer className="h-4 w-4" /> Download PDF
          </Button>
        </div>
        <div className="bg-card border rounded-xl p-6">
          <div className="flex items-start justify-between mb-4">
            <div>
              <div className="text-xs text-muted-foreground">Invoice #{inv.invoice_number || inv.id.slice(0,8)}</div>
              <h1 className="text-xl font-bold mt-1">For Services Rendered</h1>
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium inline-flex items-center gap-1 ${statusClass}`}>
              {pastDue && !paid && <span className="h-1.5 w-1.5 rounded-full bg-destructive" />}
              {statusLabel}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-4 text-sm border-b pb-4">
            <div className="space-y-0.5">
              <div className="font-semibold">{cust.business_name || cust.name}</div>
              {cust.address && <div className="text-muted-foreground text-xs">{[cust.address, cust.city, cust.state, cust.zip].filter(Boolean).join(", ")}</div>}
              {cust.phone && <div className="text-muted-foreground text-xs">{cust.phone}</div>}
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div><div className="text-muted-foreground text-xs">Issued</div><div>{inv.issued_at ? new Date(inv.issued_at).toLocaleDateString() : "—"}</div></div>
              <div><div className="text-muted-foreground text-xs">Due</div><div>{inv.due_date ? parseDateOnly(inv.due_date).toLocaleDateString() : "—"}</div></div>
            </div>
          </div>
          <div className="hidden">
            <div><div className="text-muted-foreground text-xs">Issued</div><div>{inv.issued_at ? new Date(inv.issued_at).toLocaleDateString() : "—"}</div></div>
            <div><div className="text-muted-foreground text-xs">Due</div><div>{inv.due_date ? parseDateOnly(inv.due_date).toLocaleDateString() : "—"}</div></div>
          </div>
          <table className="w-full mt-4 text-sm">
            <thead><tr className="text-xs text-muted-foreground border-b"><th className="text-left py-2">Product / Service</th><th className="text-right">Qty.</th><th className="text-right">Unit Price</th><th className="text-right">Total</th></tr></thead>
            <tbody>
              {(inv.invoice_line_items || []).map((li: any) => (
                <tr key={li.id} className="border-b last:border-none align-top">
                  <td className="py-3"><div className="font-semibold">{li.description}</div></td>
                  <td className="text-right">{li.quantity}</td>
                  <td className="text-right">{money(li.unit_amount, inv.currency)}</td>
                  <td className="text-right">{money(li.amount, inv.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex justify-end mt-4 pt-3 border-t">
            <div className="w-64 space-y-1 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>{money(inv.amount_due, inv.currency)}</span></div>
              <div className="flex justify-between font-bold text-base"><span>Total</span><span>{money(inv.amount_due, inv.currency)}</span></div>
            </div>
          </div>
          {inv.notes && (
            <div className="mt-6 pt-4 border-t text-sm whitespace-pre-wrap text-muted-foreground">{inv.notes}</div>
          )}
        </div>
      </div>

      <aside className="bg-card border rounded-xl p-5 h-fit lg:sticky lg:top-6">
        <div className="text-xs text-muted-foreground">Total</div>
        <div className="text-3xl font-bold">
          {money(totalCents || remaining, inv.currency)}
        </div>
        {surchargeCents > 0 && (
          <div className="text-xs text-warning-on-surface mb-3">
            {surchargePct === null ? "includes a card fee" : `includes ${pctLabel(surchargePct)}% card fee`}
          </div>
        )}
        {!surchargeCents && <div className="mb-4" />}
        {paid ? (
          <p className="text-success font-semibold">This invoice has been paid. Thank you!</p>
        ) : voided ? (
          <p className="text-sm text-muted-foreground">This invoice was voided, so there is nothing to pay.</p>
        ) : !payable ? (
          <p className="text-sm text-muted-foreground">
            This invoice is closed and can't be paid online. Contact {company?.company_name || "us"} with any questions.
          </p>
        ) : outcome === "succeeded" ? (
          <p className="text-success font-semibold">Payment received — thank you!</p>
        ) : outcome === "processing" ? (
          <p className="text-sm font-semibold">{BANK_PAYMENT_PROCESSING}</p>
        ) : outcome === "verifying" ? (
          <BankVerificationPending url={verifyUrl} company={company} />
        ) : inFlightNotice ? (
          <p className="text-sm font-semibold">
            A bank payment for this invoice is still processing. Bank payments can take a few business days to clear, and nothing more is due until it does.
          </p>
        ) : methods.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Online payment isn't available for this invoice. Please contact {company?.company_name || "us"} to pay.
          </p>
        ) : !stripePromise ? (
          <p className="text-sm text-muted-foreground">Online payments are not configured yet.</p>
        ) : (
          <>
            {/* Payment method picker, only the methods this invoice accepts.
                ACH first when it is accepted, to avoid the card surcharge. */}
            <MethodPicker methods={methods} payMethod={payMethod} onChoose={setChosenMethod} surchargePct={surchargePct} disabled={paying} />
            {bankRefused && accepted.includes("us_bank_account") && <BankUnavailableNote company={company} />}

            {surchargeCents > 0 && (
              <CardFeeBreakdown
                baseLabel="Invoice"
                baseCents={baseCents ?? remaining}
                surchargeCents={surchargeCents}
                surchargePct={surchargePct}
                totalCents={totalCents}
                currency={inv.currency}
              />
            )}

            <SaveMethodCheckbox checked={savedMethod} onChange={setSavedMethod} disabled={paying} />

            {!clientSecret ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Preparing secure payment…
              </div>
            ) : (
              // Keyed on the secret: Elements cannot take a changed clientSecret,
              // and a new intent comes with every change of method or save choice.
              <Elements key={clientSecret} stripe={stripePromise} options={{ clientSecret, appearance: { theme: "stripe" } }}>
                <PayForm clientSecret={clientSecret} amountLabel={money(totalCents || remaining, inv.currency)} token={token} intentId={intentId!}
                         company={company} onOutcome={(o, url) => { setOutcome(o); setVerifyUrl(url ?? null); }} onSubmittingChange={setPaying} onIntentStale={refreshAfterStaleIntent}
                         billingAddress={cust.address ? { line1: cust.address, city: cust.city, state: cust.state, zip: cust.zip } : null} />
              </Elements>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

function PayForm({ clientSecret, amountLabel, token, intentId, company, billingAddress, action = "confirm_payment", onPaid, onOutcome, onSubmittingChange, onIntentStale }:
  { clientSecret: string; amountLabel: string; token: string; intentId: string; company: any; billingAddress?: any; action?: string; onPaid?: () => void; onOutcome?: (outcome: PayOutcome, verifyUrl?: string | null) => void; onSubmittingChange?: (submitting: boolean) => void; onIntentStale?: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<PayOutcome | null>(null);
  const [verifyUrl, setVerifyUrl] = useState<string | null>(null);
  // The parent disables everything that would ask for a new intent while this
  // is true, because a new intent unmounts this form mid-confirm (IP-37, QT-11).
  // It is reported through a ref so the unmount below reads the latest callback.
  const reportSubmitting = useRef(onSubmittingChange);
  reportSubmitting.current = onSubmittingChange;
  const busy = (v: boolean) => {
    setSubmitting(v);
    reportSubmitting.current?.(v);
  };
  // A form that goes away mid-confirm must not leave its parent disabled for good.
  useEffect(() => () => reportSubmitting.current?.(false), []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;
    busy(true);
    try {
      const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        redirect: "if_required",
        confirmParams: {},
      });
      if (error) {
        // The server cancelled this form's intent, because a payment made in
        // another tab or device already covers the invoice (IP-07 review).
        // Nothing was charged and nothing failed, so the parent reloads and
        // shows where the invoice stands instead of a failure.
        if (error.code === "payment_intent_unexpected_state" && onIntentStale) {
          onIntentStale();
          return;
        }
        toast({ title: "Payment failed", description: error.message, variant: "destructive" });
        return;
      }
      // "processing" is a bank debit that has left the homeowner's account and
      // settles in days (IP-07). It used to fall through with no message and Pay
      // enabled again. The confirm action runs for it too: for a deposit that is
      // what places the hold the moment the customer confirms.
      if (paymentIntent?.status === "succeeded" || paymentIntent?.status === "processing") {
        const status = paymentIntent.status;
        try {
          await confirmMovedPayment(token, action, intentId);
        } catch {
          // The money has moved whatever this answers. Both confirm actions are
          // idempotent and the webhook writes the same payment down, so a failure
          // here must not tell the homeowner their payment failed.
        }
        setOutcome(status);
        onOutcome?.(status);
        onPaid?.();
      } else if (paymentIntent?.status === "requires_action") {
        // This came back with no error and was ignored: no message, Pay enabled
        // again (QT-11). A bank payment waiting on microdeposits is still live
        // and goes through once the account is verified, so the homeowner is told
        // so and offered nothing more; paying again by card would take the money
        // twice, and nothing has moved yet for a confirm action to record.
        if (paymentIntent.next_action?.type === "verify_with_microdeposits") {
          const url = paymentIntent.next_action.verify_with_microdeposits?.hosted_verification_url ?? null;
          setVerifyUrl(url);
          setOutcome("verifying");
          onOutcome?.("verifying", url);
        } else {
          toast({ title: "Payment not completed", description: "This payment couldn't be completed. Please try again.", variant: "destructive" });
        }
      }
    } finally {
      busy(false);
    }
  };

  if (outcome === "succeeded") {
    return <div className="text-success font-semibold">Payment received — thank you!</div>;
  }
  if (outcome === "processing") {
    return <div className="text-sm font-semibold">{BANK_PAYMENT_PROCESSING}</div>;
  }
  if (outcome === "verifying") {
    return <BankVerificationPending url={verifyUrl} company={company} />;
  }

  return (
    <form onSubmit={submit} className="space-y-4" key={clientSecret}>
      <PaymentElement options={{ layout: "tabs" }} />
      {billingAddress && (
        <div className="text-xs">
          <div className="font-semibold mb-1">Billing address</div>
          <div className="text-muted-foreground">{billingAddress.line1}</div>
          {(billingAddress.city || billingAddress.state || billingAddress.zip) && (
            <div className="text-muted-foreground">{[billingAddress.city, billingAddress.state, billingAddress.zip].filter(Boolean).join(", ")}</div>
          )}
        </div>
      )}
      <Button type="submit" disabled={!stripe || submitting} className="w-full bg-primary hover:bg-primary-hover text-white">
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : `Pay ${amountLabel}`}
      </Button>
      <p className="text-[10px] text-muted-foreground text-center">
        Payments are secure and encrypted. By clicking Pay, you allow {company?.company_name || "us"} to charge your payment method.
      </p>
    </form>
  );
}

function QuotesList({ token, onOpen }: { token: string; onOpen: (id: string) => void }) {
  const [items, setItems] = useState<any[] | null>(null);
  useEffect(() => { call(token, "list_quotes").then((r) => setItems(r.quotes)); }, [token]);
  if (!items) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;

  // A draft is the office still working on it (QT-08). list_quotes leaves them
  // out now; this holds against a deployment of it that still sends them.
  const visible = items.filter((q) => !portalQuoteHidden(q.status));
  // A declined quote has its own section; it used to be filed under Awaiting
  // Response, as if the homeowner had not answered (QT-23).
  const groups: Record<string, any[]> = { approved: [], awaiting: [], converted: [], declined: [], archived: [] };
  visible.forEach((q) => groups[portalQuoteListGroup(q.status)].push(q));

  const fmtDate = (d: string) =>
    new Date(d).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });

  const sectionTitles: Record<string, { label: string; color: string }> = {
    approved: { label: "Approved", color: "text-success" },
    awaiting: { label: "Awaiting Response", color: "text-warning-on-surface" },
    converted: { label: "Converted", color: "text-info-on-surface" },
    declined: { label: "Declined", color: "text-muted-foreground" },
    archived: { label: "Archived", color: "text-muted-foreground" },
  };

  const Card = ({ q }: { q: any }) => {
    const num = quoteDisplayNumber(q.quote_number, q.id);
    const loc = q.location;
    return (
      <button
        onClick={() => onOpen(q.id)}
        className="w-full text-left bg-card border rounded-lg p-5 hover:border-foreground/30 transition"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="font-bold text-lg">Quote #{num}</div>
            <div className="mt-3 space-y-2 text-sm">
              <div className="flex items-center gap-2 text-muted-foreground">
                <Calendar className="h-4 w-4" />
                <span>Sent {fmtDate(q.sent_at || q.created_at)}</span>
              </div>
              {loc?.address && (
                <div className="flex items-start gap-2 text-muted-foreground">
                  <MapPin className="h-4 w-4 mt-0.5" />
                  <div>
                    <div>{loc.address}</div>
                    {(loc.city || loc.state || loc.zip) && (
                      <div>{[loc.city, loc.state].filter(Boolean).join(", ")} {loc.zip || ""}</div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-xs text-muted-foreground uppercase tracking-wide">Total</div>
            <div className="font-bold text-lg">{money(q.amount_total)}</div>
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-bold mb-6">Your quotes</h1>
      {visible.length === 0 && <p className="text-sm text-muted-foreground">No quotes yet.</p>}
      <div className="space-y-8">
        {(["approved", "awaiting", "converted", "declined", "archived"] as const).map((key) =>
          groups[key].length === 0 ? null : (
            <section key={key}>
              <h2 className={`text-lg font-bold mb-3 ${sectionTitles[key].color}`}>
                {sectionTitles[key].label}
              </h2>
              <div className="space-y-3">
                {groups[key].map((q) => <Card key={q.id} q={q} />)}
              </div>
            </section>
          )
        )}
      </div>
    </div>
  );
}

function QuoteView({ token, quoteId, onBack, company, stripePromise, bankRefused, onBankRefused }: { token: string; quoteId: string; onBack: () => void; company: any; stripePromise: Promise<Stripe | null> | null; bankRefused: boolean; onBankRefused: () => void }) {
  const [data, setData] = useState<any>(null);
  // A draft opened by its link answers 404 now (QT-08), and a failed read 503.
  // The rejection used to go unhandled and the spinner never stopped.
  const [loadError, setLoadError] = useState<string | null>(null);
  // Whether a quote has been on screen. A reload that fails after that (after a
  // payment, an approve or a decline) must not replace what the homeowner is
  // reading, least of all "Payment received", with "not available".
  const loaded = useRef(false);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [intentId, setIntentId] = useState<string | null>(null);
  const [savedMethod, setSavedMethod] = useState(false);
  const [chosenMethod, setChosenMethod] = useState<PortalPaymentMethod | null>(null);
  // The fee and total of the intent the server minted, as on the invoice page.
  // surchargePct starts unknown rather than at a number nobody sent.
  const [surchargeCents, setSurchargeCents] = useState(0);
  const [surchargePct, setSurchargePct] = useState<number | null>(null);
  const [totalCents, setTotalCents] = useState(0);
  const [baseCents, setBaseCents] = useState<number | null>(null);
  // Once a payment went through, or the server says one is already clearing,
  // the form is replaced by the message and no further intent is asked for, as
  // on the invoice page (IP-07).
  const [outcome, setOutcome] = useState<PayOutcome | null>(null);
  // Stripe's page for verifying the bank account, when a payment is "verifying".
  const [verifyUrl, setVerifyUrl] = useState<string | null>(null);
  const [inFlightNotice, setInFlightNotice] = useState(false);
  // Why the server refused a deposit this page took to be open (QT-02): the
  // quote's job has already been invoiced ("billed"), or the quote closed after
  // the page loaded ("not_payable"). Either way nothing is due here, the panel
  // says so instead of an error beside a spinner, and no intent is asked for.
  const [closedNotice, setClosedNotice] = useState<"billed" | "not_payable" | null>(null);
  // True while PayForm is confirming a payment; see InvoiceView.
  const [paying, setPaying] = useState(false);
  const intentSeq = useRef(0);
  // Approve or Decline, while its confirmation is open (QT-17).
  const [answering, setAnswering] = useState<"approve" | "decline" | null>(null);
  const [answerBusy, setAnswerBusy] = useState(false);
  const [declineReason, setDeclineReason] = useState("");

  const load = () =>
    call(token, "get_quote", { quote_id: quoteId })
      .then((r) => {
        loaded.current = true;
        setLoadError(null);
        setData(r);
      })
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : "Could not load this quote";
        if (loaded.current) toast({ title: "Could not refresh this quote", description: message, variant: "destructive" });
        else setLoadError(message);
      });
  // A refusal belongs to the quote it was given for, and holds across that
  // quote's own reloads (after an approve or a payment), which would only ask
  // for the same refusal again.
  useEffect(() => { setClosedNotice(null); load(); }, [token, quoteId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bank first, and dropped once Stripe refused it for this company (QT-11); card
  // is always offered on a deposit, so there is always a method.
  const depositMethods = portalMethodsOffered(DEPOSIT_METHODS, bankRefused);
  const payMethod: PortalPaymentMethod = chosenMethod && depositMethods.includes(chosenMethod) ? chosenMethod : depositMethods[0];

  // The deposit intent. It is asked for again whenever the quote reloads, the
  // method changes (QT-11) or the save choice changes (IP-37); the params-hashed
  // idempotency key in create_deposit_payment_intent hands back the same intent
  // for the same quote, amount, method and choice, so switching back does not
  // mint another.
  useEffect(() => {
    if (!data) return;
    // First, and before anything is reset. After a payment went through or while
    // one is clearing, the reload from onPaid must never clear the form or ask
    // for a second intent: when the confirm action failed the balance still
    // shows as owed, and the other method would charge the deposit again. Nor
    // while a payment is being confirmed, which a new intent would unmount.
    if (outcome || inFlightNotice || paying) return;
    // Nor once the server said no deposit is due here (QT-02).
    if (closedNotice) return;
    // Every figure from the previous intent goes, before the exits below, so a
    // total from an earlier answer is never shown for a panel that moved on,
    // and a late answer (the sequence moved past it) is dropped.
    const seq = ++intentSeq.current;
    setClientSecret(null);
    setIntentId(null);
    setSurchargeCents(0);
    setSurchargePct(null);
    setTotalCents(0);
    setBaseCents(null);
    // Only on a quote a deposit may still be paid on (QT-02). This asked Stripe
    // for an intent whenever a deposit was outstanding, so a quote the homeowner
    // had declined got "Deposit due" and a live pay form. Judged from the row's
    // own status, so it holds against any deployment of get_quote.
    if (portalQuoteDepositStanding(data.quote?.status).kind !== "open") return;
    if (!(Number(data.deposit?.remaining_cents) > 0)) return;
    if (!stripePromise) return;
    call(token, "create_deposit_payment_intent", { quote_id: quoteId, save_method: savedMethod, payment_method_type: payMethod })
      .then((r) => {
        if (seq !== intentSeq.current) return;
        setClientSecret(r.client_secret);
        setIntentId(r.payment_intent_id);
        setSurchargeCents(r.surcharge_cents || 0);
        setSurchargePct(typeof r.surcharge_pct === "number" ? r.surcharge_pct : null);
        setTotalCents(r.total_amount_cents || 0);
        setBaseCents(typeof r.base_amount_cents === "number" ? r.base_amount_cents : null);
      })
      .catch((e: unknown) => {
        if (seq !== intentSeq.current) return;
        // Not a failure: a bank payment for this deposit is still clearing, and
        // nothing more is due until it does.
        if (e instanceof PortalCallError && e.code === "deposit_payment_in_flight") {
          setInFlightNotice(true);
          return;
        }
        // Not a failure either: nothing is due here (QT-02). The quote's job has
        // already been invoiced, so the deposit would come off no invoice, or
        // the quote closed since this page read its status.
        if (e instanceof PortalCallError && (e.code === "quote_deposit_billed_on_invoice" || e.code === "quote_not_payable")) {
          setClosedNotice(e.code === "quote_deposit_billed_on_invoice" ? "billed" : "not_payable");
          return;
        }
        // Nor this: the company's Stripe account cannot take bank payments, so
        // the whole session offers card from now on, and this effect asks for a
        // card intent as payMethod changes (QT-11).
        if (e instanceof PortalCallError && e.code === "payment_method_unavailable") {
          onBankRefused();
          return;
        }
        toast({ title: "Error", description: e instanceof Error ? e.message : "Could not start this payment", variant: "destructive" });
      });
  }, [data, payMethod, savedMethod]); // eslint-disable-line react-hooks/exhaustive-deps

  // Approve or decline, then show the quote as it now stands. A refusal
  // (deposit_on_file, quote_changed, not_approvable) carries a message written
  // for the homeowner, and the reload shows what changed.
  const answer = async (kind: "approve" | "decline") => {
    setAnswerBusy(true);
    try {
      if (kind === "approve") {
        await call(token, "approve_quote", { quote_id: quoteId });
        toast({ title: "Quote approved" });
      } else {
        await call(token, "decline_quote", { quote_id: quoteId, reason: declineReason.trim() });
        toast({ title: "Quote declined" });
      }
    } catch (e: unknown) {
      toast({
        title: kind === "approve" ? "Could not approve this quote" : "Could not decline this quote",
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    } finally {
      setAnswerBusy(false);
      setAnswering(null);
    }
    await load();
  };

  const unavailable = (
    <div className="max-w-xl">
      <button onClick={onBack} className="mb-3 text-sm inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Back
      </button>
      <div className="bg-card border rounded-xl p-6">
        <h1 className="text-lg font-bold">This quote isn't available</h1>
        {loadError && loadError !== "Quote not found" && (
          <p className="text-sm text-muted-foreground mt-1">{loadError}</p>
        )}
        <p className="text-sm text-muted-foreground mt-1">
          If you expected to see it, contact {company?.company_name || "us"}.
        </p>
      </div>
    </div>
  );
  if (!data) return loadError ? unavailable : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  // A server from before the status gate still returns drafts.
  if (portalQuoteHidden(data.quote?.status)) return unavailable;
  const q = data.quote;
  const cust = data.customer || {};
  const dep = data.deposit || { required_cents: 0, paid_cents: 0, remaining_cents: 0 };
  const needsDeposit = dep.required_cents > 0;
  // Subtotal, discount and tax, rebuilt the way the office wrote them, so the
  // lines visibly add up to the Total the homeowner is asked to approve (QT-23).
  const totals = quoteTotalsBreakdown({
    lines: q.quote_line_items || [],
    amountTotalCents: Number(q.amount_total) || 0,
    discountCents: Number(q.discount_amount) || 0,
    taxRate: Number(q.tax_rate) || 0,
  });
  const remainingCents = Number(dep.remaining_cents) || 0;
  // What the deposit panel shows, in the shared order: settled money first, then
  // a bank payment still clearing (never "received" while the bank can return
  // it, IP-07), then whether the quote is still open (QT-02). A deposit the
  // server refused as no longer due is closed too, whatever the page's copy of
  // the status says.
  const sharedPanel = portalDepositPanel({
    requiredCents: Number(dep.required_cents) || 0,
    paidCents: Number(dep.paid_cents) || 0,
    inFlightCents: Number(dep.in_flight_cents) || 0,
    remainingCents,
    status: q.status,
  });
  const panel = closedNotice && sharedPanel === "pay" ? "closed" : sharedPanel;
  const companyName = company?.company_name || "us";
  // Approve and Decline on a sent or viewed quote (QT-17). Decline is withheld
  // while deposit money is paid or clearing, or a payment was just made: nothing
  // online refunds it, so the homeowner is told to contact the company, and
  // decline_quote refuses the same case. The server is the authority.
  const answerable = portalQuoteAnswerable(q.status);
  const canDecline = answerable && !outcome && !inFlightNotice &&
    !portalQuoteDepositOnFile(Number(dep.paid_cents) || 0, Number(dep.in_flight_cents) || 0);
  // The intent's total, card fee included, only while it is the intent for what
  // is on screen now. Any other time the deposit itself is the figure.
  const showIntentTotal = panel === "pay" && !inFlightNotice && clientSecret !== null && totalCents > 0;
  const noDepositCopy =
    q.status === "approved"
      ? "You approved this quote. We'll be in touch to schedule the work."
      : q.status === "declined"
        ? `You declined this quote. If you'd like to go ahead, contact ${companyName}.`
        : q.status === "converted"
          ? "This quote has been turned into a job."
          : answerable
            ? "No deposit is required."
            : `This quote is no longer open. Contact ${companyName} with any questions.`;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-6 max-w-6xl">
      <div>
        <div className="flex items-center justify-between mb-3">
          <button onClick={onBack} className="text-sm inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
          <Button variant="outline" size="sm" onClick={() => window.print()} className="gap-2">
            <Printer className="h-4 w-4" /> Download PDF
          </Button>
        </div>
        <div className="bg-card border rounded-xl p-6">
          <div className="flex items-start justify-between mb-4">
            <div>
              <div className="text-xs text-muted-foreground">Quote #{quoteDisplayNumber(q.quote_number, q.id)}</div>
              <h1 className="text-xl font-bold mt-1">{q.subject || "Quote"}</h1>
            </div>
            <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-foreground capitalize">{q.status}</span>
          </div>
          <div className="grid grid-cols-2 gap-4 text-sm border-b pb-4">
            <div className="space-y-0.5">
              <div className="font-semibold">{cust.business_name || cust.name}</div>
              {cust.address && <div className="text-muted-foreground text-xs">{[cust.address, cust.city, cust.state, cust.zip].filter(Boolean).join(", ")}</div>}
              {cust.phone && <div className="text-muted-foreground text-xs">{cust.phone}</div>}
            </div>
            <div>
              <div className="text-muted-foreground text-xs">Valid Until</div>
              <div>{q.valid_until ? parseDateOnly(q.valid_until).toLocaleDateString() : "—"}</div>
            </div>
          </div>
          <table className="w-full mt-4 text-sm">
            <thead><tr className="text-xs text-muted-foreground border-b"><th className="text-left py-2">Product / Service</th><th className="text-right">Qty.</th><th className="text-right">Unit Price</th><th className="text-right">Total</th></tr></thead>
            <tbody>
              {(q.quote_line_items || []).map((li: any) => {
                // The stored description carries a "[OPTIONAL] " storage prefix
                // on an add-on the total leaves out; the homeowner reads the
                // name and detail, and a plain note that it is not included
                // (QT-23). Name and detail stay in one element so the line
                // reads as one phrase.
                const part = quoteLineParts(li.description);
                return (
                <tr key={li.id} className="border-b last:border-none align-top">
                  <td className="py-3">
                    <div><span className="font-semibold">{part.name}</span>{part.detail && <span className="text-muted-foreground">: {part.detail}</span>}</div>
                    {part.optional && <div className="text-xs text-muted-foreground italic">Optional, not included in the total</div>}
                  </td>
                  <td className="text-right">{li.quantity}</td>
                  <td className="text-right">{money(li.unit_amount)}</td>
                  <td className="text-right">{money(li.amount)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex justify-end mt-4 pt-3 border-t">
            <div className="w-64 space-y-1 text-sm">
              {totals.reconciles && (
                <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>{money(totals.subtotalCents)}</span></div>
              )}
              {totals.discountCents > 0 && (
                <div className="flex justify-between"><span className="text-muted-foreground">Discount</span><span>-{money(totals.discountCents)}</span></div>
              )}
              {totals.taxRate > 0 && (
                <div className="flex justify-between"><span className="text-muted-foreground">Tax ({totals.taxRate}%)</span><span>{money(totals.taxCents)}</span></div>
              )}
              <div className="flex justify-between"><span className="text-muted-foreground">Total</span><span className="font-bold">{money(q.amount_total)}</span></div>
              {needsDeposit && (
                <>
                  <div className="flex justify-between"><span className="text-muted-foreground">Required Deposit</span><span>{money(dep.required_cents)}</span></div>
                  {dep.paid_cents > 0 && (
                    <div className="flex justify-between text-success"><span>Deposit Paid</span><span>{money(dep.paid_cents)}</span></div>
                  )}
                </>
              )}
            </div>
          </div>
          {q.notes && <div className="mt-6 pt-4 border-t text-sm whitespace-pre-wrap text-muted-foreground">{q.notes}</div>}
          {q.contract_text && (
            <div className="mt-6 pt-4 border-t text-sm">
              <div className="font-semibold mb-1">Contract / Disclaimer</div>
              <div className="whitespace-pre-wrap text-muted-foreground">{q.contract_text}</div>
            </div>
          )}
        </div>
      </div>

      <aside className="bg-card border rounded-xl p-5 h-fit lg:sticky lg:top-6">
        {answerable && (
          <div className="mb-5 pb-5 border-b space-y-2">
            <Button
              type="button"
              onClick={() => setAnswering("approve")}
              disabled={answerBusy || paying}
              className="w-full bg-primary hover:bg-primary-hover text-white"
            >
              Approve quote
            </Button>
            {canDecline ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDeclineReason("");
                  setAnswering("decline");
                }}
                disabled={answerBusy || paying}
                className="w-full"
              >
                Decline
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">
                {/* A payment waiting on verification has taken nothing yet, but
                    it goes through once verified, so Decline is withheld for it
                    too and the copy does not claim money was paid. */}
                {outcome === "verifying"
                  ? `A bank payment for this deposit is waiting on verification. To cancel it, contact ${companyName}.`
                  : `A deposit has been paid on this quote. To cancel it, contact ${companyName}.`}
              </p>
            )}
          </div>
        )}
        {panel === "none" ? (
          <>
            <div className="text-xs text-muted-foreground">Quote total</div>
            <div className="text-3xl font-bold mb-3">{money(q.amount_total)}</div>
            <p className="text-sm text-muted-foreground">{noDepositCopy}</p>
          </>
        ) : panel === "closed" ? (
          <>
            <div className="text-xs text-muted-foreground">Quote total</div>
            <div className="text-3xl font-bold mb-3">{money(q.amount_total)}</div>
            <p className="text-sm text-muted-foreground">
              {closedNotice === "billed"
                ? `Work on this quote has already been invoiced, so no deposit is due here. Anything owed is on that invoice. Contact ${companyName} with any questions.`
                : q.status === "declined"
                  ? `You declined this quote, so no deposit is due. If you'd like to go ahead, contact ${companyName}.`
                  : q.status === "converted"
                    ? `This quote is now a job, so no deposit is due here. Anything owed will be billed on the job's invoice. Contact ${companyName} with any questions.`
                    : `This quote is no longer open, so no deposit is due. Contact ${companyName} with any questions.`}
            </p>
          </>
        ) : (
          <>
            {/* Not once a payment went through or is clearing: a reload that
                has not caught up would show a balance beside the message
                saying nothing more is due. */}
            {!outcome && !inFlightNotice && (
              <>
                <div className="text-xs text-muted-foreground">Deposit due</div>
                <div className="text-3xl font-bold">{money(showIntentTotal ? totalCents : dep.remaining_cents)}</div>
                {showIntentTotal && surchargeCents > 0 ? (
                  <div className="text-xs text-warning-on-surface mb-3">
                    {surchargePct === null ? "includes a card fee" : `includes ${pctLabel(surchargePct)}% card fee`}
                  </div>
                ) : (
                  <div className="mb-4" />
                )}
              </>
            )}
            {panel === "received" ? (
              <p className="text-success font-semibold">Deposit received — thank you!</p>
            ) : panel === "in_flight" ? (
              <p className="text-sm font-semibold">
                Your bank payment for this deposit is processing. Bank payments can take a few business days to clear, so there's nothing more to pay.
              </p>
            ) : outcome === "succeeded" ? (
              <p className="text-success font-semibold">Payment received — thank you!</p>
            ) : outcome === "processing" ? (
              <p className="text-sm font-semibold">{BANK_PAYMENT_PROCESSING}</p>
            ) : outcome === "verifying" ? (
              <BankVerificationPending url={verifyUrl} company={company} />
            ) : inFlightNotice ? (
              <p className="text-sm font-semibold">
                A bank payment for this deposit is still processing. Bank payments can take a few business days to clear, and nothing more is due until it does.
              </p>
            ) : !stripePromise ? (
              <p className="text-sm text-muted-foreground">Online payments are not configured yet.</p>
            ) : (
              <>
                <MethodPicker methods={depositMethods} payMethod={payMethod} onChoose={setChosenMethod} surchargePct={surchargePct} disabled={paying} />
                {bankRefused && <BankUnavailableNote company={company} />}
                {showIntentTotal && surchargeCents > 0 && (
                  <CardFeeBreakdown
                    baseLabel="Deposit"
                    baseCents={baseCents ?? remainingCents}
                    surchargeCents={surchargeCents}
                    surchargePct={surchargePct}
                    totalCents={totalCents}
                  />
                )}
                <SaveMethodCheckbox checked={savedMethod} onChange={setSavedMethod} disabled={paying} />
                {!clientSecret ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Preparing secure payment…
                  </div>
                ) : (
                  <Elements key={clientSecret} stripe={stripePromise} options={{ clientSecret, appearance: { theme: "stripe" } }}>
                    <PayForm
                      clientSecret={clientSecret}
                      amountLabel={money(totalCents || remainingCents)}
                      token={token}
                      intentId={intentId!}
                      company={company}
                      billingAddress={cust.address ? { line1: cust.address, city: cust.city, state: cust.state, zip: cust.zip } : null}
                      action="confirm_deposit_payment"
                      onOutcome={(o, url) => { setOutcome(o); setVerifyUrl(url ?? null); }}
                      onSubmittingChange={setPaying}
                      onPaid={load}
                    />
                  </Elements>
                )}
              </>
            )}
          </>
        )}
      </aside>

      <Dialog open={answering === "approve"} onOpenChange={(open) => { if (!open && !answerBusy) setAnswering(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve this quote?</DialogTitle>
            <DialogDescription>
              {q.subject || "This quote"}, for a total of {money(q.amount_total)}.
              {panel === "pay" && !outcome && !inFlightNotice && ` A deposit of ${money(dep.remaining_cents)} is due on this quote.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAnswering(null)} disabled={answerBusy}>Cancel</Button>
            <Button type="button" onClick={() => answer("approve")} disabled={answerBusy} className="bg-primary hover:bg-primary-hover text-white">
              {answerBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Approve"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={answering === "decline"} onOpenChange={(open) => { if (!open && !answerBusy) setAnswering(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Decline this quote?</DialogTitle>
            <DialogDescription>
              {companyName === "us" ? "We'll" : `${companyName} will`} see that you declined. If you'd like, tell them why.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="portal-decline-reason">Reason (optional)</Label>
            <Textarea
              id="portal-decline-reason"
              rows={3}
              maxLength={500}
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAnswering(null)} disabled={answerBusy}>Cancel</Button>
            <Button type="button" variant="destructive" onClick={() => answer("decline")} disabled={answerBusy}>
              {answerBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Decline quote"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Appointments({ token }: { token: string }) {
  const [items, setItems] = useState<any[] | null>(null);
  useEffect(() => { call(token, "list_appointments").then((r) => setItems(r.appointments)); }, [token]);
  if (!items) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const upcoming: any[] = [];
  const past: any[] = [];
  items.forEach((v) => {
    const d = v.scheduled_date ? parseDateOnly(v.scheduled_date) : null;
    if (d && d.getTime() >= today.getTime()) upcoming.push(v);
    else past.push(v);
  });
  upcoming.sort((a, b) => parseDateOnly(a.scheduled_date).getTime() - parseDateOnly(b.scheduled_date).getTime());
  past.sort((a, b) => parseDateOnly(b.scheduled_date).getTime() - parseDateOnly(a.scheduled_date).getTime());

  const fmtDate = (d: string | null) => d
    ? new Date(d).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "2-digit", year: "numeric" })
    : "TBD";

  const Card = ({ v }: { v: any }) => {
    const loc = v.location || {};
    const line2 = [loc.city && `${loc.city},`, loc.state, loc.zip].filter(Boolean).join(" ");
    return (
      <div className="bg-card border rounded-xl p-5">
        <div className="flex items-start justify-between gap-4">
          <h3 className="text-lg font-bold">{fmtDate(v.scheduled_date)}{v.scheduled_time ? ` · ${v.scheduled_time}` : ""}</h3>
          {v.visit_type && <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-foreground capitalize">{v.visit_type}</span>}
        </div>
        {(loc.address || loc.name) && (
          <div className="mt-3 flex items-start gap-2 text-sm text-muted-foreground">
            <MapPin className="h-4 w-4 mt-0.5" strokeWidth={2.25} />
            <div className="leading-tight">
              {loc.address && <div>{loc.address}</div>}
              {line2 && <div>{line2}</div>}
              {!loc.address && loc.name && <div>{loc.name}</div>}
            </div>
          </div>
        )}
        {v.notes && <p className="text-sm mt-3 text-muted-foreground whitespace-pre-wrap">{v.notes}</p>}
      </div>
    );
  };

  return (
    <div className="max-w-3xl mx-auto">
      <h1 className="text-3xl font-bold mb-6">Your appointments</h1>
      {items.length === 0 && <p className="text-sm text-muted-foreground">No appointments scheduled.</p>}

      {upcoming.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-bold text-foreground mb-3">Upcoming</h2>
          <div className="space-y-3">{upcoming.map((v) => <Card key={v.id} v={v} />)}</div>
        </section>
      )}
      {past.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-bold text-foreground mb-3">Past</h2>
          <div className="space-y-3">{past.map((v) => <Card key={v.id} v={v} />)}</div>
        </section>
      )}
    </div>
  );
}

function Requests({ token }: { token: string }) {
  const [items, setItems] = useState<any[] | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [open, setOpen] = useState(false);
  const refresh = () => call(token, "list_requests").then((r) => setItems(r.requests));
  useEffect(() => { refresh(); /* eslint-disable-next-line */ }, [token]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await call(token, "create_request", { title, description });
      setTitle(""); setDescription("");
      toast({ title: "Request sent" });
      setOpen(false);
      refresh();
    } catch (e: any) { toast({ title: "Error", description: e.message, variant: "destructive" }); }
  };
  const fmtDate = (d: string) =>
    new Date(d).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  return (
    <div className="max-w-3xl">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Your Requests</h1>
        <Button onClick={() => setOpen(true)} className="bg-primary hover:bg-primary-hover text-white">New</Button>
      </div>
      {!items ? <Loader2 className="h-5 w-5 animate-spin" /> : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No requests yet.</p>
      ) : (
        <div className="space-y-3">
          {items.map((r) => {
            const loc = r.location;
            return (
              <div key={r.id} className="bg-card border rounded-lg p-5">
                <div className="font-bold text-lg">Requested on {fmtDate(r.created_at)}</div>
                {r.title && <div className="text-sm mt-1">{r.title}</div>}
                {loc?.address && (
                  <div className="flex items-start gap-2 text-muted-foreground text-sm mt-3">
                    <MapPin className="h-4 w-4 mt-0.5" />
                    <div>
                      <div>{loc.address}</div>
                      {(loc.city || loc.state || loc.zip) && (
                        <div>{[loc.city, loc.state].filter(Boolean).join(", ")} {loc.zip || ""}</div>
                      )}
                    </div>
                  </div>
                )}
                {r.description && <p className="text-sm mt-3 text-muted-foreground">{r.description}</p>}
              </div>
            );
          })}
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New Request</DialogTitle></DialogHeader>
          <form onSubmit={submit} className="space-y-3">
            <div className="space-y-1"><Label>Title <span className="text-destructive">*</span></Label><Input value={title} onChange={(e) => setTitle(e.target.value)} required /></div>
            <div className="space-y-1"><Label>Details</Label><Textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} /></div>
            <div className="flex justify-end">
              <Button type="submit" className="bg-primary hover:bg-primary-hover text-white">Send Request</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function WalletView({ token, company, stripePromise }: { token: string; company: any; stripePromise: Promise<Stripe | null> | null }) {
  const [items, setItems] = useState<any[] | null>(null);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [loadingIntent, setLoadingIntent] = useState(false);
  const [intentError, setIntentError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // A failed read used to set an empty list, which tells the homeowner their
  // saved card is gone, so they enter it again (IP-42). It says the read failed
  // instead, and keeps whatever list was last shown.
  const refresh = () => {
    setLoadError(null);
    return call(token, "wallet")
      .then((r) => setItems(r.methods || []))
      .catch(() => setLoadError("Could not load your saved payment methods."));
  };

  // A fresh SetupIntent for the add form: on load, after a save, and after a
  // method that was not confirmed, so trying again does not start from the
  // SetupIntent left waiting (IP-26).
  const mintSetupIntent = () => {
    setClientSecret(null);
    setLoadingIntent(true);
    call(token, "create_setup_intent")
      .then((r) => { setClientSecret(r.client_secret); })
      .catch((e) => setIntentError(e.message))
      .finally(() => setLoadingIntent(false));
  };

  useEffect(() => {
    refresh();
    mintSetupIntent();
    // eslint-disable-next-line
  }, [token]);

  const remove = async (pmId: string) => {
    if (!confirm("Remove this payment method?")) return;
    try {
      await call(token, "delete_payment_method", { payment_method_id: pmId });
      toast({ title: "Payment method removed" });
      refresh();
    } catch (e: any) {
      toast({ title: "Error", description: e.message, variant: "destructive" });
    }
  };

  return (
    <div className="max-w-3xl mx-auto">
      <h1 className="text-3xl font-bold mb-1">Your payment methods</h1>
      <p className="text-sm text-muted-foreground mb-6">Add a payment method to be used for future services.</p>

      {loadError && (
        <div className="mb-6 bg-card border rounded-lg p-4 flex items-center justify-between gap-3">
          <p className="text-sm text-destructive">{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => { void refresh(); }}>Try again</Button>
        </div>
      )}

      {items && items.length > 0 && (
        <div className="mb-6 space-y-2">
          {items.map((m: any) => (
            <div key={m.id} className="bg-card border rounded-lg p-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                {m.type === "card" ? <CreditCard className="h-5 w-5 text-muted-foreground" /> : <Landmark className="h-5 w-5 text-muted-foreground" />}
                <div>
                  <div className="font-semibold text-sm">
                    {m.type === "card" ? `${(m.brand || "Card").toUpperCase()} •••• ${m.last4}` : `${m.bank_name || "Bank"} •••• ${m.last4}`}
                  </div>
                  {m.type === "card" && <div className="text-xs text-muted-foreground">Expires {m.exp_month}/{m.exp_year}</div>}
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={() => remove(m.id)} className="text-destructive hover:text-destructive">
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="bg-card border rounded-xl p-6">
        <h2 className="text-lg font-bold mb-4">Add a payment method</h2>
        {intentError ? (
          <p className="text-sm text-destructive">{intentError}</p>
        ) : loadingIntent || !clientSecret || !stripePromise ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
            <Loader2 className="h-4 w-4 animate-spin" /> Preparing secure form…
          </div>
        ) : (
          <Elements stripe={stripePromise} options={{ clientSecret, appearance: { theme: "stripe" } }}>
            <AddPaymentMethodForm
              token={token}
              companyName={company?.company_name || "us"}
              onSaved={() => { refresh(); mintSetupIntent(); }}
              onUnconfirmed={mintSetupIntent}
            />
          </Elements>
        )}
        <div className="mt-5 pt-4 border-t flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <Lock className="h-3 w-3" /> Secure and encrypted
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-6">
        <div className="flex items-start gap-3">
          <Clock className="h-5 w-5 text-muted-foreground mt-0.5" />
          <div>
            <div className="font-semibold text-sm">Never miss a payment</div>
            <div className="text-xs text-muted-foreground">Saving payment details on file allows {company?.company_name || "us"} to automatically pay for future invoices.</div>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <ShieldCheck className="h-5 w-5 text-muted-foreground mt-0.5" />
          <div>
            <div className="font-semibold text-sm">Purchase protection</div>
            <div className="text-xs text-muted-foreground">Your payment details are encrypted and stored securely.</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function AddPaymentMethodForm({ token, companyName, onSaved, onUnconfirmed }: { token: string; companyName: string; onSaved: () => void; onUnconfirmed: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;
    setSubmitting(true);
    const { error, setupIntent } = await stripe.confirmSetup({
      elements,
      redirect: "if_required",
      confirmParams: {},
    });
    if (error) {
      toast({ title: "Could not save", description: error.message, variant: "destructive" });
      setSubmitting(false);
      return;
    }
    if (setupIntent?.status === "succeeded") {
      // Stripe has the method now; the office does not until client-portal
      // records it, and autopay and Collect Payment read only that record
      // (IP-26). It is saved either way, so the homeowner is told so, and told
      // when the company may not have it yet.
      let recorded = false;
      try {
        const r = await call(token, "record_saved_method", { setup_intent_id: setupIntent.id });
        recorded = r?.recorded === true;
      } catch {
        recorded = false;
      }
      toast(
        recorded
          ? { title: "Payment method saved" }
          : { title: "Payment method saved", description: `We couldn't pass it on to ${companyName} yet; they may ask you to confirm it.` },
      );
      onSaved();
    } else {
      // Not saved yet: a bank account waiting on microdeposits (the wallet asks
      // for instant verification, so this is Stripe not honouring it), or another
      // step left open. This used to show nothing at all, and nothing records a
      // method confirmed later, so the office would never have it (IP-26). It is
      // not reported, and the form starts again on a new SetupIntent.
      toast({
        title: "Payment method not saved",
        description: "This payment method couldn't be confirmed. Please try again, or add a card.",
        variant: "destructive",
      });
      onUnconfirmed();
    }
    setSubmitting(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <PaymentElement options={{ layout: "tabs" }} />
      <Button type="submit" disabled={!stripe || submitting} className="w-full bg-primary hover:bg-primary-hover text-white">
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Payment Method"}
      </Button>
    </form>
  );
}

function Contact({ company }: { company: any }) {
  const phoneHref = useTelHref(company?.phone);
  return (
    <div className="max-w-2xl">

      <h1 className="text-2xl font-bold mb-4">Contact Us</h1>
      <div className="bg-card border rounded-lg p-5 space-y-2 text-sm">
        <div className="font-semibold">{company?.company_name}</div>
        {company?.phone && <div><a href={phoneHref} className="text-primary hover:underline">{company.phone}</a></div>}
        {company?.email && <div><a href={`mailto:${company.email}`} className="text-primary hover:underline">{company.email}</a></div>}

        {company?.website && <div><a href={company.website} className="text-primary hover:underline" target="_blank" rel="noreferrer">{company.website}</a></div>}
        {(company?.street1 || company?.city) && (
          <div className="text-muted-foreground">{[company.street1, company.city, company.state, company.zip].filter(Boolean).join(", ")}</div>
        )}
      </div>
    </div>
  );
}

function ReferFriend({ token, company }: { token: string; company: any }) {
  // SECURITY: never share the portal token — it is the customer's credential
  // (grants access to their invoices, address and saved payment methods).
  // Referrals point at the public site instead.
  const shareUrl = company?.website || window.location.origin;
  const subject = encodeURIComponent(`Check out ${company?.company_name || "this service"}`);
  const body = encodeURIComponent(
    `Hey,\n\nI've been using ${company?.company_name || "this company"} and thought you might like them too. Check them out:\n\n${shareUrl}\n`
  );

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast({ title: "Link copied!" });
    } catch {
      toast({ title: "Couldn't copy", variant: "destructive" });
    }
  };

  const openMail = (href: string) => window.open(href, "_blank", "noopener,noreferrer");

  return (
    <div className="max-w-xl mx-auto">
      <div className="bg-card border rounded-lg p-6 space-y-5">
        <div>
          <h1 className="text-2xl font-bold">Share Your Referral Link</h1>
          <p className="text-sm text-muted-foreground mt-2">
            Help us serve our community by recommending us to your friends and family!
          </p>
        </div>

        <div className="space-y-2">
          <div className="text-sm font-semibold text-center">Copy or share our link below:</div>
          <div className="flex gap-2">
            <Input readOnly value={shareUrl} className="flex-1" onFocus={(e) => e.currentTarget.select()} />
            <Button type="button" variant="outline" onClick={copyLink} className="gap-2 border-primary text-primary hover:bg-accent">
              <Copy className="h-4 w-4" /> Copy Link
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <Button
            type="button"
            variant="outline"
            className="w-full border-primary text-primary hover:bg-accent font-bold"
            onClick={() => openMail(`mailto:?subject=${subject}&body=${body}`)}
          >
            Email
          </Button>
          <Button
            type="button"
            variant="outline"
            className="w-full border-primary text-primary hover:bg-accent font-bold"
            onClick={() => openMail(`https://outlook.office.com/mail/deeplink/compose?subject=${subject}&body=${body}`)}
          >
            Outlook
          </Button>
          <Button
            type="button"
            variant="outline"
            className="w-full border-primary text-primary hover:bg-accent font-bold"
            onClick={() => openMail(`https://mail.google.com/mail/?view=cm&fs=1&su=${subject}&body=${body}`)}
          >
            Gmail
          </Button>
        </div>
      </div>
    </div>
  );
}