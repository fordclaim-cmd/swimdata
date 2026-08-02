import { useState, useEffect } from "react";
import { logActivity } from "@/lib/activity-log";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { fetchRouteTechs } from "@/lib/route-techs";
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
import { Calendar } from "@/components/ui/calendar";

const REQUEST_TYPE_CONFIG: Record<string, { label: string; color: string; dot: string }> = {
  "Service Call": { label: "Service Call", color: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500" },
  "Pool Inspection": { label: "Pool Inspection", color: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  "Repair": { label: "Repair", color: "bg-amber-50 text-amber-700 border-amber-200", dot: "bg-amber-500" },
  "Pool Startup": { label: "Pool Startup", color: "bg-purple-50 text-purple-700 border-purple-200", dot: "bg-purple-500" },
};

export default function RequestCreate() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);
  const queryClient = useQueryClient();

  const preCustomer = searchParams.get("customer") || "";
  const leadId = searchParams.get("lead") || "";
  const [customerId, setCustomerId] = useState(preCustomer);
  const [locationId, setLocationId] = useState("");
  const [requestType, setRequestType] = useState("");
  const [notes, setNotes] = useState("");
  const [scheduledDate, setScheduledDate] = useState<Date | undefined>();
  const [scheduledTime, setScheduledTime] = useState<string>("");
  const [assignedTo, setAssignedTo] = useState("");

  // Prefill from lead
  const { data: leadRecord } = useQuery({
    queryKey: ["lead-prefill", leadId],
    enabled: !!leadId,
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data } = await supabase.from("customers").select("*").eq("id", leadId).single();
      return data;
    },
  });

  useEffect(() => {
    if (!leadRecord) return;
    setCustomerId(leadRecord.id);
    if (!requestType) setRequestType("Pool Inspection");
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

  const { data: customers = [] } = useQuery({
    queryKey: ["customers"],
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data } = await supabase.from("customers").select("id, name, email, phone").order("name");
      return data || [];
    },
  });

  const { data: allLocations = [] } = useQuery({
    queryKey: ["all-locations"],
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data } = await supabase.from("locations").select("id, name, address, city, state, zip, customer_id").order("name");
      return data || [];
    },
  });

  // Leads (customers in lead pipeline) — selectable as customer-location using their address
  const { data: leads = [] } = useQuery({
    queryKey: ["leads-for-request-picker"],
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async () => {
      const { data } = await supabase
        .from("customers")
        .select("id, name, address, city, state, zip, lead_pipeline_status")
        .not("lead_pipeline_status", "is", null)
        .order("name");
      return data || [];
    },
  });

  const { data: agents = [] } = useQuery({
    queryKey: ["route-techs"],
    queryFn: async () => {
      return await fetchRouteTechs();
    },
    staleTime: 5 * 60 * 1000,
  });

  const selectedCustomer = customers.find((c) => c.id === customerId);
  const selectedLocation = allLocations.find((l) => l.id === locationId);
  const selectedLead = !selectedLocation ? leads.find((l) => l.id === customerId) : null;

  // Build combined customer-location list for search (includes leads as customer-only entries)
  type PickerOpt = {
    customerId: string;
    locationId: string | null;
    label: string;
    sub: string;
    custName: string;
    isLead?: boolean;
  };
  const locationOptions: PickerOpt[] = allLocations.map((loc) => {
    const cust = customers.find((c) => c.id === loc.customer_id);
    return {
      customerId: loc.customer_id,
      locationId: loc.id,
      label: `${cust?.name || "Unknown"} — ${loc.name}`,
      sub: [loc.address, loc.city, loc.state].filter(Boolean).join(", "),
      custName: cust?.name || "",
    };
  });
  const leadOptions: PickerOpt[] = leads
    .filter((l: any) => !allLocations.some((loc) => loc.customer_id === l.id))
    .map((l: any) => ({
      customerId: l.id,
      locationId: null,
      label: `${l.name} (Lead)`,
      sub: [l.address, l.city, l.state].filter(Boolean).join(", ") || "No address on file",
      custName: l.name,
      isLead: true,
    }));
  const custLocOptions: PickerOpt[] = [...locationOptions, ...leadOptions];

  const filteredCustLoc = custLocSearch.trim()
    ? custLocOptions.filter((o) =>
        o.label.toLowerCase().includes(custLocSearch.toLowerCase()) ||
        o.sub.toLowerCase().includes(custLocSearch.toLowerCase())
      )
    : custLocOptions;

  const handleSave = async () => {
    if (!requestType) {
      toast.error("Please select a work order type");
      return;
    }
    if (!scheduledDate) {
      toast.error("Please select a service date");
      return;
    }
    if (scheduledTime) {
      const [hh, mm] = scheduledTime.split(":").map(Number);
      const mins = hh * 60 + mm;
      if (mins < 6 * 60 || mins > 20 * 60) {
        toast.error("Service time must be between 6:00 AM and 8:00 PM");
        return;
      }
    }
    if (!assignedTo) {
      toast.error("Please assign a tech");
      return;
    }
    const addressMissing =
      (selectedLocation && !selectedLocation.address?.trim()) ||
      (selectedLead && !selectedLead.address?.trim());
    if (addressMissing) {
      toast.error("Please input a valid address for the selected location or lead");
      return;
    }
    setSaving(true);

    const { error } = await supabase.from("requests").insert({
      customer_id: customerId || null,
      location_id: locationId || null,
      title: requestType,
      request_type: requestType,
      description: notes.trim() || null,
      scheduled_date: scheduledDate ? format(scheduledDate, "yyyy-MM-dd") : null,
      scheduled_time: scheduledTime || null,
      assigned_to: assignedTo || null,
      created_by: user?.id,
    } as any);

    setSaving(false);
    if (error) {
      toast.error("Error creating work order", { description: error.message });
    } else {
      toast.success("Work order created");
      logActivity({ action: "created", entityType: "request", entityLabel: requestType });
      // If created from a lead, advance pipeline to 'scheduled' (forward-only)
      const sourceLeadId = leadId || (leadRecord ? leadRecord.id : "");
      if (sourceLeadId) {
        await supabase
          .from("customers")
          .update({ lead_pipeline_status: "scheduled" } as any)
          .eq("id", sourceLeadId)
          .in("lead_pipeline_status", ["lead", "contacted"]);
        await queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
        await queryClient.invalidateQueries({ queryKey: ["lead-detail", sourceLeadId] });
      }
      await queryClient.invalidateQueries({ queryKey: ["requests"] });
      navigate("/requests");
    }
  };

  // ── Customer-Location picker overlay ──
  if (showCustLocPicker) {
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
                  className="w-full flex items-center gap-3 px-4 py-3 active:bg-muted/60 transition-colors border-b border-border last:border-b-0 text-left"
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
              <button
                onClick={() => setShowCustLocPicker(true)}
                className="w-full h-11 flex items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background hover:bg-muted/50 transition-colors"
              >
                <span className={(selectedCustomer && selectedLocation) || selectedLead ? "text-foreground" : "text-muted-foreground"}>
                  {selectedCustomer && selectedLocation
                    ? `${selectedCustomer.name} — ${selectedLocation.name}`
                    : selectedLead
                    ? `${selectedLead.name} (Lead)`
                    : "Select..."}
                </span>
                <Search className="h-4 w-4 text-muted-foreground" />
              </button>
            </div>
          </div>
        </div>

        {/* Notes / Work Needed */}
        <div className="border-b border-border py-4">
          {/* Selected address preview */}
          {(selectedLocation || selectedLead) && (
            <div className={`mb-4 flex items-start gap-2 rounded-md border px-3 py-2 ${(selectedLocation?.address?.trim() || selectedLead?.address?.trim()) ? "border-border bg-muted/40" : "border-destructive bg-destructive/10"}`}>
              <MapPin className={`h-4 w-4 mt-0.5 shrink-0 ${(selectedLocation?.address?.trim() || selectedLead?.address?.trim()) ? "text-muted-foreground" : "text-destructive"}`} />
              <div className="text-sm">
                <p className="font-semibold text-foreground">
                  {selectedLocation
                    ? selectedLocation.name
                    : `${selectedLead?.name} (Lead)`}
                </p>
                <p className={(selectedLocation?.address?.trim() || selectedLead?.address?.trim()) ? "text-muted-foreground" : "text-destructive"}>
                  {selectedLocation
                    ? [selectedLocation.address, selectedLocation.city, selectedLocation.state, selectedLocation.zip].filter(Boolean).join(", ") || "No address on file — please add a valid address"
                    : [selectedLead?.address, selectedLead?.city, selectedLead?.state, selectedLead?.zip].filter(Boolean).join(", ") || "No address on file — please add a valid address"}
                </p>
              </div>
            </div>
          )}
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
          <div className="flex flex-wrap items-center gap-2">
            <Popover>
              <PopoverTrigger asChild>
                <button className="w-full sm:w-64 h-11 flex items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm">
                  <span className={scheduledDate ? "text-foreground" : "text-muted-foreground"}>
                    {scheduledDate ? format(scheduledDate, "MMM d, yyyy") : "Select date"}
                  </span>
                  <CalendarIcon className="h-4 w-4 text-muted-foreground" />
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar mode="single" selected={scheduledDate} onSelect={setScheduledDate} className="p-3 pointer-events-auto" />
              </PopoverContent>
            </Popover>
            <div className="relative w-full sm:w-40">
              <Clock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input
                type="time"
                step={60}
                min="06:00"
                max="20:00"
                value={scheduledTime}
                onChange={(e) => setScheduledTime(e.target.value)}
                disabled={!scheduledDate}
                className="h-11 pl-9 text-sm"
              />
            </div>
            {scheduledTime && (
              <button onClick={() => setScheduledTime("")} className="text-xs text-muted-foreground hover:text-destructive">Clear time</button>
            )}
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

      {/* Sticky save button */}
      <div className="fixed left-0 right-0 mobile-keyboard-safe-footer bg-card border-t border-border z-20 pb-[env(safe-area-inset-bottom)]">
        <div className="px-4 py-3">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="w-full h-12 text-[15px] font-bold bg-[hsl(120,50%,30%)] hover:bg-[hsl(120,50%,25%)] text-white"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Save Work Order
          </Button>
        </div>
      </div>
    </div>
  );
}
