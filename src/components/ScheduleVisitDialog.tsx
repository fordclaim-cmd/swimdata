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
import { Loader2, Plus, User, X } from "lucide-react";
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

  // null means "the user has not touched the title", so the field keeps
  // tracking the computed default. Once they type — INCLUDING typing it empty —
  // the string they left behind is what the field shows and what we save. The
  // old `""` seed with a `visitTitle || defaultTitle` fallback made an emptied
  // field snap back to the default, so a title could not be cleared.
  const [visitTitle, setVisitTitle] = useState<string | null>(null);
  const [instructions, setInstructions] = useState("");
  const [startDate, setStartDate] = useState(today);
  const [startTime, setStartTime] = useState("");
  const [anyTime, setAnyTime] = useState(true);
  const [scheduleLater, setScheduleLater] = useState(false);
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>(seedAgentIds);
  const [saving, setSaving] = useState(false);

  // There are no End date, End time or Line items inputs any more. The dialog
  // collected all three and handleSave never read them: a visits row has only a
  // start date and time (duration_minutes is the RECORDED length of a finished
  // visit), and job line items come from the quote. Offering fields that are
  // silently thrown away told the office a priced line or an end time had been
  // saved when nothing had.

  /**
   * This dialog is mounted PERSISTENTLY by src/pages/JobDetail.tsx, so nothing
   * unmounts it between visits and no state clears itself. Every close path
   * therefore has to put the form back to its seeded state: the title is now
   * PERSISTED to visits.title, so a title (or instructions) left over from one
   * visit would silently ride along on the next visit scheduled from the same
   * page.
   */
  const resetForm = () => {
    setVisitTitle(null);
    setInstructions("");
    setStartDate(today);
    setStartTime("");
    setAnyTime(true);
    setScheduleLater(false);
    setSelectedAgentIds(seedAgentIds());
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
      // The team goes first. The upsert is idempotent, so a failure here leaves
      // nothing written and pressing Save again is safe. It used to run after
      // the visit insert: a failed upsert then reported "Error scheduling visit"
      // over a visit that already existed, with Save still enabled, and the
      // retry booked a second visit (job-linked visits are exempt from the
      // one-live-visit-per-pool-per-day index, so nothing stopped it).
      if (job.id) {
        // The error was unbound here once, so a failed team write still
        // reported success and the job page refreshed to a team that had never
        // saved.
        const { error: teamError } = await supabase
          .from("job_team_members")
          .upsert(
            selectedAgentIds.map((agentId) => ({ job_id: job.id, agent_id: agentId })),
            { onConflict: "job_id,agent_id" },
          );
        if (teamError) throw teamError;
      }

      // "Schedule later" books no visit. visits.scheduled_date cannot be null,
      // so today's date used to stand in for "later", and that put the visit on
      // the technician's route for today. The job stays Unscheduled until a
      // visit is booked, which is what Schedule later means on the job form.
      if (scheduleLater) {
        queryClient.invalidateQueries({ queryKey: ["job-team-members"] });
        queryClient.invalidateQueries({ queryKey: ["job-detail"] });
        toast({ title: "Team saved", description: "No visit was booked. The job stays unscheduled until one is." });
        closeWith(false);
        return;
      }

      // Create a single visit with the first selected agent as primary
      const primaryAgentId = selectedAgentIds[0];
      const { error: visitError } = await supabase.from("visits").insert({
        property_id: job.property_id,
        agent_id: primaryAgentId,
        scheduled_date: startDate,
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

      // From here on the visit exists, so nothing below may report a failed
      // booking: that message is what invited the retry that booked it twice.

      // The first booked visit schedules the job, but only a job that is still
      // unscheduled with no date. Before this the job stayed 'unscheduled' with
      // no date behind its booked visit, so the Jobs list, the pipeline and the
      // Schedule bin all kept counting booked work as unscheduled.
      //
      // Lead first. A job scheduled from here needs a lead, as the job form
      // makes its first team member the lead: a dated job with no lead is filed
      // under the Schedule grid's Unassigned row and counted "to assign" while
      // its visit already sits on a technician's row, which invites booking it
      // twice. The filters make this a compare-and-set, so a job that already
      // has a lead, already has a date, has moved on or is in the trash is left
      // alone, and zero rows back is the expected no-op. It runs before the
      // date so that a failure can never leave a dated job without a lead.
      let jobError: { message: string } | null = null;
      if (job.id) {
        const { error: leadError } = await supabase
          .from("jobs")
          .update({ assigned_agent_id: primaryAgentId })
          .eq("id", job.id)
          .eq("status", "unscheduled")
          .is("scheduled_date", null)
          .is("assigned_agent_id", null)
          .is("deleted_at", null)
          .select("id");
        jobError = leadError;
        if (!leadError) {
          // The same compare-and-set: only a job still unscheduled with no date
          // and not in the trash takes this visit's date.
          const { error: dateError } = await supabase
            .from("jobs")
            .update({
              status: "scheduled",
              scheduled_date: startDate,
              scheduled_time: anyTime ? null : (startTime || null),
            })
            .eq("id", job.id)
            .eq("status", "unscheduled")
            .is("scheduled_date", null)
            .is("deleted_at", null)
            .select("id");
          jobError = dateError;
        }
      }

      queryClient.invalidateQueries({ queryKey: ["job-visits"] });
      queryClient.invalidateQueries({ queryKey: ["job-detail"] });
      queryClient.invalidateQueries({ queryKey: ["job-team-members"] });
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      queryClient.invalidateQueries({ queryKey: ["workflow-pipeline-summary"] });
      if (jobError) {
        // A lead written with a failed date leaves an undated job with a lead,
        // which is the state Schedule later on the job form produces, so this
        // one message is accurate either way.
        toast({
          title: "Visit scheduled, but the job is still marked Unscheduled",
          description: jobError.message,
          variant: "destructive",
        });
      } else {
        toast({ title: "Visit scheduled successfully" });
      }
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
                {/* The title and instructions belong to a visit, and Schedule
                    later books none, so they are off with the date and time. */}
                <Input
                  value={effectiveTitle}
                  onChange={(e) => setVisitTitle(e.target.value)}
                  disabled={scheduleLater}
                  className="h-9"
                />
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">Instructions</Label>
                <Textarea
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  disabled={scheduleLater}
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
            <div className="grid grid-cols-2 gap-3">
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
                <Label className="text-xs text-muted-foreground">Start time</Label>
                <Input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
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