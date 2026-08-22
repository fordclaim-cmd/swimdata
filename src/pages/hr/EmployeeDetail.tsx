import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { ArrowLeft, Pencil, FileText, Plus, Download, DollarSign, Trash2 } from "lucide-react";
import { formatCents } from "@/lib/money";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/use-toast";
import MobileHeader from "@/components/MobileHeader";
import EmployeeWeeklyStops from "@/components/hr/EmployeeWeeklyStops";

function fillTemplate(body: string, emp: any) {
  if (!body) return "";
  const map: Record<string, string> = {
    first_name: emp.first_name || "",
    last_name: emp.last_name || "",
    full_name: `${emp.first_name || ""} ${emp.last_name || ""}`.trim(),
    email: emp.email || "",
    phone: emp.phone || "",
    title: emp.title || "",
    department: emp.department || "",
    hire_date: emp.hire_date || "",
    pay_rate: emp.pay_rate?.toString() || "",
    pay_type: emp.pay_type || "",
    address: [emp.address, emp.city, emp.state, emp.zip].filter(Boolean).join(", "),
    today: new Date().toLocaleDateString(),
  };
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => map[k] ?? `{{${k}}}`);
}

export default function EmployeeDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [emp, setEmp] = useState<any>(null);
  const [docs, setDocs] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<string>("");
  const [previewDoc, setPreviewDoc] = useState<any>(null);
  const [payments, setPayments] = useState<any[]>([]);
  const [assignedPoolCount, setAssignedPoolCount] = useState<number>(0);
  const [assignedPoolTotalCents, setAssignedPoolTotalCents] = useState<number>(0);
  const [upcomingPoolCount, setUpcomingPoolCount] = useState<number>(0);
  const [upcomingPoolTotalCents, setUpcomingPoolTotalCents] = useState<number>(0);
  const [payOpen, setPayOpen] = useState(false);
  const emptyPayForm = {
    commissions: "", truck_bonus: "", gas_reimbursement: "", other_amount: "", reviews: "", contractor_pay: "",
    paid_on: new Date().toISOString().slice(0, 10), method: "Melio", notes: "",
  };
  const [payForm, setPayForm] = useState(emptyPayForm);
  const num = (v: string) => {
    const n = parseFloat(v);
    return isFinite(n) ? n : 0;
  };
  const payTotal =
    num(payForm.commissions) + num(payForm.truck_bonus) + num(payForm.gas_reimbursement) +
    num(payForm.other_amount) + num(payForm.reviews) + num(payForm.contractor_pay);

  const load = async () => {
    const [{ data: e }, { data: d }, { data: t }, { data: p }] = await Promise.all([
      supabase.from("employees").select("*").eq("id", id!).maybeSingle(),
      supabase.from("hr_employee_documents").select("*").eq("employee_id", id!).order("created_at", { ascending: false }),
      supabase.from("hr_document_templates").select("*").eq("is_active", true).order("name"),
      supabase.from("employee_payments").select("*").eq("employee_id", id!).order("paid_on", { ascending: false }),
    ]);
    setEmp(e);
    setDocs(d || []);
    setTemplates(t || []);
    setPayments(p || []);
  };

  useEffect(() => { load(); }, [id]);

  useEffect(() => {
    if (!emp?.user_id) return;
    const fetchCount = async () => {
      const today = new Date().toISOString().slice(0, 10);
      const { data } = await supabase
        .from("route_assignments")
        .select("location_id, anchor_date, locations(service_cost)")
        .eq("agent_id", emp.user_id)
        .eq("active", true)
        .or(`end_date.is.null,end_date.gte.${today}`);
      const unique = new Map<string, number>();
      const upcoming = new Map<string, number>();
      (data || []).forEach((a: any) => {
        const locId = a.location_id as string;
        const cost = a.locations?.service_cost ? Math.round(Number(a.locations.service_cost)) : 0;
        const current = !a.anchor_date || a.anchor_date <= today;
        if (current) unique.set(locId, cost);
        if (!upcoming.has(locId)) upcoming.set(locId, cost);
      });
      setAssignedPoolCount(unique.size);
      setAssignedPoolTotalCents(Array.from(unique.values()).reduce((sum, c) => sum + c, 0));
      setUpcomingPoolCount(upcoming.size);
      setUpcomingPoolTotalCents(Array.from(upcoming.values()).reduce((sum, c) => sum + c, 0));
    };
    fetchCount();
  }, [emp?.user_id]);

  const savePayment = async () => {
    if (payTotal <= 0) {
      toast({ title: "Enter at least one amount", variant: "destructive" });
      return;
    }
    const { error } = await supabase.from("employee_payments").insert({
      employee_id: id!,
      amount: payTotal,
      commissions: num(payForm.commissions),
      truck_bonus: num(payForm.truck_bonus),
      gas_reimbursement: num(payForm.gas_reimbursement),
      other_amount: num(payForm.other_amount),
      reviews: num(payForm.reviews),
      contractor_pay: num(payForm.contractor_pay),
      paid_on: payForm.paid_on,
      method: payForm.method || null,
      notes: payForm.notes || null,
    });
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: "Payment recorded" });
    setPayOpen(false);
    setPayForm({ ...emptyPayForm, paid_on: new Date().toISOString().slice(0, 10) });
    load();
  };

  const deletePayment = async (pid: string) => {
    const { error } = await supabase.from("employee_payments").delete().eq("id", pid);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    load();
  };

  const generate = async () => {
    const tpl = templates.find(t => t.id === selectedTemplate);
    if (!tpl || !emp) return;
    const rendered = fillTemplate(tpl.body_html || "", emp);
    const { error } = await supabase.from("hr_employee_documents").insert({
      employee_id: emp.id,
      template_id: tpl.id,
      name: `${tpl.name} — ${emp.first_name} ${emp.last_name}`,
      status: "draft",
      rendered_html: rendered,
      merge_data: { ...emp },
    });
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: "Document generated" });
    setPickerOpen(false);
    setSelectedTemplate("");
    load();
  };

  if (!emp) return <div className="p-6 text-muted-foreground">Loading…</div>;

  return (
    <>
      <MobileHeader title={`${emp.first_name} ${emp.last_name}`} showBack />
      <div className="w-full p-4 space-y-2">
        <div className="flex items-center justify-between">
          <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>
            <ArrowLeft className="h-4 w-4 mr-1" />Back
          </Button>
          <Button variant="outline" onClick={() => navigate(`/hr/employees/${emp.id}/edit`)}>
            <Pencil className="h-4 w-4 mr-2" />Edit
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-3">
              {emp.first_name} {emp.last_name}
              <Badge variant={emp.status === "active" ? "default" : "secondary"}>{emp.status}</Badge>
              <Badge variant="outline">{emp.employment_type?.toUpperCase()}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
            <div><div className="text-muted-foreground text-xs">Title</div><div>{emp.title || "—"}</div></div>
            <div><div className="text-muted-foreground text-xs">Department</div><div>{emp.department || "—"}</div></div>
            <div><div className="text-muted-foreground text-xs">Hire date</div><div>{emp.hire_date || "—"}</div></div>
            <div><div className="text-muted-foreground text-xs">Email</div><div>{emp.email || "—"}</div></div>
            <div><div className="text-muted-foreground text-xs">Phone</div><div>{emp.phone || "—"}</div></div>
            <div><div className="text-muted-foreground text-xs">Pay</div><div>{emp.pay_rate ? `$${emp.pay_rate} / ${emp.pay_type}` : "—"}</div></div>
            <div>
              <div className="text-muted-foreground text-xs">Assigned Pools</div>
              <div>
                {assignedPoolCount}
                {upcomingPoolCount !== assignedPoolCount && (
                  <span className="text-muted-foreground"> · {upcomingPoolCount} upcoming</span>
                )}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground text-xs">Assigned Pool Value</div>
              <div>
                {formatCents(assignedPoolTotalCents)}
                {upcomingPoolTotalCents !== assignedPoolTotalCents && (
                  <span className="text-muted-foreground"> · {formatCents(upcomingPoolTotalCents)} upcoming</span>
                )}
              </div>
            </div>
            <div className="md:col-span-3">
              <div className="flex items-center justify-between">
                <div className="text-muted-foreground text-xs flex items-center gap-1">
                  <DollarSign className="h-3.5 w-3.5" />Past Payments
                </div>
                <Button size="sm" variant="outline" onClick={() => setPayOpen(true)}>
                  <Plus className="h-4 w-4 mr-1" />Record Payment
                </Button>
              </div>
              {payments.length === 0 ? (
                <div className="text-muted-foreground mt-1">No payments recorded yet.</div>
              ) : (
                <div className="mt-1 rounded-lg border divide-y">
                  {payments.map(p => (
                    <div key={p.id} className="flex items-center justify-between px-3 py-2">
                      <div>
                        <div className="font-semibold">${Number(p.amount).toFixed(2)}</div>
                        <div className="text-xs text-muted-foreground">
                          {new Date(p.paid_on + "T00:00:00").toLocaleDateString()}
                          {p.method ? ` · ${p.method}` : ""}{p.notes ? ` · ${p.notes}` : ""}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {([
                            ["Commissions", p.commissions],
                            ["Truck Bonus", p.truck_bonus],
                            ["Gas", p.gas_reimbursement],
                            ["Other", p.other_amount],
                            ["Reviews", p.reviews],
                            ["Contractor Pay", p.contractor_pay],
                          ] as [string, number][])
                            .filter(([, v]) => Number(v) > 0)
                            .map(([l, v]) => `${l} $${Number(v).toFixed(2)}`)
                            .join(" · ")}
                        </div>
                      </div>
                      <Button size="icon" variant="ghost" onClick={() => deletePayment(p.id)}>
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="md:col-span-3"><div className="text-muted-foreground text-xs">Address</div>
              <div>{[emp.address, emp.city, emp.state, emp.zip].filter(Boolean).join(", ") || "—"}</div>
            </div>
            {emp.emergency_contact_name && (
              <div className="md:col-span-3"><div className="text-muted-foreground text-xs">Emergency contact</div>
                <div>{emp.emergency_contact_name} ({emp.emergency_contact_relationship}) · {emp.emergency_contact_phone}</div>
              </div>
            )}
            {emp.notes && (
              <div className="md:col-span-3"><div className="text-muted-foreground text-xs">Notes</div>
                <div className="whitespace-pre-wrap">{emp.notes}</div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2"><FileText className="h-5 w-5" />Documents</CardTitle>
            <Button size="sm" onClick={() => setPickerOpen(true)}>
              <Plus className="h-4 w-4 mr-2" />Generate from Template
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {docs.length === 0 ? (
              <div className="p-6 text-center text-muted-foreground text-sm">
                No documents yet. Click "Generate from Template" to one-click prefill from this employee's data.
                {templates.length === 0 && <div className="mt-2"><Link to="/hr/templates" className="text-primary underline">Create a template first →</Link></div>}
              </div>
            ) : (
              <div className="divide-y">
                {docs.map(d => (
                  <button
                    key={d.id}
                    onClick={() => setPreviewDoc(d)}
                    className="w-full flex items-center justify-between p-3 hover:bg-muted/40 text-left"
                  >
                    <div>
                      <div className="font-medium">{d.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {new Date(d.created_at).toLocaleString()}
                      </div>
                    </div>
                    <Badge variant="outline">{d.status}</Badge>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <EmployeeWeeklyStops userId={emp.user_id || null} />
      </div>

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Generate Document</DialogTitle></DialogHeader>
          {templates.length === 0 ? (
            <div className="text-sm text-muted-foreground">
              No templates yet. <Link to="/hr/templates" className="text-primary underline">Create one →</Link>
            </div>
          ) : (
            <Select value={selectedTemplate} onValueChange={setSelectedTemplate}>
              <SelectTrigger><SelectValue placeholder="Choose template…" /></SelectTrigger>
              <SelectContent>
                {templates.map(t => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPickerOpen(false)}>Cancel</Button>
            <Button onClick={generate} disabled={!selectedTemplate}>Generate</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!previewDoc} onOpenChange={() => setPreviewDoc(null)}>
        <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{previewDoc?.name}</DialogTitle></DialogHeader>
          <div className="prose prose-sm max-w-none whitespace-pre-wrap border rounded p-4 bg-card">
            {previewDoc?.rendered_html}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record Payment</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              {([
                ["commissions", "Commissions"],
                ["truck_bonus", "Truck Bonus"],
                ["gas_reimbursement", "Gas Reimbursement"],
                ["other_amount", "Other"],
                ["reviews", "Reviews"],
                ["contractor_pay", "Contractor Pay"],
              ] as const).map(([key, label]) => (
                <div key={key}>
                  <Label>{label}</Label>
                  <Input type="number" step="0.01" value={payForm[key]}
                    onChange={e => setPayForm({ ...payForm, [key]: e.target.value })} placeholder="0.00" />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2">
              <span className="text-sm font-medium">Total Amount</span>
              <span className="text-lg font-bold">${payTotal.toFixed(2)}</span>
            </div>
            <div>
              <Label>Date <span className="text-destructive">*</span></Label>
              <Input type="date" value={payForm.paid_on}
                onChange={e => setPayForm({ ...payForm, paid_on: e.target.value })} />
            </div>
            <div>
              <Label>Method</Label>
              <Input value={payForm.method} onChange={e => setPayForm({ ...payForm, method: e.target.value })} placeholder="Check, ACH, Cash…" />
            </div>
            <div>
              <Label>Notes</Label>
              <Input value={payForm.notes} onChange={e => setPayForm({ ...payForm, notes: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayOpen(false)}>Cancel</Button>
            <Button onClick={savePayment}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}