import { useState } from "react";
import { format } from "date-fns";
import { supabase } from "@/integrations/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import { useTelHref } from "@/hooks/use-phone-href";
import { useToast } from "@/hooks/use-toast";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Loader2, Trash2, Plus, User, X } from "lucide-react";
import { Link } from "react-router-dom";

interface ScheduleVisitDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job: any;
  agents: { user_id: string; full_name: string }[];
}

const jobTypeLabels: Record<string, string> = {
  repair: "Repair",
  service_call: "Service Call",
  sales_call: "Sales Call",
  pool_startup: "Pool Startup",
  weekly_maintenance: "Weekly Cleaning",
  biweekly_maintenance: "Bi-Weekly Maintenance",
  triweekly_maintenance: "Tri-Weekly Maintenance",
};

export default function ScheduleVisitDialog({ open, onOpenChange, job, agents }: ScheduleVisitDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const customerPhoneHref = useTelHref(job?.customers?.phone);
  const today = format(new Date(), "yyyy-MM-dd");

  // The seeds for the fields that start from `job`, shared by the useState
  // initializers and by the reset on close so the two can never drift.
  const seedAgentIds = () => (job?.assigned_agent_id ? [job.assigned_agent_id] : []);
  const seedLineItems = () => [
    {
      description: jobTypeLabels[job?.job_type] || job?.title || "Service",
      qty: 1,
      unitPrice: 0,
    },
  ];

  // null means "the user has not touched the title", so the field keeps
  // tracking the computed default. Once they type — INCLUDING typing it empty —
  // the string they left behind is what the field shows and what we save. The
  // old `""` seed with a `visitTitle || defaultTitle` fallback made an emptied
  // field snap back to the default, so a title could not be cleared.
  const [visitTitle, setVisitTitle] = useState<string | null>(null);
  const [instructions, setInstructions] = useState("");
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [anyTime, setAnyTime] = useState(true);
  const [scheduleLater, setScheduleLater] = useState(false);
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>(seedAgentIds);
  const [saving, setSaving] = useState(false);

  const [lineItems, setLineItems] =
    useState<{ description: string; qty: number; unitPrice: number }[]>(seedLineItems);

  /**
   * This dialog is mounted PERSISTENTLY by src/pages/JobDetail.tsx, so nothing
   * unmounts it between visits and no state clears itself. Every close path
   * therefore has to put the form back to its seeded state: the title is now
   * PERSISTED to visits.title, so a title (or instructions, or a line item)
   * left over from one visit would silently ride along on the next visit
   * scheduled from the same page.
   */
  const resetForm = () => {
    setVisitTitle(null);
    setInstructions("");
    setStartDate(today);
    setEndDate(today);
    setStartTime("");
    setEndTime("");
    setAnyTime(true);
    setScheduleLater(false);
    setSelectedAgentIds(seedAgentIds());
    setLineItems(seedLineItems());
  };

  // The single close path — the overlay/Escape close Radix drives, Cancel, and
  // a successful Save all go through here, so none of them can skip the reset.
  const closeWith = (next: boolean) => {
    if (!next) resetForm();
    onOpenChange(next);
  };

  const customerName = job?.customers?.name || "Customer";
  const jobTypeLabel = jobTypeLabels[job?.job_type] || job?.job_type || "";
  // Joined from the parts that exist. A job with no job_type used to render —
  // and would now SAVE — a title ending in a dangling " - ".
  const defaultTitle = [customerName, jobTypeLabel].filter(Boolean).join(" - ");
  // What the "Visit title" field is showing, which is what Save must store:
  // the user is looking at this string and clicking Save on it.
  const effectiveTitle = visitTitle ?? defaultTitle;

  const addLineItem = () => {
    setLineItems([...lineItems, { description: "", qty: 1, unitPrice: 0 }]);
  };

  const removeLineItem = (idx: number) => {
    setLineItems(lineItems.filter((_, i) => i !== idx));
  };

  const updateLineItem = (idx: number, field: string, value: any) => {
    setLineItems(lineItems.map((li, i) => (i === idx ? { ...li, [field]: value } : li)));
  };

  const toggleAgent = (agentId: string) => {
    setSelectedAgentIds((prev) =>
      prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId]
    );
  };

  const handleSave = async () => {
    if (!job?.property_id) {
      toast({ title: "No property assigned to this job", variant: "destructive" });
      return;
    }
    if (!scheduleLater && !startDate) {
      toast({ title: "Please select a start date", variant: "destructive" });
      return;
    }
    if (selectedAgentIds.length === 0) {
      toast({ title: "Please assign at least one team member", variant: "destructive" });
      return;
    }

    setSaving(true);
    try {
      // Create a single visit with the first selected agent as primary
      const primaryAgentId = selectedAgentIds[0];
      const { data: visitData, error: visitError } = await supabase.from("visits").insert({
        property_id: job.property_id,
        agent_id: primaryAgentId,
        scheduled_date: scheduleLater ? today : startDate,
        // visits.visit_type is enum public.visit_type ('recurring' | 'one_off' |
        // 'callback'). jobs.job_type is FREE TEXT for the KIND of work — 'repair',
        // 'filter clean', 'green-to-clean', 'service_call' — and NONE of those is
        // a valid enum literal, so every Schedule Visit from the job page failed
        // with 22P02 and no visit was ever linked to a job (visits.job_id is NULL
        // on 100% of rows). Jobs are one-off only, so write the constant.
        visit_type: "one_off" as const,
        status: "scheduled" as const,
        // The title this dialog has always collected finally has somewhere to
        // land (visits.title, nullable text). Save what the field is SHOWING,
        // not just what was typed into it: an untouched field is the default
        // the user read and accepted, and storing nothing for it would make two
        // visits that looked identical on screen differ in the database. A
        // whitespace-only title is stored as NULL, not as " " — the job page
        // must be able to tell "no title" from "a title made of spaces".
        title: effectiveTitle.trim() || null,
        notes: instructions.trim() || null,
        scheduled_time: anyTime ? null : (startTime || null),
        job_id: job.id || null,
      }).select("id").single();
      if (visitError) throw visitError;

      // Save all selected agents as team members on the job
      if (job.id && selectedAgentIds.length > 0) {
        const teamRows = selectedAgentIds.map(agentId => ({
          job_id: job.id,
          agent_id: agentId,
        }));
        // Upsert to avoid duplicates. The error was unbound here, so a failed
        // team write still reported "Visit scheduled successfully" and the job
        // page refreshed to a team that had never saved.
        const { error: teamError } = await supabase
          .from("job_team_members")
          .upsert(teamRows, { onConflict: "job_id,agent_id" });
        if (teamError) throw teamError;
      }

      queryClient.invalidateQueries({ queryKey: ["job-visits"] });
      queryClient.invalidateQueries({ queryKey: ["job-detail"] });
      queryClient.invalidateQueries({ queryKey: ["job-team-members"] });
      toast({ title: "Visit scheduled successfully" });
      closeWith(false);
    } catch (err: any) {
      toast({ title: "Error scheduling visit", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={closeWith}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto p-0">
        <DialogHeader className="p-6 pb-0">
          <DialogTitle className="text-xl font-bold">Schedule a visit</DialogTitle>
        </DialogHeader>

        <div className="p-6 pt-4 space-y-6">
          {/* Top: Visit Title + Job Details */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Left: Visit info */}
            <div className="space-y-3">
              <div>
                <Label className="text-xs text-muted-foreground">Visit title</Label>
                <Input
                  value={effectiveTitle}
                  onChange={(e) => setVisitTitle(e.target.value)}
                  className="h-9"
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">Instructions</Label>
                <Textarea
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="Instructions"
                  className="min-h-[80px] text-sm"
                />
              </div>
            </div>

            {/* Right: Job details */}
            <div className="space-y-2 bg-muted/30 rounded-lg p-4">
              <p className="text-sm font-semibold text-foreground mb-2">Job details</p>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Job #</span>
                <span className="font-medium">{job?.job_number || "—"}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Client</span>
                <Link to={`/customer/${job?.customer_id}`} className="text-primary hover:underline font-medium">
                  {customerName}
                </Link>
              </div>
              {job?.customers?.phone && (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Phone</span>
                  <a href={customerPhoneHref} className="text-primary hover:underline font-medium">
                    {job.customers.phone}
                  </a>
                </div>
              )}

              {job?.locations && (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Address</span>
                  <span className="text-right text-primary font-medium max-w-[200px]">
                    {job.locations.address}
                    {job.locations.city && (
                      <span className="block">{job.locations.city}, {job.locations.state} {job.locations.zip}</span>
                    )}
                  </span>
                </div>
              )}
            </div>
          </div>

          <Separator />

          {/* Visit schedule row */}
          <div className="space-y-3">
            <p className="text-sm font-semibold text-foreground">Visit schedule</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <Label className="text-xs text-muted-foreground">Start date</Label>
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  disabled={scheduleLater}
                  className="h-9 text-sm"
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">End date</Label>
                <Input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  disabled={scheduleLater}
                  className="h-9 text-sm"
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">Start time</Label>
                <Input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  disabled={anyTime || scheduleLater}
                  className="h-9 text-sm"
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">End time</Label>
                <Input
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  disabled={anyTime || scheduleLater}
                  className="h-9 text-sm"
                />
              </div>
            </div>
            <div className="flex items-center gap-6">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox
                  checked={scheduleLater}
                  onCheckedChange={(v) => setScheduleLater(!!v)}
                />
                Schedule later
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Checkbox
                  checked={anyTime}
                  onCheckedChange={(v) => setAnyTime(!!v)}
                />
                Any time
              </label>
            </div>
          </div>

          <Separator />

          {/* Team - + Assign dropdown */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-foreground">Team</p>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5">
                    <Plus className="h-3.5 w-3.5" /> Assign
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-56 p-2" align="end">
                  <p className="text-xs font-semibold text-muted-foreground px-2 py-1">Select team members</p>
                  <div className="max-h-48 overflow-y-auto space-y-0.5">
                    {agents.map(a => (
                      <label
                        key={a.user_id}
                        className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-accent cursor-pointer text-sm"
                      >
                        <Checkbox
                          checked={selectedAgentIds.includes(a.user_id)}
                          onCheckedChange={() => toggleAgent(a.user_id)}
                        />
                        {a.full_name}
                      </label>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            </div>
            {selectedAgentIds.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {selectedAgentIds.map(agentId => {
                  const a = agents.find(ag => ag.user_id === agentId);
                  return a ? (
                    <Badge key={agentId} variant="secondary" className="gap-1 pr-1">
                      {a.full_name}
                      <button
                        type="button"
                        onClick={() => toggleAgent(agentId)}
                        className="ml-0.5 hover:text-destructive transition-colors"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ) : null;
                })}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">No team members assigned</p>
            )}
          </div>

          <Separator />

          {/* Line Items */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-semibold text-foreground">Line items</p>
              <Button variant="outline" size="sm" onClick={addLineItem}>
                <Plus className="h-3.5 w-3.5 mr-1" /> Add Line Item
              </Button>
            </div>
            <div className="border border-border rounded-lg overflow-hidden">
              <div className="grid grid-cols-[1fr_80px_100px_100px_40px] gap-2 px-3 py-2 bg-muted/40 text-xs font-semibold text-muted-foreground uppercase">
                <span>Product / Service</span>
                <span className="text-center">Qty.</span>
                <span className="text-right">Unit Price</span>
                <span className="text-right">Visit Total</span>
                <span></span>
              </div>
              {lineItems.map((li, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_80px_100px_100px_40px] gap-2 px-3 py-2 items-center border-t border-border">
                  <Input
                    value={li.description}
                    onChange={(e) => updateLineItem(idx, "description", e.target.value)}
                    className="h-8 text-sm"
                    placeholder="Description"
                  />
                  <Input
                    type="number"
                    value={li.qty}
                    onChange={(e) => updateLineItem(idx, "qty", parseFloat(e.target.value) || 0)}
                    className="h-8 text-sm text-center"
                    min={0}
                  />
                  <Input
                    type="number"
                    value={li.unitPrice || ""}
                    onChange={(e) => updateLineItem(idx, "unitPrice", parseFloat(e.target.value) || 0)}
                    className="h-8 text-sm text-right"
                    placeholder="-"
                    min={0}
                    step={0.01}
                  />
                  <span className="text-sm text-right">
                    {li.unitPrice > 0 ? `$${(li.qty * li.unitPrice).toFixed(2)}` : "-"}
                  </span>
                  <button
                    onClick={() => removeLineItem(idx)}
                    className="text-destructive hover:text-destructive/80 transition-colors"
                    type="button"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between pt-2">
            <Button variant="ghost" onClick={() => closeWith(false)}>
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
              Save
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}