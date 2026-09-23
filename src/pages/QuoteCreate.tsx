import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { logActivity } from "@/lib/activity-log";
import { useIsMobile } from "@/hooks/use-mobile";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { compressImage } from "@/lib/image-compress";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, Navigate, useSearchParams } from "react-router-dom";
import { Plus, Trash2, Loader2, ImageIcon, X, ChevronDown, Mail, MessageSquare, ArrowRightLeft, Clock, MoreHorizontal, GripVertical } from "lucide-react";
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, DragEndEvent } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, useSortable, arrayMove } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import ProductServicePicker from "@/components/ProductServicePicker";
import LineItemPickerSheet from "@/components/LineItemPickerSheet";
import QuoteSmsDialog from "@/components/QuoteSmsDialog";
import QuoteEmailDialog from "@/components/QuoteEmailDialog";
import { ClientPreviewDialog } from "@/components/ClientPreviewDialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import CustomerCombobox from "@/components/CustomerCombobox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { MoneyInput } from "@/components/ui/money-input";
import { QuantityInput } from "@/components/ui/quantity-input";
import { toCents, toDollars, toNumber } from "@/lib/money";
import { useToast } from "@/hooks/use-toast";
import { removeStoredPaths } from "@/lib/storage-utils";
import { tenantPath } from "@/lib/storage-paths";
import { invalidateWorkOrderRelated } from "@/lib/query-keys";
import { reportDbError } from "@/lib/db-errors";
import { useCompanyIdentity } from "@/lib/company";
import { useProductsServices, useInvalidateProductsServices, productPrice } from "@/hooks/use-products-services";
import { checkWorkOrderConvertible } from "@/lib/work-order-convertible";
import { uuidParam } from "@/lib/work-order-rules";
import { insertQuoteLineRows, replaceQuoteLineItems, type QuoteLineFields } from "@/lib/quote-line-items";
import { existingJobForQuote, isSecondJobForQuote, quoteWasConverted } from "@/lib/quote-conversion";
import { quoteTotalProblem } from "@/lib/quote-totals";
// The one deposit rule every reader uses, edge functions included (QT-06).
import { configuredDepositCents } from "../../supabase/functions/_shared/quote-deposit";
// The invoice's whole-cent line rule, so a quote line can always be invoiced (QT-30).
import { lineAmountProblem, wholeCentLineAmount } from "../../supabase/functions/_shared/line-amount";

let nextLineId = 1;
function makeLineId() { return `li-${nextLineId++}`; }

interface LineItem {
  id: string;
  name: string;
  description: string;
  quantity: number;
  unit_amount: number;
  optional: boolean;
  image_file: File | null;
  image_preview: string | null;
  /**
   * The catalogue row this line was priced from, or null for a free-typed line.
   * Persisted to quote_line_items.product_id, which is the ONLY route by which
   * the job page can find a line's cost: quote_line_items has no cost column
   * (its columns are id, quote_id, product_id, description, quantity,
   * unit_price_cents, taxable, sort_order, company_id, unit_amount, amount), so
   * JobDetail resolves cost by joining product_id -> products_services.
   * unit_cost_cents. Left null and the job page can only say "cost not tracked".
   *
   * Cleared the moment the user retypes the Name field: at that point the line
   * is no longer the catalogue item, and a stale id would attribute one
   * product's cost to another product's price — a fabricated margin, which is
   * worse than an honest em dash.
   */
  product_id: string | null;
}

/**
 * The quote_line_items row a form line becomes. Save writes it, and the client
 * preview shows it, so the preview is exactly what the customer will be sent
 * (QT-27): the "[OPTIONAL] " prefix, and amounts in cents.
 */
function toLineFields(li: LineItem, i: number): QuoteLineFields {
  return {
    description: li.optional ? `[OPTIONAL] ${li.name}: ${li.description}` : `${li.name}: ${li.description}`,
    quantity: li.quantity,
    unit_amount: Math.round(li.unit_amount * 100),
    amount: lineCents(li),
    sort_order: i,
    // The catalogue row this line came from. Null for a free-typed line,
    // which is legitimate — the job page renders an em dash for those
    // rather than inventing a cost. There is deliberately no cost written
    // here: quote_line_items carries no cost column, so cost is resolved
    // downstream by joining this id to products_services.unit_cost_cents.
    product_id: li.product_id,
  };
}

/**
 * The line's amount in cents, from its whole-cent price. A quantity can be
 * fractional (QT-30), so the amount is quantity times the rounded price, not a
 * float product rounded late. The Math.round fallback only feeds what the form
 * shows: save refuses a line that does not come to whole cents first.
 */
function lineCents(li: Pick<LineItem, "quantity" | "unit_amount">): number {
  const unit = Math.round(li.unit_amount * 100);
  return wholeCentLineAmount(li.quantity, unit) ?? Math.round(li.quantity * unit);
}

export default function QuoteCreate() {
  const { isAdmin, isManager, user, companyId } = useAuth();
  const canAccess = isAdmin || isManager;
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  // uuidParam: a stale or typed link can carry customer=null, and the string
  // 'null' passed the client check and failed at the insert as a bad uuid.
  const preselectedCustomerId = uuidParam(searchParams.get("customer"));
  const preselectedLocationId = uuidParam(searchParams.get("location"));
  const requestId = searchParams.get("requestId") || "";
  const [saving, setSaving] = useState(false);
  // Guards the Convert-to-Job flow (save + job insert) against double-taps.
  const [acting, setActing] = useState(false);
  const [validationErrors, setValidationErrors] = useState<{ client?: boolean; location?: boolean; lineItemName?: boolean }>({});
  const [smsDialogOpen, setSmsDialogOpen] = useState(false);
  const [savedQuoteId, setSavedQuoteId] = useState<string | null>(null);
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [clientPreviewOpen, setClientPreviewOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [selectedCustomerId, setSelectedCustomerId] = useState(preselectedCustomerId);
  const [selectedLocationId, setSelectedLocationId] = useState(preselectedLocationId);
  const [notes, setNotes] = useState("");
  const [internalNotes, setInternalNotes] = useState("");
  const [contractText, setContractText] = useState("");
  const [showContract, setShowContract] = useState(true);
  const [applyContractToFuture, setApplyContractToFuture] = useState(false);
  // The contract text last made the tenant default from this form, so saving
  // again with the same text does not write it again.
  const lastDefaultWrittenRef = useRef<string | null>(null);
  const [discountAmount, setDiscountAmount] = useState(0);
  const [showDiscount, setShowDiscount] = useState(false);
  const [taxRate, setTaxRate] = useState(0);
  const [showTax, setShowTax] = useState(false);
  const [depositDialogOpen, setDepositDialogOpen] = useState(false);
  // A deposit or nothing. The form used to offer a payment schedule too, but its
  // rows were kept in React state only: the save wrote deposit_mode 'schedule'
  // with no rows, and every deposit reader treats 'schedule' as no deposit, so
  // the homeowner was asked for the whole quote. It stays out until a schedule
  // can be stored and honoured (QT-03).
  const [depositMode, setDepositMode] = useState<"none" | "deposit">("none");
  const [depositType, setDepositType] = useState<"percent" | "flat">("percent");
  const [depositValue, setDepositValue] = useState(0);
  const [lineItems, setLineItems] = useState<LineItem[]>([
    { id: makeLineId(), name: "", description: "", quantity: 1, unit_amount: 0, optional: false, image_file: null, image_preview: null, product_id: null },
  ]);
  const [addLineItemOpen, setAddLineItemOpen] = useState(false);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      setLineItems(prev => {
        const oldIdx = prev.findIndex(li => li.id === active.id);
        const newIdx = prev.findIndex(li => li.id === over.id);
        return arrayMove(prev, oldIdx, newIdx);
      });
    }
  };

  // Track quote-images storage paths uploaded during this session so we can
  // clean up if a line item's image is removed or the quote is abandoned.
  const uploadedImagePathsRef = useRef<Set<string>>(new Set());
  const quoteSavedRef = useRef(false);
  // What the last successful save wrote, as JSON. Once the quote exists, a later
  // save compares the form with this to tell real edits from none (see
  // handleSave), because after a text has gone out the two are handled
  // differently.
  const lastSavedSnapshotRef = useRef<string | null>(null);
  // Line photos by File. `keys` gives each attached File a stable number for
  // that snapshot (a File does not serialise, and its identity is what says the
  // photo changed). `stored` remembers where a File was uploaded, so saving the
  // same form again does not upload the same photo a second time.
  const imageFilesRef = useRef({ next: 0, keys: new WeakMap<File, number>(), stored: new WeakMap<File, string>() });
  useEffect(() => {
    return () => {
      if (!quoteSavedRef.current && uploadedImagePathsRef.current.size > 0) {
        removeStoredPaths([...uploadedImagePathsRef.current]).catch(() => {});
      }
    };
  }, []);

  // "all-customers" was never all of them: PostgREST returns at most 1000 rows
  // per request, so the client picker ended partway through the alphabet and a
  // quote could not be raised for anyone past it.
  const { data: customers = [] } = useQuery({
    queryKey: ["all-customers-for-quotes"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase.from("customers").select("id, name, email, phone").order("name").order("id").range(from, to)
      ),
    enabled: canAccess,
  });

  const { data: docSettings } = useQuery({
    queryKey: ["document-settings-for-quote"],
    queryFn: async () => {
      const { data, error } = await supabase.from("document_settings").select("quote_contract_disclaimer, quote_deposit_language, quote_refer_as_estimate, quote_show_qty, quote_show_unit_price, quote_show_total_cost, quote_show_totals_footer").maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: canAccess,
  });

  const { data: companySettings } = useQuery({
    queryKey: ["company-settings-for-quote"],
    queryFn: async () => {
      const { data, error: companySettingsError } = await supabase
        .from("company_settings")
        .select("company_name, email, allow_deposits, default_deposit_type, default_deposit_value")
        .maybeSingle();
      if (companySettingsError) throw companySettingsError;
      return data;
    },
    enabled: canAccess,
  });

  // Who this quote is FROM, for the SMS and email a homeowner receives.
  // Resolved from the tenant's own record (company_settings -> companies);
  // if neither can be read we say "us" rather than name a company, because a
  // quote branded with the wrong company is not a cosmetic defect. The sender
  // can edit the draft text before it goes out either way.
  const { name: tenantName } = useCompanyIdentity();
  const quoteFromName = tenantName || "us";

  // Apply the default deposit configuration from company settings on first load.
  const [depositDefaultsApplied, setDepositDefaultsApplied] = useState(false);
  useEffect(() => {
    if (!companySettings || depositDefaultsApplied) return;
    if (companySettings.allow_deposits && Number(companySettings.default_deposit_value ?? 0) > 0) {
      setDepositMode("deposit");
      setDepositType(((companySettings.default_deposit_type as any) || "percent"));
      setDepositValue(Number(companySettings.default_deposit_value));
    }
    setDepositDefaultsApplied(true);
  }, [companySettings, depositDefaultsApplied]);

  useEffect(() => {
    if (docSettings?.quote_contract_disclaimer != null) {
      setContractText(docSettings.quote_contract_disclaimer);
    }
  }, [docSettings]);

  // Prefill from source work order (Convert-to-Quote flow)
  const { data: sourceRequest } = useQuery({
    queryKey: ["source-request-for-quote", requestId],
    queryFn: async () => {
      const { data, error: workOrdersError } = await supabase
        .from("work_orders")
        .select("id, title, description, customer_id, property_id")
        .eq("id", requestId)
        .single();
      if (workOrdersError) throw workOrdersError;
      return data;
    },
    enabled: !!requestId,
  });

  useEffect(() => {
    if (!sourceRequest) return;
    setTitle((prev) => prev || sourceRequest.title || "");
    // The work order's description is the office's account of the job: triage
    // notes, and for a work order raised from a lead its Phone, Email and Source
    // lines. It used to land in notes, the quote's Client Message, which this form
    // has no field for, so nobody saw it before the homeowner did in the portal and
    // on the PDF. Internal notes is on the form and stays in the office.
    setInternalNotes((prev) => prev || sourceRequest.description || "");
    setSelectedCustomerId((prev) => prev || sourceRequest.customer_id || "");
    setSelectedLocationId((prev) => prev || sourceRequest.property_id || "");
  }, [sourceRequest]);

  const { data: locations = [] } = useQuery({
    queryKey: ["locations-for-quote", selectedCustomerId],
    queryFn: async () => {
      if (!selectedCustomerId) return [];
      const { data, error } = await supabase.from("locations").select("id, name, address, city, state, zip").eq("customer_id", selectedCustomerId).eq("active", true);
      if (error) throw error;
      return data;
    },
    enabled: !!selectedCustomerId,
  });

  const { data: catalogProducts = [] } = useProductsServices(canAccess);
  const invalidateProducts = useInvalidateProductsServices();

  const selectedCustomer = useMemo(() => customers.find(c => c.id === selectedCustomerId), [customers, selectedCustomerId]);

  // Summed from each line's own cents, so the total is exactly the lines saved.
  const subtotalCents = useMemo(() => lineItems.filter(li => !li.optional).reduce((s, li) => s + lineCents(li), 0), [lineItems]);
  const subtotal = subtotalCents / 100;
  const discountCents = Math.round(discountAmount * 100);
  const taxAmount = Math.round((subtotalCents - discountCents) * taxRate / 100);
  const totalCents = subtotalCents - discountCents + taxAmount;

  if (!canAccess) return <Navigate to="/home" replace />;

  const addLineItem = () => setLineItems(prev => [...prev, { id: makeLineId(), name: "", description: "", quantity: 1, unit_amount: 0, optional: false, image_file: null, image_preview: null, product_id: null }]);

  const updateLineItem = (idx: number, field: keyof LineItem, value: any) => {
    setLineItems(prev => prev.map((li, i) => i === idx ? { ...li, [field]: value } : li));
  };

  const removeLineItem = (idx: number) => setLineItems(prev => prev.filter((_, i) => i !== idx));

  // The line's price is the item's price. It used to be written into unit_cost
  // as well, so the catalog showed the item costing what it sells for, and the
  // line never learned which row it had made, so the job page could find no
  // cost for it (QT-13). The cost stays unknown until someone enters one, and
  // the new row's id goes back on the line the item was created from.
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
      // By line id, so a drag while the insert runs can't link another line, and
      // only while the name is unchanged: retyping it already cleared the link.
      setLineItems(prev => prev.map(li => li.id === lineId && li.name.trim() === name ? { ...li, product_id: created.id } : li));
      invalidateProducts();
      toast({ title: "Saved to catalog", description: `"${name}" added to your products & services.` });
    } catch (err: any) {
      toast({ title: "Error saving", description: err.message, variant: "destructive" });
    }
  };

  const handleImageSelect = (idx: number, file: File) => {
    const preview = URL.createObjectURL(file);
    setLineItems(prev => prev.map((li, i) => i === idx ? { ...li, image_file: file, image_preview: preview } : li));
  };

  const removeImage = (idx: number) => {
    setLineItems(prev => prev.map((li, i) => {
      if (i === idx) {
        if (li.image_preview) URL.revokeObjectURL(li.image_preview);
        return { ...li, image_file: null, image_preview: null };
      }
      return li;
    }));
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
    const stored = `quote-images/${path}`;
    uploadedImagePathsRef.current.add(stored);
    return stored;
  };

  // `callerContinues` is set by Send as Text Message, Send as Email and Convert
  // to Job, which act on the returned id themselves. For them a save with
  // nothing to write returns quietly, and never marks the quote sent: the send
  // functions do that once the message has actually gone.
  // "Apply to all future quotes" used to be wired to nothing (QT-26). The
  // default is the same document_settings field Settings > Business Profiles
  // edits, with the same upsert, and the same roles reach both screens. It runs
  // only after the quote saved, and a failure here never undoes that save.
  const saveContractAsDefault = async () => {
    const text = contractText;
    const { error } = await supabase
      .from("document_settings")
      .upsert({ quote_contract_disclaimer: text }, { onConflict: "company_id" });
    if (error) {
      toast({
        title: "Contract not made the default",
        description: `Quote saved, but the contract wasn't made the default: ${error.message}`,
        variant: "destructive",
      });
      return;
    }
    lastDefaultWrittenRef.current = text;
    queryClient.invalidateQueries({ queryKey: ["document-settings-for-quote"] });
    queryClient.invalidateQueries({ queryKey: ["document-settings"] });
    toast({ title: "Contract saved as the default for new quotes" });
  };

  // Every save goes through here, so a saved quote (insert, update, or the
  // unchanged paths the send buttons use) is what lets the default be written.
  const handleSave = async (andSend = false, stayOnPage = false, callerContinues = false) => {
    const savedId = await saveQuote(andSend, stayOnPage, callerContinues);
    if (savedId && applyContractToFuture && showContract && contractText !== lastDefaultWrittenRef.current) {
      await saveContractAsDefault();
    }
    return savedId;
  };

  const saveQuote = async (andSend = false, stayOnPage = false, callerContinues = false): Promise<string | undefined> => {
    const errors: typeof validationErrors = {};
    if (!selectedCustomerId) errors.client = true;
    if (selectedCustomerId && locations.length > 0 && !selectedLocationId) errors.location = true;
    const hasEmptyName = lineItems.some(li => !li.name.trim());
    if (hasEmptyName || lineItems.length === 0) errors.lineItemName = true;

    // A discount can take a quote to $0, never below (QT-15). First, because the
    // deposit check below says the wrong thing about a negative total.
    const totalProblem = quoteTotalProblem(subtotalCents, discountCents, totalCents);
    if (totalProblem) {
      toast({ ...totalProblem, variant: "destructive" });
      return;
    }

    // Validate deposit doesn't exceed total
    const configuredDeposit = configuredDepositCents(
      { deposit_mode: depositMode, deposit_type: depositType, deposit_value: depositValue },
      totalCents,
    );
    if (configuredDeposit !== null && configuredDeposit > totalCents) {
      toast({ title: "Deposit exceeds total", description: "The required deposit must not exceed the quote total.", variant: "destructive" });
      return;
    }

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      return;
    }
    setValidationErrors({});
    const validItems = lineItems.filter(li => li.name.trim());
    if (validItems.length === 0) return;

    // A fractional quantity is kept (QT-30), but a line whose quantity times
    // price is not whole cents would be refused by manage-invoices when the job
    // is invoiced, in these same words. Refused here, before anything is written.
    const unbillable = validItems.findIndex(li => wholeCentLineAmount(li.quantity, Math.round(li.unit_amount * 100)) === null);
    if (unbillable >= 0) {
      toast({
        title: lineAmountProblem(unbillable + 1),
        description: "Change the quantity or the price so the line comes to an exact amount.",
        variant: "destructive",
      });
      return;
    }

    // What the quote row carries from the form, on the first save and on every
    // later one.
    const quoteFields = {
      customer_id: selectedCustomerId,
      property_id: selectedLocationId || null,
      subject: title || null,
      notes: notes || null,
      internal_notes: internalNotes || null,
      contract_text: showContract ? contractText : null,
      amount_total: totalCents,
      discount_amount: discountCents,
      tax_rate: taxRate,
      deposit_mode: depositMode,
      deposit_type: depositMode === "deposit" ? depositType : "percent",
      deposit_value: depositMode === "deposit" ? depositValue : 0,
    };
    const imageKey = (file: File | null) => {
      if (!file) return null;
      const reg = imageFilesRef.current;
      let key = reg.keys.get(file);
      if (key === undefined) {
        key = ++reg.next;
        reg.keys.set(file, key);
      }
      return key;
    };
    const formSnapshot = JSON.stringify({
      quoteFields,
      lines: validItems.map((li, i) => ({ ...toLineFields(li, i), image: imageKey(li.image_file) })),
    });
    // Uploads each line's photo (once per File) and returns the lines to write,
    // each with the stored path of its photo. That path used to be uploaded and
    // then written on no line, so the photo was lost (QT-19).
    const buildLineRows = (quoteId: string) =>
      Promise.all(validItems.map(async (li, i): Promise<QuoteLineFields> => {
        const stored = imageFilesRef.current.stored;
        if (li.image_file && !stored.has(li.image_file)) {
          const path = await uploadImage(li.image_file, quoteId, i);
          if (path) stored.set(li.image_file, path);
        }
        return { ...toLineFields(li, i), image_url: li.image_file ? stored.get(li.image_file) ?? null : null };
      }));

    // Removes the photos uploaded since `uploadsBefore` and forgets them, so no
    // stored object is left that no line records, and a later save uploads the
    // photo again for the quote it writes.
    const discardUploadsSince = async (uploadsBefore: Set<string>) => {
      const added = [...uploadedImagePathsRef.current].filter((path) => !uploadsBefore.has(path));
      if (added.length === 0) return;
      await removeStoredPaths(added).catch(() => {});
      for (const path of added) uploadedImagePathsRef.current.delete(path);
      for (const li of validItems) {
        const storedPath = li.image_file ? imageFilesRef.current.stored.get(li.image_file) : undefined;
        if (li.image_file && storedPath && added.includes(storedPath)) imageFilesRef.current.stored.delete(li.image_file);
      }
    };
    // Said when the lines saved but the database has no image_url column yet.
    const photosNotSaved = () =>
      toast({ title: "Saved without the line photos", description: "Photos on quote lines need a database update that hasn't been applied yet." });

    // Only Mark as Awaiting Response writes sent. A caller that continues is
    // about to send, and the send functions move a draft to sent only once the
    // message is actually away; writing sent first marked a quote sent that may
    // never arrive, which is what a failed create-form email did (QT-14).
    const markSent = andSend && !callerContinues;

    // What a quote's first finished save records: from the insert below, or
    // from a later save that finishes a quote kept when its lines failed. Later
    // saves update this quote (and the SMS dialog targets it), the unmount
    // cleanup leaves its photos alone, and its work order is converted.
    //
    // It reports whether the work order is still open. Its update used to throw
    // away the error and the row count, so a refused update left the work order
    // open, where it could be converted into a second quote, under a "Quote
    // saved" toast (XC-26). No neq('status','converted') fence: a work order
    // already converted would then report itself as still open.
    const completeFirstSave = async (quoteId: string, sent: boolean): Promise<{ workOrderStillOpen: boolean; error: unknown }> => {
      quoteSavedRef.current = true;
      lastSavedSnapshotRef.current = formSnapshot;
      setSavedQuoteId(quoteId);
      logActivity({ action: "created", entityType: "quote", entityId: quoteId, entityLabel: title || "Quote", metadata: { sent } });
      queryClient.invalidateQueries({ queryKey: ["quotes"] });

      if (!requestId) return { workOrderStillOpen: false, error: null };
      const { data: convertedRows, error: convertError } = await supabase
        .from("work_orders")
        .update({ status: "converted" as any })
        .eq("id", requestId)
        .select("id");
      invalidateWorkOrderRelated(queryClient, requestId);
      return { workOrderStillOpen: !!convertError || (convertedRows?.length ?? 0) === 0, error: convertError };
    };

    // The save's LAST toast when the work order could not be marked converted.
    // Only one toast shows at a time (TOAST_LIMIT = 1), so a warning raised
    // before the success toast would be replaced by it at once.
    const workOrderStillOpenToast = (error: unknown) =>
      toast({
        title: "Quote saved, but the work order is still open",
        description: error
          ? reportDbError("work order convert", error, {
              fallback: "The work order couldn't be marked as converted. Close it by hand so nobody converts it twice.",
            })
          : "The work order couldn't be marked as converted. Close it by hand so nobody converts it twice.",
        variant: "destructive",
      });

    // Takes back a first save whose lines failed, so no priced quote is left
    // with no lines and Save again inserts one quote, not a second beside it
    // (QT-16). The lines cascade with the quote, and only a draft is touched,
    // which is all the insert below makes.
    const takeBackUnsavedQuote = async (quoteId: string, uploadsBefore: Set<string>): Promise<"removed" | "kept" | "kept-priced"> => {
      const { data: removed, error: removeErr } = await supabase
        .from("quotes")
        .delete()
        .eq("id", quoteId)
        .eq("status", "draft")
        .select("id");
      if (!removeErr && removed && removed.length > 0) {
        // Its photos go with it, so a retry uploads them again under the quote it
        // inserts next.
        await discardUploadsSince(uploadsBefore);
        return "removed";
      }
      // Only the owner may delete a quote, so on every manager seat the delete
      // removes nothing, and one that errored may still have landed. Rather than
      // leave a priced quote with no lines, its money is cleared: the next Save
      // rewrites every field, totals included, so nothing is lost. It keeps its
      // work_order_id, so the work order points at a quote the office can finish.
      const { data: zeroed, error: zeroErr } = await supabase
        .from("quotes")
        .update({ amount_total: 0, discount_amount: 0 })
        .eq("id", quoteId)
        .eq("status", "draft")
        .select("id");
      setSavedQuoteId(quoteId);
      return !zeroErr && zeroed && zeroed.length > 0 ? "kept" : "kept-priced";
    };

    setSaving(true);
    // A work order converts once. The detail page stops offering Convert, but a
    // stale tab, a second tab or a typed URL never sees that menu, so the work
    // order is read again here, just before the insert. It runs after
    // setSaving(true) because Save is disabled while saving, so a double tap
    // cannot pass the read twice, and only before this form's FIRST insert:
    // that insert marks the work order converted, and a later save of the same
    // quote must not refuse itself.
    if (requestId && !savedQuoteId) {
      const refusal = await checkWorkOrderConvertible("quote", requestId);
      if (refusal) {
        setSaving(false);
        toast({ title: refusal.title, description: refusal.description, variant: "destructive" });
        return;
      }
    }
    try {
      // THE QUOTE ALREADY EXISTS (Send as Text Message saved it and left the
      // form open). This used to return the saved id before validation or any
      // write, a guard against inserting a second quote on a retry, so every
      // later Save Quote or Mark as Awaiting Response silently dropped the
      // edits. The saved quote is updated instead, and never inserted again.
      //
      // Only a draft is written, the same rule as the quote page, whose editors
      // are draft-only: a real text moves the quote to sent the moment it goes
      // out, and edits must not quietly change a quote the homeowner already
      // holds a link to. An UNCHANGED form is let through after that, though,
      // because Convert to Job, Send as Email and a repeat text all worked on
      // the sent quote before this and have nothing to save.
      let current: { status: string } | null = null;
      if (savedQuoteId) {
        const { data: row, error: statusErr } = await supabase
          .from("quotes")
          .select("status")
          .eq("id", savedQuoteId)
          .maybeSingle();
        if (statusErr) throw statusErr;
        current = row;
        // A quote kept after its first save's lines failed (takeBackUnsavedQuote)
        // never finished saving, so lastSavedSnapshotRef is still empty. If it is
        // gone after all, because the delete that seemed to fail had landed, this
        // is the first save again rather than an error.
        if (!current && lastSavedSnapshotRef.current !== null) throw new Error("This quote no longer exists; nothing was saved.");
        if (!current) setSavedQuoteId(null);
      }
      if (savedQuoteId && current) {
        const unchanged = formSnapshot === lastSavedSnapshotRef.current;

        if (current.status !== "draft") {
          if (!unchanged) {
            toast({
              title: "Quote already sent",
              description: "It went out before these changes, so they were not saved. Opening the quote.",
              variant: "destructive",
            });
            navigate(`/quotes/${savedQuoteId}`);
            return undefined;
          }
          if (!callerContinues) {
            toast({ title: "Quote already sent", description: "There were no changes to save." });
          }
          if (!stayOnPage) navigate("/quotes");
          return savedQuoteId;
        }

        if (!unchanged) {
          const uploadsBefore = new Set(uploadedImagePathsRef.current);
          const { photosDropped } = await replaceQuoteLineItems(savedQuoteId, await buildLineRows(savedQuoteId));
          if (photosDropped) {
            await discardUploadsSince(uploadsBefore);
            photosNotSaved();
          }
        }
        if (!unchanged || markSent) {
          const { data: updated, error: updErr } = await supabase
            .from("quotes")
            .update({
              ...(unchanged ? {} : quoteFields),
              ...(markSent ? { status: "sent" as const, sent_at: new Date().toISOString() } : {}),
            })
            .eq("id", savedQuoteId)
            .eq("status", "draft")
            .select("id");
          if (updErr) throw updErr;
          if (!updated || updated.length === 0) {
            throw new Error("The quote was sent or changed elsewhere before these edits saved.");
          }
          let workOrder: { workOrderStillOpen: boolean; error: unknown } = { workOrderStillOpen: false, error: null };
          if (lastSavedSnapshotRef.current === null) {
            // The kept quote is whole now: record it as created, as the insert does.
            workOrder = await completeFirstSave(savedQuoteId, markSent);
          } else {
            lastSavedSnapshotRef.current = formSnapshot;
            quoteSavedRef.current = true;
            logActivity({ action: "updated", entityType: "quote", entityId: savedQuoteId, entityLabel: title || "Quote", metadata: { sent: markSent } });
            queryClient.invalidateQueries({ queryKey: ["quotes"] });
          }
          if (workOrder.workOrderStillOpen) workOrderStillOpenToast(workOrder.error);
          else toast({ title: markSent ? "Quote saved and marked sent" : "Quote saved" });
        } else if (!callerContinues) {
          toast({ title: "Quote saved" });
        }
        if (!stayOnPage) navigate("/quotes");
        return savedQuoteId;
      }

      // Always a draft first. Mark as Awaiting Response marks it sent below, once
      // its lines are stored (QT-16), and the send buttons leave that to the
      // functions that send (QT-14).
      const { data: quote, error: qErr } = await supabase.from("quotes").insert({
        ...quoteFields,
        created_by: user?.id,
        status: "draft",
        sent_at: null,
        // The originating request. Was read from the URL and used to mark the
        // request "converted" (below) without ever recording WHAT it converted
        // into, leaving quotes.work_order_id permanently null.
        ...(requestId ? { work_order_id: requestId } : {}),
      }).select("id").single();

      if (qErr) throw qErr;

      // Upload images and insert line items. When either fails the quote is taken
      // back; the photos this attempt uploaded are whatever joins the ref from here.
      const uploadsBefore = new Set(uploadedImagePathsRef.current);
      let photosDropped = false;
      try {
        const items = await buildLineRows(quote.id);
        ({ photosDropped } = await insertQuoteLineRows(quote.id, items));
      } catch (lineErr: unknown) {
        const reason = (lineErr as { message?: string } | null)?.message ?? String(lineErr);
        const outcome = await takeBackUnsavedQuote(quote.id, uploadsBefore);
        if (outcome === "removed") throw new Error(`Nothing was saved: ${reason}`);
        if (outcome === "kept") {
          throw new Error(`The quote's lines couldn't be saved: ${reason}. It was kept as a $0 draft; press Save again to finish it.`);
        }
        throw new Error(`The quote's lines couldn't be saved: ${reason}, and its total couldn't be cleared. Press Save again to finish it.`);
      }
      if (photosDropped) {
        await discardUploadsSince(uploadsBefore);
        photosNotSaved();
      }

      if (markSent) {
        const { data: marked, error: markErr } = await supabase
          .from("quotes")
          .update({ status: "sent", sent_at: new Date().toISOString() })
          .eq("id", quote.id)
          .eq("status", "draft")
          .select("id");
        if (markErr || !marked || marked.length === 0) {
          // The quote and its lines are stored; only the status is not.
          const { workOrderStillOpen } = await completeFirstSave(quote.id, false);
          throw new Error(
            "The quote was saved as a draft but not marked sent. Press Mark as Awaiting Response again." +
              (workOrderStillOpen ? " The work order is still open too; close it by hand." : ""),
          );
        }
      }

      const workOrder = await completeFirstSave(quote.id, markSent);
      if (workOrder.workOrderStillOpen) workOrderStillOpenToast(workOrder.error);
      else toast({ title: markSent ? "Quote created and sent" : "Quote saved as draft" });

      if (!stayOnPage) navigate("/quotes");
      return quote.id as string;
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const formatDollars = (val: number) => `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div className="min-h-screen mobile-keyboard-safe-page bg-muted/30 pb-[calc(7rem+env(safe-area-inset-bottom)+var(--keyboard-inset-height))]">
      {/* Mobile sticky header */}
      <div className="lg:hidden sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center gap-3">
        <button onClick={() => navigate(-1)} className="p-1">
          <X className="h-5 w-5 text-foreground" />
        </button>
        <span className="text-lg font-bold text-foreground">New Quote</span>
      </div>

      {/* Top accent bar */}
      <div className="h-1 bg-destructive/60 w-full hidden lg:block" />

      <div className="w-full px-4 md:px-8 py-4 lg:py-6 space-y-6">
        {/* Header section */}
        <div className="bg-card rounded-xl border border-border p-6 md:p-8 space-y-6">
          <h1 className="text-xl md:text-2xl font-extrabold text-foreground flex items-center gap-2">
            <span className="text-primary">📋</span> New Quote
          </h1>

          {/* Title */}
          <div>
            <Label className="text-xs text-muted-foreground">Title</Label>
            <Input
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="Title"
              className="mt-1 text-base h-12 border-border"
            />
          </div>

          {/* Client + Quote # row */}
          <div className="grid grid-cols-1 md:grid-cols-[1fr_340px] gap-6">
            {/* Left: Client card */}
            <div>
              {!selectedCustomerId ? (
                <>
                  <CustomerCombobox
                    customers={customers}
                    value={selectedCustomerId}
                    onValueChange={v => { setSelectedCustomerId(v); setSelectedLocationId(""); setValidationErrors(prev => ({ ...prev, client: false })); }}
                    placeholder="Search or select a client..."
                    className={`h-12 ${validationErrors.client ? "border-destructive ring-1 ring-destructive" : ""}`}
                  />
                  {validationErrors.client && (
                    <p className="text-destructive text-xs mt-1 flex items-center gap-1">⚠ Client is required</p>
                  )}
                </>
              ) : (
                <div className="border border-border rounded-lg p-4 space-y-3">
                  {/* Client name + actions */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-foreground">{selectedCustomer?.name}</span>
                      <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 inline-block" />
                    </div>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => { setSelectedCustomerId(""); setSelectedLocationId(""); }}>
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </div>

                  {/* Property selector inside the card */}
                  <Select value={selectedLocationId} onValueChange={v => { setSelectedLocationId(v); setValidationErrors(prev => ({ ...prev, location: false })); }}>
                    <SelectTrigger className={`h-11 border-border ${validationErrors.location ? "border-destructive ring-1 ring-destructive" : ""}`}>
                      <SelectValue placeholder="Select a property" />
                    </SelectTrigger>
                    <SelectContent>
                      {locations.map((l: any) => (
                        <SelectItem key={l.id} value={l.id}>{l.name} — {l.address}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {validationErrors.location && (
                    <p className="text-destructive text-xs mt-1 flex items-center gap-1">⚠ Property is required</p>
                  )}

                  {/* Phone + Email */}
                  <div className="text-sm space-y-0.5 pt-1">
                    {selectedCustomer?.phone && (
                      <p className="text-foreground">{selectedCustomer.phone}</p>
                    )}
                    {selectedCustomer?.email && (
                      <a href={`mailto:${selectedCustomer.email}`} className="text-primary hover:underline text-sm">
                        {selectedCustomer.email}
                      </a>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Right: Quote # */}
            <div>
              <Label className="text-xs text-muted-foreground">Quote #</Label>
              <Input value="Auto" disabled className="mt-1 h-12 bg-muted/50 text-muted-foreground" />
            </div>
          </div>
        </div>

        {/* Product / Service section */}
        <div className="bg-card rounded-xl border border-border overflow-hidden">
          <div className="border-l-4 border-l-primary/20 p-6 md:p-8 space-y-6">
            <h2 className="text-lg font-extrabold text-foreground">Product / Service</h2>

            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={lineItems.map(li => li.id)} strategy={verticalListSortingStrategy}>
                {lineItems.map((li, idx) => (
                  <LineItemRow
                    key={li.id}
                    item={li}
                    index={idx}
                    isOnly={lineItems.length === 1}
                    showNameError={validationErrors.lineItemName && !li.name.trim()}
                    onUpdate={(field, value) => { updateLineItem(idx, field, value); if (field === "name") setValidationErrors(prev => ({ ...prev, lineItemName: false })); }}
                    onRemove={() => removeLineItem(idx)}
                    onImageSelect={(file) => handleImageSelect(idx, file)}
                    onImageRemove={() => removeImage(idx)}
                    products={catalogProducts}
                    onSaveNewProduct={saveNewProduct}
                  />
                ))}
              </SortableContext>
            </DndContext>

            {isMobile ? (
              <>
              <div className="flex items-center justify-between py-2">
                <h3 className="text-[15px] font-bold text-foreground">Line items</h3>
                <button onClick={() => setAddLineItemOpen(true)} className="p-1">
                  <Plus className="h-5 w-5 text-primary" />
                </button>
              </div>
              <LineItemPickerSheet
                open={addLineItemOpen}
                onOpenChange={setAddLineItemOpen}
                allowDecimalQuantity
                onItemsSelected={(items) => {
                  setLineItems((prev) => [
                    ...prev.filter(li => li.name),
                    ...items.map(item => ({
                      id: makeLineId(),
                      name: item.description,
                      description: item.detailDescription,
                      quantity: item.quantity,
                      unit_amount: item.unit_amount,
                      optional: false,
                      image_file: null,
                      image_preview: null,
                      // The catalogue row the sheet priced this line from, so a
                      // line added on mobile records its source the same way the
                      // desktop ProductServicePicker below does. Null only for a
                      // line typed by hand, which has no catalogue row.
                      product_id: item.product_id,
                    })),
                  ]);
                }}
              />
              </>
            ) : (
              <div className="flex gap-3">
                <Button type="button" onClick={addLineItem} className="gap-1.5 bg-primary hover:bg-primary/90 text-primary-foreground">
                  <Plus className="h-3.5 w-3.5" /> Add Line Item
                </Button>
                <ProductServicePicker
                  onSelect={(product) => {
                    setLineItems((prev) => [
                      ...prev,
                      {
                        id: makeLineId(),
                        name: product.name,
                        description: product.description || "",
                        quantity: 1,
                        unit_amount: productPrice(product),
                        optional: false,
                        image_file: null,
                        image_preview: null,
                        // Priced from the catalogue, so record WHICH catalogue row.
                        product_id: product.id,
                      },
                    ]);
                  }}
                />
                {/* No "Add Text": a quote line is always priced (quantity > 0),
                    so it only added another priced line. Free text belongs in
                    the client message or the contract (QT-27). */}
              </div>
            )}
          </div>

          {/* Totals area */}
          <Separator />
          <div className="p-6 md:p-8">
            <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-6">
              <div className="text-sm text-muted-foreground flex items-center gap-2">
                👁 Client view <button type="button" onClick={() => setClientPreviewOpen(true)} className="text-primary underline text-xs font-medium">Change</button>
              </div>
              <div className="w-full md:w-80 space-y-3">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="text-foreground font-medium">{formatDollars(subtotal)}</span>
                </div>

                <div className="flex justify-between text-sm items-center">
                  <span className="text-muted-foreground">Discount</span>
                  {showDiscount ? (
                    <div className="w-28">
                      <MoneyInput
                        valueCents={toCents(discountAmount)}
                        onChangeCents={c => setDiscountAmount(toDollars(c))}
                        className="h-8 text-xs text-right"
                      />
                    </div>
                  ) : (
                    <button onClick={() => setShowDiscount(true)} className="text-primary underline text-xs font-medium">Add Discount</button>
                  )}
                </div>
                {discountCents > subtotalCents && (
                  <p className="text-destructive text-xs flex items-center gap-1 justify-end">
                    ⚠ Discount must not exceed subtotal
                  </p>
                )}

                <div className="flex justify-between text-sm items-center">
                  <span className="text-muted-foreground">Tax</span>
                  {showTax ? (
                    <div className="relative w-20">
                      <Input type="number" min={0} max={100} step="0.5" value={taxRate || ""} onChange={e => setTaxRate(toNumber(e.target.value, 0))} className="h-8 text-xs text-right" />
                      <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                    </div>
                  ) : (
                    <button onClick={() => setShowTax(true)} className="text-primary underline text-xs font-medium">Add Tax</button>
                  )}
                </div>

                {(showTax && taxRate > 0) && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Tax amount</span>
                    <span className="text-foreground">{formatDollars(taxAmount / 100)}</span>
                  </div>
                )}

                <Separator />
                <div className="flex justify-between text-sm font-bold">
                  <span className="text-foreground">Total</span>
                  <span className="text-foreground">{formatDollars(totalCents / 100)}</span>
                </div>

                {/* Deposit */}
                <Separator />
                {depositMode !== "none" ? (
                  <div className="space-y-2">
                    {depositMode === "deposit" && depositValue > 0 && (() => {
                      const depositAmt = depositType === "percent"
                        ? (totalCents * depositValue / 100) / 100
                        : depositValue;
                      const exceedsTotal = depositAmt > totalCents / 100;
                      return (
                        <>
                          <div className="flex items-center justify-between">
                            <button onClick={() => setDepositDialogOpen(true)} className="text-primary underline text-sm font-medium">
                              Required Deposit
                            </button>
                            <div className="flex items-center gap-2">
                              <span className="text-foreground font-medium text-sm">{formatDollars(depositAmt)}</span>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-destructive hover:text-destructive"
                                onClick={() => { setDepositMode("none"); setDepositValue(0); }}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                          {exceedsTotal && (
                            <p className="text-destructive text-xs flex items-center gap-1 justify-end">
                              ⚠ Deposit must not exceed total
                            </p>
                          )}
                          {docSettings?.quote_deposit_language && (
                            <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">
                              {docSettings.quote_deposit_language.replace(/\{\{DEPOSIT_AMOUNT\}\}/gi, formatDollars(depositAmt))}
                            </p>
                          )}
                        </>
                      );
                    })()}
                  </div>
                ) : (companySettings?.allow_deposits ?? true) ? (
                  <button onClick={() => setDepositDialogOpen(true)} className="text-primary underline text-xs font-medium">
                    Add Deposit
                  </button>
                ) : (
                  <span className="text-xs text-muted-foreground">Deposits are disabled in Online payments settings.</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Contract / Disclaimer */}
        {showContract && (
          <div className="bg-card rounded-xl border border-border p-6 md:p-8 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-extrabold text-foreground">Contract / Disclaimer</h2>
              <Button variant="ghost" size="icon" onClick={() => setShowContract(false)} className="text-muted-foreground hover:text-destructive">
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Description</Label>
              <Textarea
                value={contractText}
                onChange={e => setContractText(e.target.value)}
                className="mt-1 min-h-[100px] resize-y"
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="apply-future"
                checked={applyContractToFuture}
                onCheckedChange={(v) => setApplyContractToFuture(v === true)}
              />
              <label htmlFor="apply-future" className="text-sm text-muted-foreground cursor-pointer">Apply to all future quotes</label>
            </div>
          </div>
        )}

        {/* Internal Notes */}
        <div className="bg-card rounded-xl border border-border border-dashed p-6 md:p-8 space-y-4">
          <h2 className="text-lg font-extrabold text-foreground">Notes</h2>
          <Textarea
            value={internalNotes}
            onChange={e => setInternalNotes(e.target.value)}
            placeholder="Leave an internal note for yourself or a team member"
            className="min-h-[120px] resize-y border-dashed"
          />
        </div>

      </div>

      {/* Sticky footer */}
      <div className="fixed left-0 right-0 mobile-keyboard-safe-footer bg-card border-t border-border px-4 md:px-6 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] z-20">
        <div className="w-full flex items-center justify-end gap-3">
          <Button variant="outline" onClick={() => navigate(-1)} disabled={saving}>
            Cancel
          </Button>
          <div className="flex">
            <Button onClick={() => handleSave(false)} disabled={saving} className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-r-none gap-1.5">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save Quote
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button disabled={saving} className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-l-none border-l border-primary-foreground/20 px-2">
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={() => setEmailDialogOpen(true)} className="gap-2 cursor-pointer">
                  <Mail className="h-4 w-4 text-muted-foreground" />
                  Send as Email
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => { handleSave(false, true, true).then((id) => { if (id) { setSavedQuoteId(id); setSmsDialogOpen(true); } }); }} className="gap-2 cursor-pointer">
                  <MessageSquare className="h-4 w-4 text-muted-foreground" />
                  Send as Text Message
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={async () => {
                    // Save the quote, then run the real conversion (same as
                    // QuoteDetail): create the job, mark converted, open it.
                    const id = await handleSave(false, false, true);
                    if (!id) return;
                    setActing(true);
                    try {
                      const { data: quote, error: quoteError } = await supabase.from("quotes").select("subject, notes, customer_id, property_id, amount_total, status, converted_at").eq("id", id).single();
                      // A job built from a read that failed has no client and no
                      // total, and can't be told apart from a second job (XC-02).
                      if (quoteError) throw quoteError;
                      // The quote this form saved can have become a job elsewhere
                      // since (a second tab, or the quote page after a text).
                      if (quoteWasConverted(quote)) throw new Error("This quote was already converted to a job.");
                      if (await existingJobForQuote(id)) throw new Error("This quote already has a job, so a second one was not made.");
                      // Named once: the job's title and its activity row's label are the same text.
                      const jobTitle = (quote as any)?.subject || "Job from Quote";
                      const { data: job, error: jobErr } = await supabase.from("jobs").insert({
                        title: jobTitle,
                        description: `Converted from quote. ${(quote as any)?.notes || ""}`,
                        customer_id: (quote as any)?.customer_id,
                        property_id: (quote as any)?.property_id,
                        quote_id: id,
                        job_type: "service_call",
                        status: "unscheduled",
                        priority: "normal",
                        estimated_cost: ((quote as any)?.amount_total || 0) / 100,
                        created_by: user?.id,
                      }).select("id").single();
                      // Refused by the one-job-per-quote index (migration
                      // 20260917121000) when another tab converted it first.
                      if (jobErr) throw isSecondJobForQuote(jobErr) ? new Error("This quote already has a job, so a second one was not made.") : jobErr;
                      // The job's own "created" row. This insert is how the job came to exist, and no
                      // database trigger records it (JB-08). Logged before the status flip, so a failed
                      // flip still leaves the job on the record.
                      logActivity({ action: "created", entityType: "job", entityId: job.id, entityLabel: jobTitle, metadata: { quote_id: id } });
                      // Check the status flip, rows included: RLS refusing it
                      // answers with no rows and no error. The job is linked
                      // either way, so a retry is refused rather than duplicated.
                      const { data: flipped, error: convErr } = await supabase.from("quotes").update({ status: "converted", converted_at: new Date().toISOString() }).eq("id", id).select("id");
                      queryClient.invalidateQueries({ queryKey: ["quotes"] });
                      queryClient.invalidateQueries({ queryKey: ["jobs"] });
                      if (convErr || !flipped?.length) {
                        toast({
                          title: "Job created, but quote not marked converted",
                          description: `${convErr?.message ?? "You don't have permission to change this quote"}. The job is linked to it, so converting again is refused.`,
                          variant: "destructive",
                        });
                      } else {
                        toast({ title: "Quote converted to job" });
                      }
                      navigate(`/jobs/${job.id}`);
                    } catch (err: any) {
                      toast({ title: "Conversion failed", description: err.message, variant: "destructive" });
                    } finally {
                      setActing(false);
                    }
                  }}
                  disabled={saving || acting}
                  className="gap-2 cursor-pointer"
                >
                  <ArrowRightLeft className="h-4 w-4 text-muted-foreground" />
                  Convert to Job
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleSave(true)} className="gap-2 cursor-pointer">
                  <Clock className="h-4 w-4 text-muted-foreground" />
                  Mark as Awaiting Response
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {selectedCustomer && (
        <>
          <ClientPreviewDialog
            open={clientPreviewOpen}
            onOpenChange={setClientPreviewOpen}
            type="quote"
            // The fields the preview reads, built as Save builds them, so it
            // shows what the customer will get (QT-27). It used to pass the
            // lines under a key the preview never reads, with no amounts.
            data={{
              subject: title || null,
              customers: { name: selectedCustomer.name, email: selectedCustomer.email, phone: selectedCustomer.phone },
              locations: locations.find((l: any) => l.id === selectedLocationId) ?? null,
              line_items: lineItems.filter((li) => li.name.trim()).map(toLineFields),
              discount_amount: discountCents,
              tax_rate: taxRate,
              deposit_mode: depositMode,
              deposit_type: depositMode === "deposit" ? depositType : "percent",
              deposit_value: depositMode === "deposit" ? depositValue : 0,
              notes: notes || null,
              contract_text: showContract ? contractText : null,
              amount_total: totalCents,
            }}
            docSettings={docSettings}
          />
          <QuoteSmsDialog
            open={smsDialogOpen}
            onOpenChange={setSmsDialogOpen}
            customerName={selectedCustomer.name}
            customerPhone={selectedCustomer.phone || null}
            quoteNumber="Auto"
            companyName={quoteFromName}
            quoteId={savedQuoteId}
            // send-document-sms moves a draft to sent once the text is out. The
            // form does not assume it: its next save reads the status back.
            onSent={() => queryClient.invalidateQueries({ queryKey: ["quotes"] })}
          />
          <QuoteEmailDialog
            // QuoteEmailDialog seeds its subject and body with `useState(...)`,
            // so it latches whatever `companyName` was on its FIRST render and
            // never updates. The name arrives a beat after mount, so without
            // this remount the homeowner's email keeps the placeholder forever
            // — which is how "Florida's Best Pools" used to end up signed at
            // the bottom of another tenant's quote even after that tenant's own
            // name had loaded. The dialog is still closed when the name
            // resolves, so nothing typed is lost.
            key={quoteFromName}
            open={emailDialogOpen}
            onOpenChange={setEmailDialogOpen}
            onSend={async ({ subject, message, sendCopy }) => {
              // Save first (so the quote exists), then actually email it via
              // the same edge function QuoteDetail uses. The save is a draft that
              // stays on the form: send-quote-email moves it to sent once the
              // email is away. Saving it as sent and leaving for the list first
              // left an "Awaiting response" quote nobody received whenever the
              // email failed (QT-14). A failed send keeps the dialog open, and a
              // retry finds the same quote unchanged, so nothing is written twice.
              const savedId = await handleSave(false, true, true);
              if (!savedId) throw new Error("Quote could not be saved");
              const { data, error } = await supabase.functions.invoke("send-quote-email", {
                body: {
                  quote_id: savedId,
                  subject,
                  message,
                  send_copy: sendCopy,
                  origin: window.location.origin,
                },
              });
              if (error || (data as any)?.error) {
                const msg = (data as any)?.error || error?.message || "Could not send email";
                toast({ title: "Quote saved, but email not sent", description: msg, variant: "destructive" });
                throw new Error(msg);
              }
              toast({ title: `Quote emailed to ${(data as any)?.recipient || "client"}` });
              queryClient.invalidateQueries({ queryKey: ["quotes"] });
              navigate("/quotes");
            }}
            customerName={selectedCustomer.name}
            customerEmail={selectedCustomer.email || null}
            quoteNumber="Auto"
            companyName={quoteFromName}
            // No fallback address: QuoteEmailDialog drops the "get in touch
            // with us at ..." clause when this is null. Sending a homeowner
            // another company's inbox is worse than omitting the sentence.
            companyEmail={companySettings?.email?.trim() || null}
            totalFormatted={formatDollars(totalCents / 100)}
          />
        </>
      )}

      {/* Deposit Dialog: a deposit only, see depositMode (QT-03) */}
      <Dialog open={depositDialogOpen} onOpenChange={setDepositDialogOpen}>
        <DialogContent className="mobile-keyboard-safe-dialog sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">Required Deposit</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <p className="text-sm text-muted-foreground">Collect an upfront payment on quote approval</p>
            <div className="flex items-center justify-between gap-4">
              {/* Segmented toggle */}
              <div className="inline-flex rounded-md border border-border overflow-hidden">
                <button
                  type="button"
                  onClick={() => setDepositType("percent")}
                  className={`px-5 py-2 text-sm font-medium transition-colors ${
                    depositType === "percent"
                      ? "bg-primary/5 text-primary border border-primary ring-1 ring-primary rounded-md -m-px z-10"
                      : "text-muted-foreground hover:bg-muted/50"
                  }`}
                >
                  %
                </button>
                <button
                  type="button"
                  onClick={() => setDepositType("flat")}
                  className={`px-5 py-2 text-sm font-medium transition-colors ${
                    depositType === "flat"
                      ? "bg-primary/5 text-primary border border-primary ring-1 ring-primary rounded-md -m-px z-10"
                      : "text-muted-foreground hover:bg-muted/50"
                  }`}
                >
                  $
                </button>
              </div>
              {/* Value input */}
              {depositType === "percent" ? (
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={depositValue || ""}
                  onChange={e => setDepositValue(toNumber(e.target.value, 0))}
                  className="h-10 w-32 text-sm text-right"
                  placeholder="0%"
                />
              ) : (
                <MoneyInput
                  valueCents={toCents(depositValue)}
                  onChangeCents={c => setDepositValue(toDollars(c))}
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
                setDepositMode("none");
                setDepositValue(0);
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
                  setDepositMode("deposit");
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

/* ─── Line Item Row ─── */
function LineItemRow({
  item, index, isOnly, showNameError, onUpdate, onRemove, onImageSelect, onImageRemove, products, onSaveNewProduct,
}: {
  item: LineItem; index: number; isOnly: boolean; showNameError?: boolean;
  onUpdate: (field: keyof LineItem, value: any) => void;
  onRemove: () => void;
  onImageSelect: (file: File) => void;
  onImageRemove: () => void;
  products: { id: string; name: string; description: string | null; type: string; unit_cost: number | null; unit_price?: number | null }[];
  onSaveNewProduct: (lineId: string, name: string, description: string, unitPrice: number) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [nameOpen, setNameOpen] = useState(false);
  const nameRef = useRef<HTMLDivElement>(null);

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };

  const filteredProducts = useMemo(() => {
    if (!item.name.trim()) return products;
    const q = item.name.toLowerCase();
    return products.filter(p => p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q));
  }, [products, item.name]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (nameRef.current && !nameRef.current.contains(e.target as Node)) setNameOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div ref={setNodeRef} style={style} className="space-y-3 pb-5 border-b border-border last:border-b-0 relative group">
      {/* Name / Qty / Price / Total row */}
      <div className="grid grid-cols-1 md:grid-cols-[auto_1fr_100px_130px_130px] gap-3 items-end">
        {/* Drag handle */}
        <div
          {...attributes}
          {...listeners}
          className="hidden md:flex items-center justify-center h-11 mt-auto cursor-grab active:cursor-grabbing text-muted-foreground/40 hover:text-muted-foreground transition-colors"
          title="Drag to reorder"
        >
          <GripVertical className="h-4 w-4" />
        </div>
        <div ref={nameRef} className="relative">
          <Label className="text-xs text-muted-foreground">Name ℹ️</Label>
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
            className={`mt-1 h-11 ${showNameError ? "border-destructive ring-1 ring-destructive" : ""}`}
          />
          {nameOpen && (item.name.trim() || filteredProducts.length > 0) && (
            <div className="absolute z-50 left-0 right-0 top-full mt-1 bg-popover border border-border rounded-lg shadow-lg max-h-60 overflow-y-auto">
              {filteredProducts.map(p => (
                <button
                  key={p.id}
                  type="button"
                  className="w-full text-left px-3 py-2 hover:bg-muted/50 transition-colors flex items-center justify-between gap-2"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onUpdate("name", p.name);
                    onUpdate("description", p.description || "");
                    onUpdate("unit_amount", productPrice(p));
                    // Record WHICH catalogue row was picked. Without this the
                    // line keeps the catalogue's price and loses every trace of
                    // where it came from, and the job page can never find a cost.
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
              {item.name.trim() && !products.some(p => p.name.toLowerCase() === item.name.trim().toLowerCase()) && (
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
          {showNameError && (
            <p className="text-destructive text-xs mt-1 flex items-center gap-1">⚠ Line item name is required</p>
          )}
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Quantity</Label>
          {/* Decimals are kept: parseInt saved 1.5 hours as 1 (QT-30). */}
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
            onChange={e => { if (e.target.files?.[0]) onImageSelect(e.target.files[0]); }}
          />
          {item.image_preview ? (
            <div className="relative mt-5 w-full aspect-square rounded-lg overflow-hidden border border-border bg-muted/20">
              <img src={item.image_preview} alt="" className="w-full h-full object-cover" loading="lazy" decoding="async" />
              <button
                onClick={onImageRemove}
                className="absolute top-1 right-1 bg-foreground/70 text-background rounded-full p-0.5 hover:bg-foreground transition-colors"
              >
                <X className="h-3.5 w-3.5" />
              </button>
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
            id={`optional-${index}`}
          />
          <label htmlFor={`optional-${index}`} className="text-sm text-muted-foreground cursor-pointer">Mark as optional</label>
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
