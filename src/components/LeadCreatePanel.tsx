import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
// `locations` is a compat view writable only via an INSTEAD OF trigger, which the
// type generator does not model. See writable-views.ts for the proof.
import { supabaseWritableViews } from "@/integrations/supabase/writable-views";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { logActivity } from "@/lib/activity-log";
import { findCustomerByEmail, isDuplicateEmailError, DUPLICATE_EMAIL_MESSAGE } from "@/lib/duplicate-email";
import { findCustomerByPhone, DUPLICATE_PHONE_MESSAGE } from "@/lib/duplicate-phone";
import { geocodeAddress, PlaceDetailsResult } from "@/lib/geocode";
import { formatState, formatZip } from "@/lib/address-utils";
import { validateAddressParts } from "@/lib/address-validation";
import { humanizeError } from "@/lib/friendly-errors";
import { LEAD_SOURCES } from "@/lib/lead-sources";
import { SERVICE_REQUESTS } from "@/lib/service-requests";
import PhoneInput from "@/components/PhoneInput";
import AddressAutocomplete from "@/components/AddressAutocomplete";
import { Loader2, Save, X, MapPin, Megaphone, Wrench, StickyNote, User, Mail, Phone as PhoneIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

interface LeadCreatePanelProps {
  onClose: () => void;
  onCreated: (lead: { id: string; name: string; phone: string | null; email: string | null }) => void;
  /** Show a Lead/Client dropdown at the top of the panel */
  allowTypeSelect?: boolean;
  defaultType?: "lead" | "client";
}

export default function LeadCreatePanel({ onClose, onCreated, allowTypeSelect = false, defaultType = "lead" }: LeadCreatePanelProps) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [recordType, setRecordType] = useState<"lead" | "client">(defaultType);

  const [form, setForm] = useState({
    name: "",
    email: "",
    phone: "",
    lead_source: "",
    service_requested: "",
    address: "",
    city: "",
    state: "",
    zip: "",
    notes: "",
  });

  const inputCls = "w-full rounded-lg border border-input bg-card py-2.5 px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring";
  const labelCls = "block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1";

  const update = (key: keyof typeof form, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
  };

  const handleGeocode = async () => {
    if (!form.address.trim()) { toast.error("Enter an address first"); return; }
    setGeocoding(true);
    const result = await geocodeAddress(`${form.address}, ${form.city} ${form.state} ${form.zip}`.trim());
    setGeocoding(false);
    if (result) {
      setForm((f) => ({
        ...f,
        city: result.city || f.city,
        state: result.state || f.state,
        zip: result.zip || f.zip,
      }));
      toast.success("Address verified");
    } else {
      toast.error("Could not verify address");
    }
  };

  const handleAddressSelect = (details: PlaceDetailsResult) => {
    setForm((f) => ({
      ...f,
      address: details.address || f.address,
      city: details.city || f.city,
      state: details.state || f.state,
      zip: details.zip || f.zip,
    }));
    toast.success("Address verified");
  };

  const handleSave = async () => {
    if (!form.name.trim()) { toast.error("Name is required"); return; }
    if (!form.lead_source) { toast.error("Lead source is required"); return; }
    if (!form.service_requested.trim()) { toast.error("Service requested is required"); return; }
    if (form.phone.replace(/\D/g, "").length < 10) { toast.error("A valid 10-digit phone number is required"); return; }
    if (!form.address.trim()) { toast.error("Address line is required"); return; }

    const addrError = validateAddressParts({ address: form.address, state: form.state, zip: form.zip });
    if (addrError) { toast.error(addrError); return; }

    setSaving(true);

    if (form.phone.trim()) {
      const dupe = await findCustomerByPhone(form.phone);
      if (dupe) {
        setSaving(false);
        toast.error(`${DUPLICATE_PHONE_MESSAGE} (${dupe.name})`);
        return;
      }
    }
    if (form.email.trim()) {
      const dupe = await findCustomerByEmail(form.email);
      if (dupe) {
        setSaving(false);
        toast.error(`${DUPLICATE_EMAIL_MESSAGE} (${dupe.name})`);
        return;
      }
    }

    const { data, error } = await supabase
      .from("customers")
      .insert({
        name: form.name.trim(),
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        notes: form.notes.trim() || null,
        status: recordType === "client" ? "active" : "lead",
        lead_pipeline_status: recordType === "client" ? null : "lead",
        lead_source: form.lead_source || null,
        service_requested: form.service_requested.trim() || null,
        address: form.address.trim() || null,
        city: form.city.trim() || null,
        state: form.state.trim() || null,
        zip: form.zip.trim() || null,
      })
      .select("id, name, email, phone")
      .single();

    if (error || !data) {
      setSaving(false);
      if (isDuplicateEmailError(error)) {
        toast.error(DUPLICATE_EMAIL_MESSAGE);
      } else {
        toast.error(recordType === "client" ? "Couldn't create client" : "Couldn't create lead", {
          description: humanizeError(error),
          duration: 8000,
        });
      }
      return;
    }

    if (recordType === "client" && form.address.trim() && form.city.trim() && form.state.trim() && form.zip.trim()) {
      const { error: locError } = await supabaseWritableViews.from("locations").insert({
        customer_id: data.id,
        name: form.address.trim(),
        address: form.address.trim(),
        city: form.city.trim(),
        state: form.state.trim(),
        zip: form.zip.trim(),
      });
      if (locError) {
        toast.error("Client created, but the property couldn't be added", {
          description: humanizeError(locError),
          duration: 8000,
        });
      }
    }

    setSaving(false);
    toast.success(recordType === "client" ? "Client created" : "Lead created");
    logActivity({
      action: "created",
      entityType: "customer",
      entityId: data.id,
      entityLabel: data.name,
      metadata: { status: recordType === "client" ? "active" : "lead" },
    });
    queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
    queryClient.invalidateQueries({ queryKey: ["customers-with-locations"] });
    onCreated(data);
  };

  // No background of its own: the side panel it lives in paints the rail
  // colour edge to edge, and the cards below sit on that.
  return (
    <div className="pb-6">
      <div className="px-4 pt-3 md:px-6 md:pt-0">
        <div className="flex items-center justify-between mb-4">
          <div className="min-w-0">
            <div className="text-base font-semibold text-foreground">{recordType === "client" ? "New client" : "New lead"}</div>
            <div className="text-xs text-muted-foreground">Create a new {recordType}</div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div className="px-4 md:px-6 space-y-3">
        {allowTypeSelect && (
          <div className="bg-card rounded-2xl border border-border p-4">
            <label className={labelCls}>Record Type <span className="text-destructive">*</span></label>
            <select
              value={recordType}
              onChange={(e) => setRecordType(e.target.value as "lead" | "client")}
              className={inputCls}
            >
              <option value="lead">Lead</option>
              <option value="client">Client</option>
            </select>
          </div>
        )}
        {/* Name */}
        <div className="bg-card rounded-2xl border border-border p-4">
          <label className={labelCls}>
            <User className="h-3.5 w-3.5 inline-block mr-1" /> Name <span className="text-destructive">*</span>
          </label>
          <input
            type="text"
            value={form.name}
            onChange={(e) => update("name", e.target.value)}
            placeholder="Name"
            className={inputCls}
          />
        </div>

        {/* Contact card */}
        <div className="bg-card rounded-2xl border border-border p-4 space-y-3">
          <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Contact Info</h3>
          <div>
            <label className={labelCls}>
              <Mail className="h-3.5 w-3.5 inline-block mr-1" /> Email
            </label>
            <input
              type="email"
              value={form.email}
              onChange={(e) => update("email", e.target.value)}
              placeholder="email@example.com"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>
              <PhoneIcon className="h-3.5 w-3.5 inline-block mr-1" /> Phone <span className="text-destructive">*</span>
            </label>
            <PhoneInput
              value={form.phone}
              onChange={(v) => update("phone", v)}
              useNativeStyle
              nativeClassName={inputCls}
            />
          </div>
        </div>

        {/* Address card */}
        <div className="bg-card rounded-xl border border-border p-4 space-y-2">
          <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5" /> Address <span className="text-destructive">*</span>
          </h3>
          <div className="flex gap-2">
            <AddressAutocomplete
              value={form.address}
              onChange={(val) => update("address", val)}
              onSelect={handleAddressSelect}
              className={inputCls}
            />
            <button
              type="button"
              onClick={handleGeocode}
              disabled={geocoding}
              className="shrink-0 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-accent-foreground hover:bg-accent/80 disabled:opacity-50 transition-colors"
            >
              {geocoding ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify"}
            </button>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>City</label>
              <input type="text" value={form.city} onChange={(e) => update("city", e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>State</label>
              <input type="text" value={form.state} onChange={(e) => update("state", formatState(e.target.value))} className={inputCls} maxLength={2} />
            </div>
            <div>
              <label className={labelCls}>Zip</label>
              <input type="text" inputMode="numeric" value={form.zip} onChange={(e) => update("zip", formatZip(e.target.value))} className={inputCls} maxLength={5} />
            </div>
          </div>
        </div>

        {/* Lead details card */}
        <div className="bg-card rounded-2xl border border-border p-4 space-y-3">
          <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider">Lead Info</h3>
          <div>
            <label className={labelCls}>
              <Megaphone className="h-3.5 w-3.5 inline-block mr-1" /> Lead Source <span className="text-destructive">*</span>
            </label>
            <select
              value={form.lead_source}
              onChange={(e) => update("lead_source", e.target.value)}
              className={inputCls}
            >
              <option value="">Select source...</option>
              {LEAD_SOURCES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>
              <Wrench className="h-3.5 w-3.5 inline-block mr-1" /> Service Requested <span className="text-destructive">*</span>
            </label>
            <input
              type="text"
              list="new-lead-service-requested-options"
              value={form.service_requested}
              onChange={(e) => update("service_requested", e.target.value)}
              placeholder="Select or type a service..."
              className={inputCls}
              maxLength={60}
            />
            <datalist id="new-lead-service-requested-options">
              {SERVICE_REQUESTS.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>
        </div>

        {/* Notes card */}
        <div className="bg-card rounded-xl border border-border p-4 space-y-2">
          <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
            <StickyNote className="h-3.5 w-3.5" /> Notes
          </h3>
          <textarea
            value={form.notes}
            onChange={(e) => update("notes", e.target.value)}
            className={inputCls}
            rows={4}
            placeholder="Add notes..."
          />
        </div>

        <div className="flex gap-2 pt-2">
          <Button variant="outline" size="sm" onClick={onClose} className="flex-1 h-10">
            <X className="h-4 w-4 mr-1" /> Cancel
          </Button>
          <Button size="sm" onClick={handleSave} disabled={saving} className="flex-1 h-10 bg-primary text-primary-foreground">
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            {recordType === "client" ? "Save Client" : "Save Lead"}
          </Button>
        </div>
      </div>
    </div>
  );
}
