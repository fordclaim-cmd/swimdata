import { isDuplicateEmailError, DUPLICATE_EMAIL_MESSAGE, findCustomerByEmail } from "@/lib/duplicate-email";
import { findCustomerByPhone, DUPLICATE_PHONE_MESSAGE } from "@/lib/duplicate-phone";
import { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { ArrowLeft, Plus, User, MapPin, Loader2, Megaphone } from "lucide-react";
import { toast } from "sonner";
import { logActivity } from "@/lib/activity-log";
import { geocodeAddress, coordsFor } from "@/lib/geocode";
import { updatePrimaryBodyOfWater, upsertRouteAssignment, upsertServiceAgreement } from "@/lib/property-write";
import PhoneInput from "@/components/PhoneInput";
import CustomerCombobox from "@/components/CustomerCombobox";
import { formatZip, formatState } from "@/lib/address-utils";
import { validateAddressParts, normalizeState } from "@/lib/address-validation";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
import { LEAD_SOURCES } from "@/lib/lead-sources";
import { SERVICE_REQUESTS } from "@/lib/service-requests";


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
  const [customerListError, setCustomerListError] = useState(false);
  const [customerListReload, setCustomerListReload] = useState(0);
  const [useExisting, setUseExisting] = useState(true);

  // Customer/Lead fields
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerNotes, setCustomerNotes] = useState("");
  const [leadSource, setLeadSource] = useState("");
  const [serviceRequested, setServiceRequested] = useState("");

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
  const [dayOfWeek, setDayOfWeek] = useState<number | null>(null);
  const [serviceCost, setServiceCost] = useState("");
  const [serviceNotes, setServiceNotes] = useState("");
  const [gateCode, setGateCode] = useState("");
  const [petInfo, setPetInfo] = useState("");
  const [geocoding, setGeocoding] = useState(false);
  const [assignedTechId, setAssignedTechId] = useState("");
  const [techs, setTechs] = useState<{ user_id: string; full_name: string }[]>([]);
  const [noRoutePrompt, setNoRoutePrompt] = useState(false);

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

  // .limit(2000) never lifted PostgREST's 1000-row ceiling, so the combobox
  // stopped at the first 1000 names alphabetically and everyone after them
  // looked like a new customer. (id, name) is small enough to hold in full.
  //
  // paginateAll throws if ANY page errors, and swallowing that left the picker
  // empty and silent — which reads as "this company has no customers" and ends
  // in the same duplicate the paging was added to prevent. A short list and an
  // empty one are the same lie told at different volumes; say it failed and
  // offer the retry instead.
  useEffect(() => {
    let cancelled = false;
    paginateAll<{ id: string; name: string }>((from, to) =>
      supabase.from("customers").select("id, name").order("name").order("id").range(from, to)
    )
      .then((rows) => {
        if (cancelled) return;
        setExistingCustomers(rows);
        setCustomerListError(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("[AddCustomer] customer list failed to load", err);
        setExistingCustomers([]);
        setCustomerListError(true);
        toast.error("Could not load the customer list — search may miss existing customers.");
      });
    return () => { cancelled = true; };
  }, [customerListReload]);

  useEffect(() => {
    supabase.from("profiles").select("user_id, full_name").order("full_name").then(({ data, error }) => {
      // An empty technician picker and a failed technician read look identical
      // on screen; say which one happened.
      if (error) { console.error("Couldn't read profiles for the technician picker", error); toast.error("Couldn't load technicians"); return; }
      if (data) setTechs(data as any);
    });
  }, []);

  async function handleSaveCustomer() {
    if (useExisting && !isLeadMode) {
      if (!customerId) { toast.error("Select a customer"); return; }
      setStep("pool");
      return;
    }
    if (!customerName.trim()) { toast.error("Name is required"); return; }

    // For clients (non-leads), require email and phone
    if (!isLeadMode) {
      if (!customerEmail.trim()) { toast.error("Email is required"); return; }
      if (!customerPhone.trim()) { toast.error("Phone is required"); return; }
    }

    if (!leadSource) { toast.error("Lead source is required"); return; }
    if (!serviceRequested.trim()) { toast.error("Service requested is required"); return; }

    setSaving(true);
    if (customerPhone.trim()) {
      const dupe = await findCustomerByPhone(customerPhone);
      if (dupe) {
        setSaving(false);
        toast.error(`${DUPLICATE_PHONE_MESSAGE} (${dupe.name})`);
        return;
      }
    }
    if (customerEmail.trim()) {
      const dupeEmail = await findCustomerByEmail(customerEmail);
      if (dupeEmail) {
        setSaving(false);
        toast.error(`${DUPLICATE_EMAIL_MESSAGE} (${dupeEmail.name})`);
        return;
      }
    }
    const insertData: any = {
      name: customerName.trim(),
      email: customerEmail.trim() || null,
      phone: customerPhone.trim() || null,
      notes: customerNotes.trim() || null,
    };

    insertData.lead_source = leadSource;
    insertData.service_requested = serviceRequested.trim();

    if (isLeadMode) {
      insertData.status = "lead";
      insertData.lead_pipeline_status = "lead";
      insertData.address = leadAddress.trim() || null;
      insertData.city = leadCity.trim() || null;
      insertData.state = leadState.trim() || null;
      insertData.zip = leadZip.trim() || null;
    } else {
      // A record only becomes an active client once it has an active route
      // assignment (property + technician). Until then it stays a lead.
      insertData.status = "lead";
      insertData.lead_pipeline_status = "lead";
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

    logActivity({ action: "created", entityType: "customer", entityId: data.id, entityLabel: data.name });
    setCustomerId(data.id);
    setCustomerName(data.name);
    setStep("pool");
    toast.success("Contact saved — add a property and technician to activate as a client");
  }

  async function handleSavePool(allowNoTech = false) {
    // `customerId` starts as "" and only fills in once the contact step
    // succeeded or an existing client was picked. Sending "" to a uuid column
    // is what produced `invalid input syntax for type uuid: ""` on /jobs/new —
    // an empty string is not a missing value, and the database is right to
    // refuse it. Say what to do instead of letting Postgres answer.
    if (!customerId) { toast.error("Please choose a client before adding a property."); return; }
    if (!address.trim()) { toast.error("Address is required"); return; }
    if (!city.trim()) { toast.error("City is required"); return; }
    if (!state.trim()) { toast.error("State is required"); return; }
    if (!zip.trim()) { toast.error("Zip is required"); return; }
    const addrError = validateAddressParts({ address, state, zip });
    if (addrError) { toast.error(addrError); return; }
    if (!assignedTechId && !allowNoTech) { setNoRoutePrompt(true); return; }

    setSaving(true);
    const coords = await coordsFor({ address, city, state: normalizeState(state) || state, zip });
    const { data: prop, error } = await supabase
      .from("properties")
      .insert({
        customer_id: customerId,
        nickname: poolName.trim() || address.trim(),
        line1: address.trim(),
        city: city.trim(),
        state: normalizeState(state) || state.trim(),
        postal_code: zip.trim(),
        latitude: coords.lat,
        longitude: coords.lng,
        service_notes: serviceNotes.trim() || null,
        gate_code: gateCode.trim() || null,
        pet_info: petInfo.trim() || null,
      })
      .select("id")
      .single();
    if (error || !prop) { setSaving(false); toast.error("Failed to create pool"); console.error(error); return; }
    // Pool size belongs to the body of water the property just auto-created; the
    // technician and day to a route assignment; the price to a service agreement.
    if (poolSize.trim()) {
      await updatePrimaryBodyOfWater(prop.id, { pool_size: poolSize.trim() });
    }
    await upsertRouteAssignment(prop.id, { agentId: assignedTechId || null, dayOfWeek });
    if (serviceCost) {
      // service_cost is stored in cents — convert dollars → cents on save.
      await upsertServiceAgreement(customerId, prop.id, {
        serviceCost: Math.round(parseFloat(serviceCost) * 100),
      });
    }

    if (assignedTechId) {
      // Active route assignment exists → this record is a real client.
      await supabase.from("customers").update({ status: "active" }).eq("id", customerId);
      setSaving(false);
      toast.success("Client activated with a route assignment");
      navigate(`/customer/${customerId}`);
      return;
    }

    setSaving(false);
    toast.success("Saved as a lead — no route assignment yet");
    navigate(`/customer/${customerId}`);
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
                  {customerListError && (
                    <p className="mt-2 text-sm text-destructive">
                      The customer list did not load, so this picker is empty — it is not
                      that there are no customers. Retry before adding a new one.{" "}
                      <button
                        type="button"
                        onClick={() => setCustomerListReload((n) => n + 1)}
                        className="font-medium underline"
                      >
                        Retry
                      </button>
                    </p>
                  )}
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

                <div>
                  <label className={labelCls}>Lead Source <span className="text-destructive">*</span></label>
                  <select value={leadSource} onChange={(e) => setLeadSource(e.target.value)} className={inputCls}>
                    <option value="">Select source...</option>
                    {LEAD_SOURCES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className={labelCls}>Service Requested <span className="text-destructive">*</span></label>
                  <input
                    type="text"
                    list="service-requested-options"
                    value={serviceRequested}
                    onChange={(e) => setServiceRequested(e.target.value)}
                    placeholder="Select or type a service..."
                    className={inputCls}
                    maxLength={60}
                  />
                  <datalist id="service-requested-options">
                    {SERVICE_REQUESTS.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                </div>

                {isLeadMode && (
                  <>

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
              {saving ? "Saving..." : isLeadMode ? "Save Lead" : useExisting ? "Next: Add Pool →" : "Save Client"}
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
                <input type="text" value={poolName} onChange={(e) => setPoolName(e.target.value)} placeholder="Optional custom name (defaults to address)" className={inputCls} maxLength={100} />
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
                <select value={dayOfWeek === null ? "" : dayOfWeek} onChange={(e) => setDayOfWeek(e.target.value === "" ? null : Number(e.target.value))} className={inputCls}>
                  <option value="">Unassigned</option>
                  {DAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Assigned Technician <span className="text-destructive">*</span></label>
                <select value={assignedTechId} onChange={(e) => setAssignedTechId(e.target.value)} className={inputCls}>
                  <option value="">Select technician...</option>
                  {techs.map((t) => <option key={t.user_id} value={t.user_id}>{t.full_name}</option>)}
                </select>
                <p className="mt-1 text-xs text-muted-foreground">A client must have an active route assignment. Without a technician this stays a lead.</p>
              </div>
              {canEdit && (
                <div>
                  <label className={labelCls}>Service Cost ($)</label>
                  <input type="number" value={serviceCost} onChange={(e) => setServiceCost(e.target.value)} placeholder="150" className={inputCls} min="0" step="0.01" />
                </div>
              )}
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

            <button onClick={() => handleSavePool(false)} disabled={saving} className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-primary py-3 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50">
              <Plus className="h-4 w-4" />
              {saving ? "Saving..." : "Save Pool"}
            </button>
          </>
        )}
      </div>

      <AlertDialog open={noRoutePrompt} onOpenChange={setNoRoutePrompt}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>No active route assignment</AlertDialogTitle>
            <AlertDialogDescription>
              A client needs an assigned technician on a service day. Did you mean to keep
              {customerName ? ` ${customerName}` : " this contact"} as a lead with no active route assignment?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back and assign a tech</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setNoRoutePrompt(false); handleSavePool(true); }}>
              Yes, keep as a lead
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
