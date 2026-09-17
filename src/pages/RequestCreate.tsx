import { useState, useEffect, useMemo, useCallback } from "react";
import { logActivity } from "@/lib/activity-log";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { fetchRouteTechs } from "@/lib/route-techs";
import { invalidateWorkOrderRelated } from "@/lib/query-keys";
import { REQUEST_TYPE_CONFIG } from "@/lib/request-types";
import { useRequestFieldDefs, RequestCustomFieldInputs, defaultsFor, isFieldEmpty, saveRequestCustomFields, type FieldValueMap } from "@/components/WorkOrderCustomFields";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import {
  X, User, Plus, CalendarIcon, Loader2, Clock, UserCheck, Search, MapPin,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useIsMobile } from "@/hooks/use-mobile";
import { Calendar } from "@/components/ui/calendar";
import { SERVICE_TIME_WINDOW, SERVICE_TIME_WINDOW_MESSAGE, serviceTimeInWindow } from "@/lib/work-order-rules";

// Whether a client is still a lead. customers.status, not lead_pipeline_status:
// converting a lead (LeadDetail) sets status 'active' and leaves the pipeline
// column at 'won' or wherever it was, so that column called paying clients
// leads.
const isLeadCustomer = (c: { status?: string | null } | null | undefined): boolean => c?.status === "lead";

export default function RequestCreate() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();

  const preCustomer = searchParams.get("customer") || "";
  const leadId = searchParams.get("lead") || "";
  const [customerId, setCustomerId] = useState(preCustomer);
  const [locationId, setLocationId] = useState("");
  const [requestType, setRequestType] = useState("");
  const [notes, setNotes] = useState("");
  const [scheduledDate, setScheduledDate] = useState<Date | undefined>();
  const [dateOpen, setDateOpen] = useState(false);
  const [scheduledTime, setScheduledTime] = useState<string>("");
  const [assignedTo, setAssignedTo] = useState("");
  // Inline address fix for a selected location/lead with no address on file
  const [addrForm, setAddrForm] = useState({ address: "", city: "", state: "", zip: "" });
  const [savingAddress, setSavingAddress] = useState(false);
  const [addressPromptOpen, setAddressPromptOpen] = useState(false);
  // New property (location) creation from within the picker
  const [newPropOpen, setNewPropOpen] = useState(false);
  const [savingProp, setSavingProp] = useState(false);
  const [propForm, setPropForm] = useState({ customerId: "", name: "", address: "", city: "", state: "", zip: "" });

  // Type-specific custom fields
  const { data: customFieldDefs = [] } = useRequestFieldDefs(requestType);
  const [customValues, setCustomValues] = useState<FieldValueMap>({});
  useEffect(() => {
    setCustomValues(defaultsFor(customFieldDefs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customFieldDefs.map((d) => d.id).join(",")]);

  // Prefill from lead
  const { data: leadRecord } = useQuery({
    queryKey: ["lead-prefill", leadId],
    enabled: !!leadId,
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data, error: customersError } = await supabase.from("customers").select("*").eq("id", leadId).single();
      if (customersError) throw customersError;
      return data;
    },
  });

  useEffect(() => {
    if (!leadRecord) return;
    setCustomerId(leadRecord.id);
    if (!requestType) setRequestType("New Client Pool Inspection");
    if (!notes) {
      const parts = [
        (leadRecord as any).notes,
        (leadRecord as any).address && `Address: ${[(leadRecord as any).address, (leadRecord as any).city, (leadRecord as any).state, (leadRecord as any).zip].filter(Boolean).join(", ")}`,
        (leadRecord as any).phone && `Phone: ${(leadRecord as any).phone}`,
        (leadRecord as any).email && `Email: ${(leadRecord as any).email}`,
        (leadRecord as any).lead_source && `Source: ${(leadRecord as any).lead_source}`,
      ].filter(Boolean);
      if (parts.length) setNotes(parts.join("\n"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadRecord]);

  // Customer-location search
  const [custLocSearch, setCustLocSearch] = useState("");
  const [showCustLocPicker, setShowCustLocPicker] = useState(false);

  // The two lists behind the customer-location picker. A plain select stops at
  // PostgREST's 1000-row response cap, so past roughly the letter M the picker
  // simply had no entry for a client or property that exists — ranging is what
  // makes "all" true. The trailing .order("id") gives the pages a unique
  // tiebreaker so no row is skipped or repeated across a boundary.
  //
  // status rides along here because the picker's second section (clients with
  // no property of their own) and the trigger label leads by it: it used to
  // come from a second, separate select of the same table. Two full passes over
  // customers was already wasteful at 1000 rows and is 1503 rows twice now that
  // both page properly. It replaces lead_pipeline_status, which a converted
  // client keeps (see isLeadCustomer).
  const { data: customers = [] } = useQuery({
    queryKey: ["customers"],
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase
          .from("customers")
          .select("id, name, email, phone, address, city, state, zip, status")
          .order("name")
          .order("id")
          .range(from, to)
      ),
  });

  // staleTime 0 and refetchOnMount 'always' still hand back the list cached on
  // an earlier visit to this form (gcTime is 15 minutes) while this read runs,
  // and adding a pool on a client's page does not invalidate this key. So
  // anything that decides which pools a client has waits for the read made on
  // this mount (isFetchedAfterMount), as InvoiceCreate does for its job.
  //
  // Active properties only, as in JobCreate: an archived pool (the Pools page,
  // a bulk archive, or archiving its client) is never offered or preselected.
  // A client whose pools are all archived is then offered like a client with
  // no pool, against their billing address. activePropertiesOf still checks
  // `active`, which costs nothing and keeps that rule in one place if this read
  // ever widens.
  const {
    data: allLocations = [],
    isSuccess: locationsSucceeded,
    isFetchedAfterMount: locationsFetchedAfterMount,
    isError: locationsFailed,
    error: locationsError,
    refetch: refetchLocations,
  } = useQuery({
    queryKey: ["all-locations"],
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase
          .from("locations")
          .select("id, name, address, city, state, zip, customer_id, active")
          .eq("active", true)
          .order("name")
          .order("id")
          .range(from, to)
      ),
  });
  // isFetchedAfterMount is true after a failed read too, and while the retry of
  // a read that has never succeeded runs, React Query puts the query back to
  // pending with no error, so isError is false in that window and the list is
  // still the empty default. Only a read on this mount that succeeded says
  // which pools a client has.
  const locationsReady = locationsFetchedAfterMount && locationsSucceeded;

  const { data: agents = [] } = useQuery({
    queryKey: ["route-techs"],
    queryFn: async () => {
      return await fetchRouteTechs();
    },
    staleTime: 5 * 60 * 1000,
  });

  const selectedCustomer = customers.find((c) => c.id === customerId);
  const selectedLocation = allLocations.find((l) => l.id === locationId);
  const selectedLead = !selectedLocation ? customers.find((c) => c.id === customerId) : null;

  const activePropertiesOf = useCallback(
    (cid: string) =>
      allLocations.filter(
        (l: { customer_id: string | null; active: boolean | null }) => l.customer_id === cid && l.active !== false,
      ),
    [allLocations],
  );

  // Opened from a client's page (?customer=): a client with exactly one active
  // property gets it, since a work order for a client with a pool belongs at
  // the pool; saving it against the billing address instead is what WO-04 was.
  // A client with several gets no guess (Save asks). Decided once, and only
  // from this mount's own read, never the cached list: a client who has just
  // had a second pool added would otherwise get the first one picked for them.
  const [presetPropertyApplied, setPresetPropertyApplied] = useState(false);
  useEffect(() => {
    if (presetPropertyApplied || !preCustomer || leadId || !locationsReady) return;
    setPresetPropertyApplied(true);
    if (locationId || customerId !== preCustomer) return;
    const props = activePropertiesOf(preCustomer);
    if (props.length === 1) setLocationId(props[0].id);
  }, [presetPropertyApplied, preCustomer, leadId, locationsReady, activePropertiesOf, locationId, customerId]);

  // Build combined customer-location list for search (clients with no property
  // of their own, leads included, appear as customer-only entries).
  type PickerOpt = {
    customerId: string;
    locationId: string | null;
    label: string;
    sub: string;
    custName: string;
    isLead?: boolean;
  };
  // Indexed and memoised, not scanned per row: pairing 1483 properties with
  // 1503 clients by .find() is two million comparisons, and this ran again on
  // every keystroke in the search box. That was survivable only while both
  // lists were being truncated at 1000.
  const custLocOptions: PickerOpt[] = useMemo(() => {
    const custById = new Map<string, any>(customers.map((c: any) => [c.id, c]));
    const customerHasProperty = new Set<string>(allLocations.map((l: any) => l.customer_id));
    const locationOptions: PickerOpt[] = allLocations.map((loc: any) => {
      const cust = custById.get(loc.customer_id);
      return {
        customerId: loc.customer_id,
        locationId: loc.id,
        label: `${cust?.name || "Unknown"} — ${loc.name}`,
        sub: [loc.address, loc.city, loc.state].filter(Boolean).join(", "),
        custName: cust?.name || "",
      };
    });
    const customerOnlyOptions: PickerOpt[] = customers
      .filter((c: any) => !customerHasProperty.has(c.id))
      .map((c: any) => ({
        customerId: c.id,
        locationId: null,
        label: isLeadCustomer(c) ? `${c.name} (Lead)` : c.name,
        sub: [c.address, c.city, c.state].filter(Boolean).join(", ") || "No address on file",
        custName: c.name,
        isLead: isLeadCustomer(c),
      }));
    return [...locationOptions, ...customerOnlyOptions];
  }, [customers, allLocations]);

  const filteredCustLoc = useMemo(() => {
    const q = custLocSearch.trim().toLowerCase();
    if (!q) return custLocOptions;
    return custLocOptions.filter((o) => o.label.toLowerCase().includes(q) || o.sub.toLowerCase().includes(q));
  }, [custLocOptions, custLocSearch]);

  const handleSave = async () => {
    if (!requestType) {
      toast.error("Please select a work order type");
      return;
    }
    // Marked required, and nothing else stops it: with no client there is no
    // property and no address to snapshot either, so the insert wrote a work
    // order with nobody to bill and nowhere to send a tech.
    if (!customerId) {
      toast.error("Please select a customer or location");
      return;
    }
    if (!locationId) {
      // Whether this client has a pool is known only from this mount's read.
      // An empty, failed or cached list here let Save through with the billing
      // address for a client who has pools, and so did the retry below while it
      // was still running.
      if (locationsFailed) {
        toast.error("Couldn't load this client's properties", { description: locationsError?.message });
        void refetchLocations();
        return;
      }
      if (!locationsReady) {
        toast.error("Still loading this client's properties", { description: "Try again in a moment." });
        return;
      }
      const activeCount = activePropertiesOf(customerId).length;
      if (activeCount > 0) {
        toast.error(
          "Pick which property this work order is for",
          activeCount > 1
            ? { description: `${selectedCustomer?.name ?? "This client"} has ${activeCount} properties.` }
            : undefined,
        );
        setCustLocSearch(selectedCustomer?.name ?? "");
        setShowCustLocPicker(true);
        return;
      }
    }
    if (!scheduledDate) {
      toast.error("Please select a service date");
      return;
    }
    // The same window the detail page's edit and reschedule enforce.
    if (!serviceTimeInWindow(scheduledTime)) {
      toast.error(SERVICE_TIME_WINDOW_MESSAGE);
      return;
    }
    if (!assignedTo) {
      toast.error("Please assign a tech");
      return;
    }
    const addressMissing =
      (selectedLocation && !selectedLocation.address?.trim()) ||
      (selectedLead && !selectedLead.address?.trim());
    if (addressMissing) {
      setAddressPromptOpen(true);
      toast.error("Address needed", {
        description: "Add the service address below and tap Save address — it will be saved to this lead too.",
      });
      return;
    }

    setSaving(true);

    // No linked property: snapshot the customer/lead's own address onto the work order
    const addrSource: any = !locationId ? (selectedLead || selectedCustomer) : null;
    const overrideSnapshot =
      addrSource && addrSource.address?.trim()
        ? {
            name: addrSource.name || "Customer address",
            address: addrSource.address || "",
            city: addrSource.city || "",
            state: addrSource.state || "",
            zip: addrSource.zip || "",
          }
        : null;

    const missingCustom = customFieldDefs.filter((d) => d.is_required && isFieldEmpty(d, customValues[d.id]));
    if (missingCustom.length) {
      setSaving(false);
      toast.error(`Required: ${missingCustom.map((m) => m.display_name).join(", ")}`);
      return;
    }

    const { data: inserted, error } = await supabase.from("work_orders").insert({
      customer_id: customerId || null,
      // property_id, not location_id. work_orders has no location_id column, so
      // this insert returned PGRST204 every time and NO work order could be
      // created at all -- the form just failed. Same defect as the invoice
      // create path: `locations` is a compat view over `properties`, and the
      // id being passed is a property id.
      property_id: locationId || null,
      location_override: overrideSnapshot,
      title: requestType,
      work_order_type: requestType,
      description: notes.trim() || null,
      scheduled_date: scheduledDate ? format(scheduledDate, "yyyy-MM-dd") : null,
      scheduled_time: scheduledTime || null,
      assigned_to: assignedTo || null,
      created_by: user?.id,
    }).select("id").single();

    setSaving(false);
    if (error) {
      toast.error("Error creating work order", { description: error.message });
      return;
    }
    if (inserted?.id && customFieldDefs.length) {
      try {
        await saveRequestCustomFields(inserted.id, customFieldDefs, customValues);
      } catch (e: any) {
        toast.error("Work order saved, but custom fields failed", { description: e.message });
      }
    }
    toast.success("Work order created");
    logActivity({ action: "created", entityType: "request", entityLabel: requestType });
    const sourceLeadId = leadId || (leadRecord ? leadRecord.id : "");
    if (sourceLeadId) {
      await supabase
        .from("customers")
        .update({ lead_pipeline_status: "scheduled" })
        .eq("id", sourceLeadId)
        .in("lead_pipeline_status", ["lead", "contacted"]);
    await queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
      await queryClient.invalidateQueries({ queryKey: ["lead-detail", sourceLeadId] });
    }
    invalidateWorkOrderRelated(queryClient);
    navigate("/requests");
  };

  const handleSaveAddress = async () => {
    if (!addrForm.address.trim()) {
      toast.error("Enter a street address");
      return;
    }
    setSavingAddress(true);
    const address = addrForm.address.trim();
    const city = addrForm.city.trim() || null;
    const state = addrForm.state.trim().toUpperCase() || null;
    const zip = addrForm.zip.trim() || null;
    // Properties store the street on `line1` and the postcode on `postal_code`;
    // the flat address/zip pair only exists on the customer record.
    const { error } = selectedLocation
      ? await supabase
          .from("properties")
          .update({ line1: address, city, state, postal_code: zip })
          .eq("id", selectedLocation.id)
      : await supabase.from("customers").update({ address, city, state, zip }).eq("id", customerId);
    setSavingAddress(false);
    if (error) {
      toast.error("Could not save address", { description: error.message });
      return;
    }
    toast.success("Address saved");
    setAddressPromptOpen(false);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["all-locations"] }),
      queryClient.invalidateQueries({ queryKey: ["customers"] }),
      queryClient.invalidateQueries({ queryKey: ["lead-prefill", leadId] }),
      queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] }),
      queryClient.invalidateQueries({ queryKey: ["lead-detail", customerId] }),
    ]);
  };

  // ── Customer-Location results list (shared by overlay + inline dropdown) ──
  const handleCreateProperty = async () => {
    if (!propForm.customerId) {
      toast.error("Select a client for this property");
      return;
    }
    if (!propForm.address.trim()) {
      toast.error("Enter a street address");
      return;
    }
    setSavingProp(true);
    const { data, error } = await supabase
      .from("properties")
      .insert({
        customer_id: propForm.customerId,
        nickname: propForm.name.trim() || propForm.address.trim(),
        line1: propForm.address.trim(),
        city: propForm.city.trim() || null,
        state: propForm.state.trim().toUpperCase() || null,
        postal_code: propForm.zip.trim() || null,
      })
      .select("id, customer_id")
      .single();
    setSavingProp(false);
    if (error || !data) {
      toast.error("Could not create property", { description: error?.message });
      return;
    }
    toast.success("Property created");
    setCustomerId(data.customer_id);
    setLocationId(data.id);
    setNewPropOpen(false);
    await queryClient.invalidateQueries({ queryKey: ["all-locations"] });
  };

  const custLocList = (
    <>
      <button
        onClick={() => {
          setPropForm({ customerId: customerId || "", name: "", address: "", city: "", state: "", zip: "" });
          setShowCustLocPicker(false);
          setNewPropOpen(true);
        }}
        className="w-full flex items-center gap-3 px-4 py-3 hover:bg-muted/60 active:bg-muted/60 transition-colors border-b border-border text-left"
      >
        <div className="h-9 w-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
          <Plus className="h-4 w-4 text-primary" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-[15px] font-semibold text-foreground">Add new property</p>
          <p className="text-[13px] text-muted-foreground">Create a property for an existing client</p>
        </div>
      </button>
      {filteredCustLoc.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-muted-foreground">No results found</div>
      ) : (
        filteredCustLoc.map((o) => (
          <button
            key={`${o.customerId}-${o.locationId ?? "lead"}`}
            onClick={() => {
              setCustomerId(o.customerId);
              setLocationId(o.locationId ?? "");
              setShowCustLocPicker(false);
            }}
            className="w-full flex items-center gap-3 px-4 py-3 hover:bg-muted/60 active:bg-muted/60 transition-colors border-b border-border last:border-b-0 text-left"
          >
            <div className={`h-9 w-9 rounded-full flex items-center justify-center shrink-0 ${o.isLead ? "bg-amber-100" : "bg-muted"}`}>
              {o.isLead ? <User className="h-4 w-4 text-amber-700" /> : <MapPin className="h-4 w-4 text-muted-foreground" />}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[15px] font-semibold text-foreground truncate">{o.label}</p>
              <p className="text-[13px] text-muted-foreground truncate">{o.sub}</p>
            </div>
          </button>
        ))
      )}
    </>
  );

  // ── Customer-Location picker overlay (mobile only) ──
  if (showCustLocPicker && isMobile) {
    return (
      <div className="min-h-screen mobile-keyboard-safe-page bg-background pb-[calc(1.5rem+env(safe-area-inset-bottom)+var(--keyboard-inset-height))]">
        <div className="sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center gap-3">
          <button onClick={() => setShowCustLocPicker(false)} className="p-1"><X className="h-5 w-5 text-foreground" /></button>
          <span className="text-lg font-bold text-foreground">Select Customer & Location</span>
        </div>
        <div className="px-4 pt-4 pb-20">
          <div className="relative mb-4">
            <Input placeholder="Search customers or locations..." value={custLocSearch} onChange={(e) => setCustLocSearch(e.target.value)} className="pl-9 h-11" />
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          </div>
          <div className="mobile-keyboard-safe-list border border-border rounded-xl overflow-hidden overflow-y-auto">
            {custLocList}
          </div>
        </div>
      </div>
    );
  }

  // ── MAIN FORM ──
  return (
    <div className="min-h-screen mobile-keyboard-safe-page bg-background pb-[calc(7rem+env(safe-area-inset-bottom)+var(--keyboard-inset-height))]">
      {/* Header */}
      <div className="sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate(-1)} className="p-1">
            <X className="h-5 w-5 text-foreground" />
          </button>
          <span className="text-lg font-bold text-foreground">New Work Order</span>
        </div>
      </div>

      <div className="px-4 space-y-0">
        {/* Work Order Type + Customer-Location row */}
        <div className="border-b border-border py-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Work Order Type */}
            <div>
              <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">
                <span className="text-destructive">*</span> Work Order Type
              </Label>
              <Select value={requestType} onValueChange={setRequestType}>
                <SelectTrigger className="h-11 text-sm">
                  <SelectValue placeholder="Select type..." />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(REQUEST_TYPE_CONFIG).map(([key, cfg]) => (
                    <SelectItem key={key} value={key}>
                      <span className="flex items-center gap-2">
                        <span className={`h-2 w-2 rounded-full ${cfg.dot}`} />
                        {cfg.label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Customer - Location (searchable) */}
            <div>
              <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">
                <span className="text-destructive">*</span> Customer - Location
              </Label>
              <Popover open={!isMobile && showCustLocPicker} onOpenChange={(o) => !isMobile && setShowCustLocPicker(o)}>
                <PopoverTrigger asChild>
                  <button
                    onClick={() => isMobile && setShowCustLocPicker(true)}
                    className="w-full h-11 flex items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background hover:bg-muted/50 transition-colors"
                  >
                    <span className={(selectedCustomer && selectedLocation) || selectedLead ? "text-foreground" : "text-muted-foreground"}>
                      {selectedCustomer && selectedLocation
                        ? `${selectedCustomer.name} — ${selectedLocation.name}`
                        : selectedLead
                        ? `${selectedLead.name}${isLeadCustomer(selectedLead) ? " (Lead)" : ""}`
                        : "Select..."}
                    </span>
                    <Search className="h-4 w-4 text-muted-foreground" />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  className="p-0 w-[var(--radix-popover-trigger-width)]"
                  align="start"
                  onOpenAutoFocus={(e) => e.preventDefault()}
                >
                  <div className="relative p-2 border-b border-border">
                    <Input
                      autoFocus
                      placeholder="Search customers or locations..."
                      value={custLocSearch}
                      onChange={(e) => setCustLocSearch(e.target.value)}
                      className="pl-9 h-10"
                    />
                    <Search className="absolute left-5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="max-h-[320px] overflow-y-auto">{custLocList}</div>
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </div>

        {/* Type-specific fields */}
        {customFieldDefs.length > 0 && (
          <div className="border-b border-border py-4 space-y-3">
            <Label className="text-sm font-bold text-muted-foreground block">{requestType} Details</Label>
            <RequestCustomFieldInputs
              defs={customFieldDefs}
              values={customValues}
              onChange={(id, v) => setCustomValues((p) => ({ ...p, [id]: v }))}
            />
          </div>
        )}

        {/* Notes / Work Needed */}
        <div className="border-b border-border py-4">
          {/* Selected address preview */}
          {(selectedLocation || selectedLead || (!locationId && selectedCustomer)) && (() => {
            const target: any = selectedLocation || selectedLead || selectedCustomer;
            const hasAddr = !!target?.address?.trim();
            const fullAddr = [target?.address, target?.city, target?.state, target?.zip].filter(Boolean).join(", ");
            return (
              <div className={`mb-4 rounded-md border px-3 py-2 ${hasAddr ? "border-border bg-muted/40" : "border-amber-500/50 bg-amber-500/10"}`}>
                <div className="flex items-start gap-2">
                  <MapPin className={`h-4 w-4 mt-0.5 shrink-0 ${hasAddr ? "text-muted-foreground" : "text-amber-600"}`} />
                  <div className="text-sm flex-1 min-w-0">
                    <p className="font-semibold text-foreground">
                      {selectedLocation
                        ? selectedLocation.name
                        : selectedLead
                        ? `${selectedLead.name}${isLeadCustomer(selectedLead) ? " (Lead)" : ""}`
                        : selectedCustomer?.name}
                    </p>
                    <p className={hasAddr ? "text-muted-foreground" : "text-amber-700"}>
                      {hasAddr ? fullAddr : "No address on file — add the service address below to continue."}
                    </p>
                  </div>
                  {!hasAddr && !addressPromptOpen && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setAddressPromptOpen(true)}>
                      Add address
                    </Button>
                  )}
                </div>
                {!hasAddr && addressPromptOpen && (
                  <div className="mt-3 space-y-2">
                    <Input
                      placeholder="Street address"
                      value={addrForm.address}
                      onChange={(e) => setAddrForm((f) => ({ ...f, address: e.target.value }))}
                      className="h-10"
                    />
                    <div className="grid grid-cols-3 gap-2">
                      <Input
                        placeholder="City"
                        value={addrForm.city}
                        onChange={(e) => setAddrForm((f) => ({ ...f, city: e.target.value }))}
                        className="h-10"
                      />
                      <Input
                        placeholder="State"
                        maxLength={2}
                        value={addrForm.state}
                        onChange={(e) => setAddrForm((f) => ({ ...f, state: e.target.value.replace(/[^a-zA-Z]/g, "").toUpperCase() }))}
                        className="h-10"
                      />
                      <Input
                        placeholder="ZIP"
                        inputMode="numeric"
                        maxLength={5}
                        value={addrForm.zip}
                        onChange={(e) => setAddrForm((f) => ({ ...f, zip: e.target.value.replace(/\D/g, "") }))}
                        className="h-10"
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleSaveAddress}
                      disabled={savingAddress}
                      className="bg-primary hover:bg-primary/90 text-primary-foreground"
                    >
                      {savingAddress ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null}
                      Save address
                    </Button>
                  </div>
                )}
              </div>
            );
          })()}
          <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">
            Notes / Work Needed
          </Label>
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Describe the work needed..."
            className="min-h-[120px] text-sm bg-card"
          />
        </div>

        {/* Service Date */}
        <div className="border-b border-border py-4">
          <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">
            <span className="text-destructive">*</span> Service Date <span className="text-muted-foreground font-normal">(time optional, 6:00 AM – 8:00 PM)</span>
          </Label>
          <div className="flex flex-col gap-2">
            <Popover open={dateOpen} onOpenChange={setDateOpen}>
              <PopoverTrigger asChild>
                <button className="w-full sm:w-64 h-11 flex items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm">
                  <span className={scheduledDate ? "text-foreground" : "text-muted-foreground"}>
                    {scheduledDate ? format(scheduledDate, "MMM d, yyyy") : "Select date"}
                  </span>
                  <CalendarIcon className="h-4 w-4 text-muted-foreground" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={scheduledDate}
                  onSelect={(d) => { setScheduledDate(d); if (d) setDateOpen(false); }}
                  initialFocus
                  className="p-3 pointer-events-auto"
                />
              </PopoverContent>
            </Popover>
            <div className="flex items-center gap-2">
              <div className="relative w-36 sm:w-40">
                <Clock className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <Input
                  type="time"
                  step={60}
                  min={SERVICE_TIME_WINDOW.min}
                  max={SERVICE_TIME_WINDOW.max}
                  value={scheduledTime}
                  onChange={(e) => setScheduledTime(e.target.value)}
                  disabled={!scheduledDate}
                  className="h-9 pl-8 pr-2 text-xs"
                />
              </div>
              {scheduledTime && (
                <button onClick={() => setScheduledTime("")} className="text-xs text-muted-foreground hover:text-destructive">Clear</button>
              )}
            </div>
          </div>
        </div>

        {/* Assigned Tech */}
        <div className="border-b border-border py-4">
          <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">
            <span className="text-destructive">*</span> Assigned Tech
          </Label>
          <div className="flex items-center gap-3">
            <UserCheck className="h-5 w-5 text-foreground shrink-0" />
            <Select value={assignedTo} onValueChange={setAssignedTo}>
              <SelectTrigger className="h-11 text-sm flex-1">
                <SelectValue placeholder="Assign later" />
              </SelectTrigger>
              <SelectContent>
                {agents.map((a) => (
                  <SelectItem key={a.user_id} value={a.user_id}>{a.full_name || "Unnamed"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {assignedTo && (
              <button onClick={() => setAssignedTo("")} className="text-xs text-muted-foreground hover:text-destructive">Clear</button>
            )}
          </div>
        </div>
      </div>

      {/* Add new property dialog */}
      <Dialog open={newPropOpen} onOpenChange={setNewPropOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add New Property</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">
                <span className="text-destructive">*</span> Client
              </Label>
              <Select value={propForm.customerId} onValueChange={(v) => setPropForm((f) => ({ ...f, customerId: v }))}>
                <SelectTrigger className="h-11 text-sm"><SelectValue placeholder="Select client..." /></SelectTrigger>
                <SelectContent className="max-h-[260px]">
                  {customers.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">
                <span className="text-destructive">*</span> Street Address
              </Label>
              <Input value={propForm.address} onChange={(e) => setPropForm((f) => ({ ...f, address: e.target.value }))} placeholder="123 Main St" className="h-11" />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">City</Label>
                <Input value={propForm.city} onChange={(e) => setPropForm((f) => ({ ...f, city: e.target.value }))} className="h-11" />
              </div>
              <div>
                <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">State</Label>
                <Input value={propForm.state} onChange={(e) => setPropForm((f) => ({ ...f, state: e.target.value }))} maxLength={2} className="h-11" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">ZIP</Label>
                <Input value={propForm.zip} onChange={(e) => setPropForm((f) => ({ ...f, zip: e.target.value.replace(/\D/g, "").slice(0, 5) }))} inputMode="numeric" className="h-11" />
              </div>
              <div>
                <Label className="text-sm font-bold text-muted-foreground mb-1.5 block">Property Name</Label>
                <Input value={propForm.name} onChange={(e) => setPropForm((f) => ({ ...f, name: e.target.value }))} placeholder="Optional" className="h-11" />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewPropOpen(false)}>Cancel</Button>
            <Button onClick={handleCreateProperty} disabled={savingProp}>
              {savingProp && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Create & Use
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sticky save button */}
      <div className="fixed left-0 right-0 mobile-keyboard-safe-footer bg-card border-t border-border z-20 pb-[env(safe-area-inset-bottom)]">
        <div className="px-4 py-3">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="w-full h-12 text-[15px] font-bold bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Save Work Order
          </Button>
        </div>
      </div>
    </div>
  );
}
