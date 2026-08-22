import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  Bot, Plus, Pencil, Trash2, Mail, MessageSquare, ChevronDown, ChevronUp,
  GripVertical, Clock, AlertTriangle, CheckCircle2, ImageIcon,
} from "lucide-react";

interface Sequence {
  id: string;
  name: string;
  trigger_type: string;
  is_active: boolean;
  created_at: string;
}

interface Step {
  id: string;
  sequence_id: string;
  step_order: number;
  delay_days: number;
  delay_reference: string;
  channel: string;
  subject: string | null;
  body_template: string;
  is_active: boolean;
  image_url: string | null;
}

const CHANNEL_OPTIONS = [
  { value: "email", label: "Email", icon: Mail },
  { value: "sms", label: "Text Message", icon: MessageSquare },
  { value: "both", label: "Email + Text", icon: Bot },
];

const TRIGGER_OPTIONS = [
  { value: "invoice_overdue", label: "Invoice Payment Reminders" },
  { value: "review_request", label: "Review Request" },
  { value: "welcome", label: "Welcome / Onboarding" },
];

const DELAY_LABELS: Record<number, string> = {
  [-7]: "7 days before due date",
  [-5]: "5 days before due date",
  [-3]: "3 days before due date",
  0: "On the due date",
  1: "1 day past due",
  3: "3 days past due",
  5: "5 days past due",
  7: "7 days past due",
  10: "10 days past due",
  14: "14 days past due",
  21: "21 days past due",
  30: "30 days past due",
  45: "45 days past due",
  60: "60 days past due",
};

function getDelayLabel(days: number): string {
  if (DELAY_LABELS[days]) return DELAY_LABELS[days];
  if (days < 0) return `${Math.abs(days)} days before due date`;
  if (days === 0) return "On the due date";
  return `${days} days past due`;
}

function getChannelBadge(channel: string) {
  const opt = CHANNEL_OPTIONS.find((o) => o.value === channel);
  if (!opt) return null;
  const Icon = opt.icon;
  const colors =
    channel === "email"
      ? "bg-blue-500/10 text-blue-600 border-blue-200"
      : channel === "sms"
      ? "bg-green-500/10 text-green-600 border-green-200"
      : "bg-purple-500/10 text-purple-600 border-purple-200";
  return (
    <Badge variant="outline" className={`text-[10px] gap-1 ${colors}`}>
      <Icon className="h-3 w-3" />
      {opt.label}
    </Badge>
  );
}

function StepToneIndicator({ stepOrder, totalSteps }: { stepOrder: number; totalSteps: number }) {
  const ratio = totalSteps <= 1 ? 0 : stepOrder / (totalSteps - 1);
  if (ratio <= 0.2) return <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-600 border-emerald-200">Friendly</Badge>;
  if (ratio <= 0.5) return <Badge variant="outline" className="text-[10px] bg-yellow-500/10 text-yellow-600 border-yellow-200">Neutral</Badge>;
  if (ratio <= 0.75) return <Badge variant="outline" className="text-[10px] bg-orange-500/10 text-orange-600 border-orange-200">Firm</Badge>;
  return <Badge variant="outline" className="text-[10px] bg-red-500/10 text-red-600 border-red-200">Urgent</Badge>;
}

/* ── Step Editor Dialog ────────────────────────────────────── */
function StepEditorDialog({
  open,
  onOpenChange,
  step,
  onSave,
  saving,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  step: Partial<Step> | null;
  onSave: (data: Partial<Step>) => void;
  saving: boolean;
}) {
  const [delayDays, setDelayDays] = useState(step?.delay_days ?? 0);
  const [channel, setChannel] = useState(step?.channel ?? "email");
  const [subject, setSubject] = useState(step?.subject ?? "");
  const [bodyTemplate, setBodyTemplate] = useState(step?.body_template ?? "");
  const [imageUrl, setImageUrl] = useState(step?.image_url ?? "");

  useEffect(() => {
    if (step) {
      setDelayDays(step.delay_days ?? 0);
      setChannel(step.channel ?? "email");
      setSubject(step.subject ?? "");
      setBodyTemplate(step.body_template ?? "");
      setImageUrl(step.image_url ?? "");
    }
  }, [step]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{step?.id ? "Edit Step" : "Add Step"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">When to send (relative to due date)</Label>
            <Select value={String(delayDays)} onValueChange={(v) => setDelayDays(parseInt(v))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Object.entries(DELAY_LABELS).map(([val, label]) => (
                  <SelectItem key={val} value={val}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Channel</Label>
            <Select value={channel} onValueChange={setChannel}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {CHANNEL_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {(channel === "email" || channel === "both") && (
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Email subject</Label>
              <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Reminder: Invoice #{{invoice_number}} is due" />
            </div>
          )}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Message template</Label>
            <Textarea
              value={bodyTemplate}
              onChange={(e) => setBodyTemplate(e.target.value)}
              rows={5}
              placeholder="Hi {{customer_name}},&#10;&#10;This is a reminder that invoice #{{invoice_number}} for {{amount}} is due on {{due_date}}."
            />
            <p className="text-[10px] text-muted-foreground">
              Variables: {"{{customer_name}}"}, {"{{invoice_number}}"}, {"{{amount}}"}, {"{{due_date}}"}, {"{{payment_link}}"}, {"{{review_link}}"}, {"{{company_name}}"}
            </p>
          </div>
          {(channel === "sms" || channel === "both") && (
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Image URL (optional — sends as MMS)</Label>
              <Input
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="https://example.com/review-graphic.jpg"
              />
              <p className="text-[10px] text-muted-foreground">
                Attach an image to send as a picture message. Must be a publicly accessible URL.
              </p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => onSave({ delay_days: delayDays, channel, subject: subject || null, body_template: bodyTemplate, image_url: imageUrl || null })}
            disabled={saving || !bodyTemplate.trim()}
          >
            {saving ? "Saving..." : "Save Step"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ── Sequence Detail View ──────────────────────────────────── */
function SequenceDetail({ sequence, onBack }: { sequence: Sequence; onBack: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editingStep, setEditingStep] = useState<Partial<Step> | null>(null);
  const [stepDialogOpen, setStepDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const { data: steps = [], isLoading } = useQuery({
    queryKey: ["automation-steps", sequence.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("automation_steps")
        .select("*")
        .eq("sequence_id", sequence.id)
        .order("step_order", { ascending: true });
      if (error) throw error;
      return data as Step[];
    },
  });

  const toggleActive = useMutation({
    mutationFn: async ({ id, is_active }: { id: string; is_active: boolean }) => {
      const { error } = await supabase.from("automation_sequences").update({ is_active }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["automation-sequences"] });
      toast({ title: "Sequence updated" });
    },
  });

  const saveStep = async (data: Partial<Step>) => {
    setSaving(true);
    try {
      if (editingStep?.id) {
        const { error } = await supabase.from("automation_steps").update(data as any).eq("id", editingStep.id);
        if (error) throw error;
      } else {
        const nextOrder = steps.length > 0 ? Math.max(...steps.map((s) => s.step_order)) + 1 : 0;
        const { error } = await supabase.from("automation_steps").insert({
          sequence_id: sequence.id,
          step_order: nextOrder,
          ...data,
        } as any);
        if (error) throw error;
      }
      queryClient.invalidateQueries({ queryKey: ["automation-steps", sequence.id] });
      setStepDialogOpen(false);
      setEditingStep(null);
      toast({ title: editingStep?.id ? "Step updated" : "Step added" });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const deleteStep = async (id: string) => {
    const { error } = await supabase.from("automation_steps").delete().eq("id", id);
    if (error) toast({ title: "Error", description: error.message, variant: "destructive" });
    else {
      queryClient.invalidateQueries({ queryKey: ["automation-steps", sequence.id] });
      toast({ title: "Step removed" });
    }
  };

  const toggleStepActive = async (id: string, is_active: boolean) => {
    const { error } = await supabase.from("automation_steps").update({ is_active } as any).eq("id", id);
    if (error) toast({ title: "Error", description: error.message, variant: "destructive" });
    else queryClient.invalidateQueries({ queryKey: ["automation-steps", sequence.id] });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>← Back</Button>
        <h3 className="text-lg font-bold text-foreground flex-1">{sequence.name}</h3>
        <div className="flex items-center gap-2">
          <Label className="text-xs text-muted-foreground">Active</Label>
          <Switch
            checked={sequence.is_active}
            onCheckedChange={(v) => toggleActive.mutate({ id: sequence.id, is_active: v })}
          />
        </div>
      </div>

      <Card className="border-border">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm font-semibold">Steps</CardTitle>
            <Button
              size="sm"
              variant="outline"
              onClick={() => { setEditingStep({}); setStepDialogOpen(true); }}
            >
              <Plus className="h-3.5 w-3.5 mr-1" /> Add Step
            </Button>
          </div>
          <CardDescription className="text-xs">
            Each step fires at a specific time relative to the invoice due date.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-8">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : steps.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">
              No steps yet. Add your first reminder step above.
            </p>
          ) : (
            <div className="space-y-0">
              {steps.map((step, idx) => (
                <div key={step.id}>
                  {idx > 0 && (
                    <div className="flex items-center gap-2 pl-5 py-1">
                      <div className="w-px h-4 bg-border" />
                      <Clock className="h-3 w-3 text-muted-foreground" />
                      <span className="text-[10px] text-muted-foreground">
                        {step.delay_days - steps[idx - 1].delay_days > 0
                          ? `${step.delay_days - steps[idx - 1].delay_days} days later`
                          : "Same time"}
                      </span>
                    </div>
                  )}
                  <div
                    className={`flex items-start gap-3 p-3 rounded-lg border transition-colors ${
                      step.is_active ? "border-border bg-card" : "border-border/50 bg-muted/30 opacity-60"
                    }`}
                  >
                    <div className="flex flex-col items-center gap-1 pt-0.5">
                      <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center text-xs font-bold text-primary">
                        {idx + 1}
                      </div>
                    </div>
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-foreground">
                          {getDelayLabel(step.delay_days)}
                        </span>
                        {getChannelBadge(step.channel)}
                        {step.image_url && (
                          <Badge variant="outline" className="text-[10px] gap-1 bg-accent/50 text-accent-foreground border-border">
                            <ImageIcon className="h-3 w-3" /> MMS
                          </Badge>
                        )}
                        <StepToneIndicator stepOrder={idx} totalSteps={steps.length} />
                      </div>
                      {step.subject && (
                        <p className="text-xs text-muted-foreground truncate">
                          <span className="font-medium">Subject:</span> {step.subject}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground line-clamp-2">
                        {step.body_template}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Switch
                        checked={step.is_active}
                        onCheckedChange={(v) => toggleStepActive(step.id, v)}
                        className="scale-75"
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={() => { setEditingStep(step); setStepDialogOpen(true); }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-destructive hover:text-destructive"
                        onClick={() => deleteStep(step.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Enrollments Summary */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">Active Enrollments</CardTitle>
          <CardDescription className="text-xs">
            Invoices currently progressing through this sequence.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <EnrollmentsSummary sequenceId={sequence.id} />
        </CardContent>
      </Card>

      <StepEditorDialog
        open={stepDialogOpen}
        onOpenChange={setStepDialogOpen}
        step={editingStep}
        onSave={saveStep}
        saving={saving}
      />
    </div>
  );
}

function EnrollmentsSummary({ sequenceId }: { sequenceId: string }) {
  const { data: enrollments = [], isLoading } = useQuery({
    queryKey: ["automation-enrollments", sequenceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("automation_enrollments")
        .select("*, customers(name), invoices(invoice_number, amount_due, due_date)")
        .eq("sequence_id", sequenceId)
        .eq("status", "active")
        .order("enrolled_at", { ascending: false })
        .limit(20);
      if (error) throw error;
      return data as any[];
    },
  });

  if (isLoading) return <div className="h-5 w-5 mx-auto animate-spin rounded-full border-2 border-primary border-t-transparent" />;

  if (enrollments.length === 0) {
    return <p className="text-xs text-muted-foreground text-center py-4">No active enrollments. Invoices will be automatically enrolled when they become overdue.</p>;
  }

  return (
    <div className="space-y-2">
      {enrollments.map((e) => (
        <div key={e.id} className="flex items-center gap-3 text-sm p-2 rounded border border-border">
          <span className="font-medium text-foreground">{e.customers?.name}</span>
          <span className="text-muted-foreground">INV #{e.invoices?.invoice_number}</span>
          <Badge variant="outline" className="text-[10px] ml-auto">Step {e.current_step_order + 1}</Badge>
        </div>
      ))}
    </div>
  );
}

/* ── Main Automations Component ────────────────────────────── */
export default function AdminAutomations() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedSequence, setSelectedSequence] = useState<Sequence | null>(null);

  const { data: sequences = [], isLoading } = useQuery({
    queryKey: ["automation-sequences"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("automation_sequences")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as Sequence[];
    },
  });

  const createSequence = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase
        .from("automation_sequences")
        .insert({ name: "New Sequence", trigger_type: "invoice_overdue" } as any)
        .select()
        .single();
      if (error) throw error;
      return data as Sequence;
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["automation-sequences"] });
      setSelectedSequence(data);
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const deleteSequence = async (id: string) => {
    const { error } = await supabase.from("automation_sequences").delete().eq("id", id);
    if (error) toast({ title: "Error", description: error.message, variant: "destructive" });
    else {
      queryClient.invalidateQueries({ queryKey: ["automation-sequences"] });
      toast({ title: "Sequence deleted" });
    }
  };

  if (selectedSequence) {
    // Refresh sequence data from list
    const freshSeq = sequences.find((s) => s.id === selectedSequence.id) || selectedSequence;
    return (
      <div className="space-y-6">
        <h2 className="text-xl font-bold text-foreground">Automations</h2>
        <SequenceDetail sequence={freshSeq} onBack={() => setSelectedSequence(null)} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold text-foreground">Automations</h2>

      <Card className="border-border">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base font-semibold">Message Sequences</CardTitle>
              <CardDescription className="text-xs">
                Automated email and text message sequences for invoice reminders, review requests, and more.
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => createSequence.mutate()}>
              <Plus className="h-3.5 w-3.5 mr-1" /> New Sequence
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-8">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : sequences.length === 0 ? (
            <div className="text-center py-8 space-y-2">
              <Bot className="h-10 w-10 text-muted-foreground mx-auto" />
              <p className="text-sm text-muted-foreground">No automation sequences yet.</p>
              <p className="text-xs text-muted-foreground">Create one to start automating follow-ups.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {sequences.map((seq) => (
                <div
                  key={seq.id}
                  className="flex items-center gap-3 p-3 rounded-lg border border-border hover:bg-muted/30 cursor-pointer transition-colors"
                  onClick={() => setSelectedSequence(seq)}
                >
                  <div className={`w-2 h-2 rounded-full ${seq.is_active ? "bg-emerald-500" : "bg-muted-foreground/30"}`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">{seq.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {TRIGGER_OPTIONS.find((t) => t.value === seq.trigger_type)?.label || seq.trigger_type}
                    </p>
                  </div>
                  <Badge variant={seq.is_active ? "default" : "secondary"} className="text-[10px]">
                    {seq.is_active ? "Active" : "Paused"}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* How it works */}
      <Card className="border-border bg-muted/20">
        <CardContent className="pt-4 space-y-2">
          <p className="text-xs font-semibold text-foreground">How Automation Sequences Work</p>
          <ul className="text-xs text-muted-foreground space-y-1 list-disc pl-4">
            <li>When an invoice passes its due date, it's automatically enrolled in the active "Invoice Payment Reminders" sequence</li>
            <li>Each step fires at the configured time relative to the due date</li>
            <li>You choose <strong>Email</strong>, <strong>Text</strong>, or <strong>Both</strong> per step</li>
            <li>If the customer pays at any point, the sequence cancels automatically</li>
            <li>Templates support merge variables like customer name, invoice number, and payment links</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
