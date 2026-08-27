import { isDuplicateEmailError, DUPLICATE_EMAIL_MESSAGE, findCustomerByEmail } from "@/lib/duplicate-email";
import { findCustomerByPhone, DUPLICATE_PHONE_MESSAGE } from "@/lib/duplicate-phone";
import { useState } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
// `locations` is a compat view writable only via an INSTEAD OF trigger, which the
// type generator does not model. See writable-views.ts for the proof.
import { supabaseWritableViews } from "@/integrations/supabase/writable-views";
import { logActivity } from "@/lib/activity-log";
import { X, Loader2 } from "lucide-react";
import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import { LEAD_SOURCES } from "@/lib/lead-sources";
import { SERVICE_REQUESTS } from "@/lib/service-requests";
import { humanizeError } from "@/lib/friendly-errors";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (customer: { id: string; name: string; email: string | null; phone: string | null }) => void;
}

const TITLES = ["No title", "Mr.", "Mrs.", "Ms.", "Mx.", "Dr."];

const formatPhone = (val: string) => {
  const d = val.replace(/\D/g, "").slice(0, 10);
  if (d.length < 4) return d;
  if (d.length < 7) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
};

export default function NewClientDialog({ open, onOpenChange, onCreated }: Props) {
  const { toast } = useToast();
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const [title, setTitle] = useState("No title");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [company, setCompany] = useState("");
  const [nameSource, setNameSource] = useState<"contact" | "company">("contact");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [leadSource, setLeadSource] = useState("");
  const [serviceRequested, setServiceRequested] = useState("");
  const [street1, setStreet1] = useState("");
  const [street2, setStreet2] = useState("");
  const [city, setCity] = useState("");
  const [stateVal, setStateVal] = useState("");
  const [zip, setZip] = useState("");
  const [country, setCountry] = useState("United States");

  const reset = () => {
    setTitle("No title"); setFirstName(""); setLastName(""); setCompany("");
    setNameSource("contact");
    setPhone(""); setEmail(""); setLeadSource(""); setServiceRequested("");
    setStreet1(""); setStreet2(""); setCity(""); setStateVal(""); setZip(""); setCountry("United States");
    setShowAll(false);
  };

  const handleSave = async () => {
    const personName = [firstName.trim(), lastName.trim()].filter(Boolean).join(" ");
    const useCompany = nameSource === "company";
    const name = (useCompany ? company.trim() : personName) || company.trim() || personName;
    if (!name) { toast({ title: "Enter a first name, last name, or company name", variant: "destructive" }); return; }
    if (!street1.trim()) { toast({ title: "Street address is required", variant: "destructive" }); return; }
    const addrError = validateAddressParts({ address: street1, state: stateVal, zip });
    if (addrError) { toast({ title: "Check the address", description: addrError, variant: "destructive" }); return; }
    if (!leadSource) { toast({ title: "Lead source is required", variant: "destructive" }); return; }
    if (!serviceRequested.trim()) { toast({ title: "Service requested is required", variant: "destructive" }); return; }

    setSaving(true);
    if (phone.trim()) {
      const dupe = await findCustomerByPhone(phone);
      if (dupe) {
        setSaving(false);
        toast({ title: "Duplicate phone number", description: `${DUPLICATE_PHONE_MESSAGE} (${dupe.name})`, variant: "destructive" });
        return;
      }
    }
    if (email.trim()) {
      const dupeEmail = await findCustomerByEmail(email);
      if (dupeEmail) {
        setSaving(false);
        toast({ title: "Duplicate email", description: `${DUPLICATE_EMAIL_MESSAGE} (${dupeEmail.name})`, variant: "destructive" });
        return;
      }
    }
    const { data, error } = await supabase
      .from("customers")
      .insert({
        name,
        first_name: firstName.trim() || null,
        last_name: lastName.trim() || null,
        business_name: company.trim() || null,
        customer_type: company.trim() ? "commercial" : "residential",
        name_source: useCompany && company.trim() ? "company" : "contact",
        phone: phone.trim() || null,
        email: email.trim() || null,
        lead_source: leadSource.trim() || null,
        service_requested: serviceRequested.trim(),
        address: street1.trim() || null,
        city: city.trim() || null,
        state: normalizeState(stateVal) || null,
        zip: zip.trim() || null,
      })
      .select("id, name, email, phone")
      .single();

    if (error || !data) {
      setSaving(false);
      if (isDuplicateEmailError(error)) {
        toast({ title: "Duplicate email", description: DUPLICATE_EMAIL_MESSAGE, variant: "destructive" });
        return;
      }
      toast({ title: "Couldn't create client", description: humanizeError(error), variant: "destructive" });
      return;
    }

    // Optionally create a location if address provided
    if (street1.trim() && city.trim() && stateVal.trim() && zip.trim()) {
      const addr = [street1.trim(), street2.trim()].filter(Boolean).join(", ");
      await supabaseWritableViews.from("locations").insert({
        customer_id: data.id,
        assigned_agent_id: user?.id || null,
        name: addr,
        address: addr,
        city: city.trim(),
        state: normalizeState(stateVal) || stateVal.trim(),
        zip: zip.trim(),
      });
    }

    logActivity({ action: "created", entityType: "customer", entityId: data.id, entityLabel: data.name });
    setSaving(false);
    toast({ title: "Client created" });
    onCreated(data as any);
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) reset(); onOpenChange(v); }}>
      <DialogContent className="max-w-xl p-0 gap-0 overflow-hidden">
        <div className="flex items-center justify-between px-6 pt-5 pb-4">
          <h2 className="text-xl font-bold text-foreground">New client</h2>
          <button onClick={() => onOpenChange(false)} className="p-1 text-muted-foreground hover:text-foreground">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="px-6 pb-4 space-y-3 max-h-[70vh] overflow-y-auto">
          {/* Title + first + last */}
          <div className="grid grid-cols-[140px_1fr_1fr] border border-border rounded-md overflow-hidden">
            <div className="relative border-r border-border">
              <label className="absolute left-3 top-1.5 text-[11px] font-medium text-muted-foreground pointer-events-none">Title</label>
              <Select value={title} onValueChange={setTitle}>
                <SelectTrigger className="border-0 rounded-none h-14 pt-5 pb-1 px-3 text-sm shadow-none focus:ring-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TITLES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="First name" className="border-0 border-r border-border rounded-none h-14 text-sm focus-visible:ring-0" />
            <Input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Last name" className="border-0 rounded-none h-14 text-sm focus-visible:ring-0" />
          </div>

          <Input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Company name" className="h-14 text-sm" />
          <div className="rounded-md border border-border p-3 space-y-2">
            <p className="text-xs font-medium text-muted-foreground">Use as client name</p>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant={nameSource === "contact" ? "default" : "outline"} onClick={() => setNameSource("contact")}>Contact name</Button>
              <Button type="button" size="sm" variant={nameSource === "company" ? "default" : "outline"} onClick={() => setNameSource("company")} disabled={!company.trim()}>Company name</Button>
            </div>
            <p className="text-xs text-muted-foreground truncate">
              Shows as: {(nameSource === "company" ? company.trim() : [firstName.trim(), lastName.trim()].filter(Boolean).join(" ")) || "—"}
            </p>
          </div>
          <Input value={phone} onChange={(e) => setPhone(formatPhone(e.target.value))} placeholder="Phone number" className="h-14 text-sm" inputMode="tel" />
          <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" type="email" className="h-14 text-sm" />
          <Select value={leadSource} onValueChange={setLeadSource}>
            <SelectTrigger className="h-14 text-sm">
              <SelectValue placeholder="Lead source *" />
            </SelectTrigger>
            <SelectContent>
              {LEAD_SOURCES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input
            value={serviceRequested}
            onChange={(e) => setServiceRequested(e.target.value)}
            list="new-client-service-options"
            placeholder="Service requested *"
            className="h-14 text-sm"
            maxLength={60}
          />
          <datalist id="new-client-service-options">
            {SERVICE_REQUESTS.map((s) => <option key={s} value={s} />)}
          </datalist>

          <div className="border border-border rounded-md overflow-hidden divide-y divide-border">
            <Input value={street1} onChange={(e) => setStreet1(e.target.value)} placeholder="Street 1 *" className="border-0 rounded-none h-12 text-sm focus-visible:ring-0" />
            <Input value={street2} onChange={(e) => setStreet2(e.target.value)} placeholder="Street 2" className="border-0 rounded-none h-12 text-sm focus-visible:ring-0" />
            <div className="grid grid-cols-2 divide-x divide-border">
              <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="City" className="border-0 rounded-none h-12 text-sm focus-visible:ring-0" />
              <Input value={stateVal} onChange={(e) => setStateVal(e.target.value.toUpperCase().slice(0, 2))} placeholder="State" className="border-0 rounded-none h-12 text-sm focus-visible:ring-0" />
            </div>
            <div className="grid grid-cols-2 divide-x divide-border">
              <Input value={zip} onChange={(e) => setZip(e.target.value.replace(/\D/g, "").slice(0, 5))} placeholder="ZIP code" className="border-0 rounded-none h-12 text-sm focus-visible:ring-0" inputMode="numeric" />
              <div className="relative">
                <label className="absolute left-3 top-1.5 text-[11px] font-medium text-muted-foreground pointer-events-none">Country</label>
                <Select value={country} onValueChange={setCountry}>
                  <SelectTrigger className="border-0 rounded-none h-12 pt-5 pb-1 px-3 text-sm shadow-none focus:ring-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="United States">United States</SelectItem>
                    <SelectItem value="Canada">Canada</SelectItem>
                    <SelectItem value="Mexico">Mexico</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between px-6 py-4 border-t border-border bg-muted/20">
          <button onClick={() => setShowAll((v) => !v)} className="text-sm font-semibold text-primary underline">
            {showAll ? "Hide extra details" : "Show every client detail"}
          </button>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving} className="bg-primary text-primary-foreground">
              {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Save
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}