import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Navigate } from "react-router-dom";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Plus, UserPlus, Trash2, Mail, Send, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

interface PartnerCompany {
  id: string;
  name: string;
  contact_email: string | null;
  contact_phone: string | null;
  default_rev_share_type: "flat" | "percent";
  default_rev_share_value: number;
  active: boolean;
}

interface PartnerPayout {
  id: string;
  partner_company_id: string;
  amount_owed: number;
  status: string;
  invoice_amount_paid: number;
  paid_at: string | null;
  created_at: string;
  invoices: { invoice_number: number } | null;
}

interface PartnerUser {
  user_id: string;
  partner_company_id: string;
  email: string | null;
  full_name: string;
  last_sign_in_at: string | null;
  confirmed_at: string | null;
}

const formatCents = (c: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);

export default function AdminPartners() {
  const { isAdmin, loading: authLoading } = useAuth();
  const [companies, setCompanies] = useState<PartnerCompany[]>([]);
  const [payouts, setPayouts] = useState<PartnerPayout[]>([]);
  const [users, setUsers] = useState<PartnerUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);

  const refresh = async () => {
    const [cRes, pRes, uRes] = await Promise.all([
      supabase.from("partner_companies").select("*").order("name"),
      supabase
        .from("partner_payouts")
        .select(
          "id, partner_company_id, amount_owed, status, invoice_amount_paid, paid_at, created_at, invoices(invoice_number)"
        )
        .order("created_at", { ascending: false }),
      supabase.functions.invoke("list-partner-users"),
    ]);
    setCompanies((cRes.data as PartnerCompany[]) || []);
    setPayouts((pRes.data as any) || []);
    setUsers((uRes.data?.users as PartnerUser[]) || []);
    setLoading(false);
  };

  const resendInvite = async (u: PartnerUser) => {
    if (!u.email) return toast.error("No email on file");
    setResendingId(u.user_id);
    const { error } = await supabase.functions.invoke("invite-partner-user", {
      body: {
        email: u.email,
        full_name: u.full_name,
        partner_company_id: u.partner_company_id,
      },
    });
    setResendingId(null);
    if (error) return toast.error(error.message);
    toast.success(`Invite resent to ${u.email}`);
  };

  const removeUser = async (u: PartnerUser) => {
    if (!confirm(`Remove ${u.email || "this user"} from partner?`)) return;
    const { error } = await supabase
      .from("partner_users")
      .delete()
      .eq("user_id", u.user_id)
      .eq("partner_company_id", u.partner_company_id);
    if (error) return toast.error(error.message);
    toast.success("User removed");
    refresh();
  };

  useEffect(() => {
    if (!authLoading && isAdmin) refresh();
  }, [authLoading, isAdmin]);

  if (authLoading) return null;
  if (!isAdmin) return <Navigate to="/home" replace />;

  const markPaid = async (payoutId: string) => {
    const { error } = await supabase
      .from("partner_payouts")
      .update({ status: "paid", paid_at: new Date().toISOString() })
      .eq("id", payoutId);
    if (error) return toast.error(error.message);
    toast.success("Payout marked as paid");
    refresh();
  };

  const deleteCompany = async (id: string) => {
    if (!confirm("Delete this partner company? Their users will lose access.")) return;
    const { error } = await supabase.from("partner_companies").delete().eq("id", id);
    if (error) return toast.error(error.message);
    toast.success("Partner removed");
    refresh();
  };

  return (
    <div className="w-full p-4 sm:p-6 space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Partner Companies</h1>
          <p className="text-sm text-muted-foreground">
            Manage rev-share partners, invite their users, and track payouts.
          </p>
        </div>
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="mr-2 h-4 w-4" /> Add partner
            </Button>
          </DialogTrigger>
          <CreatePartnerDialog onCreated={() => { setCreateOpen(false); refresh(); }} />
        </Dialog>
      </div>

      {loading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : companies.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">
          No partner companies yet. Click "Add partner" to create your first.
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {companies.map((c) => {
            const cPayouts = payouts.filter((p) => p.partner_company_id === c.id);
            const cUsers = users.filter((u) => u.partner_company_id === c.id);
            const owed = cPayouts.filter((p) => p.status === "owed").reduce((s, p) => s + p.amount_owed, 0);
            const paid = cPayouts.filter((p) => p.status === "paid").reduce((s, p) => s + p.amount_owed, 0);
            return (
              <Card key={c.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold truncate">{c.name}</h3>
                      {!c.active && <Badge variant="secondary">Inactive</Badge>}
                    </div>
                    <p className="text-xs text-muted-foreground truncate">
                      {c.contact_email || "no email"} • {c.contact_phone || "no phone"}
                    </p>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <Dialog open={inviteOpen === c.id} onOpenChange={(o) => setInviteOpen(o ? c.id : null)}>
                      <DialogTrigger asChild>
                        <Button size="sm" variant="outline">
                          <UserPlus className="h-4 w-4" />
                        </Button>
                      </DialogTrigger>
                      <InvitePartnerUserDialog
                        partnerCompanyId={c.id}
                        partnerCompanyName={c.name}
                        onInvited={() => setInviteOpen(null)}
                      />
                    </Dialog>
                    <Button size="sm" variant="ghost" onClick={() => deleteCompany(c.id)}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <div className="text-xs text-muted-foreground">
                  Default share:{" "}
                  <span className="font-medium text-foreground">
                    {c.default_rev_share_type === "percent"
                      ? `${c.default_rev_share_value}%`
                      : `$${Number(c.default_rev_share_value).toFixed(2)} flat`}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 pt-2 border-t">
                  <div>
                    <p className="text-xs text-muted-foreground">Owed</p>
                    <p className="font-semibold">{formatCents(owed)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Paid</p>
                    <p className="font-semibold">{formatCents(paid)}</p>
                  </div>
                </div>
                {cPayouts.filter((p) => p.status === "owed").length > 0 && (
                  <div className="pt-2 border-t space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">Outstanding payouts</p>
                    {cPayouts
                      .filter((p) => p.status === "owed")
                      .slice(0, 5)
                      .map((p) => (
                        <div key={p.id} className="flex items-center justify-between text-sm">
                          <span className="text-muted-foreground">
                            #{p.invoices?.invoice_number || "—"} • {formatCents(p.amount_owed)}
                          </span>
                          <Button size="sm" variant="outline" onClick={() => markPaid(p.id)}>
                            Mark paid
                          </Button>
                        </div>
                      ))}
                  </div>
                )}
                {cUsers.length > 0 && (
                  <div className="pt-2 border-t space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">Users</p>
                    {cUsers.map((u) => (
                      <div key={u.user_id} className="flex items-center justify-between text-sm gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate">{u.full_name || u.email || "(no email on file)"}</p>
                          <p className="text-xs text-muted-foreground truncate flex items-center gap-1">
                            {u.email || "missing email — cannot resend"}
                            {u.confirmed_at && (
                              <CheckCircle2 className="h-3 w-3 text-success" />
                            )}
                          </p>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => resendInvite(u)}
                            disabled={resendingId === u.user_id || !u.email}
                            title={
                              !u.email
                                ? "No email on file for this user"
                                : u.confirmed_at
                                ? "Resend (user already activated)"
                                : "Resend invite email"
                            }
                          >
                            <Send className="h-3 w-3 mr-1" />
                            {resendingId === u.user_id ? "Sending…" : "Resend"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => removeUser(u)}
                            title="Remove user from partner"
                          >
                            <Trash2 className="h-3 w-3 text-destructive" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function CreatePartnerDialog({ onCreated }: { onCreated: () => void }) {
  const [form, setForm] = useState({
    name: "",
    contact_email: "",
    contact_phone: "",
    notes: "",
    default_rev_share_type: "percent" as "percent" | "flat",
    default_rev_share_value: "10",
  });
  const [submitting, setSubmitting] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return toast.error("Name required");
    setSubmitting(true);
    const { error } = await supabase.from("partner_companies").insert({
      name: form.name,
      contact_email: form.contact_email || null,
      contact_phone: form.contact_phone || null,
      notes: form.notes || null,
      default_rev_share_type: form.default_rev_share_type,
      default_rev_share_value: Number(form.default_rev_share_value) || 0,
    });
    setSubmitting(false);
    if (error) return toast.error(error.message);
    toast.success("Partner created");
    onCreated();
  };

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>New partner company</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <Label>Company name *</Label>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label>Contact email</Label>
            <Input
              type="email"
              value={form.contact_email}
              onChange={(e) => setForm({ ...form, contact_email: e.target.value })}
            />
          </div>
          <div>
            <Label>Contact phone</Label>
            <Input
              value={form.contact_phone}
              onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label>Rev-share type</Label>
            <Select
              value={form.default_rev_share_type}
              onValueChange={(v: "percent" | "flat") => setForm({ ...form, default_rev_share_type: v })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="percent">% of invoice paid</SelectItem>
                <SelectItem value="flat">Flat $ per job</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>{form.default_rev_share_type === "percent" ? "Percent (e.g. 10)" : "Dollar amount"}</Label>
            <Input
              type="number"
              step="0.01"
              value={form.default_rev_share_value}
              onChange={(e) => setForm({ ...form, default_rev_share_value: e.target.value })}
            />
          </div>
        </div>
        <div>
          <Label>Notes</Label>
          <Textarea
            value={form.notes}
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
            rows={3}
          />
        </div>
        <Button type="submit" disabled={submitting} className="w-full">
          {submitting ? "Creating…" : "Create partner"}
        </Button>
      </form>
    </DialogContent>
  );
}

function InvitePartnerUserDialog({
  partnerCompanyId,
  partnerCompanyName,
  onInvited,
}: {
  partnerCompanyId: string;
  partnerCompanyName: string;
  onInvited: () => void;
}) {
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;
    setSubmitting(true);
    const { error } = await supabase.functions.invoke("invite-partner-user", {
      body: { email, full_name: fullName, partner_company_id: partnerCompanyId },
    });
    setSubmitting(false);
    if (error) return toast.error(error.message);
    toast.success("Invitation sent");
    setEmail("");
    setFullName("");
    onInvited();
  };

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Invite user to {partnerCompanyName}</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <Label>Full name</Label>
          <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </div>
        <div>
          <Label>Email *</Label>
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        <Button type="submit" disabled={submitting} className="w-full">
          <Mail className="mr-2 h-4 w-4" />
          {submitting ? "Sending…" : "Send invite"}
        </Button>
      </form>
    </DialogContent>
  );
}
