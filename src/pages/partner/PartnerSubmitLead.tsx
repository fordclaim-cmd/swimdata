import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { usePartner } from "@/hooks/usePartner";
import { useAuth } from "@/hooks/useAuth";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";

export default function PartnerSubmitLead() {
  const { company } = usePartner();
  const { user } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    customer_name: "",
    phone: "",
    email: "",
    address: "",
    city: "",
    state: "",
    zip: "",
    notes: "",
  });

  const update = (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [field]: e.target.value });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!company || !user) return;
    if (!form.customer_name.trim()) {
      toast.error("Customer name is required");
      return;
    }
    setSubmitting(true);
    const { error } = await supabase.from("partner_lead_submissions").insert({
      partner_company_id: company.id,
      submitted_by: user.id,
      ...form,
    });
    setSubmitting(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Lead submitted! We'll be in touch.");
    setForm({
      customer_name: "",
      phone: "",
      email: "",
      address: "",
      city: "",
      state: "",
      zip: "",
      notes: "",
    });
  };

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h2 className="text-2xl font-bold">Submit a lead</h2>
        <p className="text-sm text-muted-foreground">
          Send us a referral. We'll contact the customer and you'll see updates here.
        </p>
      </div>
      <Card className="p-6">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <Label htmlFor="customer_name">Customer name *</Label>
            <Input id="customer_name" value={form.customer_name} onChange={update("customer_name")} required />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="phone">Phone</Label>
              <Input id="phone" type="tel" value={form.phone} onChange={update("phone")} />
            </div>
            <div>
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" value={form.email} onChange={update("email")} />
            </div>
          </div>
          <div>
            <Label htmlFor="address">Address</Label>
            <Input id="address" value={form.address} onChange={update("address")} />
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div className="col-span-2">
              <Label htmlFor="city">City</Label>
              <Input id="city" value={form.city} onChange={update("city")} />
            </div>
            <div>
              <Label htmlFor="state">State</Label>
              <Input id="state" value={form.state} onChange={update("state")} />
            </div>
          </div>
          <div>
            <Label htmlFor="zip">ZIP</Label>
            <Input id="zip" value={form.zip} onChange={update("zip")} className="max-w-xs" />
          </div>
          <div>
            <Label htmlFor="notes">Notes</Label>
            <Textarea id="notes" value={form.notes} onChange={update("notes")} rows={4} />
          </div>
          <Button type="submit" disabled={submitting}>
            {submitting ? "Submitting…" : "Submit lead"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
