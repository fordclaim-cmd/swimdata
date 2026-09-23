import { RecordProvenance } from "@/components/RecordProvenance";
import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { logActivity } from "@/lib/activity-log";
import { productPrice } from "@/hooks/use-products-services";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { compressImage } from "@/lib/image-compress";
import { tenantPath } from "@/lib/storage-paths";
import { fetchRouteTechs } from "@/lib/route-techs";
import QuoteSmsDialog from "@/components/QuoteSmsDialog";
import QuoteEmailDialog from "@/components/QuoteEmailDialog";
import { StorageImage } from "@/components/StorageImage";
import { MobileLineItem } from "@/components/MobileLineItem";
import { ClientPreviewDialog } from "@/components/ClientPreviewDialog";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, Navigate } from "react-router-dom";
import {
  ArrowLeft, Send, CheckCircle2, XCircle, ArrowRightLeft, FileText, Loader2, Download,
  MessageSquare, MoreHorizontal, Mail, Copy, Eye, PenLine, Trash2, Archive, CreditCard, Pencil, Plus, X, ImageIcon, GripVertical, User
} from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { MoneyInput } from "@/components/ui/money-input";
import { QuantityInput } from "@/components/ui/quantity-input";
import { toCents, toDollars, toNumber } from "@/lib/money";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { format } from "date-fns";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import ProductServicePicker from "@/components/ProductServicePicker";
import MobileHeader from "@/components/MobileHeader";
import { DocumentCompanyHeader } from "@/components/DocumentCompanyHeader";
import { parseDateOnly } from "@/lib/date-only";
import { useCompanyIdentity } from "@/lib/company";
import { officeDepositRefusal } from "../../supabase/functions/_shared/quote-deposit-open";
import { quoteStatusDisplay } from "@/lib/quote-status";
import { insertQuoteLineRows, replaceQuoteLineItems } from "@/lib/quote-line-items";
import { removeStoredPaths } from "@/lib/storage-utils";
// The one deposit rule every reader uses, edge functions included (QT-06).
import { configuredDepositCents, requiredDepositCents } from "../../supabase/functions/_shared/quote-deposit";
import { billableQuoteLines } from "../../supabase/functions/_shared/quote-lines";
// The invoice's whole-cent line rule, so a quote line can always be invoiced (QT-30).
import { lineAmountProblem, wholeCentLineAmount } from "../../supabase/functions/_shared/line-amount";
import {
  DEPOSIT_DESCRIPTION_PREFILTER,
  depositDescriptionMatcher,
} from "../../supabase/functions/_shared/deposit-matcher";
// The paid-figure rule Collect Deposit and the edge functions apply (QT-32).
import { reconcileDepositPaid } from "../../supabase/functions/_shared/deposit-reconciliation";
import { quoteDeleteBlocker } from "@/lib/quote-delete";
import { existingJobForQuote, isSecondJobForQuote, quoteWasConverted } from "@/lib/quote-conversion";
import { quoteTotalProblem } from "@/lib/quote-totals";
import { STATUS_BADGE } from "@/lib/status-colors";
import { buildQuotePrintHtml } from "@/lib/quote-print";
import { PRINT_UNAVAILABLE_TOAST, printHtmlDocument } from "@/lib/print-document";

interface EditLineItem {
  id: string;
  name: string;
  description: string;
  quantity: number;
  unit_amount: number; // dollars
  optional: boolean;
  image_url: string | null;
  image_file: File | null;
  image_preview: string | null;
  /**
   * The catalogue row this line was priced from, or null for a free-typed line.
   * Persisted to quote_line_items.product_id, which is the ONLY route by which
   * the job page can find a line's cost — quote_line_items carries no cost
   * column, so JobDetail joins product_id -> products_services.unit_cost_cents.
   *
   * Carried through editing on purpose: handleSaveLineItems replaces every row
   * with a fresh insert, so a field that is not read in startEditLineItems and
   * written back on save is silently destroyed by the first edit.
   */
  product_id: string | null;
}

/**
 * The line's amount in cents, from its whole-cent price. A quantity can be
 * fractional (QT-30), so the amount is quantity times the rounded price, not a
 * float product rounded late. The Math.round fallback only feeds what the
 * editor shows: Save refuses a line that does not come to whole cents first.
 */
function lineCents(li: Pick<EditLineItem, "quantity" | "unit_amount">): number {
  const unit = Math.round(li.unit_amount * 100);
  return wholeCentLineAmount(li.quantity, unit) ?? Math.round(li.quantity * unit);
}

export default function QuoteDetail() {
  const { id } = useParams<{ id: string }>();
  const { isAdmin, isManager, user, companyId } = useAuth();
  const canAccess = isAdmin || isManager;
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const [acting, setActing] = useState(false);
  const [smsDialogOpen, setSmsDialogOpen] = useState(false);
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [clientPreviewOpen, setClientPreviewOpen] = useState(false);

  // Inline editing states
  const [editingTitle, setEditingTitle] = useState(false);
  const [editSubject, setEditSubject] = useState("");
  const [editingNotes, setEditingNotes] = useState(false);
  const [editNotes, setEditNotes] = useState("");
  const [editingContract, setEditingContract] = useState(false);
  const [editContract, setEditContract] = useState("");
  const [editingInternalNotes, setEditingInternalNotes] = useState(false);
  const [editInternalNotes, setEditInternalNotes] = useState("");

  // Full line items + totals editing
  const [editingLineItems, setEditingLineItems] = useState(false);
  const [editLineItems, setEditLineItems] = useState<EditLineItem[]>([]);
  const [editDiscount, setEditDiscount] = useState(0);
  const [editShowDiscount, setEditShowDiscount] = useState(false);
  const [editTaxRate, setEditTaxRate] = useState(0);
  const [editShowTax, setEditShowTax] = useState(false);
  // 'schedule' is carried, not offered: the editor cannot build a schedule, but
  // a quote saved with one keeps it across a Save that did not touch the deposit.
  const [editDepositMode, setEditDepositMode] = useState<"none" | "deposit" | "schedule">("none");
  const [editDepositType, setEditDepositType] = useState<"percent" | "flat">("percent");
  const [editDepositValue, setEditDepositValue] = useState(0);
  // A second Save while one is running read the same old lines and inserted
  // its own set beside the first, so the quote showed every line twice. The
  // ref stops a double-tap that lands before the disabled button renders; the
  // state disables Save and Cancel for the rest of the save.
  const savingLinesRef = useRef(false);
  const [savingLines, setSavingLines] = useState(false);
  const [depositDialogOpen, setDepositDialogOpen] = useState(false);
  const [dialogDepositType, setDialogDepositType] = useState<"percent" | "flat">("percent");
  const [dialogDepositValue, setDialogDepositValue] = useState(0);

  const { data: quote, isLoading } = useQuery({
    queryKey: ["quote", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("quotes")
        .select("*, customers(name, email, phone, address, city, state, zip, customer_type, business_name), locations(name, address, city, state, zip)")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data as any;
    },
    enabled: canAccess && !!id,
  });

  const { data: lineItems = [] } = useQuery({
    queryKey: ["quote-line-items", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("quote_line_items")
        .select("*")
        .eq("quote_id", id!)
        .order("sort_order");
      if (error) throw error;
      return data as any[];
    },
    enabled: !!id,
  });

  const { data: catalogProducts = [] } = useQuery({
    queryKey: ["products-services-for-line-items"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products_services").select("*").order("name");
      if (error) throw error;
      return data;
    },
    staleTime: 1000 * 60 * 5,
    enabled: canAccess,
  });

  const { data: docSettings } = useQuery({
    queryKey: ["document-settings-for-quote-detail"],
    queryFn: async () => {
      const { data, error } = await supabase.from("document_settings").select("quote_deposit_language, quote_show_qty, quote_show_unit_price, quote_show_total_cost, quote_show_totals_footer, quote_refer_as_estimate, quote_show_signature_line, style_show_company_name").maybeSingle();
      if (error) throw error;
      return data;
    },
    staleTime: 1000 * 60 * 5,
  });

  const { data: companySettings } = useQuery({
    // Not the bare ["company-settings"] key: that one holds the whole row for
    // Collect Deposit and the invoice pages, and this narrow select stored
    // under it cost Collect Deposit its card surcharge.
    queryKey: ["company-settings", "quote-email"],
    queryFn: async () => {
      const { data, error: companySettingsError } = await supabase.from("company_settings").select("company_name, email").limit(1).single();
      if (companySettingsError) throw companySettingsError;
      return data;
    },
    staleTime: 1000 * 60 * 5,
  });

  // Who this quote is FROM, for the SMS and email a homeowner receives.
  // Resolved from the tenant's own record (company_settings -> companies);
  // if neither can be read we say "us" rather than name a company, because a
  // quote branded with the wrong company is not a cosmetic defect. Note the
  // query above uses `.single()`, which THROWS for the 23 of 26 tenants that
  // have no company_settings row — another reason not to key the name off it.
  const { name: tenantName } = useCompanyIdentity();
  const quoteFromName = tenantName || "us";

  // The deposit invoices that may belong to this quote. Invoices carry no
  // quote_id, so they are found by description, exactly as Collect Deposit
  // finds them: the same key, columns and prefilter, so the two screens share
  // one cached answer.
  const { data: depositInvoices, isError: depositInvoicesFailed } = useQuery({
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

  // What has been paid towards the deposit, by the rule Collect Deposit, the
  // portal and collect-deposit use (QT-32). The ledger on the quote row alone
  // missed a paid deposit invoice whose ledger credit was lost, and kept
  // counting one that was refunded. Until the invoices are read, or if they
  // can't be, this is the ledger figure; it is only ever displayed.
  const isThisQuotesDeposit = quote ? depositDescriptionMatcher(quote.id, quote.quote_number) : () => false;
  const totalDepositPaidCents = reconcileDepositPaid(
    quote?.deposit_paid_cents,
    (depositInvoices ?? []).filter((i) => isThisQuotesDeposit(i.description)),
  ).paidCents;

  const { data: allProfiles = [] } = useQuery({
    queryKey: ["route-techs"],
    queryFn: async () => {
      return await fetchRouteTechs();
    },
    staleTime: 1000 * 60 * 5,
    enabled: canAccess,
  });

  // ─── Computed totals for edit mode ───
  // Summed from each line's own cents, so the total is exactly the lines saved.
  const editSubtotalCents = useMemo(() => editLineItems.filter(li => !li.optional).reduce((s, li) => s + lineCents(li), 0), [editLineItems]);
  const editSubtotal = editSubtotalCents / 100;
  const editDiscountCents = Math.round(editDiscount * 100);
  const editTaxAmount = Math.round((editSubtotalCents - editDiscountCents) * editTaxRate / 100);
  const editTotalCents = editSubtotalCents - editDiscountCents + editTaxAmount;

  // What was typed, NOT capped, so a deposit above the total can be shown and
  // refused here. The portal and Collect Deposit cap it, but this is the one
  // place the office can still correct it.
  const editDepositAmountCents = configuredDepositCents(
    { deposit_mode: editDepositMode, deposit_type: editDepositType, deposit_value: editDepositValue },
    editTotalCents,
  ) ?? 0;
  const editDepositExceedsTotal = editDepositMode === "deposit" && editDepositAmountCents > editTotalCents;

  if (!canAccess) return <Navigate to="/home" replace />;

  const formatCents = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  const formatDollars = (val: number) => `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["quote", id] });
    queryClient.invalidateQueries({ queryKey: ["quote-line-items", id] });
    queryClient.invalidateQueries({ queryKey: ["quote-deposit-payments", id] });
    queryClient.invalidateQueries({ queryKey: ["quote-deposit-invoices", id] });
    queryClient.invalidateQueries({ queryKey: ["quotes"] });
  };

  // Typed to the DB enum, NOT to `string`. Widening this parameter to `string`
  // is what let `updateStatus("changes_requested")` ship: PostgREST rejects it
  // with 22P02 `invalid input value for enum quote_status`, verified against the
  // live database, because the enum is
  // ('draft','sent','viewed','approved','declined','expired','converted') and
  // `changes_requested` was never added to it. See the disabled menu items below.
  const updateStatus = async (
    newStatus: Database["public"]["Enums"]["quote_status"],
    extraFields: Record<string, any> = {},
  ) => {
    setActing(true);
    try {
      const { data: changed, error } = await supabase
        .from("quotes")
        .update({ status: newStatus, ...extraFields })
        .eq("id", id!)
        // A quote that became a job must keep saying so. Approved or Archive
        // written over 'converted' turned Convert to Job back on, and one quote
        // made a second job (XC-02). The fence is in the request, not only on
        // the buttons, so a page loaded before the conversion can't do it.
        .neq("status", "converted")
        .is("converted_at", null)
        .select("id");
      if (error) throw error;
      if (!changed || changed.length === 0) {
        invalidate();
        throw new Error("This quote became a job, or you don't have permission to change it, so its status was not changed.");
      }
      toast({ title: `Quote ${newStatus}` });
      // "sent", not "created": the quote was created, and logged, by the form.
      logActivity({ action: newStatus === "sent" ? "sent" : "updated", entityType: "quote", entityId: id!, entityLabel: quote?.subject || "Quote", metadata: { status: newStatus } });
      invalidate();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setActing(false);
    }
  };

  // Inline save helpers
  const saveField = async (fields: Record<string, any>) => {
    const { error } = await supabase.from("quotes").update(fields as any).eq("id", id!);
    if (error) {
      toast({ title: "Error saving", description: error.message, variant: "destructive" });
      return false;
    }
    invalidate();
    return true;
  };

  const handleSaveTitle = async () => {
    if (await saveField({ subject: editSubject })) setEditingTitle(false);
  };

  const handleSaveNotes = async () => {
    if (await saveField({ notes: editNotes })) setEditingNotes(false);
  };

  const handleSaveContract = async () => {
    if (await saveField({ contract_text: editContract })) setEditingContract(false);
  };

  const handleSaveInternalNotes = async () => {
    if (await saveField({ internal_notes: editInternalNotes })) setEditingInternalNotes(false);
  };


  const uploadImage = async (file: File, quoteId: string, idx: number): Promise<string | null> => {
    // quote-images is tenant-fenced: without a company id the upload would be
    // rejected by storage RLS, so fail loudly instead of writing a bare path.
    if (!companyId) {
      toast({ title: "Error", description: "Image not uploaded — your account is not linked to a company yet.", variant: "destructive" });
      return null;
    }
    let body: Blob = file;
    let ext = file.name.split(".").pop() || "jpg";
    if (file.type?.startsWith("image/")) {
      try {
        body = await compressImage(file);
        ext = "jpg";
      } catch { body = file; }
    }
    const path = tenantPath(companyId, "quote-images", quoteId, `${idx}-${Date.now()}.${ext}`);
    const { error } = await supabase.storage.from("quote-images").upload(path, body, { contentType: body.type || file.type });
    if (error) return null;
    return `quote-images/${path}`;
  };

  const handleSaveLineItems = async () => {
    // A fractional quantity is kept (QT-30), but a line whose quantity times
    // price is not whole cents would be refused by manage-invoices when the job
    // is invoiced, in these same words. Refused before anything is written.
    const unbillable = editLineItems.findIndex(li => wholeCentLineAmount(li.quantity, Math.round(li.unit_amount * 100)) === null);
    if (unbillable >= 0) {
      toast({
        title: lineAmountProblem(unbillable + 1),
        description: "Change the quantity or the price so the line comes to an exact amount.",
        variant: "destructive",
      });
      return;
    }
    // A discount can take a quote to $0, never below (QT-15). The same refusal
    // as the new-quote form, before anything is uploaded or written.
    const totalProblem = quoteTotalProblem(editSubtotalCents, editDiscountCents, editTotalCents);
    if (totalProblem) {
      toast({ ...totalProblem, variant: "destructive" });
      return;
    }
    // The same refusal as the new-quote form, before anything is uploaded or
    // written. The dialog's own Save only sets the editor's state, so the
    // deposit is judged here against the total the editor will actually save.
    if (editDepositExceedsTotal) {
      toast({ title: "Deposit exceeds total", description: "The required deposit must not exceed the quote total.", variant: "destructive" });
      return;
    }
    if (savingLinesRef.current) return;
    savingLinesRef.current = true;
    setSavingLines(true);
    try {
      const uploadedNow: string[] = [];
      let uploadsFailed = 0;
      const inserts = await Promise.all(editLineItems.map(async (li, idx) => {
        let imageUrl = li.image_url;
        if (li.image_file) {
          // A failed upload keeps the photo the line already had.
          const uploaded = await uploadImage(li.image_file, id!, idx);
          if (uploaded) {
            imageUrl = uploaded;
            uploadedNow.push(uploaded);
          } else {
            uploadsFailed += 1;
          }
        }
        const desc = li.optional ? `[OPTIONAL] ${li.name}: ${li.description}` : `${li.name}: ${li.description}`;
        return {
          description: desc,
          quantity: li.quantity,
          unit_amount: Math.round(li.unit_amount * 100),
          amount: lineCents(li),
          sort_order: idx,
          // Preserved across the line replacement below. No cost is written
          // here — quote_line_items has no cost column; cost is resolved
          // downstream from products_services via this id.
          product_id: li.product_id,
          // The photo's stored path. It was computed and then left off the row,
          // so every photo added here was lost, and the replacement dropped a
          // line's existing one (QT-19).
          image_url: imageUrl,
        };
      }));
      // uploadImage has already said why when the account has no company.
      if (uploadsFailed > 0 && companyId) {
        toast({ title: "Photo not uploaded", description: "The line keeps the photo it had.", variant: "destructive" });
      }
      // The lines go first and the totals second, so a failed line write never
      // leaves totals describing lines that aren't there. The replacement
      // inserts the new rows before it removes the old ones, so a failure there
      // leaves the quote's lines as they were rather than leaving it empty.
      const { photosDropped } = await replaceQuoteLineItems(id!, inserts);
      if (photosDropped) {
        // The database has no image_url column yet: no line records the photos
        // this save uploaded, so they are removed again.
        removeStoredPaths(uploadedNow).catch(() => {});
        toast({ title: "Saved without the line photos", description: "Photos on quote lines need a database update that hasn't been applied yet." });
      }
      const { data: totalsRow, error: totalsErr } = await supabase.from("quotes").update({
        amount_total: editTotalCents,
        discount_amount: editDiscountCents,
        tax_rate: editTaxRate,
        deposit_mode: editDepositMode,
        deposit_type: editDepositType,
        deposit_value: editDepositValue,
      }).eq("id", id!).select("id");
      if (totalsErr || !totalsRow || totalsRow.length === 0) {
        // The lines are stored and the totals are not. Say exactly that, and
        // keep the editor open with what was typed so Save can be pressed again.
        invalidate();
        toast({
          title: "Lines saved, but the totals weren't",
          description: `${totalsErr?.message ?? "You don't have permission to change this quote"}. Press Save again.`,
          variant: "destructive",
        });
        return;
      }
      invalidate();
      setEditingLineItems(false);
      toast({ title: "Line items updated" });
    } catch (err: any) {
      // Refetch so the page shows what is really stored; the editor keeps the edits.
      invalidate();
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      savingLinesRef.current = false;
      setSavingLines(false);
    }
  };

  // Start editing helpers
  const startEditTitle = () => { setEditSubject(quote?.subject || ""); setEditingTitle(true); };
  const startEditNotes = () => { setEditNotes(quote?.notes || ""); setEditingNotes(true); };
  const startEditContract = () => { setEditContract(quote?.contract_text || ""); setEditingContract(true); };
  const startEditInternalNotes = () => { setEditInternalNotes(quote?.internal_notes || ""); setEditingInternalNotes(true); };
  const startEditLineItems = () => {
    // Parse line items from stored format "name: description" or "[OPTIONAL] name: description"
    setEditLineItems(lineItems.map(li => {
      let name = li.description || "";
      let description = "";
      let optional = false;
      if (name.startsWith("[OPTIONAL] ")) {
        optional = true;
        name = name.replace("[OPTIONAL] ", "");
      }
      const colonIdx = name.indexOf(": ");
      if (colonIdx > -1) {
        description = name.substring(colonIdx + 2);
        name = name.substring(0, colonIdx);
      }
      return {
        id: li.id,
        name,
        description,
        // numeric in the database, so it can arrive as a string.
        quantity: Number(li.quantity),
        unit_amount: li.unit_amount / 100, // stored as cents
        optional,
        image_url: li.image_url || null,
        image_file: null,
        image_preview: null,
        product_id: li.product_id ?? null,
      };
    }));
    // Set totals editing state from current quote
    setEditDiscount((quote?.discount_amount || 0) / 100);
    setEditShowDiscount((quote?.discount_amount || 0) > 0);
    setEditTaxRate(Number(quote?.tax_rate) || 0);
    setEditShowTax((Number(quote?.tax_rate) || 0) > 0);
    // Loaded as stored. Reading 'schedule' as 'none' made every Save on a
    // payment-schedule quote rewrite it to 'none' (QT-03).
    setEditDepositMode(quote?.deposit_mode === "deposit" || quote?.deposit_mode === "schedule" ? quote.deposit_mode : "none");
    setEditDepositType(quote?.deposit_type === "percent" ? "percent" : "flat");
    setEditDepositValue(Number(quote?.deposit_value) || 0);
    setEditingLineItems(true);
  };

  const updateEditLineItem = (idx: number, field: keyof EditLineItem, value: any) => {
    setEditLineItems(prev => prev.map((li, i) => i === idx ? { ...li, [field]: value } : li));
  };

  const addEditLineItem = () => {
    setEditLineItems(prev => [...prev, { id: crypto.randomUUID(), name: "", description: "", quantity: 1, unit_amount: 0, optional: false, image_url: null, image_file: null, image_preview: null, product_id: null }]);
  };

  const removeEditLineItem = (idx: number) => {
    if (editLineItems.length <= 1) return;
    setEditLineItems(prev => prev.filter((_, i) => i !== idx));
  };

  // The line's price is the item's price, never its cost, and the new row's id
  // goes back on the line it was created from so the job page can find the
  // item's cost once one is entered (QT-13, as on the new-quote form).
  const saveNewProduct = async (lineId: string, name: string, description: string, unitPrice: number) => {
    try {
      const { data: created, error } = await supabase
        .from("products_services")
        .insert({
          name,
          description: description || null,
          unit_price_cents: toCents(unitPrice),
          type: "service",
        })
        .select("id")
        .single();
      if (error) throw error;
      // Only while the name is unchanged: retyping it already cleared the link.
      setEditLineItems(prev => prev.map(li => li.id === lineId && li.name.trim() === name ? { ...li, product_id: created.id } : li));
      queryClient.invalidateQueries({ queryKey: ["products-services-for-line-items"] });
      toast({ title: "Saved to catalog", description: `"${name}" added.` });
    } catch (err: any) {
      toast({ title: "Error saving", description: err.message, variant: "destructive" });
    }
  };

  const handleConvertToJob = async () => {
    if (quoteWasConverted(quote)) {
      toast({ title: "Already converted", description: "This quote has already been converted to a job.", variant: "destructive" });
      return;
    }
    setActing(true);
    try {
      // The status on this page can be stale, or was overwritten before XC-02
      // fenced the status writes, so the jobs themselves are asked too.
      const existingJobId = await existingJobForQuote(quote.id);
      if (existingJobId) {
        invalidate();
        toast({ title: "Already converted", description: "This quote already has a job, so a second one was not made.", variant: "destructive" });
        return;
      }
      const { data: job, error: jobErr } = await supabase.from("jobs").insert({
        title: quote.subject || `Job from Quote`,
        description: `Converted from quote. ${quote.notes || ""}`,
        customer_id: quote.customer_id,
        property_id: quote.property_id,
        quote_id: quote.id,
        job_type: "service_call",
        status: "unscheduled",
        priority: "normal",
        estimated_cost: quote.amount_total / 100,
        created_by: user?.id,
      }).select("id").single();

      if (jobErr) {
        // Another tab converted it between the check above and this insert, and
        // the one-job-per-quote index (migration 20260917121000) refused ours.
        if (isSecondJobForQuote(jobErr)) {
          invalidate();
          toast({ title: "Already converted", description: "This quote already has a job, so a second one was not made.", variant: "destructive" });
          return;
        }
        throw jobErr;
      }
      // The job's own "created" row. This insert is how the job came to exist, and no
      // database trigger records it (JB-08). Logged before the status flip, so a failed
      // flip still leaves the job on the record.
      logActivity({ action: "created", entityType: "job", entityId: job.id, entityLabel: quote.subject || "Job from Quote", metadata: { quote_id: quote.id } });
      // Check the status flip, rows included: RLS refusing it answers with no
      // rows and no error. The job is linked either way, so a retry is refused
      // by the job check above rather than making a second one.
      const { data: flipped, error: convErr } = await supabase
        .from("quotes")
        .update({ status: "converted", converted_at: new Date().toISOString() })
        .eq("id", id!)
        .select("id");
      if (convErr || !flipped?.length) {
        toast({
          title: "Job created, but quote not marked converted",
          description: `${convErr?.message ?? "You don't have permission to change this quote"}. The job is linked to it, so converting again is refused.`,
          variant: "destructive",
        });
      } else {
        toast({ title: "Quote converted to job" });
      }
      logActivity({ action: "updated", entityType: "quote", entityId: id!, entityLabel: quote?.subject || "Quote", metadata: { converted: true } });
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      navigate(`/jobs/${job.id}`);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setActing(false);
    }
  };

  const handleCreateSimilar = async () => {
    if (!quote) return;
    setActing(true);
    try {
      // The original's lines, read now rather than taken from the page's line
      // query, whose error is not kept: a copy made while that read had failed
      // or was still loading was a priced quote with no lines (QT-16). "*" is
      // the shape that query reads. Never name image_url here until migration
      // 20260917120000 is applied: production has no such column yet (QT-19).
      const { data: sourceLines, error: srcErr } = await supabase
        .from("quote_line_items")
        .select("*")
        .eq("quote_id", quote.id)
        .order("sort_order");
      if (srcErr) throw srcErr;

      const { data: newQuote, error: qErr } = await supabase.from("quotes").insert({
        subject: `${quote.subject || "Quote"} (Copy)`,
        customer_id: quote.customer_id,
        property_id: quote.property_id,
        notes: quote.notes,
        contract_text: quote.contract_text,
        internal_notes: quote.internal_notes,
        amount_total: quote.amount_total,
        discount_amount: quote.discount_amount,
        tax_rate: quote.tax_rate,
        deposit_mode: quote.deposit_mode,
        deposit_type: quote.deposit_type,
        deposit_value: quote.deposit_value,
        status: "draft",
        created_by: user?.id,
      }).select("id").single();
      if (qErr) throw qErr;

      if (sourceLines && sourceLines.length > 0) {
        const rows = sourceLines.map((li) => ({
          description: li.description,
          quantity: li.quantity,
          unit_amount: li.unit_amount,
          amount: li.amount,
          sort_order: li.sort_order,
          // The copy is the same work priced from the same catalogue rows, so it
          // inherits the links. Dropping them here would make "Create Similar"
          // quietly produce a quote whose job can never show a cost.
          product_id: li.product_id ?? null,
          // The copy points at the same stored photo. Only when the row has one:
          // before migration 20260917120000, select("*") returns no such key.
          ...(li.image_url ? { image_url: li.image_url } : {}),
        }));
        let liErr: Error | null = null;
        try {
          await insertQuoteLineRows(newQuote.id, rows);
        } catch (err: unknown) {
          liErr = err instanceof Error ? err : new Error(String(err));
        }
        if (liErr) {
          // Take the copy back, so no '(Copy)' is left carrying the original's
          // total with no lines (QT-16).
          const { data: removed, error: removeErr } = await supabase
            .from("quotes")
            .delete()
            .eq("id", newQuote.id)
            .eq("status", "draft")
            .select("id");
          if (!removeErr && removed && removed.length > 0) throw liErr;
          // Only the owner may delete a quote, so on a manager seat the copy
          // stays (and a delete that errored may have landed). Its money is
          // cleared, and the office is taken to it and told what is missing.
          const { data: zeroed, error: zeroErr } = await supabase
            .from("quotes")
            .update({ amount_total: 0, discount_amount: 0 })
            .eq("id", newQuote.id)
            .eq("status", "draft")
            .select("id");
          queryClient.invalidateQueries({ queryKey: ["quotes"] });
          toast({
            title: "Copy saved without its lines",
            description: !zeroErr && zeroed && zeroed.length > 0
              ? `${liErr.message}. It was kept as a $0 draft; add its lines and discount on the copy, or ask the owner to delete it.`
              : `${liErr.message}. Its total couldn't be cleared either, so it still shows the original's total; fix it on the copy or ask the owner to delete it.`,
            variant: "destructive",
          });
          navigate(`/quotes/${newQuote.id}`);
          return;
        }
      }

      toast({ title: "Quote duplicated" });
      queryClient.invalidateQueries({ queryKey: ["quotes"] });
      navigate(`/quotes/${newQuote.id}`);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setActing(false);
    }
  };

  const handleDelete = async () => {
    // The database lets only the account owner delete a quote (role_fence_delete
    // on quotes, 20260827120000). Offering Delete to the quote's creator on a
    // manager seat only ever produced a refusal after the confirm (QT-28).
    if (!isAdmin) {
      toast({
        title: "Cannot delete",
        description: "Only the account owner can delete a quote.",
        variant: "destructive",
      });
      return;
    }
    if (!quote) return;
    // A quote that money or a job came from is kept, whoever asks (QT-05). The
    // row alone rules out a converted quote or one with a deposit paid; the
    // reads below catch a job, a deposit invoice or a deposit still clearing.
    const firstPass = quoteDeleteBlocker(quote);
    if (firstPass) {
      toast({ title: "Cannot delete", description: firstPass.message, variant: "destructive" });
      return;
    }
    setActing(true);
    try {
      /* soft-delete-ok: a job in the trash still points at this quote and can be restored, so it blocks the delete too */
      const { count: jobCount, error: jobsErr } = await supabase
        .from("jobs")
        .select("id", { count: "exact", head: true })
        .eq("quote_id", id!);
      // Invoices carry no quote_id; a deposit invoice is recognised by its
      // description, with the same matcher every deposit route uses. Any of
      // them counts, void or not: it is still a record of money asked for.
      const { data: depositInvoices, error: depInvErr } = await supabase
        .from("invoices")
        .select("description")
        .eq("customer_id", quote.customer_id)
        .ilike("description", DEPOSIT_DESCRIPTION_PREFILTER);
      const { data: holds, error: holdsErr } = await supabase.rpc("quote_deposit_holds_in_flight", { p_quote_id: id! });
      if (jobsErr || depInvErr || holdsErr || jobCount === null) {
        throw new Error("Could not check this quote for a deposit or a job, so it was not deleted. Try again.");
      }
      const matchesThisQuote = depositDescriptionMatcher(quote.id, quote.quote_number);
      const blocker = quoteDeleteBlocker({
        ...quote,
        jobs: jobCount,
        depositInvoices: (depositInvoices ?? []).filter((inv) => matchesThisQuote(inv.description)).length,
        depositHoldsInFlight: (holds ?? []).length,
      });
      if (blocker) {
        toast({ title: "Cannot delete", description: blocker.message, variant: "destructive" });
        return;
      }
      if (!confirm("Are you sure you want to delete this quote?")) return;

      // QUOTE FIRST, and prove it went. This used to delete the line items
      // (unchecked), then the quote (checking only `error`). An RLS-refused
      // quote delete is a ZERO-ROW SUCCESS -- {data: [], error: null} -- so a
      // user the fence turns away got "Quote deleted", the quote survived,
      // and its line items were already gone: a live quote, emptied, with a
      // green toast. Deleting the parent first with .select() means nothing
      // is touched unless the row actually came back deleted.
      //
      // The filters close the stale-page race: a quote converted or paid on
      // another screen after this page loaded is not deleted. A job or a hold
      // created in the moment since the reads above is the one case left.
      const { data: deletedQuote, error } = await supabase
        .from("quotes")
        .delete()
        .eq("id", id!)
        .neq("status", "converted")
        .is("converted_at", null)
        .eq("deposit_paid_cents", 0)
        .select("id");
      if (error) throw error;
      if (!deletedQuote || deletedQuote.length === 0) {
        invalidate();
        throw new Error("This quote changed or you don't have permission to delete it; nothing was deleted.");
      }
      const { error: lineErr } = await supabase.from("quote_line_items").delete().eq("quote_id", id!);
      if (lineErr) {
        // The quote is gone; orphaned line items are a cleanup, not a failure
        // the user can act on. Log it and carry on.
        console.error("[QuoteDetail] quote deleted but line items remain", { quoteId: id, error: lineErr });
      }
      toast({ title: "Quote deleted" });
      queryClient.invalidateQueries({ queryKey: ["quotes"] });
      navigate("/quotes");
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setActing(false);
    }
  };

  if (isLoading) return <div className="flex min-h-[50vh] items-center justify-center"><div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" /></div>;
  if (!quote) return <div className="text-center py-20 text-muted-foreground">Quote not found</div>;

  // The same map the Quotes list reads, so a viewed or declined quote is not
  // badged "Draft" here while the list calls it something else.
  const statusDisplay = quoteStatusDisplay(quote.status);
  const sc = { label: statusDisplay.label, color: STATUS_BADGE[statusDisplay.tone] };
  const isDraft = quote.status === "draft";
  // Approved, Archive and Convert to Job are all off once the quote became a job (XC-02).
  const isConverted = quoteWasConverted(quote);
  // Hidden, not just refused, on a quote that money or a job came from (QT-05),
  // and offered to the account owner only, the one role the database lets
  // delete a quote (QT-28).
  const canDeleteQuote = isAdmin && !quoteDeleteBlocker(quote);
  const depositMode = quote.deposit_mode || "none";
  // The row is read with select("*"), so the key is there exactly when the
  // held quotes.salesperson_id migration has been applied. Nothing may name the
  // column in a select or filter before then: PostgREST would refuse it.
  const hasSalespersonColumn = Object.prototype.hasOwnProperty.call(quote, "salesperson_id");
  const depositAmountCents = requiredDepositCents(quote) ?? 0;

  const quoteNumber =
    (quote as any)?.quote_number != null
      ? String((quote as any).quote_number).padStart(3, "0")
      : (id?.slice(0, 8).toUpperCase() || "");
  const docLabel = docSettings?.quote_refer_as_estimate ? "Estimate" : "Quote";

  // The printed quote is built from the same facts the page shows (QT-31): line
  // names without the "[OPTIONAL] " prefix, the document settings, the company,
  // the deposit, what has been paid and the contract. In the iOS app there is
  // no print window, so it is shared as a file instead (XC-28).
  const handlePrintPDF = async () => {
    const html = buildQuotePrintHtml({
      docLabel,
      quoteNumber,
      subject: quote.subject ?? null,
      createdAt: quote.created_at ?? null,
      companyName: tenantName || "",
      showCompanyName: docSettings?.style_show_company_name !== false,
      customer: quote.customers ?? null,
      location: quote.locations ?? null,
      lines: lineItems,
      show: {
        qty: docSettings?.quote_show_qty !== false,
        unitPrice: docSettings?.quote_show_unit_price !== false,
        lineTotal: docSettings?.quote_show_total_cost !== false,
        totalsFooter: docSettings?.quote_show_totals_footer !== false,
      },
      discountCents: Number(quote.discount_amount) || 0,
      taxRate: Number(quote.tax_rate) || 0,
      amountTotalCents: Number(quote.amount_total) || 0,
      depositMode,
      depositAmountCents,
      depositLanguage: docSettings?.quote_deposit_language ?? null,
      depositPaidCents: totalDepositPaidCents,
      notes: quote.notes ?? null,
      contractText: quote.contract_text ?? null,
    });
    const outcome = await printHtmlDocument(html, `${docLabel}-${quoteNumber}.html`);
    if (outcome === "blocked") {
      toast({
        title: "Print window blocked",
        description: "Allow pop-ups for this site, then choose Print or Save PDF again.",
        variant: "destructive",
      });
    } else if (outcome === "unavailable") {
      toast(PRINT_UNAVAILABLE_TOAST);
    }
    // "shared": the share sheet itself is the feedback.
  };

  return (
    <div className="min-h-screen bg-background pb-20">
      <MobileHeader
        title={docLabel}
        subtitle={quote?.subject || `#${quoteNumber}`}
        showBack
      />

      {/* Mobile action bar */}
      <div className="md:hidden sticky top-[calc(3.75rem+env(safe-area-inset-top))] z-40 bg-card border-b border-border px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <Badge variant="outline" className={`${sc.color} text-xs whitespace-nowrap`}>● {sc.label}</Badge>
          <div className="flex items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1 h-8 px-2.5 text-xs">
                  <MoreHorizontal className="h-4 w-4" /> More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={handleConvertToJob} disabled={acting || isConverted}>
                  <ArrowRightLeft className="h-4 w-4 mr-2" /> Convert to Job
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleCreateSimilar} disabled={acting}>
                  <Copy className="h-4 w-4 mr-2" /> Create Similar Quote
                </DropdownMenuItem>
                {/* The phone's only way to Collect Deposit (the desktop bar's
                    button is hidden here); that screen says what can still be
                    collected. Offered under the desktop button's own rule
                    (QT-02): not on a declined or archived quote. */}
                {officeDepositRefusal(quote.status) === null && (
                  <DropdownMenuItem onClick={() => navigate(`/quotes/${id}/collect-deposit`)}>
                    <CreditCard className="h-4 w-4 mr-2" /> Collect Deposit
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Send as...</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setEmailDialogOpen(true)}>
                  <Mail className="h-4 w-4 mr-2" /> Email
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setSmsDialogOpen(true)}>
                  <MessageSquare className="h-4 w-4 mr-2" /> Send Text
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Mark as...</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => updateStatus("approved", { approved_at: new Date().toISOString() })} disabled={acting || isConverted}>
                  <CheckCircle2 className="h-4 w-4 mr-2 text-emerald-600" /> Approved
                </DropdownMenuItem>
                {/*
                  DEAD UNTIL A MIGRATION LANDS. `changes_requested` is not a
                  member of the `quote_status` enum in the database -- proven
                  live: `update quotes set status='changes_requested'` returns
                  22P02 `invalid input value for enum quote_status`. Clicking
                  this only ever produced an error toast. The rest of the app
                  already treats the status as real (the chip in Quotes.tsx, the
                  re-edit gate in `isDraft`, the re-send gates in
                  send-quote-email and send-document-sms, and the RLS delete
                  policy in 20260623141112), so the fix is to ADD the enum value,
                  not to delete this feature. Left visible and disabled so the
                  gap stays obvious instead of failing at runtime.
                */}
                <DropdownMenuItem disabled>
                  <XCircle className="h-4 w-4 mr-2 text-orange-500" /> Changes Requested
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => updateStatus("expired")} disabled={acting || isConverted}>
                  <Archive className="h-4 w-4 mr-2" /> Archive
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handlePrintPDF}>
                  <Download className="h-4 w-4 mr-2" /> Print or Save PDF
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setClientPreviewOpen(true)}>
                  <Eye className="h-4 w-4 mr-2" /> View as Client
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {canDeleteQuote && (
                  <DropdownMenuItem onClick={handleDelete} disabled={acting} className="text-destructive focus:text-destructive">
                    <Trash2 className="h-4 w-4 mr-2" /> Delete
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            {isDraft ? (
              <Button
                size="sm"
                className="gap-1.5 h-9 px-4 text-sm font-semibold bg-primary text-primary-foreground"
                onClick={() => setSmsDialogOpen(true)}
                disabled={acting}
              >
                <Send className="h-4 w-4" /> Send Quote
              </Button>
            ) : quote.status === "approved" && !isConverted ? (
              <Button
                size="sm"
                className="gap-1.5 h-9 px-3 text-xs bg-primary hover:bg-primary-hover text-white"
                onClick={handleConvertToJob}
                disabled={acting || isConverted}
              >
                <ArrowRightLeft className="h-3.5 w-3.5" /> Convert to Job
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 h-9 px-3 text-xs"
                onClick={() => setSmsDialogOpen(true)}
              >
                <Send className="h-3.5 w-3.5" /> Send
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* Desktop top bar */}
      <div className="hidden md:block sticky top-0 z-10 bg-card border-b border-border px-3 md:px-6 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => navigate(-1)}>
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <Badge variant="outline" className={`${sc.color} text-xs whitespace-nowrap`}>● {sc.label}</Badge>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1 h-8 px-2.5 text-xs">
                  <MoreHorizontal className="h-4 w-4" /> More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={handleConvertToJob} disabled={acting || isConverted}>
                  <ArrowRightLeft className="h-4 w-4 mr-2" /> Convert to Job
                </DropdownMenuItem>
                <DropdownMenuItem onClick={handleCreateSimilar} disabled={acting}>
                  <Copy className="h-4 w-4 mr-2" /> Create Similar Quote
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Send as...</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => setEmailDialogOpen(true)}>
                  <Mail className="h-4 w-4 mr-2" /> Email
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setSmsDialogOpen(true)}>
                  <MessageSquare className="h-4 w-4 mr-2" /> Send Text
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">Mark as...</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => updateStatus("approved", { approved_at: new Date().toISOString() })} disabled={acting || isConverted}>
                  <CheckCircle2 className="h-4 w-4 mr-2 text-emerald-600" /> Approved
                </DropdownMenuItem>
                {/*
                  DEAD UNTIL A MIGRATION LANDS. `changes_requested` is not a
                  member of the `quote_status` enum in the database -- proven
                  live: `update quotes set status='changes_requested'` returns
                  22P02 `invalid input value for enum quote_status`. Clicking
                  this only ever produced an error toast. The rest of the app
                  already treats the status as real (the chip in Quotes.tsx, the
                  re-edit gate in `isDraft`, the re-send gates in
                  send-quote-email and send-document-sms, and the RLS delete
                  policy in 20260623141112), so the fix is to ADD the enum value,
                  not to delete this feature. Left visible and disabled so the
                  gap stays obvious instead of failing at runtime.
                */}
                <DropdownMenuItem disabled>
                  <XCircle className="h-4 w-4 mr-2 text-orange-500" /> Changes Requested
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => updateStatus("expired")} disabled={acting || isConverted}>
                  <Archive className="h-4 w-4 mr-2" /> Archive
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handlePrintPDF}>
                  <Download className="h-4 w-4 mr-2" /> Print or Save PDF
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setClientPreviewOpen(true)}>
                  <Eye className="h-4 w-4 mr-2" /> View as Client
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {canDeleteQuote && (
                  <DropdownMenuItem onClick={handleDelete} disabled={acting} className="text-destructive focus:text-destructive">
                    <Trash2 className="h-4 w-4 mr-2" /> Delete
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            {/* Only where collect-deposit would take one (QT-02): not on a
                declined or archived quote, which Mark as Approved reopens. */}
            {officeDepositRefusal(quote.status) === null && (
              <Button size="sm" className="gap-1 h-8 px-2.5 text-xs bg-primary hover:bg-primary-hover text-white"
                onClick={() => navigate(`/quotes/${id}/collect-deposit`)}>
                <CreditCard className="h-3.5 w-3.5" /> Collect D.
              </Button>
            )}
          </div>
        </div>
      </div>

      <div className="w-full px-4 md:px-6 py-6 grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-6">
        {/* Main content */}
        <div className="space-y-6">

          {/* Client card + meta */}
           <Card>
            <CardContent className="p-6">
              {/* Company header */}
              <div className="mb-4 pb-4 border-b border-border">
                <DocumentCompanyHeader />
              </div>
              {/* Job Name row */}
              <div className="flex items-center justify-between mb-4 pb-4 border-b border-border">
                <div className="flex-1">
                  <p className="text-xs text-muted-foreground mb-0.5">Job Name</p>
                  {editingTitle ? (
                    <div className="flex items-center gap-2">
                      <Input
                        value={editSubject}
                        onChange={(e) => setEditSubject(e.target.value)}
                        className="h-8 text-sm font-semibold"
                        autoFocus
                      />
                      <Button size="sm" className="h-8 px-3 text-xs" onClick={handleSaveTitle}>Save</Button>
                      <Button size="sm" variant="ghost" className="h-8 px-3 text-xs" onClick={() => setEditingTitle(false)}>Cancel</Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-foreground">{quote.subject || `Untitled ${docLabel}`}</span>
                      {isDraft && (
                        <Button variant="ghost" size="icon" className="h-11 w-11 md:h-7 md:w-7 text-muted-foreground hover:text-foreground" onClick={startEditTitle}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  {quote.customers?.customer_type === "commercial" && quote.customers?.business_name && (
                    <p className="text-sm font-medium text-muted-foreground">{quote.customers.business_name}</p>
                  )}
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-primary cursor-pointer hover:underline" onClick={() => navigate(`/customer/${quote.customer_id}`)}>{quote.customers?.name}</span>
                    <span className="inline-block w-2 h-2 rounded-full bg-primary" />
                  </div>
                  <p className="text-sm text-muted-foreground">Property Address</p>
                  {quote.locations && (
                    <p className="text-sm text-foreground">
                      {quote.locations.address}
                      {quote.locations.city && <>, {quote.locations.city}, {quote.locations.state} {quote.locations.zip}</>}
                    </p>
                  )}
                  {quote.customers?.phone && <p className="text-sm text-foreground mt-2">{quote.customers.phone}</p>}
                  {quote.customers?.email && <p className="text-sm text-primary underline">{quote.customers.email}</p>}
                </div>
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">{docLabel} #</span>
                    <span className="font-medium">{quoteNumber}</span>
                  </div>
                  {/* Sales person. It used to show and save quotes.created_by, which
                      is who saved the quote: the Quotes list filters "Created by"
                      on it, so picking a sales person rewrote the creator and moved
                      the quote in that filter (QT-29). It has its own column,
                      salesperson_id, and the row is offered only once the row
                      carries it, i.e. once migration 20260923120000 is applied. */}
                  {hasSalespersonColumn && (
                    <div className="flex justify-between items-center">
                      <span className="text-muted-foreground">Sales person</span>
                      {isDraft ? (
                        <Select
                          value={quote.salesperson_id || ""}
                          onValueChange={async (val) => {
                            await saveField({ salesperson_id: val });
                          }}
                        >
                          <SelectTrigger className="w-[180px] h-7 text-sm border-none shadow-none px-0 justify-end">
                            <SelectValue placeholder="Assign">
                              {(() => {
                                const p = allProfiles.find((p: any) => p.user_id === quote.salesperson_id);
                                if (!p) return "Assign";
                                return (
                                  <span className="flex items-center gap-1.5">
                                    <Avatar className="h-4 w-4">
                                      <AvatarFallback className="text-[8px] bg-primary/10 text-primary">
                                        {p.full_name?.split(" ").map((n: string) => n[0]).join("").slice(0, 2)}
                                      </AvatarFallback>
                                    </Avatar>
                                    {p.full_name}
                                  </span>
                                );
                              })()}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {allProfiles.map((p: any) => (
                              <SelectItem key={p.user_id} value={p.user_id}>
                                <span className="flex items-center gap-2">
                                  <Avatar className="h-5 w-5">
                                    <AvatarFallback className="text-[10px] bg-primary/10 text-primary">
                                      {p.full_name?.split(" ").map((n: string) => n[0]).join("").slice(0, 2)}
                                    </AvatarFallback>
                                  </Avatar>
                                  {p.full_name}
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <span className="flex items-center gap-1.5">
                          {(() => {
                            const p = allProfiles.find((p: any) => p.user_id === quote.salesperson_id);
                            if (!p) return <span className="text-muted-foreground">—</span>;
                            return (
                              <>
                                <Avatar className="h-4 w-4">
                                  <AvatarFallback className="text-[8px] bg-primary/10 text-primary">
                                    {p.full_name?.split(" ").map((n: string) => n[0]).join("").slice(0, 2)}
                                  </AvatarFallback>
                                </Avatar>
                                <span className="font-medium">{p.full_name}</span>
                              </>
                            );
                          })()}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Created</span>
                    <span>{format(new Date(quote.created_at), "MMM dd, yyyy")}</span>
                  </div>
                  {quote.sent_at && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Sent</span>
                      <span>{format(new Date(quote.sent_at), "MMM dd, yyyy")}</span>
                    </div>
                  )}
                  {/* Written by client-portal when the homeowner opens or declines
                      the quote. They are what tells the office whether to follow
                      up, so they sit beside Sent rather than only in the timeline. */}
                  {quote.viewed_at && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Viewed</span>
                      <span>{format(new Date(quote.viewed_at), "MMM dd, yyyy")}</span>
                    </div>
                  )}
                  {quote.declined_at && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Declined</span>
                      <span>{format(new Date(quote.declined_at), "MMM dd, yyyy")}</span>
                    </div>
                  )}
                  {quote.decline_reason && (
                    <p className="text-sm text-destructive whitespace-pre-wrap">Reason: {quote.decline_reason}</p>
                  )}
                  {!editingLineItems && depositMode === "deposit" && depositAmountCents > 0 && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Required Deposit</span>
                      <span className="font-semibold">{formatCents(depositAmountCents)}</span>
                    </div>
                  )}
                  {!editingLineItems && totalDepositPaidCents > 0 && (
                    <div className="flex justify-between">
                      <span className="text-emerald-600 font-medium">Deposit Paid</span>
                      <span className="font-semibold text-emerald-600">{formatCents(totalDepositPaidCents)}</span>
                    </div>
                  )}
                  {!editingLineItems && depositMode === "deposit" && depositAmountCents > 0 && totalDepositPaidCents > 0 && totalDepositPaidCents < depositAmountCents && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Deposit Remaining</span>
                      <span className="font-semibold">{formatCents(depositAmountCents - totalDepositPaidCents)}</span>
                    </div>
                  )}
                  {!editingLineItems && depositInvoicesFailed && (depositMode === "deposit" || totalDepositPaidCents > 0) && (
                    <p className="text-xs text-muted-foreground">Deposit invoices couldn't be checked; this may be out of date.</p>
                  )}
                  {quote.valid_until && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Valid Until</span>
                      <span>{format(parseDateOnly(quote.valid_until), "MMM dd, yyyy")}</span>
                    </div>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Line Items */}
          <Card>
            <CardContent className="p-0">
              <div className="px-6 py-4 border-b border-border flex items-center justify-between">
                <h3 className="font-bold text-foreground">Product / Service</h3>
                {isDraft && !editingLineItems && (
                  <Button variant="ghost" size="icon" className="h-11 w-11 md:h-7 md:w-7 text-muted-foreground hover:text-foreground" onClick={startEditLineItems}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                )}
              </div>

              {editingLineItems ? (
                <div className="p-6 space-y-6">
                  {/* Editable line items - Jobber style */}
                  {editLineItems.map((li, idx) => (
                    <EditableLineItemRow
                      key={li.id}
                      item={li}
                      index={idx}
                      isOnly={editLineItems.length === 1}
                      onUpdate={(field, value) => updateEditLineItem(idx, field, value)}
                      onRemove={() => removeEditLineItem(idx)}
                      products={catalogProducts}
                      onSaveNewProduct={saveNewProduct}
                    />
                  ))}

                  {/* Add buttons */}
                  <div className="flex gap-3">
                    <Button type="button" onClick={addEditLineItem} className="gap-1.5 bg-primary hover:bg-primary/90 text-primary-foreground">
                      <Plus className="h-3.5 w-3.5" /> Add Line Item
                    </Button>
                    <ProductServicePicker
                      onSelect={(product) => {
                        setEditLineItems(prev => [...prev, {
                          id: crypto.randomUUID(),
                          name: product.name,
                          description: product.description || "",
                          quantity: 1,
                          unit_amount: productPrice(product),
                          optional: false,
                          image_url: null,
                          image_file: null,
                          image_preview: null,
                          // Priced from the catalogue, so record WHICH catalogue row.
                          product_id: product.id,
                        }]);
                      }}
                    />
                    {/* No "Add Text": a quote line is always priced (quantity > 0),
                        so it only added another priced line. Free text belongs
                        in the client message or the contract (QT-27). */}
                  </div>

                  {/* Totals area */}
                  <Separator />
                  <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-6">
                    <div className="text-sm text-muted-foreground flex items-center gap-2">
                      <Eye className="h-4 w-4" /> Client view <button type="button" onClick={() => setClientPreviewOpen(true)} className="text-primary underline text-xs font-medium">Change</button>
                    </div>
                    <div className="w-full md:w-80 space-y-3">
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">Subtotal</span>
                        <span className="text-foreground font-medium">{formatDollars(editSubtotal)}</span>
                      </div>

                      <div className="flex justify-between text-sm items-center">
                        <span className="text-muted-foreground">Discount</span>
                        {editShowDiscount ? (
                          <div className="w-28">
                            <MoneyInput
                              valueCents={toCents(editDiscount)}
                              onChangeCents={c => setEditDiscount(toDollars(c))}
                              className="h-8 text-xs text-right"
                            />
                          </div>
                        ) : (
                          <button onClick={() => setEditShowDiscount(true)} className="text-primary underline text-xs font-medium">Add Discount</button>
                        )}
                      </div>
                      {editDiscountCents > editSubtotalCents && (
                        <p className="text-destructive text-xs flex items-center gap-1 justify-end">
                          ⚠ Discount must not exceed subtotal
                        </p>
                      )}

                      <div className="flex justify-between text-sm items-center">
                        <span className="text-muted-foreground">Tax</span>
                        {editShowTax ? (
                          <div className="relative w-20">
                            <Input type="number" min={0} max={100} step="0.5" value={editTaxRate || ""} onChange={e => setEditTaxRate(toNumber(e.target.value, 0))} className="h-8 text-xs text-right" />
                            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                          </div>
                        ) : (
                          <button onClick={() => setEditShowTax(true)} className="text-primary underline text-xs font-medium">Add Tax</button>
                        )}
                      </div>

                      {editShowTax && editTaxRate > 0 && (
                        <div className="flex justify-between text-sm">
                          <span className="text-muted-foreground">Tax amount</span>
                          <span className="text-foreground">{formatDollars(editTaxAmount / 100)}</span>
                        </div>
                      )}

                      <Separator />
                      <div className="flex justify-between text-sm font-bold">
                        <span className="text-foreground">Total</span>
                        <span className="text-foreground">{formatDollars(editTotalCents / 100)}</span>
                      </div>

                      {/* Deposit */}
                      <Separator />
                      {editDepositMode === "deposit" && editDepositValue > 0 ? (
                        <div className="flex items-center justify-between">
                          <button onClick={() => { setDialogDepositType(editDepositType); setDialogDepositValue(editDepositValue); setDepositDialogOpen(true); }} className="text-primary underline text-sm font-medium">
                            Required Deposit
                          </button>
                          <div className="flex items-center gap-2">
                            <span className="text-foreground font-medium text-sm">{formatDollars(editDepositAmountCents / 100)}</span>
                            <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive hover:text-destructive" onClick={() => { setEditDepositMode("none"); setEditDepositValue(0); }}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      ) : (
                        // Named for what the dialog sets. It said "or Payment
                        // Schedule", and the dialog has never had one.
                        <button onClick={() => { setDialogDepositType("percent"); setDialogDepositValue(0); setDepositDialogOpen(true); }} className="text-primary underline text-xs font-medium">
                          Add Deposit
                        </button>
                      )}
                      {editDepositExceedsTotal && (
                        <p className="text-destructive text-xs flex items-center gap-1 justify-end">
                          ⚠ Deposit must not exceed total
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Cancel / Save */}
                  <Separator />
                  <div className="flex items-center justify-end gap-3">
                    <Button variant="outline" onClick={() => setEditingLineItems(false)} disabled={savingLines}>Cancel</Button>
                    <Button onClick={handleSaveLineItems} disabled={savingLines} className="bg-primary hover:bg-primary/90 text-primary-foreground">Save</Button>
                  </div>
                </div>
              ) : (
                <>
                  {isMobile ? (
                    <div className="px-4">
                      {lineItems.map(li => {
                        let rawDesc = li.description || "";
                        const isOptional = rawDesc.startsWith("[OPTIONAL] ");
                        if (isOptional) rawDesc = rawDesc.replace("[OPTIONAL] ", "");
                        const colonIdx = rawDesc.indexOf(": ");
                        const itemName = colonIdx > -1 ? rawDesc.slice(0, colonIdx) : rawDesc;
                        const itemDesc = colonIdx > -1 ? rawDesc.slice(colonIdx + 2) : "";
                        return (
                          <MobileLineItem
                            key={li.id}
                            name={itemName}
                            description={itemDesc}
                            quantity={li.quantity}
                            unitAmount={li.unit_amount}
                            totalAmount={li.amount}
                            imageUrl={li.image_url}
                            isOptional={isOptional}
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-muted/30">
                          <TableHead className="w-[40%]">Line Item</TableHead>
                          <TableHead className="w-[15%]"></TableHead>
                          {(docSettings?.quote_show_qty !== false) && <TableHead className="text-center w-[15%]">Quantity</TableHead>}
                          {(docSettings?.quote_show_unit_price !== false) && <TableHead className="text-right w-[15%]">Unit Price</TableHead>}
                          {(docSettings?.quote_show_total_cost !== false) && <TableHead className="text-right w-[15%]">Total</TableHead>}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {lineItems.map(li => {
                          let rawDesc = li.description || "";
                          const isOptional = rawDesc.startsWith("[OPTIONAL] ");
                          if (isOptional) rawDesc = rawDesc.replace("[OPTIONAL] ", "");
                          const colonIdx = rawDesc.indexOf(": ");
                          const itemName = colonIdx > -1 ? rawDesc.slice(0, colonIdx) : rawDesc;
                          const itemDesc = colonIdx > -1 ? rawDesc.slice(colonIdx + 2) : "";
                          return (
                            <TableRow key={li.id} className="border-b border-border">
                              <TableCell className="py-4 align-top">
                                <p className="font-bold text-foreground">{itemName}</p>
                                {itemDesc && <p className="text-sm text-muted-foreground mt-1">{itemDesc}</p>}
                                {isOptional && <Badge variant="outline" className="mt-1 text-[10px]">Optional</Badge>}
                              </TableCell>
                              <TableCell className="py-4 align-top">
                                {li.image_url && (
                                  <StorageImage storedPath={li.image_url} className="h-24 w-24 rounded-md object-cover" />
                                )}
                              </TableCell>
                              {(docSettings?.quote_show_qty !== false) && <TableCell className="text-center py-4 align-top">{li.quantity}</TableCell>}
                              {(docSettings?.quote_show_unit_price !== false) && <TableCell className="text-right py-4 align-top">{formatCents(li.unit_amount)}</TableCell>}
                              {(docSettings?.quote_show_total_cost !== false) && <TableCell className="text-right py-4 align-top font-semibold">{formatCents(li.amount)}</TableCell>}
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                  {(docSettings?.quote_show_totals_footer !== false) && (
                  <div className="px-4 md:px-6 py-4 border-t border-border">
                    <div className="flex flex-col md:items-end gap-1.5">
                      <div className="flex justify-between w-full md:w-48 text-sm">
                        <span className="text-muted-foreground">Subtotal</span>
                        {/* Optional add-ons are listed but are not in amount_total,
                            so they are not in the subtotal either (QT-24). */}
                        <span>{formatCents(billableQuoteLines(lineItems).reduce((s, li) => s + li.amount, 0))}</span>
                      </div>
                      {quote.discount_amount > 0 && (
                        <div className="flex justify-between w-full md:w-48 text-sm">
                          <span className="text-muted-foreground">Discount</span>
                          <span className="text-destructive">-{formatCents(quote.discount_amount)}</span>
                        </div>
                      )}
                      {quote.tax_rate > 0 && (
                        <div className="flex justify-between w-full md:w-48 text-sm">
                          <span className="text-muted-foreground">Tax ({quote.tax_rate}%)</span>
                          <span>{formatCents(Math.round((quote.amount_total) * Number(quote.tax_rate) / (100 + Number(quote.tax_rate))))}</span>
                        </div>
                      )}
                      <Separator className="w-full md:w-48" />
                      <div className="flex justify-between w-full md:w-48 text-sm font-bold">
                        <span>Total</span>
                        <span>{formatCents(quote.amount_total)}</span>
                      </div>
                      {depositMode === "deposit" && depositAmountCents > 0 && (
                        <div className="flex justify-between w-full md:w-48 text-sm text-primary font-medium mt-1">
                          <span>Required Deposit</span>
                          <span>{formatCents(depositAmountCents)}</span>
                        </div>
                      )}
                      {depositMode === "deposit" && depositAmountCents > 0 && docSettings?.quote_deposit_language && (
                        <p className="text-xs text-muted-foreground mt-1 w-full md:w-48 whitespace-pre-wrap">
                          {docSettings.quote_deposit_language.replace(/\{\{DEPOSIT_AMOUNT\}\}/gi, formatCents(depositAmountCents))}
                        </p>
                      )}
                      {totalDepositPaidCents > 0 && (
                        <div className="flex justify-between w-full md:w-48 text-sm font-medium mt-1 text-emerald-600">
                          <span>Deposit Paid</span>
                          <span>{formatCents(totalDepositPaidCents)}</span>
                        </div>
                      )}
                      {depositMode === "deposit" && depositAmountCents > 0 && totalDepositPaidCents > 0 && totalDepositPaidCents < depositAmountCents && (
                        <div className="flex justify-between w-full md:w-48 text-sm font-medium text-muted-foreground">
                          <span>Remaining</span>
                          <span>{formatCents(depositAmountCents - totalDepositPaidCents)}</span>
                        </div>
                      )}
                      {depositMode === "deposit" && depositAmountCents > 0 && totalDepositPaidCents >= depositAmountCents && (
                        <div className="flex justify-between w-full md:w-48 text-sm font-medium text-emerald-600">
                          <span>✓ Deposit Complete</span>
                        </div>
                      )}
                    </div>
                  </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>

          {/* Client Message / Notes */}
          <Card>
            <CardContent className="p-5 md:p-6">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-bold text-foreground">Client Message</h3>
                {isDraft && !editingNotes && (
                  <Button variant="ghost" size="icon" className="h-11 w-11 md:h-7 md:w-7 text-muted-foreground hover:text-foreground" onClick={startEditNotes}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
              {editingNotes ? (
                <div className="space-y-3">
                  <Textarea value={editNotes} onChange={(e) => setEditNotes(e.target.value)} rows={4} autoFocus />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setEditingNotes(false)}>Cancel</Button>
                    <Button size="sm" onClick={handleSaveNotes}>Save</Button>
                  </div>
                </div>
              ) : (
                quote.notes
                  ? <p className="text-sm text-muted-foreground whitespace-pre-wrap">{quote.notes}</p>
                  : <p className="text-sm text-muted-foreground italic">No client message. Click edit to add one.</p>
              )}
            </CardContent>
          </Card>

          {/* Contract / Disclaimer */}
          <Card>
            <CardContent className="p-5 md:p-6">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-bold text-foreground">Contract / Disclaimer</h3>
                {isDraft && !editingContract && (
                  <Button variant="ghost" size="icon" className="h-11 w-11 md:h-7 md:w-7 text-muted-foreground hover:text-foreground" onClick={startEditContract}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
              {editingContract ? (
                <div className="space-y-3">
                  <Textarea value={editContract} onChange={(e) => setEditContract(e.target.value)} rows={4} autoFocus />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setEditingContract(false)}>Cancel</Button>
                    <Button size="sm" onClick={handleSaveContract}>Save</Button>
                  </div>
                </div>
              ) : (
                quote.contract_text
                  ? <p className="text-sm text-muted-foreground whitespace-pre-wrap">{quote.contract_text}</p>
                  : <p className="text-sm text-muted-foreground italic">No contract text. Click edit to add one.</p>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right sidebar */}
        <div className="space-y-4">
          {/* Deposit Payment Settings */}
          {!editingLineItems && depositMode === "deposit" && depositAmountCents > 0 && (
            <Card>
              <CardContent className="p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="font-semibold text-sm text-foreground">Deposit payment settings</h3>
                  {isDraft && (
                    <Button variant="ghost" size="icon" className="h-11 w-11 md:h-7 md:w-7 text-muted-foreground hover:text-foreground" onClick={startEditLineItems}>
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
                <div className="space-y-2.5 text-sm">
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">Card (Credit/Debit)</span>
                    <Badge variant="secondary" className="bg-emerald-100 text-emerald-800 text-xs">ON</Badge>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">Bank (ACH)</span>
                    <Badge variant="secondary" className="bg-emerald-100 text-emerald-800 text-xs">ON</Badge>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">Require payment method on file</span>
                    <Badge variant="outline" className="text-xs">OFF</Badge>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Deposit Payments Recorded */}
          {totalDepositPaidCents > 0 && (
            <Card>
              <CardContent className="p-4">
                <h3 className="font-semibold text-sm text-foreground mb-3 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  Deposit Payments
                </h3>
                <div className="space-y-2.5">
                  <div className="flex justify-between text-sm font-semibold">
                    <span>Total Deposited</span>
                    <span className="text-emerald-600">{formatCents(totalDepositPaidCents)}</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardContent className="p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-semibold text-sm text-foreground">Notes</h3>
                {!editingInternalNotes && (
                  <Button variant="ghost" size="icon" className="h-11 w-11 md:h-7 md:w-7 text-muted-foreground hover:text-foreground" onClick={startEditInternalNotes}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
              {editingInternalNotes ? (
                <div className="space-y-3">
                  <Textarea value={editInternalNotes} onChange={(e) => setEditInternalNotes(e.target.value)} rows={4} placeholder="Leave an internal note..." autoFocus />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setEditingInternalNotes(false)}>Cancel</Button>
                    <Button size="sm" onClick={handleSaveInternalNotes}>Save</Button>
                  </div>
                </div>
              ) : quote.internal_notes ? (
                <p className="text-sm text-muted-foreground whitespace-pre-wrap">{quote.internal_notes}</p>
              ) : (
                <div className="text-center py-6 text-muted-foreground">
                  <div className="mx-auto w-10 h-10 border-2 border-dashed border-border rounded-lg flex items-center justify-center mb-2">
                    <FileText className="h-4 w-4" />
                  </div>
                  <p className="text-xs">Leave an internal note for yourself or a team member</p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Timeline */}
          <Card>
            <CardContent className="p-4">
              <h3 className="font-semibold text-sm text-foreground mb-3">Timeline</h3>
              <div className="space-y-2 text-xs text-muted-foreground">
                <p>Created: {format(new Date(quote.created_at), "MMM d, yyyy h:mm a")}</p>
                {quote.sent_at && <p>Sent: {format(new Date(quote.sent_at), "MMM d, yyyy h:mm a")}</p>}
                {quote.viewed_at && <p>Viewed: {format(new Date(quote.viewed_at), "MMM d, yyyy h:mm a")}</p>}
                {quote.approved_at && <p className="text-emerald-600">Approved: {format(new Date(quote.approved_at), "MMM d, yyyy h:mm a")}</p>}
                {/* declined_at, not rejected_at: the portal writes the former and
                    nothing writes the latter. The reason is shown once, above. */}
                {quote.declined_at && <p className="text-destructive">Declined: {format(new Date(quote.declined_at), "MMM d, yyyy h:mm a")}</p>}
                {quote.converted_at && <p className="text-primary">Converted: {format(new Date(quote.converted_at), "MMM d, yyyy h:mm a")}</p>}
                <RecordProvenance record={quote as any} createdLabel="Created" />
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <ClientPreviewDialog
        open={clientPreviewOpen}
        onOpenChange={setClientPreviewOpen}
        type="quote"
        data={{ ...quote, line_items: lineItems }}
        docSettings={docSettings}
      />

      <QuoteSmsDialog
        open={smsDialogOpen}
        onOpenChange={setSmsDialogOpen}
        customerName={quote.customers?.name || "Customer"}
        customerPhone={quote.customers?.phone || null}
        quoteNumber={quoteNumber}
        quoteId={quote.id}
        companyName={quoteFromName}
        onSent={async () => {
          if (quote?.status === "draft") {
            await updateStatus("sent", { sent_at: new Date().toISOString() });
          }
        }}
      />

      <QuoteEmailDialog
        // QuoteEmailDialog seeds its subject and body with `useState(...)`, so
        // it latches whatever `companyName` was on its FIRST render and never
        // updates. The name arrives a beat after mount, so without this remount
        // the homeowner's email keeps the placeholder forever — which is how
        // "Florida's Best Pools" used to end up signed at the bottom of another
        // tenant's quote even after that tenant's own name had loaded. The
        // dialog is still closed when the name resolves, so nothing typed is lost.
        key={quoteFromName}
        open={emailDialogOpen}
        onOpenChange={setEmailDialogOpen}
        onSend={async ({ subject, message, sendCopy }) => {
          const { data, error } = await supabase.functions.invoke("send-quote-email", {
            body: {
              quote_id: id,
              subject,
              message,
              send_copy: sendCopy,
              origin: window.location.origin,
            },
          });
          if (error || (data as any)?.error) {
            const msg = (data as any)?.error || error?.message || "Could not send email";
            toast({ title: "Email not sent", description: msg, variant: "destructive" });
            throw new Error(msg);
          }
          toast({ title: `Quote emailed to ${(data as any)?.recipient || "client"}` });
          queryClient.invalidateQueries({ queryKey: ["quote", id] });
        }}
        customerName={quote.customers?.name || "Customer"}
        customerEmail={quote.customers?.email || null}
        quoteNumber={quoteNumber}
        companyName={quoteFromName}
        // No fallback address: QuoteEmailDialog drops the "get in touch with
        // us at ..." clause when this is null. Sending a homeowner another
        // company's inbox is worse than omitting the sentence.
        companyEmail={companySettings?.email?.trim() || null}
        totalFormatted={formatCents(quote.amount_total || 0)}
      />

      {/* Deposit Dialog */}
      <Dialog open={depositDialogOpen} onOpenChange={setDepositDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">Required Deposit</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <p className="text-sm text-muted-foreground">Collect an upfront payment on quote approval</p>
            <div className="flex items-center justify-between gap-4">
              <div className="inline-flex rounded-md border border-border overflow-hidden">
                <button
                  type="button"
                  onClick={() => setDialogDepositType("percent")}
                  className={`px-5 py-2 text-sm font-medium transition-colors ${
                    dialogDepositType === "percent"
                      ? "bg-primary/5 text-primary border border-primary ring-1 ring-primary rounded-md -m-px z-10"
                      : "text-muted-foreground hover:bg-muted/50"
                  }`}
                >
                  %
                </button>
                <button
                  type="button"
                  onClick={() => setDialogDepositType("flat")}
                  className={`px-5 py-2 text-sm font-medium transition-colors ${
                    dialogDepositType === "flat"
                      ? "bg-primary/5 text-primary border border-primary ring-1 ring-primary rounded-md -m-px z-10"
                      : "text-muted-foreground hover:bg-muted/50"
                  }`}
                >
                  $
                </button>
              </div>
              {dialogDepositType === "percent" ? (
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={dialogDepositValue || ""}
                  onChange={e => setDialogDepositValue(toNumber(e.target.value, 0))}
                  className="h-10 w-32 text-sm text-right"
                  placeholder="0%"
                />
              ) : (
                <MoneyInput
                  valueCents={toCents(dialogDepositValue)}
                  onChangeCents={c => setDialogDepositValue(toDollars(c))}
                  className="h-10 w-32 text-sm text-right"
                />
              )}
            </div>
          </div>
          <DialogFooter className="flex items-center justify-between sm:justify-between">
            <Button
              variant="outline"
              className="text-destructive border-destructive/30 hover:bg-destructive/5"
              onClick={() => {
                setEditDepositMode("none");
                setEditDepositValue(0);
                setDepositDialogOpen(false);
              }}
            >
              Delete
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setDepositDialogOpen(false)}>Cancel</Button>
              <Button
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
                onClick={() => {
                  setEditDepositMode("deposit");
                  setEditDepositType(dialogDepositType);
                  setEditDepositValue(dialogDepositValue);
                  setDepositDialogOpen(false);
                }}
              >
                Save
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ─── Editable Line Item Row (Jobber style) ─── */
function EditableLineItemRow({
  item, index, isOnly, onUpdate, onRemove, products, onSaveNewProduct,
}: {
  item: EditLineItem; index: number; isOnly: boolean;
  onUpdate: (field: keyof EditLineItem, value: any) => void;
  onRemove: () => void;
  products: any[];
  onSaveNewProduct: (lineId: string, name: string, description: string, unitPrice: number) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [nameOpen, setNameOpen] = useState(false);
  const nameRef = useRef<HTMLDivElement>(null);

  const filteredProducts = useMemo(() => {
    if (!item.name.trim()) return products;
    const q = item.name.toLowerCase();
    return products.filter((p: any) => p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q));
  }, [products, item.name]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (nameRef.current && !nameRef.current.contains(e.target as Node)) setNameOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleImageSelect = (file: File) => {
    const preview = URL.createObjectURL(file);
    onUpdate("image_file", file);
    onUpdate("image_preview", preview);
  };

  const removeImage = () => {
    if (item.image_preview) URL.revokeObjectURL(item.image_preview);
    onUpdate("image_file", null);
    onUpdate("image_preview", null);
    onUpdate("image_url", null);
  };

  const imageDisplay = item.image_preview || item.image_url;

  return (
    <div className="space-y-3 pb-5 border-b border-border last:border-b-0">
      {/* Name / Qty / Price / Total row */}
      <div className="grid grid-cols-1 md:grid-cols-[1fr_100px_130px_130px] gap-3 items-end">
        <div ref={nameRef} className="relative">
          <Label className="text-xs text-muted-foreground">Name</Label>
          <Input
            value={item.name}
            onChange={e => {
              onUpdate("name", e.target.value);
              // Typing over the name means this is no longer the catalogue row
              // that was picked, so drop the link rather than let one product's
              // cost be reported against another product's price.
              if (item.product_id) onUpdate("product_id", null);
              setNameOpen(true);
            }}
            onFocus={() => setNameOpen(true)}
            placeholder="Search or type product/service name"
            className="mt-1 h-11"
          />
          {nameOpen && (item.name.trim() || filteredProducts.length > 0) && (
            <div className="absolute z-50 left-0 right-0 top-full mt-1 bg-popover border border-border rounded-lg shadow-lg max-h-60 overflow-y-auto">
              {filteredProducts.map((p: any) => (
                <button
                  key={p.id}
                  type="button"
                  className="w-full text-left px-3 py-2 hover:bg-muted/50 transition-colors flex items-center justify-between gap-2"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onUpdate("name", p.name);
                    onUpdate("description", p.description || "");
                    onUpdate("unit_amount", productPrice(p));
                    // Record WHICH catalogue row was picked, so the job page can
                    // resolve this line's cost from products_services.
                    onUpdate("product_id", p.id);
                    setNameOpen(false);
                  }}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{p.name}</p>
                    {p.description && <p className="text-xs text-muted-foreground truncate">{p.description}</p>}
                  </div>
                  <span className="text-xs font-medium text-foreground shrink-0">${productPrice(p).toFixed(2)}</span>
                </button>
              ))}
              {item.name.trim() && !products.some((p: any) => p.name.toLowerCase() === item.name.trim().toLowerCase()) && (
                <button
                  type="button"
                  className="w-full text-left px-3 py-2.5 hover:bg-muted/50 transition-colors flex items-center gap-2 border-t border-border text-primary font-medium text-sm"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onSaveNewProduct(item.id, item.name.trim(), item.description, item.unit_amount);
                    setNameOpen(false);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create new item
                </button>
              )}
            </div>
          )}
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Quantity</Label>
          {/* Decimals are kept: parseInt saved 2.5 as 2 (QT-30). */}
          <QuantityInput
            value={item.quantity}
            onChange={q => onUpdate("quantity", q)}
            className="mt-1 h-11 text-center"
          />
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Unit price</Label>
          <div className="relative mt-1">
            <MoneyInput
              valueCents={toCents(item.unit_amount)}
              onChangeCents={c => onUpdate("unit_amount", toDollars(c))}
              className="h-11 text-right"
            />
          </div>
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Total</Label>
          <Input
            value={`$${(lineCents(item) / 100).toFixed(2)}`}
            disabled
            className="mt-1 h-11 bg-muted/30 text-foreground font-medium"
          />
        </div>
      </div>

      {/* Description + Image */}
      <div className="grid grid-cols-1 md:grid-cols-[1fr_160px] gap-3">
        <div>
          <Label className="text-xs text-muted-foreground">Description</Label>
          <Textarea
            value={item.description}
            onChange={e => onUpdate("description", e.target.value)}
            placeholder="Description"
            className="mt-1 min-h-[100px] resize-y"
          />
        </div>
        <div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={e => { if (e.target.files?.[0]) handleImageSelect(e.target.files[0]); }}
          />
          {imageDisplay ? (
            <div className="relative mt-5 w-full aspect-square rounded-lg overflow-hidden border border-border bg-muted/20">
              {item.image_preview ? (
                <img src={item.image_preview} alt="" className="w-full h-full object-cover" loading="lazy" decoding="async" />
              ) : (
                <StorageImage storedPath={item.image_url} className="w-full h-full object-cover" />
              )}
              <div className="absolute top-1 right-1 flex gap-1">
                <button
                  onClick={() => fileRef.current?.click()}
                  className="bg-foreground/70 text-background rounded-full p-1 hover:bg-foreground transition-colors"
                  title="Change image"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  onClick={removeImage}
                  className="bg-foreground/70 text-background rounded-full p-0.5 hover:bg-foreground transition-colors"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => fileRef.current?.click()}
              className="mt-5 w-full aspect-square rounded-lg border-2 border-dashed border-border hover:border-primary/40 flex flex-col items-center justify-center gap-1 text-muted-foreground/50 hover:text-primary/60 transition-colors"
            >
              <ImageIcon className="h-6 w-6" />
            </button>
          )}
        </div>
      </div>

      {/* Optional + Remove */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Checkbox
            checked={item.optional}
            onCheckedChange={v => onUpdate("optional", !!v)}
            id={`optional-edit-${index}`}
          />
          <label htmlFor={`optional-edit-${index}`} className="text-sm text-muted-foreground cursor-pointer">Mark as optional</label>
        </div>
        {!isOnly && (
          <Button variant="ghost" size="sm" onClick={onRemove} className="text-muted-foreground hover:text-destructive gap-1">
            <Trash2 className="h-3.5 w-3.5" /> Remove
          </Button>
        )}
      </div>
    </div>
  );
}

