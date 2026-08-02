import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  User, MapPin, Calendar, Clock, Phone, Mail, Copy, Edit2, Loader2,
  MoreHorizontal, FileText, Briefcase, Archive, Trash2, Printer, Check, X, UserCheck, CalendarIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import MobileHeader from "@/components/MobileHeader";
import { DocumentCompanyHeader } from "@/components/DocumentCompanyHeader";
import AddressAutocomplete from "@/components/AddressAutocomplete";
import { formatState, formatZip } from "@/lib/address-utils";
import { useAuth } from "@/hooks/useAuth";
import { fetchRouteTechs } from "@/lib/route-techs";

// Parse a YYYY-MM-DD string as a local date (avoid UTC offset shifting to previous day)
const parseLocalDate = (value: string) => {
  if (!value) return new Date(NaN);
  const datePart = value.slice(0, 10);
  const [y, m, d] = datePart.split("-").map(Number);
  if (!y || !m || !d) return new Date(value);
  return new Date(y, m - 1, d);
};

const requestTypeConfig: Record<string, { label: string; color: string; dot: string }> = {
  "Service Call": { label: "Service Call", color: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500" },
  "Pool Inspection": { label: "Pool Inspection", color: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  "Repair": { label: "Repair", color: "bg-amber-50 text-amber-700 border-amber-200", dot: "bg-amber-500" },
  "Pool Startup": { label: "Pool Startup", color: "bg-purple-50 text-purple-700 border-purple-200", dot: "bg-purple-500" },
  "Filter Clean": { label: "Filter Clean", color: "bg-cyan-50 text-cyan-700 border-cyan-200", dot: "bg-cyan-500" },
};

// Statuses a user can pick manually. overdue/unscheduled are derived; converted is set by the conversion flow.
const MANUAL_STATUS_KEYS = ["new", "assessment_complete", "archived"] as const;

const statusConfig: Record<string, { label: string; color: string }> = {
  new: { label: "New", color: "bg-blue-500" },
  assessment_complete: { label: "Assessment Complete", color: "bg-emerald-500" },
  overdue: { label: "Overdue", color: "bg-destructive" },
  unscheduled: { label: "Unscheduled", color: "bg-amber-400" },
  converted: { label: "Converted", color: "bg-primary" },
  archived: { label: "Archived", color: "bg-muted-foreground" },
};

export default function RequestDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, isAdmin } = useAuth();
  const [editing, setEditing] = useState(false);

  // Edit form state
  const [editTitle, setEditTitle] = useState("");
  const [editType, setEditType] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editAssignedTo, setEditAssignedTo] = useState("");
  const [editScheduledDate, setEditScheduledDate] = useState("");
  const [editScheduledTime, setEditScheduledTime] = useState("");

  // Location editing
  const [locMode, setLocMode] = useState<"existing" | "manual">("existing");
  const [editLocationId, setEditLocationId] = useState<string>("");
  const [ovName, setOvName] = useState("");
  const [ovAddress, setOvAddress] = useState("");
  const [ovCity, setOvCity] = useState("");
  const [ovState, setOvState] = useState("");
  const [ovZip, setOvZip] = useState("");

  const { data: request, isLoading } = useQuery({
    queryKey: ["request", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("requests")
        .select("*, customers(id, name, email, phone, status, address, city, state, zip, lead_pipeline_status), locations(id, name, address, city, state, zip)")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data as any;
    },
    enabled: !!id,
  });

  // Live customer locations (for picker)
  const { data: customerLocations = [] } = useQuery({
    queryKey: ["customer-locations-for-request", request?.customer_id],
    queryFn: async () => {
      const { data } = await supabase
        .from("locations")
        .select("id, name, address, city, state, zip")
        .eq("customer_id", request.customer_id)
        .order("name");
      return data || [];
    },
    enabled: !!request?.customer_id,
  });

  const { data: assignee } = useQuery({
    queryKey: ["profile", request?.assigned_to],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("full_name").eq("user_id", request.assigned_to).single();
      return data;
    },
    enabled: !!request?.assigned_to,
  });

  const { data: agents = [] } = useQuery({
    queryKey: ["route-techs-for-assign"],
    queryFn: () => fetchRouteTechs(),
    staleTime: 1000 * 60 * 5,
  });

  const updateStatus = useMutation({
    mutationFn: async (newStatus: string) => {
      const { error } = await supabase.from("requests").update({ status: newStatus as any }).eq("id", id!);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request", id] });
      queryClient.invalidateQueries({ queryKey: ["requests"] });
      queryClient.invalidateQueries({ queryKey: ["my-routes-today-extras"] });
      toast.success("Status updated");
    },
  });

  const updateAssignedTo = useMutation({
    mutationFn: async (newUserId: string) => {
      const { error } = await supabase.from("requests").update({ assigned_to: newUserId || null }).eq("id", id!);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request", id] });
      queryClient.invalidateQueries({ queryKey: ["profile"] });
      queryClient.invalidateQueries({ queryKey: ["requests"] });
      queryClient.invalidateQueries({ queryKey: ["my-routes-today-extras"] });
      toast.success("Tech assigned");
    },
  });

  const saveEdits = async () => {
    const override =
      locMode === "manual" && (ovAddress.trim() || ovName.trim())
        ? {
            name: ovName.trim() || null,
            address: ovAddress.trim() || null,
            city: ovCity.trim() || null,
            state: ovState.trim() || null,
            zip: ovZip.trim() || null,
          }
        : null;
    const { error } = await supabase.from("requests").update({
      title: editTitle.trim() || request.title,
      request_type: editType || null,
      description: editDescription.trim() || null,
      assigned_to: editAssignedTo || null,
      scheduled_date: editScheduledDate || null,
      scheduled_time: editScheduledTime || null,
      location_id: locMode === "existing" ? (editLocationId || null) : null,
      location_override: override,
    } as any).eq("id", id!);
    if (error) {
      toast.error("Failed to save changes");
    } else {
      toast.success("Work order updated");
      queryClient.invalidateQueries({ queryKey: ["request", id] });
      queryClient.invalidateQueries({ queryKey: ["requests"] });
      queryClient.invalidateQueries({ queryKey: ["my-routes-today-extras"] });
      setEditing(false);
    }
  };

  const handleDelete = async () => {
    const isOwner = !!request?.created_by && user?.id === request.created_by;
    const isConverted = request?.status === "converted";
    const allowed = isAdmin || (isOwner && !isConverted);
    if (!allowed) {
      toast.error(
        isOwner
          ? "This work order has been converted. Only an admin can delete it."
          : "Only the work order's owner or an admin can delete it."
      );
      return;
    }
    if (!confirm("Are you sure you want to delete this work order?")) return;
    const { error } = await supabase.from("requests").delete().eq("id", id!);
    if (error) {
      toast.error("Failed to delete");
    } else {
      toast.success("Work order deleted");
      queryClient.removeQueries({ queryKey: ["request", id] });
      queryClient.invalidateQueries({ queryKey: ["requests"] });
      queryClient.invalidateQueries({ queryKey: ["my-routes-today-extras"] });
      navigate("/requests");
    }
  };

  const handleArchive = async () => {
    updateStatus.mutate("archived");
  };

  const startEditing = () => {
    setEditTitle(request.title || "");
    setEditType(request.request_type || "");
    setEditDescription(request.description || "");
    setEditAssignedTo(request.assigned_to || "");
    setEditScheduledDate(request.scheduled_date || "");
    setEditScheduledTime(request.scheduled_time || "");
    const ov = request.location_override;
    if (ov) {
      setLocMode("manual");
      setOvName(ov.name || "");
      setOvAddress(ov.address || "");
      setOvCity(ov.city || "");
      setOvState(ov.state || "");
      setOvZip(ov.zip || "");
      setEditLocationId("");
    } else {
      setLocMode("existing");
      setEditLocationId(request.location_id || "");
      setOvName(""); setOvAddress(""); setOvCity(""); setOvState(""); setOvZip("");
    }
    setEditing(true);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!request) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4">
        <p className="text-muted-foreground">Work order not found</p>
        <Button variant="outline" onClick={() => navigate(-1)}>Go Back</Button>
      </div>
    );
  }

  const customer = request.customers;
  const override = request.location_override as null | { name?: string; address?: string; city?: string; state?: string; zip?: string };
  const location = request.locations;
  const displayLocation = override
    ? { id: null as string | null, name: override.name || "Custom Location", address: override.address || "", city: override.city || "", state: override.state || "", zip: override.zip || "" }
    : location;
  const status = statusConfig[request.status] || { label: request.status, color: "bg-muted" };

  const copyPhone = (phone: string) => {
    navigator.clipboard.writeText(phone);
    toast.success("Phone number copied");
  };

  return (
    <div className="min-h-screen bg-background pb-24">
      <MobileHeader
        title="Work Order"
        subtitle={request.title || "Untitled"}
        showBack
      />

      <div className="px-4 py-4 space-y-4 max-w-[1400px] mx-auto">
        {/* Action buttons row - sticky on mobile */}
        <div className="md:static sticky top-[calc(3.75rem+env(safe-area-inset-top))] z-30 md:z-auto bg-background/95 md:bg-transparent backdrop-blur-sm md:backdrop-blur-none -mx-4 px-4 py-2.5 md:py-0 md:mx-0 border-b border-border/40 md:border-b-0 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${status.color}`} />
              <span className="text-sm font-semibold text-foreground">{status.label}</span>
            </div>
            {request.request_type && (() => {
              const tc = requestTypeConfig[request.request_type];
              return tc ? (
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${tc.color}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${tc.dot}`} />
                  {tc.label}
                </span>
              ) : (
                <span className="text-sm text-muted-foreground">{request.request_type}</span>
              );
            })()}
          </div>

          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1.5">
                  <MoreHorizontal className="h-4 w-4" /> More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onClick={() => navigate(`/quotes/new?customer=${request.customer_id}${request.location_id ? `&location=${request.location_id}` : ''}&requestId=${request.id}`)}>
                  <FileText className="h-4 w-4 mr-2" /> Convert to Quote
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => navigate(`/jobs/new?customer=${request.customer_id}${request.location_id ? `&location=${request.location_id}` : ''}&requestId=${request.id}`)}>
                  <Briefcase className="h-4 w-4 mr-2" /> Convert to Job
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleArchive}>
                  <Archive className="h-4 w-4 mr-2" /> Archive
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => window.print()}>
                  <Printer className="h-4 w-4 mr-2" /> Print
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {(isAdmin || (user?.id === request.created_by && request.status !== "converted")) && (
                  <DropdownMenuItem onClick={handleDelete} className="text-destructive focus:text-destructive">
                    <Trash2 className="h-4 w-4 mr-2" /> Delete
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            <Button size="sm" onClick={startEditing} className="gap-1.5">
              <Edit2 className="h-4 w-4" /> Edit
            </Button>
          </div>
        </div>

        {/* Company header */}
        <Card className="rounded-2xl">
          <CardContent className="p-4">
            <DocumentCompanyHeader />
          </CardContent>
        </Card>

        {/* Title */}
        <h1 className="text-2xl font-bold text-foreground">{request.title || "Untitled Work Order"}</h1>

        {/* Edit mode */}
        {editing && (
          <Card className="rounded-2xl border-primary/30 bg-primary/5">
            <CardContent className="p-4 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-foreground">Edit Work Order</h3>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                    <X className="h-4 w-4 mr-1" /> Cancel
                  </Button>
                  <Button size="sm" onClick={saveEdits}>
                    <Check className="h-4 w-4 mr-1" /> Save
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Title</Label>
                  <Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="h-10" />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Work Order Type</Label>
                  <Select value={editType} onValueChange={setEditType}>
                    <SelectTrigger className="h-10">
                      <SelectValue placeholder="Select type..." />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(requestTypeConfig).map(([key, cfg]) => (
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
              </div>

              <div>
                <Label className="text-xs text-muted-foreground mb-1 block">Description / Work Needed</Label>
                <Textarea value={editDescription} onChange={(e) => setEditDescription(e.target.value)} className="min-h-[100px]" />
              </div>

              <div className="max-w-sm">
                <Label className="text-xs text-muted-foreground mb-1 block">Assigned Tech</Label>
                <Select value={editAssignedTo} onValueChange={setEditAssignedTo}>
                  <SelectTrigger className="h-10">
                    <SelectValue placeholder="Assign later" />
                  </SelectTrigger>
                  <SelectContent>
                    {agents.map((a) => (
                      <SelectItem key={a.user_id} value={a.user_id}>{a.full_name || "Unnamed"}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Scheduled Date</Label>
                  <Input type="date" value={editScheduledDate} onChange={(e) => setEditScheduledDate(e.target.value)} className="h-10" />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Scheduled Time</Label>
                  <Input type="time" value={editScheduledTime} onChange={(e) => setEditScheduledTime(e.target.value)} className="h-10" />
                </div>
              </div>

              <div className="space-y-3 pt-3 border-t border-border">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold text-foreground uppercase tracking-wide">Location</Label>
                  <div className="flex items-center rounded-md border border-border overflow-hidden text-xs">
                    <button
                      type="button"
                      onClick={() => setLocMode("existing")}
                      className={`px-2.5 py-1 ${locMode === "existing" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"}`}
                    >Saved</button>
                    <button
                      type="button"
                      onClick={() => setLocMode("manual")}
                      className={`px-2.5 py-1 border-l border-border ${locMode === "manual" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"}`}
                    >Manual</button>
                  </div>
                </div>

                {locMode === "existing" ? (
                  <div>
                    <Select value={editLocationId || "none"} onValueChange={(v) => setEditLocationId(v === "none" ? "" : v)}>
                      <SelectTrigger className="h-10">
                        <SelectValue placeholder="Pick a location..." />
                      </SelectTrigger>
                      <SelectContent>
                        {customer?.address && (
                          <SelectItem value="none">
                            {customer.lead_pipeline_status && customer.lead_pipeline_status !== "won" ? "Lead address" : "Customer address"}: {[customer.address, customer.city, customer.state].filter(Boolean).join(", ")}
                          </SelectItem>
                        )}
                        {customerLocations.map((l: any) => (
                          <SelectItem key={l.id} value={l.id}>
                            {l.name} — {[l.address, l.city, l.state].filter(Boolean).join(", ") || "no address"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-[11px] text-muted-foreground mt-1">Updates only reflect on this work order. Source records are untouched.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Input placeholder="Location name (optional)" value={ovName} onChange={(e) => setOvName(e.target.value)} className="h-10" />
                    <AddressAutocomplete
                      value={ovAddress}
                      onChange={setOvAddress}
                      onSelect={(d) => {
                        setOvAddress(d.address || "");
                        setOvCity(d.city || "");
                        setOvState(d.state || "");
                        setOvZip(d.zip || "");
                      }}
                      placeholder="Street address"
                      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <div className="grid grid-cols-3 gap-2">
                      <Input placeholder="City" value={ovCity} onChange={(e) => setOvCity(e.target.value)} className="h-10 col-span-1" />
                      <Input placeholder="ST" value={ovState} onChange={(e) => setOvState(formatState(e.target.value))} maxLength={2} className="h-10" />
                      <Input placeholder="ZIP" value={ovZip} onChange={(e) => setOvZip(formatZip(e.target.value))} maxLength={5} className="h-10" />
                    </div>
                    <p className="text-[11px] text-muted-foreground">Manual address is saved only on this work order.</p>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Status changer */}
        <Card className="rounded-2xl">
          <CardContent className="p-4 space-y-3">
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Status</h3>
            <Select value={MANUAL_STATUS_KEYS.includes(request.status as any) ? request.status : ""} onValueChange={(v) => updateStatus.mutate(v)}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder={request.status === "converted" ? "Converted" : request.status === "overdue" ? "Overdue" : request.status === "unscheduled" ? "Unscheduled" : "Change status"} />
              </SelectTrigger>
              <SelectContent>
                {MANUAL_STATUS_KEYS.map((key) => (
                  <SelectItem key={key} value={key}>{statusConfig[key]?.label || key}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardContent>
        </Card>

        {/* Customer Info */}
        {customer && (
          <Card className="rounded-2xl">
            <CardContent className="p-4 space-y-3">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Customer</h3>
              <button
                className="flex items-center gap-3 w-full text-left"
                onClick={() => navigate(customer.status === 'lead' ? `/lead/${customer.id}` : `/customer/${customer.id}`)}
              >
                <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <User className="h-5 w-5 text-primary" />
                </div>
                <div className="min-w-0">
                  <p className="font-medium text-foreground truncate">{customer.name}</p>
                  {customer.email && <p className="text-xs text-muted-foreground truncate">{customer.email}</p>}
                </div>
              </button>

              {customer.phone && (
                <div className="flex items-center gap-2">
                  <a
                    href={`quo://dial?number=${encodeURIComponent(customer.phone)}`}
                    className="inline-flex items-center gap-1.5 text-sm text-primary font-medium px-3 py-1.5 rounded-md bg-primary/10 hover:bg-primary/20 transition-colors"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    {customer.phone}
                  </a>
                  <button onClick={() => copyPhone(customer.phone)} className="h-11 w-11 md:h-auto md:w-auto md:p-1.5 rounded hover:bg-muted text-muted-foreground flex items-center justify-center">
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {customer.email && (
                <a href={`mailto:${customer.email}`} className="inline-flex items-center gap-1.5 text-sm text-primary font-medium px-3 py-1.5 rounded-md bg-primary/10 hover:bg-primary/20 transition-colors">
                  <Mail className="h-3.5 w-3.5" />
                  {customer.email}
                </a>
              )}
            </CardContent>
          </Card>
        )}

        {/* Location */}
        {displayLocation && (
          <Card className="rounded-2xl">
            <CardContent className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Location</h3>
                {override && <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-600 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">Custom</span>}
              </div>
              <button
                className="flex items-center gap-3 w-full text-left"
                onClick={() => displayLocation && (displayLocation as any).id && navigate(`/location/${(displayLocation as any).id}`)}
                disabled={!((displayLocation as any).id)}
              >
                <div className="h-10 w-10 rounded-full bg-accent/50 flex items-center justify-center shrink-0">
                  <MapPin className="h-5 w-5 text-accent-foreground" />
                </div>
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{displayLocation.name}</p>
                  <p className="text-xs text-muted-foreground">{[displayLocation.address, displayLocation.city, displayLocation.state, displayLocation.zip].filter(Boolean).join(", ") || "No address on file"}</p>
                </div>
              </button>
            </CardContent>
          </Card>
        )}

        {/* Details */}
        <Card className="rounded-2xl">
          <CardContent className="p-4 space-y-3">
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Details</h3>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Requested</p>
                <div className="flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className="text-sm font-medium">{format(parseLocalDate(request.requested_date), "MMM d, yyyy")}</span>
                </div>
              </div>

              {request.scheduled_date && (
                <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">Scheduled</p>
                  <div className="flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="text-sm font-medium">
                      {format(parseLocalDate(request.scheduled_date), "MMM d, yyyy")}
                      {request.scheduled_time && ` at ${request.scheduled_time.slice(0, 5)}`}
                    </span>
                  </div>
                </div>
              )}

              {agents.length > 0 && (
                <div className="space-y-1 col-span-2">
                  <p className="text-xs text-muted-foreground">Assigned To</p>
                  <Select value={request.assigned_to || "unassigned"} onValueChange={(v) => updateAssignedTo.mutate(v === "unassigned" ? "" : v)}>
                    <SelectTrigger className="w-full h-9 text-sm">
                      <SelectValue placeholder="Assign later" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">Unassigned</SelectItem>
                      {agents.map((a) => (
                        <SelectItem key={a.user_id} value={a.user_id}>{a.full_name || "Unnamed"}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            {request.description && (
              <div className="space-y-1 pt-2 border-t border-border">
                <p className="text-xs text-muted-foreground">Description</p>
                <p className="text-sm text-foreground whitespace-pre-wrap">{request.description}</p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Mobile sticky bottom action bar */}
        <div className="md:hidden fixed bottom-0 left-0 right-0 z-50 bg-card/95 backdrop-blur-sm border-t border-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] flex gap-2 items-stretch">
          <Button
            className="flex-1 h-11 gap-2 text-sm font-semibold"
            onClick={() => navigate(`/quotes/new?customer=${request.customer_id}${request.location_id ? `&location=${request.location_id}` : ''}&requestId=${request.id}`)}
          >
            <FileText className="h-4 w-4" /> Convert to Quote
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="h-11 w-11 shrink-0">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onClick={() => navigate(`/jobs/new?customer=${request.customer_id}${request.location_id ? `&location=${request.location_id}` : ''}&requestId=${request.id}`)}>
                <Briefcase className="h-4 w-4 mr-2" /> Convert to Job
              </DropdownMenuItem>
              <DropdownMenuItem onClick={startEditing}>
                <Edit2 className="h-4 w-4 mr-2" /> Edit Work Order
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleArchive}>
                <Archive className="h-4 w-4 mr-2" /> Archive
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {(isAdmin || (user?.id === request.created_by && request.status !== "converted")) && (
                <DropdownMenuItem onClick={handleDelete} className="text-destructive focus:text-destructive">
                  <Trash2 className="h-4 w-4 mr-2" /> Delete
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>


        {/* Timestamps */}
        <div className="text-xs text-muted-foreground text-center space-y-0.5 pt-2">
          <p>Created {format(new Date(request.created_at), "MMM d, yyyy 'at' h:mm a")}</p>
          <p>Updated {format(new Date(request.updated_at), "MMM d, yyyy 'at' h:mm a")}</p>
        </div>
      </div>
    </div>
  );
}
