import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/use-toast";
import { ArrowLeft } from "lucide-react";
import MobileHeader from "@/components/MobileHeader";
import { useAuth } from "@/hooks/useAuth";

export default function EmployeeForm() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const navigate = useNavigate();
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    first_name: "", last_name: "", preferred_name: "",
    email: "", phone: "", title: "", department: "",
    employment_type: "w2", status: "active",
    hire_date: "", termination_date: "",
    pay_rate: "", pay_type: "hourly",
    address: "", city: "", state: "", zip: "",
    emergency_contact_name: "", emergency_contact_phone: "", emergency_contact_relationship: "",
    notes: "",
  });

  useEffect(() => {
    if (isNew) return;
    (async () => {
      const { data } = await supabase.from("employees").select("*").eq("id", id!).maybeSingle();
      if (data) {
        setForm({
          first_name: data.first_name || "", last_name: data.last_name || "",
          preferred_name: data.preferred_name || "", email: data.email || "",
          phone: data.phone || "", title: data.title || "", department: data.department || "",
          employment_type: data.employment_type || "w2", status: data.status || "active",
          hire_date: data.hire_date || "", termination_date: data.termination_date || "",
          pay_rate: data.pay_rate?.toString() || "", pay_type: data.pay_type || "hourly",
          address: data.address || "", city: data.city || "", state: data.state || "", zip: data.zip || "",
          emergency_contact_name: data.emergency_contact_name || "",
          emergency_contact_phone: data.emergency_contact_phone || "",
          emergency_contact_relationship: data.emergency_contact_relationship || "",
          notes: data.notes || "",
        });
      }
    })();
  }, [id, isNew]);

  const update = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }));

  const handleSave = async () => {
    if (!form.first_name || !form.last_name) {
      toast({ title: "First and last name required", variant: "destructive" });
      return;
    }
    setSaving(true);
    const payload: any = {
      ...form,
      pay_rate: form.pay_rate ? Number(form.pay_rate) : null,
      hire_date: form.hire_date || null,
      termination_date: form.termination_date || null,
    };
    if (isNew) payload.created_by = user?.id;
    const { error } = isNew
      ? await supabase.from("employees").insert(payload)
      : await supabase.from("employees").update(payload).eq("id", id!);
    setSaving(false);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: isNew ? "Employee added" : "Employee updated" });
    navigate("/hr");
  };

  return (
    <>
      <MobileHeader title={isNew ? "Add Employee" : "Edit Employee"} showBack />
      <div className="mx-auto w-full max-w-3xl p-4 space-y-2">
        <Button variant="ghost" size="sm" onClick={() => navigate(-1)}>
          <ArrowLeft className="h-4 w-4 mr-1" />Back
        </Button>

        <Card>
          <CardHeader><CardTitle>Personal</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div><Label>First name <span className="text-destructive">*</span></Label><Input value={form.first_name} onChange={e => update("first_name", e.target.value)} /></div>
            <div><Label>Last name <span className="text-destructive">*</span></Label><Input value={form.last_name} onChange={e => update("last_name", e.target.value)} /></div>
            <div><Label>Preferred name</Label><Input value={form.preferred_name} onChange={e => update("preferred_name", e.target.value)} /></div>
            <div><Label>Email</Label><Input type="email" value={form.email} onChange={e => update("email", e.target.value)} /></div>
            <div><Label>Phone</Label><Input value={form.phone} onChange={e => update("phone", e.target.value)} /></div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Employment</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div><Label>Title</Label><Input value={form.title} onChange={e => update("title", e.target.value)} /></div>
            <div><Label>Department</Label><Input value={form.department} onChange={e => update("department", e.target.value)} /></div>
            <div>
              <Label>Employment type</Label>
              <Select value={form.employment_type} onValueChange={v => update("employment_type", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="w2">W-2 Employee</SelectItem>
                  <SelectItem value="1099">1099 Contractor</SelectItem>
                  <SelectItem value="partner">Partner</SelectItem>
                  <SelectItem value="intern">Intern</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Status</Label>
              <Select value={form.status} onValueChange={v => update("status", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="onboarding">Onboarding</SelectItem>
                  <SelectItem value="leave">On Leave</SelectItem>
                  <SelectItem value="terminated">Terminated</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label>Hire date</Label><Input type="date" value={form.hire_date} onChange={e => update("hire_date", e.target.value)} /></div>
            <div><Label>Termination date</Label><Input type="date" value={form.termination_date} onChange={e => update("termination_date", e.target.value)} /></div>
            <div><Label>Pay rate</Label><Input type="number" step="0.01" value={form.pay_rate} onChange={e => update("pay_rate", e.target.value)} /></div>
            <div>
              <Label>Pay type</Label>
              <Select value={form.pay_type} onValueChange={v => update("pay_type", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="hourly">Hourly</SelectItem>
                  <SelectItem value="salary">Salary</SelectItem>
                  <SelectItem value="commission">Commission</SelectItem>
                  <SelectItem value="piece_rate">Per Job</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Address</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="md:col-span-2"><Label>Street</Label><Input value={form.address} onChange={e => update("address", e.target.value)} /></div>
            <div><Label>City</Label><Input value={form.city} onChange={e => update("city", e.target.value)} /></div>
            <div><Label>State</Label><Input value={form.state} onChange={e => update("state", e.target.value)} /></div>
            <div><Label>ZIP</Label><Input value={form.zip} onChange={e => update("zip", e.target.value)} /></div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Emergency Contact</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div><Label>Name</Label><Input value={form.emergency_contact_name} onChange={e => update("emergency_contact_name", e.target.value)} /></div>
            <div><Label>Phone</Label><Input value={form.emergency_contact_phone} onChange={e => update("emergency_contact_phone", e.target.value)} /></div>
            <div><Label>Relationship</Label><Input value={form.emergency_contact_relationship} onChange={e => update("emergency_contact_relationship", e.target.value)} /></div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Notes</CardTitle></CardHeader>
          <CardContent>
            <Textarea rows={4} value={form.notes} onChange={e => update("notes", e.target.value)} />
          </CardContent>
        </Card>

        <div className="sticky bottom-0 bg-background pt-2 pb-4 flex gap-2 justify-end">
          <Button variant="outline" onClick={() => navigate(-1)}>Cancel</Button>
          <Button onClick={handleSave} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
        </div>
      </div>
    </>
  );
}