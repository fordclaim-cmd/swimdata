import { useState, useMemo, useEffect, useRef } from "react";
import { logActivity } from "@/lib/activity-log";
import { productPrice } from "@/hooks/use-products-services";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { extractEdgeFunctionError } from "@/lib/edge-errors";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Plus, Loader2, X, Trash2, Search, UserPlus, User,
  ChevronDown, ChevronRight, Mail, MessageSquare, CreditCard,
  MapPin, Phone, ReceiptText as ReceiptTextIcon, AlertTriangle,
} from "lucide-react";
import InlineProductPicker from "@/components/InlineProductPicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { Navigate } from "react-router-dom";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import InvoiceEmailDialog from "@/components/InvoiceEmailDialog";
import InvoiceSmsDialog from "@/components/InvoiceSmsDialog";
import { ClientPreviewDialog } from "@/components/ClientPreviewDialog";
import { cn } from "@/lib/utils";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import LineItemPickerSheet from "@/components/LineItemPickerSheet";
import SubscriptionLinkEmailDialog from "@/components/SubscriptionLinkEmailDialog";
import NewClientDialog from "@/components/NewClientDialog";
import { MoneyInput } from "@/components/ui/money-input";
import { toCents, toDollars, toNumber } from "@/lib/money";
import {
  DEPOSIT_CREDIT_LABEL,
  invoiceAdjustmentLines,
  invoiceAmountDueCents,
  invoiceChargesSubtotal,
  invoiceCreditsDollars,
  invoiceDiscountDollars,
  invoiceFormControls,
  invoiceTaxDollars,
  isDepositCreditLine,
  jobInvoicePrefill,
  splitInvoiceAdjustmentLines,
  unbilledQuoteAddOns,
  type JobInvoiceStanding,
} from "@/lib/job-invoice-money";
import { newInvoiceSendRoute } from "@/lib/invoice-send-route";
import { useCompany } from "@/hooks/useCompany";
import { contractTextForSave, type ContractTextOrigin } from "@/lib/invoice-contract-text";
import { billableQuoteLines, optionalQuoteLines } from "../../supabase/functions/_shared/quote-lines";
// The delete rule manage-invoices enforces, so the button is offered only where the server allows it.
import { invoiceDeleteBlocker } from "../../supabase/functions/_shared/invoice-delete";

interface LineItemInput {
  description: string;
  detailDescription: string;
  quantity: number;
  unit_amount: number;
}

/** What the office is told when the invoice saved but its property links did not. */
const LINKS_FAILED = "Invoice saved, but its properties could not be linked. Pick them again.";

export default function InvoiceCreate() {
  const { isAdmin, isManager, user } = useAuth();
  const canAccess = isAdmin || isManager;
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The tenant's Stripe Connect flags decide how a new invoice is emailed
  // (IP-27). `company` below is the company_settings row, hence the rename.
  const { company: tenant } = useCompany();
  const keyboardVisible = useKeyboardVisible();
  const [searchParams] = useSearchParams();
  const jobId = searchParams.get("jobId");
  const editId = searchParams.get("edit");
  const preselectedCustomerId = searchParams.get("customer") || "";
  const preselectedLocationId = searchParams.get("location") || "";
  // `amount` query param is CENTS (matches locations.service_cost storage).
  const preselectedAmountCents = (() => {
    const raw = searchParams.get("amount");
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  })();

  const [creating, setCreating] = useState(false);
  const [selectedCustomerId, setSelectedCustomerId] = useState(preselectedCustomerId);
  const [selectedLocationIds, setSelectedLocationIds] = useState<string[]>(
    preselectedLocationId ? [preselectedLocationId] : [],
  );
  // True once an existing invoice's property links have actually been read.
  // Guards the delete/re-insert sync on save — see the loader for why.
  const [linksLoaded, setLinksLoaded] = useState(false);
  const selectedLocationId = selectedLocationIds[0] || "";
  const setSelectedLocationId = (id: string) => setSelectedLocationIds(id ? [id] : []);
  const toggleLocationId = (id: string) =>
    setSelectedLocationIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  const [dueDate, setDueDate] = useState("");
  const [paymentDue, setPaymentDue] = useState("upon_receipt");

  // Net terms must actually produce a due date — selecting Net 15/30/60 used to
  // persist due_date = null, so aging/past-due logic silently skipped the invoice.
  const handlePaymentDueChange = (value: string) => {
    setPaymentDue(value);
    if (value === "upon_receipt") {
      setDueDate("");
      return;
    }
    if (value === "custom") return; // user picks the date in the date input
    const days = { net_15: 15, net_30: 30, net_60: 60 }[value];
    if (!days) return;
    const d = new Date();
    d.setDate(d.getDate() + days);
    // yyyy-MM-dd in local time (matches date-only convention used app-wide)
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    setDueDate(`${y}-${m}-${day}`);
  };

  const [subject, setSubject] = useState("");
  const [notes, setNotes] = useState("");
  const [internalNotes, setInternalNotes] = useState("");
  const [prepopulated, setPrepopulated] = useState(false);
  const [linkedJobId, setLinkedJobId] = useState<string | null>(null);
  // Set only by the job prefill, when the job already has a live invoice and so
  // nothing was copied from its quote (IP-51).
  const [jobPrefillNotice, setJobPrefillNotice] = useState<{
    invoiceCount: number;
    fromQuote: boolean;
    depositCents: number;
  } | null>(null);
  const [editPrepopulated, setEditPrepopulated] = useState(false);
  const [contractText, setContractText] = useState("");
  // Where the contract box's text came from, which decides whether Save stores
  // it (IP-18). See src/lib/invoice-contract-text.ts.
  const [contractOrigin, setContractOrigin] = useState<ContractTextOrigin>("unloaded");
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [smsDialogOpen, setSmsDialogOpen] = useState(false);
  const [savedInvoiceId, setSavedInvoiceId] = useState<string | null>(editId ?? null);
  const [clientPreviewOpen, setClientPreviewOpen] = useState(false);
  const [acceptCard, setAcceptCard] = useState(true);
  const [acceptACH, setAcceptACH] = useState(true);
  const [paymentDefaultsLoaded, setPaymentDefaultsLoaded] = useState(false);
  const [clientMessageOpen, setClientMessageOpen] = useState(false);
  const [showClientPicker, setShowClientPicker] = useState(false);
  const [showNewClient, setShowNewClient] = useState(false);
  const [contractOpen, setContractOpen] = useState(true);
  const [lineItems, setLineItems] = useState<LineItemInput[]>([]);
  const [addLineItemOpen, setAddLineItemOpen] = useState(false);

  // Discount & deposit state
  const [discountType, setDiscountType] = useState<"percent" | "dollar">("dollar");
  const [discountValue, setDiscountValue] = useState(0);
  const [showDiscount, setShowDiscount] = useState(false);
  const [depositAmount, setDepositAmount] = useState(0);
  const [showDeposit, setShowDeposit] = useState(false);
  const [taxRate, setTaxRate] = useState(0);
  const [showTax, setShowTax] = useState(false);
  const [linkedQuoteId, setLinkedQuoteId] = useState<string | null>(null);

  // Subscription enrollment invite (admin-only)
  const [enrollSubscription, setEnrollSubscription] = useState(false);
  const [subLinkDialogOpen, setSubLinkDialogOpen] = useState(false);
  const [subLinkData, setSubLinkData] = useState<{ url: string; locationName: string } | null>(null);
  const [generatingSubLink, setGeneratingSubLink] = useState(false);

  // Pre-populate from job
  //
  // `isError` is destructured and BLOCKS below, it is not decoration. This read
  // is the only thing that can tell us whether the job is in the trash, so
  // swallowing its failure (it used to `return null`) meant a job that could
  // not be read was billed exactly like a healthy one. `deleted_at` arrives
  // with `select("*")`.
  const {
    data: jobData,
    isLoading: jobLoading,
    isError: jobReadFailed,
    isFetchedAfterMount: jobFetchedAfterMount,
    refetch: refetchJob,
  } = useQuery({
    queryKey: ["job-for-invoice", jobId],
    queryFn: async () => {
      if (!jobId) return null;
      /* soft-delete-ok: reads deleted_at ON PURPOSE -- `trashedJob` blocks prefill and renders the "job is in the trash" screen, which a fence would collapse into a generic not-found */
      const { data: job, error } = await supabase
        .from("jobs")
        .select("*, customers(name, email, phone)")
        .eq("id", jobId)
        .single();
      if (error) throw error;
      let quoteLines: LineItemInput[] = [];
      // The quote's "[OPTIONAL] " add-ons, offered on the form for the office
      // to bill one the customer accepted after the quote was sent (IP-56).
      let quoteAddOns: { description: string | null; quantity: number | null; unit_amount: number | null }[] = [];
      let quoteDepositPaidCents = 0;
      let quoteTotal = 0;
      let quoteTaxRate = 0;
      let quoteDiscountCents = 0;
      const quoteId: string | null = (job as any).quote_id || null;

      // Every read below feeds a dollar figure on the invoice this page is about
      // to prefill, so none of them may fail quietly. Throwing leaves the form
      // blank and shows the query's error state; swallowing prefills a WRONG
      // number, which is the version the customer receives.
      if ((job as any).quote_id) {
        // Fetch quote line items
        const { data: qli, error: qliError } = await supabase
          .from("quote_line_items")
          .select("description, quantity, unit_amount")
          .eq("quote_id", (job as any).quote_id)
          .order("sort_order");
        if (qliError) throw qliError;
        // Only the lines the customer bought. An "[OPTIONAL] " add-on is left out
        // of quotes.amount_total and nothing marks one as taken up, so copying it
        // here billed the customer for work they never ordered. This filter was
        // lost once in a merge; the rule now lives in one shared module.
        const billable = billableQuoteLines(qli);
        quoteLines = billable.map((li: any) => ({ description: li.description, detailDescription: "", quantity: li.quantity, unit_amount: li.unit_amount / 100 }));
        quoteAddOns = optionalQuoteLines(qli);

        // Fetch quote to get total
        const { data: quote, error: quoteError } = await supabase
          .from("quotes")
          .select("amount_total, deposit_mode, deposit_type, deposit_value, tax_rate, discount_amount, deposit_paid_cents")
          .eq("id", (job as any).quote_id)
          .single();
        if (quoteError) throw quoteError;
        if (quote) {
          quoteTotal = quote.amount_total;
          quoteTaxRate = toNumber((quote as any).tax_rate, 0);
          quoteDiscountCents = Math.round(toNumber((quote as any).discount_amount, 0));
          // Deposits collected straight off the quote: invoices carry no
          // quote_id, so the quote row itself is the deposit ledger.
          quoteDepositPaidCents = Number(quote.deposit_paid_cents || 0);
        }
      }

      // Every invoice already on this job, whatever its status, read once and
      // for every job, a quote-less one billed from its estimate included. Any
      // that is not void has already billed the quote (or the estimate), its
      // deposit and its discount, paid or not, so this invoice copies none of
      // them (IP-51, IP-52). Their line names mark the add-ons already billed.
      // A failed read throws: an empty list would bill the quote again.
      const { data: invoicesOnJob, error: invoicesOnJobError } = await supabase
        .from("invoices")
        .select("status, invoice_line_items(description)")
        .eq("job_id", jobId);
      if (invoicesOnJobError) throw invoicesOnJobError;
      const jobInvoices: JobInvoiceStanding[] = (invoicesOnJob ?? []).map((inv) => ({
        status: inv.status,
        lines: inv.invoice_line_items,
      }));

      // The first live invoice gets the quote's lines (or the estimate), its
      // deposit credit and its discount; a later one gets none. See jobInvoicePrefill.
      const prefill = jobInvoicePrefill({
        jobInvoices,
        billableQuoteLines: quoteLines,
        estimate: { title: job.title, cents: toCents(toNumber(job.estimated_cost, 0)) },
        quoteDepositPaidCents,
        quoteDiscountCents,
      });
      return {
        job,
        items: prefill.items,
        depositCreditCents: prefill.depositCreditCents,
        discountCents: prefill.discountCents,
        earlierLiveInvoiceCount: prefill.earlierLiveInvoiceCount,
        uncreditedNoticeDepositCents: prefill.uncreditedNoticeDepositCents,
        quoteAddOns,
        jobInvoices,
        quoteTotal,
        quoteId,
        quoteTaxRate,
      };
    },
    enabled: !!jobId && canAccess,
    // The prefill must see this job's invoices as they are now. The app default
    // serves a read from cache for up to 15 minutes, nothing invalidates this
    // key, and Create Invoice is an in-app navigation. So a second Create
    // Invoice soon after the first prefilled from a snapshot taken before the
    // first invoice existed, and credited the quote's deposit again. Never keep
    // this read; the prefill effect also waits for a fetch made after mount.
    staleTime: 0,
    gcTime: 0,
    // IP-55. The read seeds the form once (the effect is guarded by
    // prepopulated), so a background refetch can only hide a form in progress
    // behind the error screen when it fails, as it did after a phone reconnected.
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  /* ── THE TRASH FENCE ─────────────────────────────────────────────────────
   * JobDetail's banner tells the office that a job in the trash "can't be
   * scheduled, invoiced, edited or clocked against until it's restored", and
   * that page's own buttons honour it. THE ROUTE DID NOT.
   * /invoices/new?jobId=<trashed job id> prefilled from the deleted job's
   * quote, applied its deposit credit, and would create — and finalize, and
   * email — a real invoice for work that had been deleted. Nothing downstream
   * re-checks: manage-invoices takes the job_id it is handed.
   *
   * The check belongs HERE, where the job id arrives, not on a button
   * somewhere: a button can be bypassed by typing the URL, this cannot.
   */
  const trashedJob = !!jobData?.job?.deleted_at;
  /**
   * Blocked while the job read is still in doubt — see the render guard. Data
   * already read proves the job was live when the prefill ran, and TanStack
   * keeps it when a later refetch fails, so only a failure with nothing read
   * blocks (IP-55).
   */
  const jobBlocked = !!jobId && (trashedJob || (jobReadFailed && !jobData));

  useEffect(() => {
    // Never prefill from a job that is in the trash. The form is not rendered
    // in that case, but a form that is merely hidden and still holds a deleted
    // job's line items and deposit credit is one refactor away from sending
    // them. Nor from data this mount did not fetch: a cached snapshot can
    // predate an invoice already raised on the job (see the query above).
    if (jobData && jobFetchedAfterMount && !prepopulated && !jobData.job.deleted_at) {
      const { job, items, depositCreditCents, discountCents, quoteId, quoteTaxRate } = jobData;
      setSelectedCustomerId(job.customer_id || "");
      setSelectedLocationId(job.property_id || "");
      setSubject(`Invoice for Job #${job.job_number}`);
      setLinkedJobId(job.id);
      setLinkedQuoteId(quoteId || null);

      // Carry the quote's tax over so the invoice total matches what the
      // customer approved; a rate gives nothing away, so every invoice from the
      // job gets it. The discount travels only with the quote's lines, on the
      // job's first live invoice (IP-52), so discountCents is 0 on a later one.
      if (quoteTaxRate > 0) {
        setTaxRate(quoteTaxRate);
        setShowTax(true);
      }
      if (discountCents > 0) {
        setDiscountType("dollar");
        setDiscountValue(toDollars(discountCents));
        setShowDiscount(true);
      }

      // depositCreditCents is positive only on the job's first live invoice:
      // beside the prefilled lines it offsets, or alone for a quote of nothing
      // but optional add-ons. It can then be the form's only line; Save refuses
      // that invoice until the office adds what is being billed.
      if (depositCreditCents > 0) {
        setLineItems([
          ...items,
          { description: DEPOSIT_CREDIT_LABEL, detailDescription: "", quantity: 1, unit_amount: -toDollars(depositCreditCents) },
        ]);
      } else if (items.length > 0) {
        setLineItems(items);
      }
      // A later invoice opens empty, and says why, so the office does not
      // wonder where the quote went or bill its deposit a second time.
      if (jobData.earlierLiveInvoiceCount > 0) {
        setJobPrefillNotice({
          invoiceCount: jobData.earlierLiveInvoiceCount,
          fromQuote: !!quoteId,
          depositCents: jobData.uncreditedNoticeDepositCents,
        });
      }
      setPrepopulated(true);
    }
  }, [jobData, jobFetchedAfterMount, prepopulated]);

  // Load existing invoice for edit
  const { data: editData } = useQuery({
    queryKey: ["invoice-edit", editId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("invoices")
        .select("*, invoice_line_items(*)")
        .eq("id", editId!)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!editId && canAccess,
  });

  useEffect(() => {
    if (editData && !editPrepopulated) {
      setSelectedCustomerId(editData.customer_id);
      // Will be replaced with junction rows below if any exist
      setSelectedLocationIds(editData.property_id ? [editData.property_id] : []);
      setSubject(editData.description || "");
      // notes is the customer's message and internal_notes the office's own
      // (IP-14). This loaded notes into the Internal notes box and cleared the
      // Client message, so a message was never kept and a note the form
      // called internal was the one printed for the customer.
      setNotes(editData.notes || "");
      if (editData.notes) setClientMessageOpen(true);
      // Before the held migration the row has no such column. A create that
      // stays on the form reloads over it (IP-23) right after telling the
      // office to keep a copy of the note, and this emptied the box they were
      // copying from. A fresh edit starts from "" either way.
      if (editData.internal_notes !== undefined) setInternalNotes(editData.internal_notes || "");
      // The invoice's own contract, "" included. NULL (and every row from
      // before the column existed) leaves the box to the company default.
      if (editData.contract_text != null) {
        setContractText(editData.contract_text);
        setContractOrigin("stored");
      }
      setLinkedJobId(editData.job_id || null);
      setLinkedQuoteId((editData as any).quote_id || null);
      if (editData.due_date) {
        setPaymentDue("custom");
        setDueDate(editData.due_date);
      }
      if ((editData as any).accept_card !== undefined && (editData as any).accept_card !== null) {
        setAcceptCard(!!(editData as any).accept_card);
      }
      if ((editData as any).accept_ach !== undefined && (editData as any).accept_ach !== null) {
        setAcceptACH(!!(editData as any).accept_ach);
      }
      const items = (editData.invoice_line_items || []).map((li: any) => {
        const raw: string = li.description || "";
        const sepIdx = raw.indexOf(" — ");
        return {
          description: sepIdx >= 0 ? raw.slice(0, sepIdx) : raw,
          detailDescription: sepIdx >= 0 ? raw.slice(sepIdx + 3) : "",
          quantity: li.quantity,
          unit_amount: li.unit_amount / 100,
        };
      });
      // IP-12. The discount, tax and deposit exist only as the lines Save
      // generated, and loading them as ordinary items (with tax restored from
      // a tax_rate column invoices does not have) meant switching tax back on
      // taxed the old Tax line. They go back into their controls, but only
      // when rebuilding them reproduces every stored cent; see
      // splitInvoiceAdjustmentLines. Every control is set, off included (see
      // invoiceFormControls): a create that stays on the form reloads over its
      // own session (IP-23), and a control left on over lines that did not
      // rebuild charged it a second time.
      //
      // An invoice whose line insert failed (IP-15) has no lines to read back.
      // Leave the form as it is, so the next Save writes them.
      if ((editData.invoice_line_items || []).length > 0) {
        const controls = invoiceFormControls(splitInvoiceAdjustmentLines(items));
        setLineItems(controls.lineItems);
        setDiscountType(controls.discountType);
        setDiscountValue(controls.discountValue);
        setShowDiscount(controls.showDiscount);
        setTaxRate(controls.taxRate);
        setShowTax(controls.showTax);
        setDepositAmount(controls.depositAmount);
        setShowDeposit(controls.showDeposit);
      }
      setEditPrepopulated(true);
      // Load additional linked properties from junction table.
      //
      // The column is property_id: invoice_locations is a compat view over
      // invoice_properties and exposes the normalized name. Selecting
      // `location_id` returned 42703 and — because the error was discarded —
      // left this array empty instead of raising. That was not a display bug.
      // The save path below deletes every link for the invoice and re-inserts
      // only when this array is non-empty, so opening an invoice and saving it
      // silently destroyed its extra property links.
      //
      // linksLoaded gates that delete/re-insert: if this read fails we must
      // leave the junction rows alone, because an empty array here is
      // indistinguishable from "this invoice genuinely has no extra links".
      (async () => {
        const { data: links, error } = await supabase
          .from("invoice_locations")
          .select("property_id")
          .eq("invoice_id", editData.id);
        if (error) {
          console.error("Failed to load linked properties", error);
          return;
        }
        setLinksLoaded(true);
        if (links && links.length > 0) {
          setSelectedLocationIds(links.map((l: any) => l.property_id));
        }
      })();
    }
  }, [editData, editPrepopulated]);

  // Apply default payment option from company settings for NEW invoices only.
  useEffect(() => {
    if (editId || paymentDefaultsLoaded) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("company_settings")
        .select("default_payment_option, accept_online_invoice_payments")
        .maybeSingle();
      if (cancelled) return;
      // accept_online_invoice_payments is a company-level OFF switch, and an
      // unbound failure here fell through to the component defaults with card
      // and ACH on — i.e. the setting failed open. Leave the toggles alone and
      // say the defaults could not be read.
      if (error) {
        console.error("Couldn't read company payment defaults", error);
        toast({ title: "Payment defaults unavailable", description: "Check the card/ACH options below before sending.", variant: "destructive" });
        setPaymentDefaultsLoaded(true);
        return;
      }
      if (data && data.accept_online_invoice_payments !== false) {
        const opt = (data.default_payment_option as string) || "both";
        setAcceptCard(opt === "both" || opt === "card");
        setAcceptACH(opt === "both" || opt === "ach");
      } else if (data && data.accept_online_invoice_payments === false) {
        setAcceptCard(false);
        setAcceptACH(false);
      }
      setPaymentDefaultsLoaded(true);
    })();
    return () => { cancelled = true; };
  }, [editId, paymentDefaultsLoaded]);

  const { data: company } = useQuery({
    queryKey: ["company-settings"],
    queryFn: async () => {
      const { data, error } = await supabase.from("company_settings").select("*").limit(1).single();
      if (error) return null;
      return data;
    },
    staleTime: 1000 * 60 * 5,
  });

  // Fetch default invoice disclaimer from document settings
  const { data: docSettings, isSuccess: docSettingsLoaded } = useQuery({
    queryKey: ["document-settings-for-invoice"],
    queryFn: async () => {
      const { data, error } = await supabase.from("document_settings").select("invoice_contract_disclaimer").maybeSingle();
      if (error) throw error;
      return data;
    },
    staleTime: 1000 * 60 * 5,
  });

  // Show the company default in the contract box, once. Only after the read
  // has succeeded: while it is pending, retrying or failed there is no default
  // to show, and an empty box must not be mistaken for "no contract" (IP-18).
  // On an edit, only after the invoice has loaded, so its own stored contract
  // wins. Never over text the office typed.
  useEffect(() => {
    if (!docSettingsLoaded || contractOrigin !== "unloaded") return;
    if (editId && !editPrepopulated) return;
    setContractText(docSettings?.invoice_contract_disclaimer ?? "");
    setContractOrigin("company_default");
  }, [docSettingsLoaded, docSettings, contractOrigin, editId, editPrepopulated]);

  // What is stored in invoices.contract_text: null (follow the company
  // default) unless the office changed the contract. See invoice-contract-text.ts.
  const contractForSave = contractTextForSave({
    text: contractText,
    origin: contractOrigin,
    defaultText: docSettingsLoaded ? (docSettings?.invoice_contract_disclaimer ?? null) : undefined,
    storedText: editData?.contract_text,
  });

  const [clientSearch, setClientSearch] = useState("");

  const { data: customers = [] } = useQuery({
    queryKey: ["all-customers-for-invoices"],
    queryFn: async () => {
      // Both halves feed the client picker, and both were single unpaged
      // requests against PostgREST's 1000-row cap. Measured on this tenant:
      // 1000 of 1503 customers arrived, so 503 clients could not be found in
      // the picker at all; 1000 of 1420 active pools arrived, so property_count
      // read low or zero for the ~420 that fell off the end. Order by id inside
      // paginateAll — ranging needs a unique sort key or pages overlap — and
      // sort by name afterwards, which is what the picker actually wants.
      const rows = await paginateAll<any>((from, to) =>
        supabase.from("customers").select("id, name, email, phone, last_activity_at, status").order("id").range(from, to) as any
      );
      const locs = await paginateAll<any>((from, to) =>
        supabase.from("locations").select("id, customer_id").eq("active", true).order("id").range(from, to) as any
      );
      const locCounts: Record<string, number> = {};
      locs.forEach((l: any) => { locCounts[l.customer_id] = (locCounts[l.customer_id] || 0) + 1; });
      return rows
        .map((c: any) => ({ ...c, property_count: locCounts[c.id] || 0 }))
        .sort((a: any, b: any) => (a.name || "").localeCompare(b.name || ""));
    },
    enabled: canAccess,
    staleTime: 1000 * 60 * 5,
  });

  const { data: locations = [] } = useQuery({
    queryKey: ["locations-for-invoice", selectedCustomerId],
    queryFn: async () => {
      if (!selectedCustomerId) return [];
      const { data, error } = await supabase
        .from("locations")
        .select("id, name, address, city, state, zip, service_cost")
        .eq("customer_id", selectedCustomerId)
        .eq("active", true);
      if (error) throw error;
      return data;
    },
    enabled: !!selectedCustomerId,
  });

  const selectedCustomer = customers.find((c: any) => c.id === selectedCustomerId);
  const selectedLocation = locations.find((l: any) => l.id === selectedLocationId);

  const selectedLocationsList = useMemo(
    () => locations.filter((l: any) => selectedLocationIds.includes(l.id)),
    [locations, selectedLocationIds]
  );
  const monthlyEnrollTotal = useMemo(
    // service_cost is stored in cents — display total in dollars.
    () => selectedLocationsList.reduce((sum: number, l: any) => sum + (Number(l.service_cost) || 0) / 100, 0),
    [selectedLocationsList]
  );

  // Prefill a line item when the caller passes ?amount=<cents> (e.g. from the
  // uninvoiced tab). service_cost is stored in cents; the line-item input is dollars.
  const preselectedAmountApplied = useRef(false);
  useEffect(() => {
    if (preselectedAmountApplied.current) return;
    if (editId || jobId) return;
    if (preselectedAmountCents <= 0) return;
    if (lineItems.length > 0) return;
    preselectedAmountApplied.current = true;
    setLineItems([{
      description: "Monthly Pool Service",
      detailDescription: "",
      quantity: 1,
      unit_amount: preselectedAmountCents / 100,
    }]);
  }, [editId, jobId, preselectedAmountCents, lineItems.length]);

  // XC-03. The job prefill's "Less: Deposit already paid" line is money already
  // paid against the quote's total, tax included. Summing it into the base the
  // discount and tax are worked out from charged tax on the goods less the
  // deposit, so it stays out of that base and comes off after tax, as the
  // Deposit field does.
  const chargesSubtotal = useMemo(() => invoiceChargesSubtotal(lineItems), [lineItems]);
  const creditsDollars = useMemo(() => invoiceCreditsDollars(lineItems), [lineItems]);

  const discountDollars = useMemo(
    () => invoiceDiscountDollars(chargesSubtotal, discountType, discountValue),
    [chargesSubtotal, discountType, discountValue]
  );

  const taxDollars = useMemo(
    () => invoiceTaxDollars(chargesSubtotal, discountDollars, taxRate),
    [chargesSubtotal, discountDollars, taxRate]
  );

  const total = useMemo(
    () => Math.max(0, chargesSubtotal + creditsDollars - discountDollars + taxDollars - depositAmount),
    [chargesSubtotal, creditsDollars, discountDollars, taxDollars, depositAmount]
  );

  if (!canAccess) return <Navigate to="/home" replace />;

  /* ── The fence, rendered ──────────────────────────────────────────────────
   * Deliberately NOT a redirect. Bouncing to /invoices looks like the app
   * dropped the click, loses which job was meant, and teaches nobody why. The
   * page states the reason, names the job, and offers the one way out.
   */
  if (jobId && jobLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (jobId && trashedJob) {
    const jobLabel = jobData?.job?.job_number ? `Job #${jobData.job.job_number}` : "This job";
    const deletedOn = (() => {
      const raw = jobData?.job?.deleted_at;
      if (!raw) return null;
      const d = new Date(raw);
      return isNaN(d.getTime()) ? null : d.toLocaleDateString();
    })();
    return (
      <div className="min-h-screen bg-background">
        <div className="w-full max-w-2xl px-4 md:px-8 py-8">
          <div className="rounded-lg border-2 border-destructive/60 bg-destructive/10 p-5 flex flex-col sm:flex-row gap-4">
            <Trash2 className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <p className="text-sm font-bold text-destructive">
                  {jobLabel} is in the trash
                </p>
                <p className="text-sm text-muted-foreground">
                  {deletedOn ? `It was deleted ${deletedOn}. ` : ""}
                  An invoice can&apos;t be raised against a deleted job — billing a
                  customer for work that was deleted is exactly what the trash is
                  there to prevent. Restore the job first, then create the invoice
                  from it.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => navigate(`/jobs/${jobId}`)} className="h-10">
                  Open {jobLabel} to restore it
                </Button>
                <Button variant="outline" onClick={() => navigate("/invoices/new")} className="h-10">
                  Start an invoice with no job
                </Button>
                <Button variant="ghost" onClick={() => navigate("/invoices")} className="h-10">
                  Back to Invoices
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // A failed read is NOT "the job is fine". We cannot see whether it is in the
  // trash, so we do not bill against it — and we say that rather than
  // pretending the job simply has nothing to prefill.
  if (jobId && jobReadFailed && !jobData) {
    return (
      <div className="min-h-screen bg-background">
        <div className="w-full max-w-2xl px-4 md:px-8 py-8">
          <div className="rounded-lg border border-border bg-card p-5 flex flex-col sm:flex-row gap-4">
            <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <p className="text-sm font-bold text-foreground">
                  Couldn&apos;t load the job for this invoice
                </p>
                <p className="text-sm text-muted-foreground">
                  The job couldn&apos;t be read, so there&apos;s no way to tell whether
                  it&apos;s still live or in the trash — and its line items and any
                  deposit already paid would be missing from the invoice. Nothing has
                  been created. Try again, or start an invoice that isn&apos;t linked
                  to a job.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void refetchJob()} className="h-10">
                  Try again
                </Button>
                <Button variant="outline" onClick={() => navigate("/invoices/new")} className="h-10">
                  Start an invoice with no job
                </Button>
                <Button variant="ghost" onClick={() => navigate("/invoices")} className="h-10">
                  Back to Invoices
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const addLineItem = () =>
    setLineItems((prev) => [...prev, { description: "", detailDescription: "", quantity: 1, unit_amount: 0 }]);

  const updateLineItem = (idx: number, field: keyof LineItemInput, value: any) => {
    setLineItems((prev) =>
      prev.map((li, i) => (i === idx ? { ...li, [field]: value } : li))
    );
  };

  const removeLineItem = (idx: number) =>
    setLineItems((prev) => prev.filter((_, i) => i !== idx));

  const generateSubscriptionInvite = async () => {
    const eligible = selectedLocationsList.filter((l: any) => Number(l.service_cost) > 0);
    if (eligible.length === 0) {
      toast({ title: "No monthly rate", description: "Selected properties have no monthly rate set.", variant: "destructive" });
      return;
    }
    setGeneratingSubLink(true);
    try {
      const results = await Promise.all(
        eligible.map(async (loc: any) => {
          const { data, error } = await supabase.functions.invoke("manage-invoices", {
            body: {
              action: "create_subscription_link",
              customer_id: selectedCustomerId,
              location_id: loc.id,
            },
          });
          if (error) throw error;
          if (data?.error) throw new Error(data.error);
          return { name: loc.name || loc.address || "Property", url: data.checkout_url as string };
        })
      );
      const combinedName = results.map((r) => r.name).join(", ");
      const combinedUrl = results.length === 1
        ? results[0].url
        : results.map((r) => `• ${r.name}: ${r.url}`).join("\n");
      setSubLinkData({ url: combinedUrl, locationName: combinedName });
      setSubLinkDialogOpen(true);
    } catch (err: any) {
      toast({ title: "Failed to create enrollment link", description: err.message, variant: "destructive" });
    } finally {
      setGeneratingSubLink(false);
    }
  };

  const handleSave = async (andSend = false, stayOnPage = false) => {
    // Belt and braces. The render guard above means this form is not on screen
    // for a trashed or unreadable job, but this is the function that spends
    // money and it must not depend on a `return` several hundred lines away
    // surviving every future edit.
    if (jobBlocked) {
      toast({
        title: trashedJob ? "This job is in the trash" : "Couldn't check this job",
        description: trashedJob
          ? "Restore the job before invoicing against it."
          : "The job couldn't be read, so nothing was billed. Try again.",
        variant: "destructive",
      });
      return null;
    }
    if (!selectedCustomerId) {
      toast({ title: "Select a customer", variant: "destructive" });
      return;
    }
    const allValidItems = lineItems.filter((li) => li.description?.trim());
    if (allValidItems.length === 0) {
      toast({ title: "Add at least one line item", variant: "destructive" });
      return;
    }

    // Deposit must never exceed the invoice total (would persist a negative total).
    if (depositAmount > 0 && depositAmount > chargesSubtotal + creditsDollars - discountDollars + taxDollars + 0.005) {
      toast({
        title: "Deposit exceeds total",
        description: "The deposit applied must not exceed the invoice total.",
        variant: "destructive",
      });
      return;
    }

    // Build final line items: base items + discount, tax and deposit as line
    // items. The edit screen reads these same lines back into their controls.
    // The job's deposit credit prints after them, since it comes off after tax
    // (XC-03): goods, Discount, Tax, then the credit.
    const finalItems = [
      ...allValidItems.filter((l) => !isDepositCreditLine(l)),
      ...invoiceAdjustmentLines({
        discountType,
        discountValue,
        discountDollars,
        taxRate,
        taxDollars,
        depositDollars: depositAmount,
      }),
      ...allValidItems.filter(isDepositCreditLine),
    ];

    // No invoice below zero, whatever its credits are. The total on screen is
    // clamped at $0.00, so a credit line larger than the charges (a job whose
    // quote is optional add-ons only opens with nothing but its deposit credit)
    // looked savable, and the guard above covers only the Deposit field. This
    // is the amount_due manage-invoices would write, checked before any call:
    // Send creates the Stripe customer, invoice and items before the database
    // row, so a refusal there leaves them behind.
    if (invoiceAmountDueCents(finalItems) < 0) {
      toast({
        title: "Invoice total is below $0",
        description: "Its credits are more than what it bills. Add the work being billed, or remove a credit.",
        variant: "destructive",
      });
      return;
    }

    // A manage-invoices from before the note columns, or one running before
    // their migration is applied, saves the invoice without the internal notes
    // or the contract and does not report note_columns. Say so rather than let
    // the office believe they were kept.
    const notesDropped = (res: { note_columns?: unknown } | null | undefined) =>
      (internalNotes.trim() !== "" || contractForSave !== null) && res?.note_columns !== true;
    const notesDroppedToast = () =>
      toast({
        title: "Saved, but not everything",
        description: "The server can't store internal notes or a custom contract yet, so they were not saved. Keep a copy.",
        variant: "destructive",
      });

    setCreating(true);
    try {
      if (editId) {
        const { data, error } = await supabase.functions.invoke("manage-invoices", {
          body: {
            action: "update",
            invoice_id: editId,
            location_id: selectedLocationId || null,
            line_items: finalItems.map((li) => ({
              description: li.detailDescription?.trim()
                ? `${li.description} — ${li.detailDescription.trim()}`
                : li.description,
              quantity: li.quantity,
              unit_amount: Math.round(li.unit_amount * 100),
            })),
            due_date: dueDate || null,
            description: subject,
            // The Client message is the customer's; the Internal notes box and
            // the contract have their own columns (IP-14, IP-18).
            notes: notes,
            internal_notes: internalNotes,
            contract_text: contractForSave,
            accept_card: acceptCard,
            accept_ach: acceptACH,
          },
        });
        if (error || data?.error) {
          throw new Error(await extractEdgeFunctionError(error, data));
        }
        // Sync property links, but only when the existing ones were actually
        // read — deleting against a failed read is how links got destroyed.
        // Both writes are checked: a failed one used to be silent, and the
        // invoice then showed properties that were never linked, or none.
        let linkFailed = false;
        if (linksLoaded) {
          const { error: unlinkErr } = await supabase.from("invoice_locations").delete().eq("invoice_id", editId);
          linkFailed = !!unlinkErr;
          if (!unlinkErr && selectedLocationIds.length > 0) {
            const { error: relinkErr } = await supabase.from("invoice_locations").insert(
              selectedLocationIds.map((lid) => ({ invoice_id: editId, property_id: lid }))
            );
            linkFailed = !!relinkErr;
          }
        }
        if (notesDropped(data)) notesDroppedToast();
        else toast({ title: "Invoice updated" });
        // Shown last: one toast shows at a time, so a link failure takes the
        // success's place, as on create.
        if (linkFailed) toast({ title: LINKS_FAILED, variant: "destructive" });
        queryClient.invalidateQueries({ queryKey: ["invoices"] });
        queryClient.invalidateQueries({ queryKey: ["invoice", editId] });
        if (enrollSubscription) await generateSubscriptionInvite();
        if (!stayOnPage && !enrollSubscription) navigate(`/invoices/${editId}`);
        return editId as string;
      } else {
        const { data, error } = await supabase.functions.invoke("manage-invoices", {
          body: {
            action: "create",
            customer_id: selectedCustomerId,
            location_id: selectedLocationId || null,
            job_id: linkedJobId || null,
            // When saving as a draft we skip Stripe entirely. This lets us save
            // invoices for customers without an email — Stripe is created
            // lazily later if/when the invoice is actually sent.
            draft_only: !andSend,
            line_items: finalItems.map((li) => ({
              description: li.detailDescription?.trim()
                ? `${li.description} — ${li.detailDescription.trim()}`
                : li.description,
              quantity: li.quantity,
              unit_amount: Math.round(li.unit_amount * 100),
            })),
            due_date: dueDate || null,
            description: subject,
            // The Client message is the customer's; the Internal notes box and
            // the contract have their own columns (IP-14, IP-18).
            notes: notes,
            internal_notes: internalNotes,
            contract_text: contractForSave,
            accept_card: acceptCard,
            accept_ach: acceptACH,
          },
        });
        if (error || data?.error) {
          throw new Error(await extractEdgeFunctionError(error, data));
        }

        const newInvoiceId = data?.invoice?.id;
        let linkFailed = false;
        if (newInvoiceId && selectedLocationIds.length > 0) {
          const { error: linkErr } = await supabase.from("invoice_locations").insert(
            selectedLocationIds.map((lid) => ({ invoice_id: newInvoiceId, property_id: lid }))
          );
          linkFailed = !!linkErr;
        }

        // IP-23. editId comes from the URL, so a form that stays open after a
        // create still believed the invoice was new: the next Save created a
        // second one, and the send dialogs, which need a saved invoice, never
        // mounted. Staying on the form now makes it that invoice's edit screen.
        // The route element does not change, so this form stays mounted and the
        // edit loader reads the stored invoice back over it.
        if (newInvoiceId && (stayOnPage || enrollSubscription)) navigate(`/invoices/new?edit=${newInvoiceId}`, { replace: true });

        if (andSend && data?.invoice?.id) {
          // Finalize actually sends the invoice — a failure here must not
          // report success, or the customer never gets an email that the
          // office thinks went out.
          const { data: finalizeData, error: finalizeError } = await supabase.functions.invoke("manage-invoices", {
            body: { action: "finalize", invoice_id: data.invoice.id },
          });
          if (finalizeError || (finalizeData as any)?.error) {
            const msg = (finalizeError as any)?.message || (finalizeData as any)?.error || "Unknown error";
            toast({ title: "Invoice saved, but sending failed", description: `The invoice exists as a draft. Try sending it from the invoice screen. (${msg})`, variant: "destructive" });
            logActivity({ action: "created", entityType: "invoice", entityId: data.invoice.id, entityLabel: subject || "Invoice", metadata: { sendFailed: true } });
          } else {
            if (notesDropped(data)) notesDroppedToast();
            else toast({ title: "Invoice created and sent" });
            logActivity({ action: "created", entityType: "invoice", entityId: data.invoice.id, entityLabel: subject || "Invoice", metadata: { sent: true } });
          }
        } else {
          if (notesDropped(data)) notesDroppedToast();
          else toast({ title: "Invoice saved as draft" });
          logActivity({ action: "created", entityType: "invoice", entityId: data?.invoice?.id, entityLabel: subject || "Invoice" });
        }
        // Shown last: one toast shows at a time, and this is the one to act on.
        if (linkFailed) toast({ title: LINKS_FAILED, variant: "destructive" });

        queryClient.invalidateQueries({ queryKey: ["invoices"] });
        if (enrollSubscription) {
          await generateSubscriptionInvite();
          // stay on the page so the user can send the enrollment email
        } else if (!stayOnPage) {
          navigate("/invoices");
        }
        return (newInvoiceId as string) || null;
      }
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setCreating(false);
    }
    return null;
  };

  // IP-27. Emailing a NEW invoice made a sending create, which goes through
  // Stripe, so a company that cannot take charges was refused before anything
  // was saved. Such a company now sends as the edit screen does: save a draft
  // (the form becomes its edit screen, IP-23), then the email dialog and
  // send_portal_email. A company that can take charges keeps the Stripe
  // invoice; see src/lib/invoice-send-route.ts for the open product question.
  const sendNewInvoiceByEmail = async () => {
    if (newInvoiceSendRoute(tenant) === "stripe_invoice") {
      await handleSave(true);
      return;
    }
    const id = await handleSave(false, true);
    if (id) setEmailDialogOpen(true);
  };

  // Delete is only for the owner's draft that never took or started taking
  // money. A draft that has been charged is issued, so it reads as sent here.
  // Anything else is voided from the invoice page, which keeps the record. The
  // server re-checks, including payments rows this screen cannot see.
  const canDeleteInvoice = !!editId && !!editData && isAdmin && invoiceDeleteBlocker(editData) === null;

  const handleDelete = async () => {
    if (!editId) return;
    try {
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "delete", invoice_id: editId },
      });
      if (error || data?.error) {
        throw new Error(await extractEdgeFunctionError(error, data));
      }
      toast({ title: "Invoice deleted" });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      // Deleting a job's last invoice puts the job back to Complete, so the job
      // screens must not keep showing the cached Invoiced for five minutes.
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      if (editData?.job_id) {
        queryClient.invalidateQueries({ queryKey: ["job-detail", editData.job_id] });
        queryClient.invalidateQueries({ queryKey: ["job-invoices", editData.job_id] });
      }
      navigate("/invoices");
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
      // A refused delete usually means this screen is stale (a payment was
      // recorded since it loaded), so reload the invoice, which hides Delete.
      queryClient.invalidateQueries({ queryKey: ["invoice-edit", editId] });
    }
  };

  const formatDollars = (val: number) =>
    `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const invoiceNumber = editData
    ? String(editData.invoice_number || editId?.slice(0, 6).toUpperCase())
    : "New";

  // Reusable inline client picker (search list + create new) used in popovers / modals.
  const renderClientList = (onPicked?: () => void) => {
    const search = clientSearch.toLowerCase();
    const filtered = customers.filter((c: any) =>
      c.name.toLowerCase().includes(search) ||
      (c.phone || "").includes(search) ||
      (c.email || "").toLowerCase().includes(search)
    );
    return filtered.length === 0 ? (
      <div className="px-4 py-8 text-center text-sm text-muted-foreground">No clients found</div>
    ) : (
      filtered.map((c: any) => (
        <button
          key={c.id}
          onClick={() => {
            setSelectedCustomerId(c.id);
            setSelectedLocationId("");
            setShowClientPicker(false);
            onPicked?.();
          }}
          className="w-full flex items-center gap-3 px-4 py-3 hover:bg-muted/60 transition-colors border-b border-border last:border-b-0 text-left"
        >
          <div className="h-9 w-9 rounded-full bg-muted flex items-center justify-center shrink-0">
            <User className="h-4 w-4 text-muted-foreground" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-[15px] font-semibold text-foreground truncate">{c.name}</p>
            <p className="text-[13px] text-muted-foreground truncate">
              {c.property_count} {c.property_count === 1 ? "property" : "properties"}
              {c.phone ? ` · ${c.phone}` : ""}
            </p>
          </div>
        </button>
      ))
    );
  };

  // IP-51. Why a later invoice from the job opens without the quote. Plain
  // copy, no line: the office decides what this invoice bills.
  const jobPrefillNoticeBlock = jobPrefillNotice ? (
    <div role="note" className="rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground space-y-1">
      <p>
        This job already has {jobPrefillNotice.invoiceCount} {jobPrefillNotice.invoiceCount === 1 ? "invoice" : "invoices"}, so{" "}
        {jobPrefillNotice.fromQuote ? "the quote's lines, deposit and discount were" : "the job's estimate was"} not copied. Add
        what this invoice bills.
      </p>
      {jobPrefillNotice.depositCents > 0 && (
        <p>
          The quote's {formatDollars(toDollars(jobPrefillNotice.depositCents))} deposit is credited only on the job's first
          invoice. If it is not on that invoice, apply it here by hand.
        </p>
      )}
    </div>
  ) : null;

  // IP-56. The quote's add-ons, for one the customer accepted after the quote
  // was sent. Shown on every invoice from the job, a later one included: an
  // add-on accepted after the first invoice is exactly what the next one bills.
  // Adding one is the office's click, and never brings back the deposit or the
  // discount.
  const addOnOffers =
    jobData && prepopulated ? unbilledQuoteAddOns(jobData.quoteAddOns, jobData.jobInvoices, lineItems) : [];
  const quoteAddOnsCard =
    addOnOffers.length > 0 ? (
      <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
        <p className="text-sm font-semibold text-foreground">Optional add-ons on the quote</p>
        <ul className="divide-y divide-border">
          {addOnOffers.map((addOn, idx) => (
            <li key={idx} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 text-sm text-foreground">
                <span className="break-words">{addOn.description}</span>
                <span className="text-muted-foreground">
                  {" · "}
                  {addOn.quantity !== 1 ? `${addOn.quantity} × ` : ""}
                  {formatDollars(addOn.unit_amount)}
                </span>
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 h-9"
                disabled={addOn.alreadyOn !== null}
                onClick={() =>
                  setLineItems((prev) => [
                    ...prev,
                    { description: addOn.description, detailDescription: "", quantity: addOn.quantity, unit_amount: addOn.unit_amount },
                  ])
                }
              >
                {addOn.alreadyOn === "invoice" ? "Already billed" : addOn.alreadyOn === "form" ? "On this invoice" : "Add"}
              </Button>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  // ── MOBILE INVOICE FORM (Jobber-style) ──
  const mobileForm = (
    <div className="lg:hidden min-h-screen mobile-keyboard-safe-page bg-card pb-[calc(9rem+env(safe-area-inset-bottom)+var(--keyboard-inset-height))]">
      {/* Header bar */}
      <div className="sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center justify-between pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="flex items-center gap-3">
          <button onClick={() => editId ? navigate(`/invoices/${editId}`) : navigate(-1)} className="p-1">
            <X className="h-5 w-5 text-foreground" />
          </button>
          <span className="font-display text-lg font-bold text-heading tracking-normal">
            {editId ? "Edit Invoice" : "New Invoice"}
          </span>
        </div>
        {canDeleteInvoice && (
          <button
            onClick={() => {
              if (deleteConfirm) { handleDelete(); } else { setDeleteConfirm(true); setTimeout(() => setDeleteConfirm(false), 3000); }
            }}
            className="text-sm text-destructive font-medium"
          >
            {deleteConfirm ? "Confirm?" : "Delete"}
          </button>
        )}
      </div>

      {/* Accent bar */}
      

      {/* Billed to section */}
      <div className="px-4 pt-5 pb-5">
        <p className="text-sm font-medium text-muted-foreground mb-3">Billed to <span className="text-destructive">*</span></p>
        {selectedCustomer ? (
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[15px] font-semibold text-foreground">{selectedCustomer.name}</p>
              <p className="text-[13px] text-muted-foreground">
                {selectedCustomer.phone || "No phone"}
                {selectedCustomer.email ? ` · ${selectedCustomer.email}` : ""}
              </p>
              {selectedLocation && (
                <p className="text-[13px] text-muted-foreground mt-0.5">{selectedLocation.address}</p>
              )}
            </div>
            <button onClick={() => setShowClientPicker(true)} className="text-sm text-primary font-medium">Change</button>
          </div>
        ) : (
          <button
            onClick={() => setShowClientPicker(true)}
            className="w-full flex items-center justify-center gap-2 border border-border rounded-lg py-3.5 text-sm font-medium text-primary"
          >
            <Search className="h-4 w-4" /> Select Existing Client
          </button>
        )}
      </div>

      {/* Accent bar */}
      

      {/* Overview section */}
      <div className="px-4 pt-5 pb-5">
        <p className="text-sm font-medium text-muted-foreground mb-4">Overview</p>
        <div className="space-y-3">
          {/* Invoice title - floating label style */}
          <label className="block border border-border rounded-lg px-4 py-2.5 cursor-text">
            <span className="block text-[11px] text-muted-foreground mb-0.5">Invoice title</span>
            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="For Services Rendered"
              className="border-0 p-0 h-7 text-sm shadow-none focus-visible:ring-0 bg-transparent"
            />
          </label>

          {/* Location */}
          {locations.length > 0 && (
            <div className="border border-border rounded-lg px-4 py-3">
              <p className="text-[11px] text-muted-foreground mb-0.5">
                {selectedLocationIds.length > 1 ? "Properties" : "Property"}
              </p>
              <Popover>
                <PopoverTrigger asChild>
                  <button className="w-full text-left text-sm flex items-center justify-between gap-2">
                    <span className={cn(selectedLocationIds.length === 0 && "text-muted-foreground")}>
                      {selectedLocationIds.length === 0
                        ? "Select properties"
                        : selectedLocationIds.length === 1
                        ? locations.find((l: any) => l.id === selectedLocationIds[0])?.name ||
                          locations.find((l: any) => l.id === selectedLocationIds[0])?.address ||
                          "1 property"
                        : `${selectedLocationIds.length} properties selected`}
                    </span>
                    <ChevronDown className="h-4 w-4 text-muted-foreground" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-1 max-h-72 overflow-y-auto" align="start">
                  {locations.map((l: any) => (
                    <label
                      key={l.id}
                      className="flex items-start gap-2 px-2 py-2 rounded hover:bg-muted cursor-pointer"
                    >
                      <Checkbox
                        checked={selectedLocationIds.includes(l.id)}
                        onCheckedChange={() => toggleLocationId(l.id)}
                        className="mt-0.5"
                      />
                      <span className="text-sm leading-tight">
                        <span className="font-medium">{l.name}</span>
                        {l.address && <span className="text-muted-foreground"> — {l.address}</span>}
                      </span>
                    </label>
                  ))}
                </PopoverContent>
              </Popover>
            </div>
          )}

          {/* Payment due */}
          <div className="border border-border rounded-lg px-4 py-3">
            <p className="text-[11px] text-muted-foreground mb-0.5">Payment due</p>
            <Select value={paymentDue} onValueChange={handlePaymentDueChange}>
              <SelectTrigger className="border-0 p-0 h-auto shadow-none text-sm focus:ring-0 bg-transparent [&>svg]:text-foreground">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="upon_receipt">Upon receipt</SelectItem>
                <SelectItem value="net_15">Net 15</SelectItem>
                <SelectItem value="net_30">Net 30</SelectItem>
                <SelectItem value="net_60">Net 60</SelectItem>
                <SelectItem value="custom">Custom Date</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {paymentDue === "custom" && (
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="h-12 text-sm rounded-lg" />
          )}

          {/* Subscription enrollment invite (internal-only) */}
          <div className="flex items-center justify-between py-2 border-t border-border">
            <div className="pr-3">
              <p className="text-sm text-foreground">Invite client to enroll in monthly subscription</p>
              <p className="text-[12px] text-muted-foreground">
                {selectedLocationIds.length === 0
                  ? "Select a property to use its monthly rate"
                  : monthlyEnrollTotal > 0
                    ? `${formatDollars(monthlyEnrollTotal)}/mo from ${selectedLocationIds.length} ${selectedLocationIds.length === 1 ? "property" : "properties"}`
                    : "Selected property has no monthly rate set"}
              </p>
            </div>
            <Switch
              checked={enrollSubscription}
              onCheckedChange={setEnrollSubscription}
              disabled={selectedLocationIds.length === 0 || monthlyEnrollTotal <= 0}
            />
          </div>
        </div>
      </div>

      {/* Accent bar */}
      

      {/* Product / Service */}
      <div className="px-4 pt-5 pb-2">
        <p className="text-sm font-medium text-muted-foreground mb-2">Product / Service</p>
        <div className="flex items-center justify-between py-3">
          <h3 className="text-[15px] font-bold text-foreground">Line items <span className="text-destructive">*</span></h3>
          <button onClick={() => setAddLineItemOpen(true)} className="p-1">
            <Plus className="h-5 w-5 text-primary" />
          </button>
        </div>

        {jobPrefillNoticeBlock && <div className="pb-3">{jobPrefillNoticeBlock}</div>}

        {lineItems.length === 0 ? (
          <p className="text-sm text-muted-foreground pb-2">No line items added yet</p>
        ) : (
          lineItems.map((li, idx) => {
            const lineName = li.description.includes(" — ") ? li.description.split(" — ")[0] : li.description;
            const lineDesc = li.description.includes(" — ") ? li.description.split(" — ").slice(1).join(" — ") : li.detailDescription;
            return (
              <div key={idx} className="py-3 border-t border-border">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-foreground leading-snug">{lineName}</p>
                    {lineDesc && (
                      <p className="text-sm text-muted-foreground mt-0.5 leading-relaxed">{lineDesc}</p>
                    )}
                    <div className="flex items-center justify-between mt-1.5">
                      <span className="text-sm text-muted-foreground">{li.quantity} × {formatDollars(li.unit_amount)}</span>
                      <span className="text-sm font-semibold text-foreground">{formatDollars(li.quantity * li.unit_amount)}</span>
                    </div>
                  </div>
                  <button onClick={() => removeLineItem(idx)} className="h-11 w-11 md:h-auto md:w-auto md:p-1 mt-0.5 text-muted-foreground hover:text-destructive flex items-center justify-center shrink-0">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })
        )}
        {quoteAddOnsCard && <div className="pt-3">{quoteAddOnsCard}</div>}
        <LineItemPickerSheet
          open={addLineItemOpen}
          onOpenChange={setAddLineItemOpen}
          onItemsSelected={(items) => {
            setLineItems((prev) => [...prev, ...items]);
          }}
        />
      </div>

      {/* Accent bar */}
      

      {/* Totals */}
      <div className="px-4 py-4 space-y-3">
        <div className="flex justify-between text-[15px]">
          <span className="font-bold text-foreground">Subtotal</span>
          <span className="text-foreground">{formatDollars(chargesSubtotal)}</span>
        </div>
        <div className="flex justify-between text-[15px]">
          <span className="text-foreground">Discount</span>
          {showDiscount ? (
            <div className="flex items-center gap-2">
              <Select value={discountType} onValueChange={(v) => setDiscountType(v as "percent" | "dollar")}>
                <SelectTrigger className="h-8 w-16 text-xs border-border">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="dollar">$</SelectItem>
                  <SelectItem value="percent">%</SelectItem>
                </SelectContent>
              </Select>
              {discountType === "percent" ? (
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  value={discountValue || ""}
                  onChange={(e) => setDiscountValue(toNumber(e.target.value, 0))}
                  className="h-8 w-20 text-sm text-right"
                />
              ) : (
                <MoneyInput
                  valueCents={toCents(discountValue)}
                  onChangeCents={(c) => setDiscountValue(toDollars(c))}
                  className="h-8 w-24 text-sm text-right"
                />
              )}
              <button onClick={() => { setShowDiscount(false); setDiscountValue(0); }} className="text-muted-foreground hover:text-destructive">
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button onClick={() => setShowDiscount(true)} className="text-primary font-semibold text-[15px]">Add</button>
          )}
        </div>
        {showDiscount && discountDollars > 0 && (
          <div className="flex justify-between text-[13px] text-muted-foreground pl-4">
            <span />
            <span>-{formatDollars(discountDollars)}</span>
          </div>
        )}
        <div className="flex justify-between text-[15px]">
          <span className="text-foreground">Tax</span>
          {showTax ? (
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={0}
                max={100}
                step="0.5"
                value={taxRate || ""}
                onChange={(e) => setTaxRate(toNumber(e.target.value, 0))}
                className="h-8 w-20 text-sm text-right"
              />
              <span className="text-sm text-muted-foreground">%</span>
              <button onClick={() => { setShowTax(false); setTaxRate(0); }} className="text-muted-foreground hover:text-destructive">
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button onClick={() => setShowTax(true)} className="text-primary font-semibold text-[15px]">Add</button>
          )}
        </div>
        {showTax && taxDollars > 0 && (
          <div className="flex justify-between text-[13px] text-muted-foreground pl-4">
            <span />
            <span>+{formatDollars(taxDollars)}</span>
          </div>
        )}
        {/* The job's deposit credit comes off after tax (XC-03). */}
        {creditsDollars < 0 && (
          <div className="flex justify-between text-[15px]">
            <span className="text-foreground">Deposit already paid</span>
            <span className="text-foreground">-{formatDollars(-creditsDollars)}</span>
          </div>
        )}
        <div className="flex justify-between text-[15px]">
          <span className="text-foreground">Deposit</span>
          {showDeposit ? (
            <div className="flex items-center gap-2">
              <MoneyInput
                valueCents={toCents(depositAmount)}
                onChangeCents={(c) => setDepositAmount(toDollars(c))}
                className="h-8 w-24 text-sm text-right"
              />
              <button onClick={() => { setShowDeposit(false); setDepositAmount(0); }} className="text-muted-foreground hover:text-destructive">
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button onClick={() => setShowDeposit(true)} className="text-primary font-semibold text-[15px]">Add</button>
          )}
        </div>
      </div>

      {/* Total bar */}
      <div className="bg-muted/30 px-4 py-3 flex justify-between items-center">
        <span className="text-[15px] font-bold text-primary">Total</span>
        <span className="text-[15px] font-bold text-foreground">{formatDollars(total)}</span>
      </div>

      {/* Payment settings */}
      <div className="px-4 py-5">
        <h3 className="text-[15px] font-bold text-foreground mb-1">Invoice payment settings</h3>
        <p className="text-[13px] text-muted-foreground mb-4">Updating payment options on this invoice won't change your default payment preferences</p>
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm text-foreground">Accept card payments</span>
            <Switch checked={acceptCard} onCheckedChange={setAcceptCard} />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-foreground">Accept bank payments (ACH)</span>
            <Switch checked={acceptACH} onCheckedChange={setAcceptACH} />
          </div>
          <div className="flex items-start justify-between pt-2 border-t border-border">
            <div className="pr-3">
              <p className="text-sm text-foreground">Invite client to enroll in monthly subscription</p>
              <p className="text-[12px] text-muted-foreground">
                {selectedLocationIds.length === 0
                  ? "Select a property to use its monthly rate"
                  : monthlyEnrollTotal > 0
                    ? `${formatDollars(monthlyEnrollTotal)}/mo — client enrolls card or ACH, auto-charged on the due date`
                    : "Selected property has no monthly rate set"}
              </p>
            </div>
            <Switch
              checked={enrollSubscription}
              onCheckedChange={setEnrollSubscription}
              disabled={selectedLocationIds.length === 0 || monthlyEnrollTotal <= 0}
            />
          </div>
        </div>
      </div>

      {/* Client message */}
      <div className="border-t border-border px-4">
        <button onClick={() => setClientMessageOpen(!clientMessageOpen)} className="w-full flex items-center justify-between py-4">
          <span className="text-[15px] font-bold text-foreground">Client message</span>
          {clientMessageOpen ? <ChevronDown className="h-5 w-5 text-muted-foreground" /> : <Plus className="h-5 w-5 text-primary" />}
        </button>
        {clientMessageOpen && (
          <div className="pb-4">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Add a message for the client..." className="min-h-[80px] resize-y text-sm rounded-lg" />
          </div>
        )}
      </div>

      {/* Accent bar */}
      

      {/* Contract / Disclaimer */}
      <div className="px-4">
        <button onClick={() => setContractOpen(!contractOpen)} className="w-full flex items-center justify-between py-4">
          <span className="text-[15px] font-bold text-foreground">Contract / Disclaimer</span>
          <ChevronRight className={cn("h-5 w-5 text-primary transition-transform", contractOpen && "rotate-90")} />
        </button>
        {contractOpen && (
          <div className="pb-4">
            <Textarea value={contractText} onChange={(e) => { setContractText(e.target.value); setContractOrigin("typed"); }} className="min-h-[120px] resize-y text-sm rounded-lg" />
          </div>
        )}
      </div>

      {/* Sticky bottom bar */}
      <div className={cn(
        "fixed left-0 right-0 mobile-keyboard-safe-footer bg-card border-t border-border z-20 pb-[env(safe-area-inset-bottom)]",
        keyboardVisible && "hidden"
      )}>
        <div className="px-4 py-3 space-y-2">
          {editId ? (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button disabled={creating} className="w-full h-12 text-[15px] font-bold bg-primary text-primary-foreground rounded-lg gap-2">
                    {creating && <Loader2 className="h-4 w-4 animate-spin" />}
                    Update And...
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="center" className="w-[calc(100vw-2rem)]">
                  <DropdownMenuItem onClick={() => { handleSave(false, true).then((id) => { if (id) setEmailDialogOpen(true); }); }}>
                    <Mail className="h-4 w-4 mr-2" /> Send as Email
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => { handleSave(false, true).then((id) => { if (id) { setSavedInvoiceId(id); setSmsDialogOpen(true); } }); }}>
                    <MessageSquare className="h-4 w-4 mr-2" /> Send as Text Message
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <button onClick={() => handleSave(false)} disabled={creating} className="w-full text-center text-sm font-semibold text-primary py-1">Save</button>
            </>
          ) : (
            <>
              <Button onClick={() => void sendNewInvoiceByEmail()} disabled={creating} className="w-full h-12 text-[15px] font-bold text-primary-foreground rounded-lg bg-primary">
                {creating && <Loader2 className="h-4 w-4 animate-spin" />}
                Review and Send
              </Button>
              <button onClick={() => handleSave(false)} disabled={creating} className="w-full text-center text-sm font-semibold text-primary py-1">Save</button>
            </>
          )}
        </div>
      </div>


      {/* Mobile client picker modal */}
      {showClientPicker && (
        <div className="fixed inset-0 z-50 overflow-y-auto mobile-keyboard-safe-page bg-card pb-[calc(1.5rem+env(safe-area-inset-bottom)+var(--keyboard-inset-height))]">
          <div className="sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center gap-3">
            <button onClick={() => setShowClientPicker(false)} className="p-1">
              <X className="h-5 w-5 text-foreground" />
            </button>
            <span className="text-lg font-bold text-foreground">Select Client</span>
          </div>
          <div className="px-4 pt-4 pb-20">
            <div className="flex items-center gap-3 mb-4">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input placeholder="Search clients..." value={clientSearch} onChange={(e) => setClientSearch(e.target.value)} className="pl-9 h-11" />
              </div>
              <Button onClick={() => { setShowClientPicker(false); setShowNewClient(true); }} size="sm" className="bg-primary text-primary-foreground h-11 px-4 gap-1.5 shrink-0">
                <UserPlus className="h-4 w-4" /> New
              </Button>
            </div>
            <div className="mobile-keyboard-safe-list border border-border rounded-xl overflow-hidden overflow-y-auto">
              {renderClientList()}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  // ── DESKTOP INVOICE FORM (Jobber-style) ──
  const desktopForm = (
    <div className="hidden lg:block min-h-screen bg-background pb-32">
      <div className="w-full px-8 py-6">
        {/* Page title */}
        <div className="flex items-center gap-3 mb-5">
          <div className="h-9 w-9 rounded-lg bg-primary flex items-center justify-center">
            <ReceiptTextIcon className="h-5 w-5 text-white" />
          </div>
          <h1 className="font-display text-[26px] font-bold text-heading tracking-normal">
            {editId ? `Invoice #${invoiceNumber}` : "New Invoice"}
          </h1>
        </div>

        {/* Header card */}
        <div className="bg-card rounded-lg border border-border shadow-low overflow-hidden">
          <div className="p-6 space-y-5">
            {/* Subject (floating label, full width) */}
            <div className="relative">
              <Label className="absolute left-3 top-1.5 text-[11px] font-semibold text-muted-foreground pointer-events-none z-10">
                Subject
              </Label>
              <Input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="For Services Rendered"
                className="h-14 pt-6 pb-2 text-[15px] font-medium"
              />
            </div>

            {/* Two-column: client picker (left) | detail rows (right) */}
            <div className="grid grid-cols-2 gap-8">
              {/* Left: client */}
              <div className="space-y-2">
                <div className="relative">
                  <Label className="absolute left-3 top-1.5 text-[11px] font-semibold text-muted-foreground pointer-events-none z-10">
                    Select a client <span className="text-destructive">*</span>
                  </Label>
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        className={cn(
                          "w-full h-14 pt-6 pb-2 px-3 text-left text-[15px] font-medium rounded-md border bg-background",
                          selectedCustomer ? "border-input text-foreground" : "border-input text-muted-foreground"
                        )}
                      >
                        {selectedCustomer?.name || "Select a client"}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
                      <div className="p-3 border-b border-border">
                        <div className="relative">
                          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                          <Input
                            placeholder="Search clients..."
                            value={clientSearch}
                            onChange={(e) => setClientSearch(e.target.value)}
                            className="pl-9 h-10"
                          />
                        </div>
                      </div>
                      <div className="max-h-[320px] overflow-y-auto">
                        {renderClientList()}
                      </div>
                      <button
                        onClick={() => setShowNewClient(true)}
                        className="w-full flex items-center gap-2 px-4 py-3 border-t border-border text-sm font-semibold text-primary hover:bg-muted/60"
                      >
                        <Plus className="h-4 w-4" /> Create new client
                      </button>
                    </PopoverContent>
                  </Popover>
                </div>
                {!selectedCustomer && (
                  <p className="flex items-center gap-1.5 text-[13px] text-destructive font-medium">
                    <X className="h-3.5 w-3.5" /> Client is required
                  </p>
                )}
              </div>

              {/* Right: detail rows */}
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm font-semibold text-foreground">Invoice #</span>
                  <Input value={invoiceNumber} disabled className="h-10 max-w-[260px] text-sm" />
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm font-semibold text-foreground">Issued date</span>
                  <span className="text-sm font-semibold text-primary underline cursor-default">
                    Date Sent
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm font-semibold text-foreground">Payment terms</span>
                  <Select value={paymentDue} onValueChange={handlePaymentDueChange}>
                    <SelectTrigger className="h-10 max-w-[260px] w-full text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="upon_receipt">Due upon receipt</SelectItem>
                      <SelectItem value="net_15">Net 15</SelectItem>
                      <SelectItem value="net_30">Net 30</SelectItem>
                      <SelectItem value="net_60">Net 60</SelectItem>
                      <SelectItem value="custom">Custom Date</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {paymentDue === "custom" && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-sm font-semibold text-foreground">Due date</span>
                    <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="h-10 max-w-[260px] text-sm" />
                  </div>
                )}
                {locations.length > 0 && (
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-sm font-semibold text-foreground">
                      {selectedLocationIds.length > 1 ? "Properties" : "Property"}
                    </span>
                    <Popover>
                      <PopoverTrigger asChild>
                        <button className="h-10 max-w-[260px] w-full px-3 rounded-md border border-input bg-background text-sm font-medium text-primary flex items-center justify-between gap-1">
                          {selectedLocationIds.length === 0
                            ? "Select properties"
                            : `${selectedLocationIds.length} selected`}
                          <ChevronDown className="h-3.5 w-3.5" />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent className="w-72 p-1 max-h-72 overflow-y-auto" align="end">
                        {locations.map((l: any) => (
                          <label key={l.id} className="flex items-start gap-2 px-2 py-2 rounded hover:bg-muted cursor-pointer">
                            <Checkbox
                              checked={selectedLocationIds.includes(l.id)}
                              onCheckedChange={() => toggleLocationId(l.id)}
                              className="mt-0.5"
                            />
                            <span className="text-sm leading-tight">
                              <span className="font-medium">{l.name}</span>
                              {l.address && <span className="text-muted-foreground"> — {l.address}</span>}
                            </span>
                          </label>
                        ))}
                      </PopoverContent>
                    </Popover>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Spacer */}
        <div className="h-6" />

        {/* Product / Service card */}
        <div className="bg-card rounded-lg border border-border shadow-low overflow-hidden">
          <div className="p-6">
            <h2 className="font-display text-lg font-bold text-heading tracking-normal mb-4">Product / Service</h2>

            {jobPrefillNoticeBlock && <div className="mb-4">{jobPrefillNoticeBlock}</div>}

            {lineItems.length === 0 && (
              <p className="text-sm text-muted-foreground mb-4">No line items yet. Add your first one below.</p>
            )}

            <div className="divide-y divide-border">
              {lineItems.map((li, idx) => (
                <div key={idx} className={`group relative space-y-3 ${idx === 0 ? "pb-6" : "py-6"}`}>
                  {/* Row 1: Name | Qty | Unit price | Total */}
                  <div className="grid grid-cols-[1fr_90px_120px_120px] gap-3">
                    <div className="relative">
                      <Label className="absolute left-3 top-1.5 text-[11px] font-semibold text-muted-foreground pointer-events-none z-10">
                        Name
                      </Label>
                      <InlineProductPicker
                        value={li.description}
                        onChange={(val) => updateLineItem(idx, "description", val)}
                        onProductSelect={(product) => {
                          updateLineItem(idx, "description", product.name);
                          updateLineItem(idx, "detailDescription", product.description || "");
                          updateLineItem(idx, "unit_amount", productPrice(product));
                        }}
                        placeholder=""
                        className="h-14 pt-6 pb-2 text-[15px] font-medium"
                      />
                    </div>
                    <div className="relative">
                      <Label className="absolute left-3 top-1.5 text-[11px] font-semibold text-muted-foreground pointer-events-none z-10">
                        Quantity
                      </Label>
                      <Input
                        type="number"
                        min={1}
                        value={li.quantity}
                        onChange={(e) => updateLineItem(idx, "quantity", Math.max(1, parseInt(e.target.value) || 1))}
                        className="h-14 pt-6 pb-2 text-[15px]"
                      />
                    </div>
                    <div className="relative">
                      <Label className="absolute left-3 top-1.5 text-[11px] font-semibold text-muted-foreground pointer-events-none z-10">
                        Unit price
                      </Label>
                      <MoneyInput
                        valueCents={toCents(li.unit_amount)}
                        onChangeCents={(c) => updateLineItem(idx, "unit_amount", toDollars(c))}
                        className="h-14 pt-6 pb-2 text-[15px]"
                      />
                    </div>
                    <div className="relative">
                      <Label className="absolute left-3 top-1.5 text-[11px] font-semibold text-muted-foreground pointer-events-none z-10">
                        Total
                      </Label>
                      <div className="h-14 pt-6 pb-2 px-3 rounded-md border border-input bg-muted/40 text-[15px] font-semibold text-foreground">
                        {formatDollars(li.quantity * li.unit_amount)}
                      </div>
                    </div>
                  </div>

                  {/* Row 2: Description (floating label, full width) */}
                  <div className="relative">
                    <Label className="absolute left-3 top-1.5 text-[11px] font-semibold text-muted-foreground pointer-events-none z-10">
                      Description
                    </Label>
                    <Textarea
                      value={li.detailDescription}
                      onChange={(e) => updateLineItem(idx, "detailDescription", e.target.value)}
                      placeholder=""
                      className="min-h-[120px] pt-6 pb-2 text-[15px] resize-y"
                    />
                  </div>

                  {/* Delete */}
                  <button
                    onClick={() => removeLineItem(idx)}
                    disabled={lineItems.length === 1}
                    className="absolute top-0 right-0 h-7 w-7 rounded-full bg-card border border-border text-muted-foreground hover:text-destructive hover:border-destructive disabled:opacity-20 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center shadow-sm"
                    aria-label="Remove line item"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="pt-4">
              <Button onClick={addLineItem} className="h-10 gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90 font-semibold px-5">
                <Plus className="h-4 w-4" /> Add Line Item
              </Button>
            </div>

            {quoteAddOnsCard && <div className="pt-4">{quoteAddOnsCard}</div>}
          </div>
        </div>

        {/* Spacer */}
        <div className="h-6" />

        {/* Remaining sections card */}
        <div className="bg-card rounded-lg border border-border shadow-sm overflow-hidden">

          {/* Client view + Totals */}
          <div className="px-6 py-6 border-b border-border">
            <div className="grid grid-cols-2 gap-8">
              <div className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">Client view</span>
                <button onClick={() => setClientPreviewOpen(true)} className="text-primary font-medium">Preview</button>
                <span className="text-muted-foreground">·</span>
                <button onClick={() => setSelectedCustomerId("")} className="text-primary font-medium">Change</button>
              </div>
              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="text-foreground">{formatDollars(chargesSubtotal)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Discount</span>
                  {showDiscount ? (
                    <div className="flex items-center gap-2">
                      <Select value={discountType} onValueChange={(v) => setDiscountType(v as "percent" | "dollar")}>
                        <SelectTrigger className="h-7 w-14 text-xs border-border">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="dollar">$</SelectItem>
                          <SelectItem value="percent">%</SelectItem>
                        </SelectContent>
                      </Select>
                      {discountType === "percent" ? (
                        <Input
                          type="number"
                          min={0}
                          max={100}
                          step="0.5"
                          value={discountValue || ""}
                          onChange={(e) => setDiscountValue(toNumber(e.target.value, 0))}
                          className="h-7 w-20 text-sm text-right"
                        />
                      ) : (
                        <MoneyInput
                          valueCents={toCents(discountValue)}
                          onChangeCents={(c) => setDiscountValue(toDollars(c))}
                          className="h-7 w-24 text-sm text-right"
                        />
                      )}
                      <button onClick={() => { setShowDiscount(false); setDiscountValue(0); }} className="text-muted-foreground hover:text-destructive">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button onClick={() => setShowDiscount(true)} className="text-primary font-medium">Add Discount</button>
                  )}
                </div>
                {showDiscount && discountDollars > 0 && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span />
                    <span>-{formatDollars(discountDollars)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Tax</span>
                  {showTax ? (
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        step="0.5"
                        value={taxRate || ""}
                        onChange={(e) => setTaxRate(toNumber(e.target.value, 0))}
                        className="h-7 w-20 text-sm text-right"
                      />
                      <span className="text-xs text-muted-foreground">%</span>
                      <button onClick={() => { setShowTax(false); setTaxRate(0); }} className="text-muted-foreground hover:text-destructive">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button onClick={() => setShowTax(true)} className="text-primary font-medium">Add Tax</button>
                  )}
                </div>
                {showTax && taxDollars > 0 && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span />
                    <span>+{formatDollars(taxDollars)}</span>
                  </div>
                )}
                {/* The job's deposit credit comes off after tax (XC-03). */}
                {creditsDollars < 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Deposit already paid</span>
                    <span className="text-foreground">-{formatDollars(-creditsDollars)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm pt-2 border-t border-border">
                  <span className="font-bold text-foreground">Total</span>
                  <span className="font-bold text-foreground">{formatDollars(total)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Deposits</span>
                  {showDeposit ? (
                    <div className="flex items-center gap-2">
                      <MoneyInput
                        valueCents={toCents(depositAmount)}
                        onChangeCents={(c) => setDepositAmount(toDollars(c))}
                        className="h-7 w-24 text-sm text-right"
                      />
                      <button onClick={() => { setShowDeposit(false); setDepositAmount(0); }} className="text-muted-foreground hover:text-destructive">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button onClick={() => setShowDeposit(true)} className="text-primary font-medium">Add Deposit</button>
                  )}
                </div>
                {depositAmount > 0 && (
                  <div className="flex justify-between text-sm pt-1">
                    <span className="font-semibold text-foreground">Amount Due</span>
                    <span className="font-semibold text-foreground">{formatDollars(total)}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Payment settings */}
          <div className="px-6 py-6 border-b border-border">
            <h3 className="text-sm font-bold text-foreground mb-1">Invoice Payment Settings</h3>
            <p className="text-xs text-muted-foreground mb-5">
              Updating payment options on this invoice won't change your{" "}
              <span>default payment preferences</span>
            </p>
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-sm text-foreground">Accept card payments</span>
                <Switch checked={acceptCard} onCheckedChange={setAcceptCard} />
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-foreground">Accept bank payments (ACH)</span>
                <Switch checked={acceptACH} onCheckedChange={setAcceptACH} />
              </div>
              <div className="flex items-start justify-between pt-2 border-t border-border">
                <div className="pr-3">
                  <p className="text-sm text-foreground">Invite client to enroll in monthly subscription</p>
                  <p className="text-xs text-muted-foreground">
                    {selectedLocationIds.length === 0
                      ? "Select a property to use its monthly rate"
                      : monthlyEnrollTotal > 0
                        ? `${formatDollars(monthlyEnrollTotal)}/mo — client enrolls card or ACH, auto-charged on the due date`
                        : "Selected property has no monthly rate set"}
                  </p>
                </div>
                <Switch
                  checked={enrollSubscription}
                  onCheckedChange={setEnrollSubscription}
                  disabled={selectedLocationIds.length === 0 || monthlyEnrollTotal <= 0}
                />
              </div>
            </div>
          </div>

          {/* Client message */}
          <div className="px-6 py-6 border-b border-border">
            <h3 className="text-sm font-bold text-foreground mb-3">Client message</h3>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add a message for the client..."
              className="min-h-[80px] resize-y text-sm"
            />
          </div>

          {/* Contract / Disclaimer */}
          <div className="px-6 py-6 border-b border-border">
            <h3 className="text-sm font-bold text-foreground mb-3">Contract / Disclaimer</h3>
            <Textarea
              value={contractText}
              onChange={(e) => { setContractText(e.target.value); setContractOrigin("typed"); }}
              className="min-h-[100px] resize-y text-sm"
            />
          </div>

          {/* Internal notes */}
          <div className="px-6 py-6 bg-muted/20 rounded-b-lg">
            <h3 className="text-sm font-bold text-foreground mb-1">Internal notes</h3>
            <p className="text-xs text-muted-foreground mb-3">Internal notes will only be seen by your team</p>
            <Textarea
              value={internalNotes}
              onChange={(e) => setInternalNotes(e.target.value)}
              placeholder="Note details"
              className="min-h-[80px] resize-y text-sm"
            />
          </div>
        </div>

      </div>

      {/* Sticky bottom action bar */}
      <div className={cn(
        "fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-0 left-0 right-0 bg-card border-t border-border z-30 shadow-[0_-4px_12px_-4px_hsl(var(--foreground)/0.06)]",
        keyboardVisible && "hidden"
      )}>
        <div className="w-full px-8 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {canDeleteInvoice && (
              <button
                onClick={() => {
                  if (deleteConfirm) { handleDelete(); } else { setDeleteConfirm(true); setTimeout(() => setDeleteConfirm(false), 3000); }
                }}
                className="text-sm text-destructive font-semibold px-4 py-2 rounded-md hover:bg-destructive/10 transition-colors"
              >
                {deleteConfirm ? "Confirm Delete?" : "Delete"}
              </button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => editId ? navigate(`/invoices/${editId}`) : navigate(-1)}
              className="text-sm font-semibold text-foreground hover:text-primary px-5 py-2.5 rounded-md transition-colors"
            >
              Cancel
            </button>
            <div className="flex items-stretch rounded-md overflow-hidden shadow-sm">
              <Button
                onClick={() => handleSave(false)}
                disabled={creating}
                className="h-11 px-6 bg-primary text-primary-foreground hover:bg-primary/90 rounded-r-none border-r border-primary-foreground/20 font-semibold"
              >
                {creating && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Save Invoice
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    disabled={creating}
                    className="h-11 px-3 bg-primary text-primary-foreground hover:bg-primary/90 rounded-l-none"
                    aria-label="More save options"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => {
                    if (editId) {
                      handleSave(false, true).then((id) => { if (id) setEmailDialogOpen(true); });
                    } else {
                      void sendNewInvoiceByEmail();
                    }
                  }}>
                    <Mail className="h-4 w-4 mr-2" /> Save and Send as Email
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => {
                    // New or not, the invoice is saved as a draft first; a new
                    // one becomes its edit screen, which mounts the dialog (IP-23).
                    handleSave(false, true).then((id) => { if (id) { setSavedInvoiceId(id); setSmsDialogOpen(true); } });
                  }}>
                    <MessageSquare className="h-4 w-4 mr-2" /> Save and Send as Text
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </div>
      </div>

    </div>
  );

  // The send dialogs mount once, here. Both layouts stay mounted (lg:hidden and
  // hidden lg:block), and a Radix dialog portals out of its hidden parent, so
  // when each layout carried its own copy one click opened two stacked email
  // dialogs, and two text dialogs (IP-32).
  //
  // The email tells the customer what is still owed, as the invoice page does,
  // not the full total of a part-paid invoice. amount_paid is in cents.
  const emailBalanceCents = Math.max(0, Math.round(total * 100) - Number(editData?.amount_paid ?? 0));
  const sendDialogs = editId && selectedCustomer ? (
    <>
      <InvoiceEmailDialog
        open={emailDialogOpen}
        onOpenChange={setEmailDialogOpen}
        onSend={async ({ subject, body }) => {
          try {
            // send_portal_email, NOT finalize.
            //
            // `finalize` never sent anything. On a draft with no Stripe
            // invoice it just wrote status='sent' and returned — so the
            // office saw "Invoice sent", the invoice went to Sent, and the
            // customer was never contacted. Being told you have billed
            // someone when you have not is the worst failure this screen can
            // produce, because nobody goes looking for it.
            //
            // send_portal_email mints the portal link, marks the invoice
            // sent, and actually dispatches the email — and now carries the
            // subject and message the office composed instead of discarding
            // them.
            const { data, error } = await supabase.functions.invoke("manage-invoices", {
              body: {
                action: "send_portal_email",
                invoice_id: editId,
                custom_subject: subject || undefined,
                custom_message: body || undefined,
              },
            });
            // invoke throws on function/HTTP errors, but a 200 body with
            // {error} still means the send failed — check both.
            if (error || (data as any)?.error) {
              throw new Error(await extractEdgeFunctionError(error, data));
            }
            toast({ title: "Invoice sent", description: `Emailed to ${selectedCustomer.email}` });
            queryClient.invalidateQueries({ queryKey: ["invoice", editId] });
            navigate(`/invoices/${editId}`);
          } catch (err: any) {
            toast({ title: "Invoice saved, but sending failed", description: err.message, variant: "destructive" });
          }
        }}
        customerName={selectedCustomer.name}
        customerEmail={selectedCustomer.email || null}
        invoiceNumber={invoiceNumber}
        companyName={company?.company_name || "Your Company"}
        companyEmail={company?.email}
        totalFormatted={formatDollars(total)}
        balanceFormatted={formatDollars(emailBalanceCents / 100)}
      />
      <InvoiceSmsDialog
        open={smsDialogOpen}
        onOpenChange={setSmsDialogOpen}
        customerName={selectedCustomer.name}
        customerPhone={selectedCustomer.phone || null}
        invoiceNumber={invoiceNumber}
        companyName={company?.company_name || "Your Company"}
        totalFormatted={formatDollars(total)}
        invoiceId={savedInvoiceId || editId || null}
        onSent={() => {
          // The texted draft is now sent, so the form must not keep editing it
          // as a draft; leave for the invoice page as the email path does (IP-43).
          const sentId = savedInvoiceId || editId;
          if (!sentId) return;
          queryClient.invalidateQueries({ queryKey: ["invoice", sentId] });
          queryClient.invalidateQueries({ queryKey: ["invoice-edit", sentId] });
          queryClient.invalidateQueries({ queryKey: ["invoices"] });
          navigate(`/invoices/${sentId}`);
        }}
      />
    </>
  ) : null;

  const previewData = {
    invoice_number: invoiceNumber,
    customers: selectedCustomer ? { name: selectedCustomer.name } : null,
    invoice_line_items: lineItems.map(li => ({
      description: li.description,
      quantity: li.quantity,
      // Integer cents — raw float math here produced fractional-cent amounts
      // (e.g. 4.1 * 100 = 409.99999…) that poisoned payment matching.
      unit_amount: Math.round(li.unit_amount * 100),
      amount: Math.round(li.quantity * li.unit_amount * 100),
    })),
    amount_due: Math.round(total * 100),
    amount_paid: 0,
    status: editData?.status || "draft",
    due_date: dueDate || null,
    issued_at: editData?.issued_at || new Date().toISOString(),
    description: subject,
    notes: notes,
    // What will print: this invoice's own contract, or the company default
    // (passed to the preview below) when it follows it.
    contract_text: contractForSave,
  };

  return (
    <>
      {mobileForm}
      {desktopForm}
      {sendDialogs}
      <ClientPreviewDialog
        open={clientPreviewOpen}
        onOpenChange={setClientPreviewOpen}
        type="invoice"
        data={previewData}
        docSettings={docSettings}
      />

      {subLinkData && (
        <SubscriptionLinkEmailDialog
          open={subLinkDialogOpen}
          onOpenChange={(o) => {
            setSubLinkDialogOpen(o);
            if (!o) navigate("/invoices");
          }}
          customerName={selectedCustomer?.name || ""}
          customerEmail={selectedCustomer?.email || null}
          locationName={subLinkData.locationName}
          checkoutLink={subLinkData.url}
          companyName={company?.company_name || ""}
          companyEmail={company?.email || null}
          emailTemplate={company?.subscription_email_template || "Hi {customer_name},\n\nHere is your secure link to enroll in monthly billing for your pool service at {location_name}:\n\n{checkout_link}\n\nClick the link above to set up your payment method."}
        />
      )}
      <NewClientDialog
        open={showNewClient}
        onOpenChange={setShowNewClient}
        onCreated={(c) => {
          queryClient.invalidateQueries({ queryKey: ["all-customers-for-invoices"] });
          setSelectedCustomerId(c.id);
          setSelectedLocationId("");
          setShowClientPicker(false);
        }}
      />
    </>
  );
}
