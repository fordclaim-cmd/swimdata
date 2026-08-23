import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { format } from "date-fns";
import { Check, X, UserPlus, ArrowRight } from "lucide-react";

interface PartnerLead {
  id: string;
  partner_company_id: string;
  customer_name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  notes: string | null;
  status: string;
  converted_customer_id: string | null;
  created_at: string;
  partner_companies: { name: string } | null;
}

export default function AdminPartnerLeads() {
  const { isAdmin, isManager, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [leads, setLeads] = useState<PartnerLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"new" | "converted" | "rejected" | "all">("new");
  const [convertingLead, setConvertingLead] = useState<PartnerLead | null>(null);

  const canAccess = isAdmin || isManager;

  const refresh = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("partner_lead_submissions")
      .select("*, partner_companies(name)")
      .order("created_at", { ascending: false });
    if (error) {
      toast.error(error.message);
    } else {
      setLeads((data as any) || []);
    }
    setLoading(false);
  };

  useEffect(() => {
    if (!authLoading && canAccess) refresh();
  }, [authLoading, canAccess]);

  if (authLoading) return null;
  if (!canAccess) return <Navigate to="/home" replace />;

  const reject = async (id: string) => {
    if (!confirm("Reject this partner lead?")) return;
    const { error } = await supabase
      .from("partner_lead_submissions")
      .update({ status: "rejected" })
      .eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Lead rejected");
    refresh();
  };

  const filtered = leads.filter((l) => filter === "all" || l.status === filter);

  return (
    <div className="w-full p-4 sm:p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Partner Lead Submissions</h1>
        <p className="text-sm text-muted-foreground">
          Review leads referred by partner companies and convert them into customers.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {(["new", "converted", "rejected", "all"] as const).map((f) => {
          const count = leads.filter((l) => f === "all" || l.status === f).length;
          return (
            <Button
              key={f}
              size="sm"
              variant={filter === f ? "default" : "outline"}
              onClick={() => setFilter(f)}
            >
              {f.charAt(0).toUpperCase() + f.slice(1)} ({count})
            </Button>
          );
        })}
      </div>

      {loading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : filtered.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">
          No {filter !== "all" ? filter : ""} partner leads yet.
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filtered.map((lead) => (
            <Card key={lead.id} className="p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold truncate">{lead.customer_name}</h3>
                  <p className="text-xs text-muted-foreground">
                    Referred by{" "}
                    <span className="font-medium text-foreground">
                      {lead.partner_companies?.name || "Unknown"}
                    </span>{" "}
                    • {format(new Date(lead.created_at), "MMM d, yyyy")}
                  </p>
                </div>
                <Badge
                  variant={
                    lead.status === "converted"
                      ? "default"
                      : lead.status === "rejected"
                        ? "secondary"
                        : "outline"
                  }
                >
                  {lead.status}
                </Badge>
              </div>

              <div className="text-sm space-y-1">
                {lead.phone && <p className="text-muted-foreground">📞 {lead.phone}</p>}
                {lead.email && <p className="text-muted-foreground">✉️ {lead.email}</p>}
                {lead.address && (
                  <p className="text-muted-foreground">
                    📍 {lead.address}
                    {lead.city ? `, ${lead.city}` : ""}
                    {lead.state ? `, ${lead.state}` : ""} {lead.zip || ""}
                  </p>
                )}
                {lead.notes && (
                  <p className="text-foreground bg-muted/50 rounded p-2 text-xs whitespace-pre-wrap">
                    {lead.notes}
                  </p>
                )}
              </div>

              {lead.status === "new" && (
                <div className="flex gap-2 pt-2 border-t">
                  <Button
                    size="sm"
                    className="flex-1"
                    onClick={() => setConvertingLead(lead)}
                  >
                    <UserPlus className="h-4 w-4 mr-1" /> Convert to customer
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => reject(lead.id)}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              )}

              {lead.status === "converted" && lead.converted_customer_id && (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => navigate(`/customer/${lead.converted_customer_id}`)}
                >
                  View customer <ArrowRight className="h-4 w-4 ml-1" />
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}

      {convertingLead && (
        <ConvertLeadDialog
          lead={convertingLead}
          onClose={() => setConvertingLead(null)}
          onConverted={() => {
            setConvertingLead(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function ConvertLeadDialog({
  lead,
  onClose,
  onConverted,
}: {
  lead: PartnerLead;
  onClose: () => void;
  onConverted: () => void;
}) {
  const [form, setForm] = useState({
    name: lead.customer_name,
    email: lead.email || "",
    phone: lead.phone || "",
    address: lead.address || "",
    city: lead.city || "",
    state: lead.state || "",
    zip: lead.zip || "",
    notes: lead.notes || "",
  });
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (!form.name.trim()) return toast.error("Name required");
    setSubmitting(true);
    try {
      // 1. Create the customer
      const { data: customer, error: cErr } = await supabase
        .from("customers")
        .insert({
          name: form.name,
          email: form.email || null,
          phone: form.phone || null,
          address: form.address || null,
          city: form.city || null,
          state: form.state || null,
          zip: form.zip || null,
          notes: form.notes || null,
          lead_source: "partner_referral",
          lead_pipeline_status: "lead",
        })
        .select("id")
        .single();
      if (cErr) throw cErr;

      // 2. Create a default location if address provided
      if (form.address) {
        await supabase.from("locations").insert({
          customer_id: customer.id,
          name: "Primary",
          address: form.address,
          city: form.city || null,
          state: form.state || null,
          zip: form.zip || null,
        });
      }

      // 3. Mark the submission as converted
      const { error: uErr } = await supabase
        .from("partner_lead_submissions")
        .update({
          status: "converted",
          converted_customer_id: customer.id,
        })
        .eq("id", lead.id);
      if (uErr) throw uErr;

      toast.success("Lead converted to customer");
      onConverted();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Convert to customer</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Name *</Label>
            <Input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Email</Label>
              <Input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </div>
            <div>
              <Label>Phone</Label>
              <Input
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </div>
          </div>
          <div>
            <Label>Address</Label>
            <Input
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label>City</Label>
              <Input
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
              />
            </div>
            <div>
              <Label>State</Label>
              <Input
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value })}
              />
            </div>
            <div>
              <Label>Zip</Label>
              <Input
                value={form.zip}
                onChange={(e) => setForm({ ...form, zip: e.target.value })}
              />
            </div>
          </div>
          <div>
            <Label>Notes</Label>
            <Textarea
              rows={3}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={submitting}>
            <Check className="h-4 w-4 mr-1" />
            {submitting ? "Converting…" : "Create customer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
