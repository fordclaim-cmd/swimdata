import { RecordProvenance } from "@/components/RecordProvenance";
import { useState } from "react";
import { MobileLineItem } from "@/components/MobileLineItem";
import { useIsMobile } from "@/hooks/use-mobile";
import { PhoneLink } from "@/components/PhoneLink";
import { logActivity } from "@/lib/activity-log";

import ScheduleVisitDialog from "@/components/ScheduleVisitDialog";
import { useParams, useNavigate, Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { sbData } from "@/lib/sb";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  ArrowLeft, MoreHorizontal, Wrench, Pencil, Receipt, MapPin, Phone,
  Mail, User, CalendarDays, Clock, DollarSign, CheckCircle2, AlertCircle,
  Pause, XCircle, Plus, Camera, FileText, Loader2, Trash2,
  Copy, Send, MessageSquare, Download, Printer, Lock, Users, Eye,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import MobileHeader from "@/components/MobileHeader";
import { DocumentCompanyHeader } from "@/components/DocumentCompanyHeader";
import { ClientPreviewDialog } from "@/components/ClientPreviewDialog";
import { JobPhotos } from "@/components/JobPhotos";
import { fetchRouteTechs } from "@/lib/route-techs";

const statusConfig: Record<string, { label: string; color: string; dot: string; icon: any }> = {
  pending: { label: "Pending", color: "bg-amber-50 text-amber-700 border-amber-200", dot: "bg-amber-500", icon: Clock },
  scheduled: { label: "Scheduled", color: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500", icon: CalendarDays },
  in_progress: { label: "In Progress", color: "bg-primary/5 text-primary border-primary/20", dot: "bg-primary", icon: Wrench },
  completed: { label: "Completed", color: "bg-success-surface text-success-on-surface border-success/20", dot: "bg-success", icon: CheckCircle2 },
  cancelled: { label: "Cancelled", color: "bg-muted text-muted-foreground border-border", dot: "bg-muted-foreground", icon: XCircle },
  on_hold: { label: "On Hold", color: "bg-muted text-muted-foreground border-border", dot: "bg-muted-foreground", icon: Pause },
};

const jobTypeLabels: Record<string, string> = {
  repair: "Repair",
  service_call: "Service Call",
  sales_call: "Sales Call",
  pool_startup: "Pool Startup",
  weekly_maintenance: "Maintenance",
  biweekly_maintenance: "Bi-Weekly",
  triweekly_maintenance: "Tri-Weekly",
};

const priorityLabels: Record<string, string> = {
  low: "Low", normal: "Normal", high: "High", urgent: "Urgent",
};

export default function JobDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user, isAdmin, isManager } = useAuth();
  const canEdit = isAdmin || isManager;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const [notesValue, setNotesValue] = useState<string | null>(null);
  const [savingNotes, setSavingNotes] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [clientPreviewOpen, setClientPreviewOpen] = useState(false);

  // Fetch job with customer + location
  const { data: job, isLoading } = useQuery({
    queryKey: ["job-detail", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("jobs")
        .select("*, customers(id, name, email, phone, address, city, state, zip, customer_type, business_name), locations(id, name, address, city, state, zip, gate_code, assigned_agent_id)")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!id,
  });

  const { data: docSettings } = useQuery({
    queryKey: ["document-settings-for-job"],
    queryFn: async () => {
      const { data } = await supabase.from("document_settings").select("job_contract_disclaimer, job_show_signature_line").eq("id", 1).single();
      return data;
    },
    staleTime: 1000 * 60 * 5,
  });

  const { data: visits = [] } = useQuery({
    queryKey: ["job-visits", id],
    queryFn: async () => {
      const { data } = await supabase
        .from("visits")
        .select("id, scheduled_date, status, agent_id, started_at, completed_at")
        .eq("job_id", id!)
        .order("scheduled_date", { ascending: false });
      return data || [];
    },
    enabled: !!id,
  });

  // Fetch linked quote deposit info
  const { data: linkedQuote } = useQuery({
    queryKey: ["job-linked-quote", job?.quote_id],
    queryFn: async () => {
      const { data } = await supabase
        .from("quotes")
        .select("id, amount_total, deposit_mode, deposit_type, deposit_value, discount_amount, tax_rate")
        .eq("id", job!.quote_id!)
        .single();
      return data;
    },
    enabled: !!job?.quote_id,
  });

  // Fetch line items from linked quote
  const { data: quoteLineItems = [] } = useQuery({
    queryKey: ["job-quote-line-items", job?.quote_id],
    queryFn: async () => {
      const { data } = await supabase
        .from("quote_line_items")
        .select("id, description, quantity, unit_amount, amount, sort_order")
        .eq("quote_id", job!.quote_id!)
        .order("sort_order");
      return data || [];
    },
    enabled: !!job?.quote_id,
  });

  // Fetch actual deposit payments from quote
  const { data: depositPayments = [] } = useQuery({
    queryKey: ["job-deposit-payments", job?.quote_id],
    queryFn: async () => {
      const { data } = await supabase
        .from("invoices")
        .select("id, invoice_number, amount_paid, status, paid_at, notes, description")
        .eq("quote_id", job!.quote_id!)
        .order("created_at", { ascending: false });
      return data || [];
    },
    enabled: !!job?.quote_id && !!job?.customer_id,
  });

  const totalDepositPaidCents = depositPayments.reduce((sum, inv) => sum + (inv.amount_paid || 0), 0);
  const { data: invoices = [] } = useQuery({
    queryKey: ["job-invoices", id],
    queryFn: async () => {
      const { data } = await supabase
        .from("invoices")
        .select("id, invoice_number, status, amount_due, amount_paid, due_date, description")
        .eq("job_id", id!)
        .order("created_at", { ascending: false });
      return data || [];
    },
    enabled: !!id,
  });

  // Fetch expenses linked to this job
  const { data: expenses = [] } = useQuery({
    queryKey: ["job-expenses", id],
    queryFn: async () => {
      const { data } = await supabase
        .from("expenses")
        .select("id, title, amount, category, expense_date, status")
        .eq("job_id", id!)
        .order("expense_date", { ascending: false });
      return data || [];
    },
    enabled: !!id,
  });

  // Fetch agents for display
  const { data: agents = [] } = useQuery({
    queryKey: ["agents-list"],
    queryFn: async () => {
      const data = await sbData<any[]>(supabase.from("profiles").select("user_id, full_name").order("full_name"));
      return data || [];
    },
    staleTime: 1000 * 60 * 5,
  });

  // Techs eligible for scheduling / team assignment (technicians + anyone with an active route)
  const { data: routeTechs = [] } = useQuery({
    queryKey: ["route-techs-for-job"],
    queryFn: () => fetchRouteTechs(),
    staleTime: 1000 * 60 * 5,
  });

  // Fetch team members for this job
  const { data: teamMembers = [] } = useQuery({
    queryKey: ["job-team-members", id],
    queryFn: async () => {
      const { data } = await supabase
        .from("job_team_members")
        .select("agent_id")
        .eq("job_id", id!);
      return (data || []).map(r => r.agent_id);
    },
    enabled: !!id,
  });

  const assignedAgent = agents.find(a => a.user_id === job?.assigned_agent_id);

  const toggleTeamMember = async (agentId: string) => {
    if (!id) return;
    const isAssigned = teamMembers.includes(agentId);
    // Check errors — the UI used to invalidate regardless, showing a team
    // state that never actually saved.
    const { error } = isAssigned
      ? await supabase.from("job_team_members").delete().eq("job_id", id).eq("agent_id", agentId)
      : await supabase.from("job_team_members").insert({ job_id: id, agent_id: agentId });
    if (error) {
      toast({ title: "Couldn't update team", description: error.message, variant: "destructive" });
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["job-team-members", id] });
  };
  const handleUpdate = async (updates: Record<string, any>) => {
    if (!id) return;
    setUpdating(true);
    const { error } = await supabase.from("jobs").update(updates as never).eq("id", id);
    setUpdating(false);
    if (error) {
      toast({ title: "Error updating job", description: error.message, variant: "destructive" });
    } else {
      queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
      toast({ title: "Job updated" });
      const action = updates.status === "completed" ? "completed" : "updated";
      logActivity({ action, entityType: "job", entityId: id, entityLabel: job?.title || `Job #${job?.job_number}` });
    }
  };

  const handleSaveNotes = async () => {
    if (notesValue === null || !id) return;
    setSavingNotes(true);
    await supabase.from("jobs").update({ notes: notesValue }).eq("id", id);
    setSavingNotes(false);
    queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
    toast({ title: "Notes saved" });
  };

  const formatCurrency = (val: number) =>
    `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (!job) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <p className="text-muted-foreground">Job not found</p>
        <Button variant="outline" onClick={() => navigate("/jobs")}>Back to Jobs</Button>
      </div>
    );
  }

  const sc = statusConfig[job.status] || statusConfig.pending;
  const StatusIcon = sc.icon;
  // Only expenses that are actually owed count against job profit.
  const totalExpenses = expenses
    .filter((e: any) => !["rejected", "denied", "archived"].includes(String(e.status || "").toLowerCase()))
    .reduce((s, e) => s + Number(e.amount), 0);
  const estimatedCost = Number(job.estimated_cost) || 0;
  const actualCost = Number(job.actual_cost) || 0;
  const profit = estimatedCost - actualCost - totalExpenses;
  const currentNotes = notesValue !== null ? notesValue : (job.notes || "");

  // Deposit calculations - use actual paid amount, fall back to quote settings
  const depositSettingsAmount = (() => {
    if (!linkedQuote || linkedQuote.deposit_mode === "none" || !linkedQuote.deposit_value) return 0;
    if (linkedQuote.deposit_type === "percent") {
      return (linkedQuote.amount_total * Number(linkedQuote.deposit_value)) / 100 / 100;
    }
    return Number(linkedQuote.deposit_value) / 100;
  })();
  const depositAmount = totalDepositPaidCents > 0 ? totalDepositPaidCents / 100 : depositSettingsAmount;
  const jobTotal = estimatedCost;
  const amountRemaining = jobTotal - depositAmount;

  return (
    <div className="min-h-screen bg-background pb-8">
      {/* Mobile header */}
      <MobileHeader
        title="Job"
        subtitle={job.title}
        showBack
      />

      {/* Desktop header */}
      <div className="hidden md:block border-b border-border bg-card px-6 py-4">
        <div className="flex items-center gap-3 text-sm text-muted-foreground mb-3">
          <button onClick={() => navigate("/jobs")} className="hover:text-foreground transition-colors">Jobs</button>
          <span>/</span>
          <span className="text-foreground font-medium truncate">{job.title}</span>
        </div>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Wrench className="h-5 w-5 text-primary" />
            <h1 className="text-2xl font-bold text-foreground">{job.title}</h1>
            {canEdit ? (
              <JobStatusSelect status={job.status} onChange={(v) => handleUpdate({ status: v, completed_at: v === "completed" ? new Date().toISOString() : (job.status === "completed" ? null : job.completed_at) })} disabled={updating} />
            ) : (
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${sc.color}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${sc.dot}`} />
                {sc.label}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => setScheduleDialogOpen(true)}>
              <CalendarDays className="h-4 w-4 mr-1.5" /> Schedule Visit
            </Button>
            {canEdit && (
              <Button variant="outline" size="sm" onClick={() => navigate(`/jobs/new?edit=${job.id}`)}>
                <Pencil className="h-4 w-4 mr-1.5" /> Edit
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  ··· More Actions
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <MoreActionsContent job={job} navigate={navigate} canEdit={canEdit} handleUpdate={handleUpdate} onViewAsClient={() => setClientPreviewOpen(true)} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-4 md:px-6 pt-4 md:pt-6 space-y-6">
        {/* Mobile status + actions */}
        <div className="md:hidden flex items-center justify-between gap-2">
          {canEdit ? (
            <JobStatusSelect status={job.status} onChange={(v) => handleUpdate({ status: v, completed_at: v === "completed" ? new Date().toISOString() : (job.status === "completed" ? null : job.completed_at) })} disabled={updating} />
          ) : (
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${sc.color}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${sc.dot}`} />
              {sc.label}
            </span>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                ··· More Actions
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <MoreActionsContent job={job} navigate={navigate} canEdit={canEdit} handleUpdate={handleUpdate} onViewAsClient={() => setClientPreviewOpen(true)} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Company header */}
        <Card>
          <CardContent className="p-4 md:p-6">
            <DocumentCompanyHeader />
          </CardContent>
        </Card>

        {/* Top section: Property + Contact + Job Details */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Left: Title + Customer + Location */}
          <div className="md:col-span-2 space-y-4">
            {/* Customer & Location card */}
            <Card>
              <CardContent className="p-4 md:p-6">
                <div className="flex items-start gap-2 mb-3">
                  <div>
                    {(job as any).customers?.customer_type === "commercial" && (job as any).customers?.business_name && (
                      <p className="text-sm font-medium text-muted-foreground">{(job as any).customers.business_name}</p>
                    )}
                    <Link
                      to={job.customer_id ? `/customer/${job.customer_id}` : "#"}
                      className="text-lg font-bold text-primary hover:underline"
                    >
                      {(job as any).customers?.name || "No Client"}
                    </Link>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Property address */}
                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Property address</p>
                    {(job as any).locations ? (
                      <Link to={`/location/${(job as any).locations.id}`} className="text-sm text-foreground hover:text-primary transition-colors">
                        <div className="flex items-start gap-1.5">
                          <MapPin className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                          <div>
                            <p>{(job as any).locations.address}</p>
                            {(job as any).locations.city && (
                              <p>{(job as any).locations.city}{(job as any).locations.state ? `, ${(job as any).locations.state}` : ""} {(job as any).locations.zip || ""}</p>
                            )}
                          </div>
                        </div>
                      </Link>
                    ) : (
                      <p className="text-sm text-muted-foreground">No property assigned</p>
                    )}
                  </div>

                  {/* Contact details */}
                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Contact details</p>
                    <div className="space-y-1">
                      {(job as any).customers?.phone && (
                        <div className="flex items-center gap-1.5 text-sm">
                          <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                          <PhoneLink phone={(job as any).customers.phone} className="text-foreground hover:text-primary">
                            {(job as any).customers.phone}
                          </PhoneLink>
                        </div>
                      )}

                      {(job as any).customers?.email && (
                        <div className="flex items-center gap-1.5 text-sm">
                          <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                          <a href={`mailto:${(job as any).customers.email}`} className="text-foreground hover:text-primary truncate">
                            {(job as any).customers.email}
                          </a>
                        </div>
                      )}
                      {!(job as any).customers?.phone && !(job as any).customers?.email && (
                        <p className="text-sm text-muted-foreground">No contact info</p>
                      )}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Description */}
            {job.description && (
              <Card>
                <CardContent className="p-4 md:p-6">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Description</p>
                  <p className="text-sm text-foreground whitespace-pre-wrap">{job.description}</p>
                </CardContent>
              </Card>
            )}
          </div>

          {/* Right: Job details sidebar */}
          <div>
            <Card>
              <CardHeader className="pb-2 px-4 pt-4">
                <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Job details</CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-3">
                <DetailRow label="Job #" value={`#${job.job_number}`} />
                <Separator />
                <DetailRow label="Job type" value={jobTypeLabels[job.job_type] || job.job_type} />
                <Separator />
                <DetailRow label="Priority" value={priorityLabels[job.priority] || job.priority} />
                <Separator />
                <DetailRow
                  label="Scheduled"
                  value={job.scheduled_date ? format(new Date(job.scheduled_date + "T12:00:00"), "MMM d, yyyy") : "Not scheduled"}
                />
                {job.scheduled_time && (
                  <>
                    <Separator />
                    <DetailRow label="Time" value={job.scheduled_time} />
                  </>
                )}
                <Separator />
                <DetailRow
                  label="Salesperson"
                  value={
                    <div className="flex items-center gap-1.5">
                      <User className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{assignedAgent?.full_name || "Unassigned"}</span>
                    </div>
                  }
                />
                {(canEdit || teamMembers.length > 0) && (
                  <>
                    <Separator />
                    <div className="text-sm">
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">Team</span>
                        {canEdit && (
                          <Popover>
                            <PopoverTrigger asChild>
                              <Button variant="ghost" size="sm" className="h-6 px-2 text-xs">
                                <Pencil className="h-3 w-3 mr-1" /> Edit
                              </Button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="w-64 p-2">
                              <p className="text-xs font-semibold text-muted-foreground px-2 py-1">Assign team members</p>
                              <div className="max-h-64 overflow-y-auto">
                                {routeTechs.length === 0 && <p className="text-xs text-muted-foreground px-2 py-2">No techs available.</p>}
                                {routeTechs.map((t) => (
                                  <label key={t.user_id} className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-sm">
                                    <Checkbox
                                      checked={teamMembers.includes(t.user_id)}
                                      onCheckedChange={() => toggleTeamMember(t.user_id)}
                                    />
                                    <span>{t.full_name || "Unnamed"}</span>
                                  </label>
                                ))}
                              </div>
                            </PopoverContent>
                          </Popover>
                        )}
                      </div>
                      {teamMembers.length > 0 ? (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {teamMembers.map(agentId => {
                            const a = agents.find(ag => ag.user_id === agentId) || routeTechs.find(ag => ag.user_id === agentId);
                            return a ? (
                              <Badge key={agentId} variant="secondary" className="text-xs">
                                {a.full_name}
                              </Badge>
                            ) : null;
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground mt-1">None assigned</p>
                      )}
                    </div>
                  </>
                )}
                {job.quote_id && (
                  <>
                    <Separator />
                    <DetailRow
                      label="From quote"
                      value={
                        <Link to={`/quotes/${job.quote_id}`} className="text-primary hover:underline text-sm">
                          View Quote
                        </Link>
                      }
                    />
                  </>
                )}
                {depositAmount > 0 && (
                  <>
                    <Separator />
                    <DetailRow
                      label="Down payment"
                      value={
                        <span className="text-success-on-surface font-semibold">{formatCurrency(depositAmount)}</span>
                      }
                    />
                    <Separator />
                    <DetailRow
                      label="Remaining balance"
                      value={
                        <span className={`font-semibold ${amountRemaining > 0 ? "text-amber-600" : "text-success-on-surface"}`}>
                          {formatCurrency(Math.max(0, amountRemaining))}
                        </span>
                      }
                    />
                  </>
                )}
                {job.completed_at && (
                  <>
                    <Separator />
                    <DetailRow label="Completed" value={format(new Date(job.completed_at), "MMM d, yyyy h:mm a")} />
                  </>
                )}
                <Separator />
                <DetailRow label="Created" value={format(new Date(job.created_at), "MMM d, yyyy")} />
              </CardContent>
            </Card>
          </div>
        </div>

        {/* Profitability bar */}
        {estimatedCost > 0 && (
          <Card>
            <CardContent className="p-4 md:p-6">
              <div className="flex items-center justify-between mb-3">
                <p className="text-sm font-semibold text-foreground">Line Profitability</p>
                <div className="flex items-center gap-4 text-xs">
                  <span className="text-muted-foreground">Total Price <span className="font-bold text-foreground">{formatCurrency(estimatedCost)}</span></span>
                  <span className="text-muted-foreground">Expenses <span className="font-bold text-foreground">{formatCurrency(totalExpenses)}</span></span>
                  <span className="text-muted-foreground">Profit <span className={`font-bold ${profit >= 0 ? "text-success-on-surface" : "text-destructive"}`}>{formatCurrency(profit)}</span></span>
                </div>
              </div>
              <div className="w-full bg-muted rounded-full h-2.5">
                <div
                  className={`h-2.5 rounded-full transition-all ${profit >= 0 ? "bg-success" : "bg-destructive"}`}
                  style={{ width: `${Math.min(100, Math.max(5, estimatedCost > 0 ? ((estimatedCost - actualCost - totalExpenses) / estimatedCost) * 100 : 0))}%` }}
                />
              </div>
            </CardContent>
          </Card>
        )}

        {/* Line Items */}
        <Card>
          <CardContent className="p-4 md:p-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-bold text-foreground">Line Items</h2>
            </div>
            {(() => {
              // Parse stored "name: description" / "[OPTIONAL] " format from quote lines
              const parsed = quoteLineItems.map((li) => {
                let raw = (li.description || "").trim();
                const optional = raw.startsWith("[OPTIONAL] ");
                if (optional) raw = raw.slice("[OPTIONAL] ".length);
                const idx = raw.indexOf(":");
                const name = idx >= 0 ? raw.slice(0, idx).trim() : raw;
                const desc = idx >= 0 ? raw.slice(idx + 1).trim() : "";
                return {
                  id: li.id,
                  name: name || "—",
                  description: desc,
                  optional,
                  quantity: li.quantity || 1,
                  unitAmount: li.unit_amount || 0,
                  totalAmount: (li.amount ?? (li.quantity || 1) * (li.unit_amount || 0)),
                };
              });
              const hasQuoteItems = parsed.length > 0;

              if (hasQuoteItems) {
                const totalCents = parsed.filter(p => !p.optional).reduce((s, p) => s + p.totalAmount, 0);
                return isMobile ? (
                  <div className="space-y-2">
                    {parsed.map((p) => (
                      <MobileLineItem
                        key={p.id}
                        name={p.optional ? `[OPTIONAL] ${p.name}` : p.name}
                        description={p.description || undefined}
                        quantity={p.quantity}
                        unitAmount={p.unitAmount}
                        totalAmount={p.totalAmount}
                      />
                    ))}
                    <div className="flex justify-end pt-2">
                      <span className="text-sm font-semibold text-foreground">{formatCurrency(totalCents / 100)}</span>
                    </div>
                  </div>
                ) : (
                  <div className="border border-border rounded-lg overflow-hidden">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-muted/30">
                          <TableHead className="text-xs">PRODUCT / SERVICE</TableHead>
                          <TableHead className="text-xs text-right">QTY</TableHead>
                          <TableHead className="text-xs text-right">UNIT</TableHead>
                          <TableHead className="text-xs text-right">TOTAL</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {parsed.map((p) => (
                          <TableRow key={p.id}>
                            <TableCell className="text-sm">
                              <div className="font-medium text-foreground">{p.optional ? `[OPTIONAL] ${p.name}` : p.name}</div>
                              {p.description && <div className="text-xs text-muted-foreground mt-0.5 whitespace-pre-wrap">{p.description}</div>}
                            </TableCell>
                            <TableCell className="text-sm text-right">{p.quantity}</TableCell>
                            <TableCell className="text-sm text-right">{formatCurrency(p.unitAmount / 100)}</TableCell>
                            <TableCell className="text-sm text-right font-medium">{formatCurrency(p.totalAmount / 100)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                    <div className="flex justify-end p-3 border-t border-border">
                      <span className="text-sm font-semibold text-foreground">{formatCurrency(totalCents / 100)}</span>
                    </div>
                  </div>
                );
              }

              if (estimatedCost > 0 || actualCost > 0) {
                return isMobile ? (
                  <div>
                    <MobileLineItem
                      name={job.title}
                      quantity={1}
                      unitAmount={estimatedCost * 100}
                      totalAmount={estimatedCost * 100}
                    />
                  </div>
                ) : (
                  <div className="border border-border rounded-lg overflow-hidden">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-muted/30">
                          <TableHead className="text-xs">PRODUCT / SERVICE</TableHead>
                          <TableHead className="text-xs text-right">COST</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        <TableRow>
                          <TableCell className="text-sm">{job.title}</TableCell>
                          <TableCell className="text-sm text-right font-medium">{formatCurrency(estimatedCost)}</TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                    <div className="flex justify-end p-3 border-t border-border">
                      <span className="text-sm font-semibold text-foreground">{formatCurrency(estimatedCost)}</span>
                    </div>
                  </div>
                );
              }

              return <p className="text-sm text-muted-foreground">No line items yet.</p>;
            })()}
          </CardContent>
        </Card>

        {/* Expenses */}
        <Card>
          <CardContent className="p-4 md:p-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-bold text-foreground">Expenses</h2>
              <Button variant="outline" size="sm" onClick={() => navigate(`/expenses?jobId=${job.id}`)}>
                New Expense
              </Button>
            </div>
            {expenses.length > 0 ? (
              <div className="border border-border rounded-lg overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/30">
                      <TableHead className="text-xs">TITLE</TableHead>
                      <TableHead className="text-xs">CATEGORY</TableHead>
                      <TableHead className="text-xs">DATE</TableHead>
                      <TableHead className="text-xs text-right">AMOUNT</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {expenses.map((e) => (
                      <TableRow key={e.id}>
                        <TableCell className="text-sm">{e.title}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{e.category || "—"}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {format(new Date(e.expense_date + "T12:00:00"), "MMM d, yyyy")}
                        </TableCell>
                        <TableCell className="text-sm text-right font-medium">{formatCurrency(Number(e.amount))}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <div className="flex justify-end p-3 border-t border-border">
                  <span className="text-sm font-semibold">Total: {formatCurrency(totalExpenses)}</span>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Use an expense or vehicle log to track the costs of this job.</p>
            )}
          </CardContent>
        </Card>

        {/* Visits */}
        <Card>
          <CardContent className="p-4 md:p-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-bold text-foreground">Visits</h2>
            </div>
            {visits.length > 0 ? (
              <div className="space-y-2">
                {visits.map((v) => {
                  const agent = agents.find(a => a.user_id === v.agent_id);
                  return (
                    <Link
                      key={v.id}
                      to={`/visit/${v.id}`}
                      className="flex items-center justify-between p-3 rounded-lg border border-border hover:bg-muted/30 transition-colors"
                    >
                      <div className="flex items-center gap-3">
                        <CalendarDays className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm font-medium text-primary">
                          {format(new Date(v.scheduled_date + "T12:00:00"), "MMM d, yyyy")}
                        </span>
                      </div>
                      <span className="text-sm text-muted-foreground">{agent?.full_name || "Not assigned yet"}</span>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No visits recorded.</p>
            )}
          </CardContent>
        </Card>

        {/* Invoices */}
        <Card>
          <CardContent className="p-4 md:p-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-bold text-foreground">Invoices</h2>
              <Button variant="outline" size="sm" onClick={() => navigate(`/invoices/new?jobId=${job.id}`)}>
                Create Invoice
              </Button>
            </div>
            {invoices.length > 0 ? (
              <div className="border border-border rounded-lg overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/30">
                      <TableHead className="text-xs">INVOICE</TableHead>
                      <TableHead className="text-xs">DUE DATE</TableHead>
                      <TableHead className="text-xs">STATUS</TableHead>
                      <TableHead className="text-xs">SUBJECT</TableHead>
                      <TableHead className="text-xs text-right">BALANCE</TableHead>
                      <TableHead className="text-xs text-right">TOTAL</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invoices.map((inv) => {
                      const invStatus = inv.status === "paid"
                        ? "text-success-on-surface"
                        : inv.status === "void" ? "text-destructive" : "text-amber-600";
                      return (
                        <TableRow key={inv.id} className="cursor-pointer hover:bg-muted/30" onClick={() => navigate(`/invoices/${inv.id}`)}>
                          <TableCell className="text-sm text-primary font-medium">#{inv.invoice_number}</TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {inv.due_date ? format(new Date(inv.due_date + "T12:00:00"), "MMM d, yyyy") : "—"}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={`text-xs ${invStatus}`}>
                              {inv.status.charAt(0).toUpperCase() + inv.status.slice(1)}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground">{inv.description || "—"}</TableCell>
                          <TableCell className="text-sm text-right">{formatCurrency((inv.amount_due - inv.amount_paid) / 100)}</TableCell>
                          <TableCell className="text-sm text-right font-medium">{formatCurrency(inv.amount_due / 100)}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                {invoices.length > 0 && (
                  <div className="flex justify-end p-3 border-t border-border gap-6">
                    <span className="text-sm text-muted-foreground">Total</span>
                    <span className="text-sm font-semibold">{formatCurrency(invoices.reduce((s, i) => s + i.amount_due, 0) / 100)}</span>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No invoices linked to this job.</p>
            )}
          </CardContent>
        </Card>


        {/* Contract / Disclaimer (from global settings) */}
        {docSettings?.job_contract_disclaimer && (
          <Card>
            <CardContent className="p-4 md:p-6">
              <h2 className="text-base font-bold text-foreground mb-2">Contract / Disclaimer</h2>
              <p className="text-sm text-muted-foreground whitespace-pre-wrap">{docSettings.job_contract_disclaimer}</p>
            </CardContent>
          </Card>
        )}

        {/* Signature line (from global settings) */}
        {docSettings?.job_show_signature_line && (
          <Card>
            <CardContent className="p-4 md:p-6 space-y-6">
              <h2 className="text-base font-bold text-foreground">Client Acceptance</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-4">
                <div>
                  <div className="border-b border-foreground/40 h-10" />
                  <p className="text-xs text-muted-foreground mt-1">Client signature</p>
                </div>
                <div>
                  <div className="border-b border-foreground/40 h-10" />
                  <p className="text-xs text-muted-foreground mt-1">Date</p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Internal notes */}
        <Card>
          <CardContent className="p-4 md:p-6">
            <h2 className="text-base font-bold text-foreground mb-1">Internal notes</h2>
            <p className="text-xs text-muted-foreground mb-3">Add an internal note only seen by your team.</p>
            <Textarea
              value={currentNotes}
              onChange={(e) => setNotesValue(e.target.value)}
              placeholder="Add notes..."
              className="min-h-[100px] text-sm mb-3"
            />
            {notesValue !== null && notesValue !== (job.notes || "") && (
              <Button size="sm" onClick={handleSaveNotes} disabled={savingNotes}>
                {savingNotes && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                Save Notes
              </Button>
            )}
          </CardContent>
        </Card>

        <RecordProvenance record={job as any} className="px-1" />

        {/* Photos */}
        <JobPhotos
          jobId={job.id}
          locationId={job.location_id ?? null}
          location={(job as any).locations ? {
            id: (job as any).locations.id,
            name: (job as any).locations.name,
            address: (job as any).locations.address,
            city: (job as any).locations.city,
            state: (job as any).locations.state,
            zip: (job as any).locations.zip,
          } : undefined}
        />
      </div>

      <ScheduleVisitDialog
        open={scheduleDialogOpen}
        onOpenChange={setScheduleDialogOpen}
        job={job}
        agents={routeTechs}
      />

      <ClientPreviewDialog
        open={clientPreviewOpen}
        onOpenChange={setClientPreviewOpen}
        type="job"
        data={job}
        docSettings={docSettings}
      />
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium text-foreground text-right">{value}</span>
    </div>
  );
}


function JobStatusSelect({ status, onChange, disabled }: { status: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <Select value={status} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger className="h-8 w-[160px] text-xs font-semibold">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="pending">Pending</SelectItem>
        <SelectItem value="scheduled">Scheduled</SelectItem>
        <SelectItem value="in_progress">In Progress</SelectItem>
        <SelectItem value="on_hold">On Hold</SelectItem>
        <SelectItem value="completed">Completed</SelectItem>
        <SelectItem value="cancelled">Cancelled</SelectItem>
      </SelectContent>
    </Select>
  );
}

function MoreActionsContent({ job, navigate, canEdit, handleUpdate, onViewAsClient }: {
  job: any;
  navigate: (path: string) => void;
  canEdit: boolean;
  handleUpdate: (updates: Record<string, any>) => Promise<void>;
  onViewAsClient: () => void;
}) {
  return (
    <>
      {canEdit && job.status !== "completed" && job.status !== "cancelled" && (
        <DropdownMenuItem onClick={() => handleUpdate({ status: "completed", completed_at: new Date().toISOString() })}>
          <Lock className="h-4 w-4 mr-2" /> Close Job
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => navigate(`/jobs/new?clone=${job.id}`)}>
        <Copy className="h-4 w-4 mr-2" /> Create Similar Job
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => navigate(`/invoices/new?jobId=${job.id}`)}>
        <Receipt className="h-4 w-4 mr-2" /> Create Invoice
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => window.print()}>
        <Printer className="h-4 w-4 mr-2" /> Print
      </DropdownMenuItem>
      <DropdownMenuItem onClick={onViewAsClient}>
        <Eye className="h-4 w-4 mr-2" /> View as Client
      </DropdownMenuItem>
    </>
  );
}
