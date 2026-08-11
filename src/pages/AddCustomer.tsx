import { isDuplicateEmailError, DUPLICATE_EMAIL_MESSAGE } from "@/lib/duplicate-email";
import { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { ArrowLeft, Plus, User, MapPin, Loader2, Megaphone } from "lucide-react";
import { toast } from "sonner";
import { logActivity } from "@/lib/activity-log";
import { geocodeAddress } from "@/lib/geocode";
import PhoneInput from "@/components/PhoneInput";
import CustomerCombobox from "@/components/CustomerCombobox";
import { formatZip, formatState } from "@/lib/address-utils";
import { validateAddressParts, normalizeState } from "@/lib/address-validation";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const LEAD_SOURCES = ["Facebook", "Google", "Website", "Organic", "Phone Call", "Referral", "Other"];

export default function AddCustomer() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isLeadMode = searchParams.get("status") === "lead";
  const { user, isAdmin, isManager } = useAuth();
  const canEdit = isAdmin || isManager;

  useEffect(() => {
    if (user && !canEdit) {
      navigate("/customers");
      toast.error("Only managers and admins can add customers");
    }
  }, [user, canEdit, navigate]);

  const [step, setStep] = useState<"customer" | "pool">("customer");
  const [saving, setSaving] = useState(false);
  const [existingCustomers, setExistingCustomers] = useState<any[]>([]);
  const [useExisting, setUseExisting] = useState(true);

  // Customer/Lead fields
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerNotes, setCustomerNotes] = useState("");
  const [leadSource, setLeadSource] = useState("");

  // Lead address (stored on customer record)
  const [leadAddress, setLeadAddress] = useState("");
  const [leadCity, setLeadCity] = useState("");
  const [leadState, setLeadState] = useState("");
  const [leadZip, setLeadZip] = useState("");

  // Pool/Location fields
  const [address, setAddress] = useState("");
  const [poolName, setPoolName] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [zip, setZip] = useState("");
  const [poolSize, setPoolSize] = useState("");
  const [dayOfWeek, setDayOfWeek] = useState(1);
  const [serviceCost, setServiceCost] = useState("");
  const [serviceNotes, setServiceNotes] = useState("");
  const [gateCode, setGateCode] = useState("");
  const [petInfo, setPetInfo] = useState("");
  const [geocoding, setGeocoding] = useState(false);

  const handleGeocodeAddress = async () => {
    if (!address.trim()) { toast.error("Enter an address first"); return; }
    setGeocoding(true);
    const result = await geocodeAddress(`${address}, ${city} ${state} ${zip}`.trim());
    setGeocoding(false);
    if (result) {
      if (result.city) setCity(result.city);
      if (result.state) setState(result.state);
      if (result.zip) setZip(result.zip);
      toast.success("Address verified — city, state & zip auto-filled");
    } else {
      toast.error("Could not verify address");
    }
  };

  const handleGeocodeLeadAddress = async () => {
    if (!leadAddress.trim()) { toast.error("Enter an address first"); return; }
    setGeocoding(true);
    const result = await geocodeAddress(`${leadAddress}, ${leadCity} ${leadState} ${leadZip}`.trim());
    setGeocoding(false);
    if (result) {
      if (result.city) setLeadCity(result.city);
      if (result.state) setLeadState(result.state);
      if (result.zip) setLeadZip(result.zip);
      toast.success("Address verified");
    } else {
      toast.error("Could not verify address");
    }
  };

  useEffect(() => {
    supabase.from("customers").select("id, name").order("name").limit(2000).then(({ data }) => {
      if (data) setExistingCustomers(data);
    });
  }, []);

  async function handleSaveCustomer() {
    if (useExisting && !isLeadMode) {
      if (!customerId) { toast.error("Select a customer"); return; }
      setStep("pool");
      return;
    }
    // The client was already inserted earlier in this flow (user stepped back from
    // the pool step) — advance instead of creating a duplicate customer.
    if (customerId && !isLeadMode) { setStep("pool"); return; }
    if (!customerName.trim()) { toast.error("Name is required"); return; }

    // For clients (non-leads), require email and phone
    if (!isLeadMode) {
      if (!customerEmail.trim()) { toast.error("Email is required"); return; }
      if (!customerPhone.trim()) { toast.error("Phone is required"); return; }
    }

    setSaving(true);
    const insertData: any = {
      name: customerName.trim(),
      email: customerEmail.trim() || null,
      phone: customerPhone.trim() || null,
      notes: customerNotes.trim() || null,
    };

    if (isLeadMode) {
      insertData.status = "lead";
      insertData.lead_source = leadSource || null;
      insertData.lead_pipeline_status = "lead";
      insertData.address = leadAddress.trim() || null;
      insertData.city = leadCity.trim() || null;
      insertData.state = leadState.trim() || null;
      insertData.zip = leadZip.trim() || null;
    }

    const { data, error } = await supabase
      .from("customers")
      .insert(insertData)
      .select()
      .single();
    setSaving(false);

    if (error) {
      toast.error(isDuplicateEmailError(error) ? DUPLICATE_EMAIL_MESSAGE : "Failed to create " + (isLeadMode ? "lead" : "customer"));
      console.error(error);
      return;
    }

    if (isLeadMode) {
      toast.success("Lead created!");
      logActivity({ action: "created", entityType: "customer", entityId: data.id, entityLabel: data.name, metadata: { status: "lead" } });
      navigate("/leads");
      return;
    }

    toast.success("Client created!");
    logActivity({ action: "created", entityType: "customer", entityId: data.id, entityLabel: data.name });
    // A client with no serviceable property is dead weight — continue into the
    // pool step instead of dropping the user on the customer page.
    setCustomerId(data.id);
    setStep("pool");
  }

  async function handleSavePool() {
    if (!address.trim()) { toast.error("Address is required"); return; }
    if (!city.trim()) { toast.error("City is required"); return; }
    if (!state.trim()) { toast.error("State is required"); return; }
    if (!zip.trim()) { toast.error("Zip is required"); return; }
    const addrError = validateAddressParts({ address, state, zip });
    if (addrError) { toast.error(addrError); return; }

    setSaving(true);
    const { error } = await supabase
      .from("locations")
      .insert({
        // No assigned_agent_id: a new pool is genuinely unassigned until someone
        // routes it — stamping the creator hides it from the Unassigned list.
        customer_id: customerId,
        // Optional nickname; blank falls back to the street address for display.
        name: poolName.trim(),
        address: address.trim(),
        city: city.trim(),
        state: normalizeState(state) || state.trim(),
        zip: zip.trim(),
        pool_size: poolSize.trim() || null,
        day_of_week: dayOfWeek,
        // service_cost is stored in cents — convert dollars → cents on save.
        service_cost: serviceCost ? Math.round(parseFloat(serviceCost) * 100) : null,
        service_notes: serviceNotes.trim() || null,
        gate_code: gateCode.trim() || null,
        pet_info: petInfo.trim() || null,
      });
    setSaving(false);

    if (error) { toast.error("Failed to create pool"); console.error(error); return; }
    toast.success("Pool added!");
    navigate("/pools");
  }

  const inputCls = "w-full rounded-lg border border-input bg-card py-2.5 px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring";
  const labelCls = "block text-sm font-medium text-foreground mb-1";

  return (
    <div className="min-h-screen pb-20 pt-12">
      <div className="mx-auto max-w-lg px-4">
        <button onClick={() => step === "pool" ? setStep("customer") : navigate(-1)} className="mb-4 flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> {step === "pool" ? "Back to Customer" : "Back"}
        </button>

        {step === "customer" ? (
          <>
            <div className="flex items-center gap-2 mb-6">
              {isLeadMode ? <Megaphone className="h-5 w-5 text-primary" /> : <User className="h-5 w-5 text-primary" />}
              <h1 className="text-2xl font-bold text-foreground">{isLeadMode ? "Add Lead" : "Add Customer"}</h1>
            </div>

            {!isLeadMode && (
              <div className="mb-4">
                <label className="flex items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={useExisting} onChange={(e) => setUseExisting(e.target.checked)} className="rounded" />
                  Use existing customer
                </label>
              </div>
            )}

            {useExisting && !isLeadMode ? (
              <div className="space-y-4">
                <div>
                  <label className={labelCls}>Select Customer *</label>
                  <CustomerCombobox
                    customers={existingCustomers}
                    value={customerId}
                    onValueChange={setCustomerId}
                    placeholder="Search by full name..."
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <label className={labelCls}>Name *</label>
                  <input type="text" value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="John Smith" className={inputCls} maxLength={100} />
                </div>
                <div>
                  <label className={labelCls}>Email{!isLeadMode && " *"}</label>
                  <input type="email" value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} placeholder="john@email.com" className={inputCls} maxLength={255} />
                </div>
                <div>
                  <label className={labelCls}>Phone{!isLeadMode && " *"}</label>
                  <PhoneInput value={customerPhone} onChange={setCustomerPhone} useNativeStyle nativeClassName={inputCls} />
                </div>

                {isLeadMode && (
                  <>
                    <div>
                      <label className={labelCls}>Lead Source</label>
                      <select value={leadSource} onChange={(e) => setLeadSource(e.target.value)} className={inputCls}>
                        <option value="">Select source...</option>
                        {LEAD_SOURCES.map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className={labelCls}>Address</label>
                      <div className="flex gap-2">
                        <input type="text" value={leadAddress} onChange={(e) => setLeadAddress(e.target.value)} placeholder="123 Main St (optional)" className={inputCls} maxLength={255} />
                        <button type="button" onClick={handleGeocodeLeadAddress} disabled={geocoding} className="shrink-0 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-accent-foreground hover:bg-accent/80 disabled:opacity-50 transition-colors">
                          {geocoding ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify"}
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label className={labelCls}>City</label>
                        <input type="text" value={leadCity} onChange={(e) => setLeadCity(e.target.value)} placeholder="Miami" className={inputCls} maxLength={100} />
                      </div>
                      <div>
                        <label className={labelCls}>State</label>
                        <input type="text" value={leadState} onChange={(e) => setLeadState(formatState(e.target.value))} placeholder="FL" className={inputCls} maxLength={2} />
                      </div>
                      <div>
                        <label className={labelCls}>Zip</label>
                        <input type="text" inputMode="numeric" value={leadZip} onChange={(e) => setLeadZip(formatZip(e.target.value))} placeholder="33101" className={inputCls} maxLength={5} />
                      </div>
                    </div>
                  </>
                )}

                <div>
                  <label className={labelCls}>Notes</label>
                  <textarea value={customerNotes} onChange={(e) => setCustomerNotes(e.target.value)} placeholder="Optional notes..." className={inputCls} rows={2} maxLength={500} />
                </div>
              </div>
            )}

            <button onClick={handleSaveCustomer} disabled={saving} className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-primary py-3 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50">
              {saving ? "Saving..." : isLeadMode ? "Save Lead" : "Next: Add Pool →"}
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 mb-6">
              <MapPin className="h-5 w-5 text-primary" />
              <h1 className="text-2xl font-bold text-foreground">Add Pool</h1>
            </div>

            <div className="space-y-4">
              <div>
                <label className={labelCls}>Address *</label>
                <div className="flex gap-2">
                  <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="123 Main St" className={inputCls} maxLength={255} />
                  <button type="button" onClick={handleGeocodeAddress} disabled={geocoding} className="shrink-0 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-accent-foreground hover:bg-accent/80 disabled:opacity-50 transition-colors">
                    {geocoding ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify"}
                  </button>
                </div>
              </div>
              <div>
                <label className={labelCls}>Location Name</label>
                <input type="text" value={poolName} onChange={(e) => setPoolName(e.target.value)} placeholder="Optional nickname, e.g. Clubhouse Pool" className={inputCls} maxLength={100} />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>City *</label>
                  <input type="text" value={city} onChange={(e) => setCity(e.target.value)} placeholder="Miami" className={inputCls} maxLength={100} />
                </div>
                <div>
                  <label className={labelCls}>State *</label>
                  <input type="text" value={state} onChange={(e) => setState(formatState(e.target.value))} placeholder="FL" className={inputCls} maxLength={2} />
                </div>
                <div>
                  <label className={labelCls}>Zip *</label>
                  <input type="text" inputMode="numeric" value={zip} onChange={(e) => setZip(formatZip(e.target.value))} placeholder="33101" className={inputCls} maxLength={5} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Pool Size</label>
                <input type="text" value={poolSize} onChange={(e) => setPoolSize(e.target.value)} placeholder="e.g. 15,000 gal" className={inputCls} maxLength={50} />
              </div>
              <div>
                <label className={labelCls}>Service Day</label>
                <select value={dayOfWeek} onChange={(e) => setDayOfWeek(Number(e.target.value))} className={inputCls}>
                  {DAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Service Cost ($)</label>
                <input type="number" value={serviceCost} onChange={(e) => setServiceCost(e.target.value)} placeholder="150" className={inputCls} min="0" step="0.01" />
              </div>
              <div>
                <label className={labelCls}>Gate Code</label>
                <input type="text" value={gateCode} onChange={(e) => setGateCode(e.target.value)} placeholder="#1234" className={inputCls} maxLength={50} />
              </div>
              <div>
                <label className={labelCls}>Pet Info</label>
                <input type="text" value={petInfo} onChange={(e) => setPetInfo(e.target.value)} placeholder="Friendly dog named Max" className={inputCls} maxLength={200} />
              </div>
              <div>
                <label className={labelCls}>Service Notes</label>
                <textarea value={serviceNotes} onChange={(e) => setServiceNotes(e.target.value)} placeholder="Special instructions..." className={inputCls} rows={3} maxLength={1000} />
              </div>
            </div>

            <button onClick={handleSavePool} disabled={saving} className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-primary py-3 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50">
              <Plus className="h-4 w-4" />
              {saving ? "Saving..." : "Save Pool"}
            </button>

            {customerId && (
              <button
                type="button"
                onClick={() => navigate(`/customer/${customerId}`)}
                disabled={saving}
                className="mt-3 w-full rounded-lg border border-input py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
              >
                Skip — add the pool later
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
