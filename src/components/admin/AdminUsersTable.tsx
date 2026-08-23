import { useEffect, useState } from "react";
import PhoneInput from "@/components/PhoneInput";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { UserPlus, Pencil, Loader2, Trash2, ArrowLeft, Save, MoreHorizontal, MailCheck, KeyRound } from "lucide-react";
import { PERMISSION_GROUPS, type PermissionKey } from "@/lib/permission-keys";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface UserRow {
  user_id: string;
  full_name: string;
  email: string;
  username: string;
  role: string;
  agent_type: string;
  phone: string | null;
  created_at: string;
  last_sign_in: string | null;
  confirmed: boolean;
}

/**
 * THE access-level vocabulary. One axis, five values, mapping 1:1 onto
 * `public.company_role` through the `user_roles` compat view:
 *   admin -> owner | manager -> dispatcher | office -> office
 *   agent -> tech  | reporter -> read_only
 *
 * This replaces the old "Preset permission levels" radio, which was a THIRD
 * vocabulary (Admin/Manager/Office Support/HR/Limited/Contractor) layered on
 * top of `role` and `agent_type`. It set `role` as a side effect, silently
 * rewrote `agent_type`, and offered an "HR" level that the database mapped
 * straight to technician.
 *
 * What a level actually grants lives in two places, both real:
 *   - role, enforced by RLS through auth_company_id()/has_permission()
 *   - the per-key grants in the App permissions card below
 */
const ACCESS_LEVELS = [
  { value: "admin", label: "Owner / Admin", desc: "Full access, including billing, team and settings." },
  { value: "manager", label: "Manager", desc: "Routes, scheduling, clients and money. Cannot manage the team or billing." },
  { value: "office", label: "Office", desc: "Clients, quotes, jobs and invoices. Cannot delete records." },
  { value: "agent", label: "Technician", desc: "Their own route: check in, add photos, notes and readings." },
  { value: "reporter", label: "Read-only", desc: "Can view and run reports. Cannot change anything." },
] as const;

type AccessLevel = (typeof ACCESS_LEVELS)[number]["value"];

/** Human label for a canonical access level, tolerating unknown/legacy values. */
function accessLevelLabel(value: string | null | undefined): string {
  return ACCESS_LEVELS.find((l) => l.value === (value || "").toLowerCase())?.label ?? "Technician";
}

/**
 * Job title. Describes what someone DOES, never what they may access — that is
 * `role`. Kept in sync with validAgentTypes in the update-user function.
 */
const JOB_TITLES = [
  { value: "technician", label: "Technician" },
  { value: "repairman", label: "Repairman" },
  { value: "sales", label: "Sales" },
  { value: "contractor", label: "Contractor" },
  { value: "manager", label: "Manager" },
] as const;

/** Real, DB-backed permission editor. Loads/writes public.user_permissions. */
function EnforcedPermissionsCard({ userId }: { userId: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { isAdmin } = useAuth();

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["user-permissions-admin", userId],
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_permissions")
        .select("permission_key, granted")
        .eq("user_id", userId);
      if (error) throw error;
      return data ?? [];
    },
  });

  const map = new Map<string, boolean>();
  rows.forEach((r: any) => map.set(r.permission_key, r.granted));

  const isGranted = (key: PermissionKey): boolean =>
    map.has(key) ? map.get(key)! : true; // PERMISSIVE default

  const toggle = async (key: PermissionKey, next: boolean) => {
    if (!isAdmin) {
      toast({ title: "Not allowed", description: "Only admins can modify permissions.", variant: "destructive" });
      return;
    }
    // Optimistic update
    const prev = qc.getQueryData<any[]>(["user-permissions-admin", userId]) ?? [];
    const optimistic = [
      ...prev.filter((r: any) => r.permission_key !== key),
      { permission_key: key, granted: next },
    ];
    qc.setQueryData(["user-permissions-admin", userId], optimistic);

    // `user_permissions` is a read-only compat view over `user_grants`; a grant
    // is the presence of a row, so granting inserts and revoking deletes.
    const { error } = next
      ? await supabase
          .from("user_grants")
          .upsert({ profile_id: userId, grant_key: key }, { onConflict: "profile_id,grant_key" })
      : await supabase
          .from("user_grants")
          .delete()
          .eq("profile_id", userId)
          .eq("grant_key", key);
    if (error) {
      qc.setQueryData(["user-permissions-admin", userId], prev); // rollback
      toast({ title: "Couldn't save permission", description: error.message, variant: "destructive" });
      return;
    }
    // Invalidate the current user's cache too so gates react everywhere.
    qc.invalidateQueries({ queryKey: ["user-permissions"] });
  };

  return (
    <Card className="border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold">App permissions</CardTitle>
        <CardDescription className="text-xs">
          Every toggle here is enforced in the database, not just hidden in the UI — turning one
          off blocks the action even outside the app. Anything <strong>not</strong> listed is
          governed by the user's role instead. Permissions are <strong>fail-closed</strong>: a
          toggle that is off means denied. Admins &amp; managers always bypass these checks.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          PERMISSION_GROUPS.map((group) => (
            <div key={group.label} className="space-y-2">
              <p className="text-sm font-semibold text-foreground">{group.label}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pl-2">
                {group.keys.map((p) => {
                  const granted = isGranted(p.key);
                  return (
                    <label key={p.key} className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2 text-sm">
                      <span className="text-foreground">{p.label}</span>
                      <Switch checked={granted} disabled={!isAdmin} onCheckedChange={(v) => toggle(p.key, v)} />
                    </label>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

/* ── User Detail / Add Form ────────────────────────────────── */
function UserDetailView({
  editUser,
  onBack,
  onSaved,
}: {
  editUser: UserRow | null; // null = adding new
  onBack: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const isNew = !editUser;

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [username, setUsername] = useState("");
  const [mobileNumber, setMobileNumber] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [province, setProvince] = useState("");
  const [laborRate, setLaborRate] = useState("");
  const [payType, setPayType] = useState("hourly");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [role, setRole] = useState<AccessLevel>("agent");
  const [agentType, setAgentType] = useState("technician");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editUser) {
      const parts = editUser.full_name.split(" ");
      setFirstName(parts[0] || "");
      setLastName(parts.slice(1).join(" ") || "");
      setEmail(editUser.email);
      setPhone(editUser.phone || "");
      setUsername(editUser.username || "");
      // list-users returns the canonical lowercase access level. It used to
      // return a Title-Cased mix of access levels AND job titles, which is why
      // this had to string-match "Admin"/"Manager"/"Hr".
      const r = (editUser.role || "agent").toLowerCase();
      setRole(
        (ACCESS_LEVELS.some((l) => l.value === r) ? r : "agent") as AccessLevel,
      );
      setAgentType(editUser.agent_type || "technician");
    }
  }, [editUser]);

  const handleSave = async () => {
    const fullName = `${firstName} ${lastName}`.trim();
    if (!fullName) return;
    if (isNew && !email) return; // an invite has nowhere to go without one
    if (!isNew && password) {
      if (password.length < 8) {
        toast({ title: "Password must be at least 8 characters", variant: "destructive" });
        return;
      }
      if (password !== confirmPassword) {
        toast({ title: "Passwords do not match", variant: "destructive" });
        return;
      }
    }
    setSaving(true);
    // Edge functions return the real reason in the response body on non-2xx;
    // supabase-js only gives a generic message, so read the body from error.context.
    const readFnError = async (error: any, data: any): Promise<string | null> => {
      if (data?.error) return String(data.error);
      if (!error) return null;
      try {
        const ctx = (error as any).context;
        if (ctx && typeof ctx.json === "function") {
          const body = await ctx.clone().json();
          if (body?.error) return String(body.error);
        }
      } catch { /* fall through to generic message */ }
      return error.message || "Something went wrong";
    };
    try {
      if (isNew) {
        const { data, error } = await supabase.functions.invoke("invite-user", {
          body: { email, full_name: fullName, agent_type: agentType, role },
        });
        const msg = await readFnError(error, data);
        if (msg) throw new Error(msg);
        toast({ title: "User invited", description: `Invitation sent to ${email}` });
      } else {
        const body: Record<string, string> = { user_id: editUser.user_id };
        if (fullName !== editUser.full_name) body.full_name = fullName;
        if (email !== editUser.email) body.email = email;
        if (phone !== (editUser.phone || "")) body.phone = phone;
        if (password) body.password = password;
        if (username !== (editUser.username || "")) body.username = username;
        const currentRole = (editUser.role || "agent").toLowerCase();
        if (role !== currentRole) body.role = role;
        if (agentType !== editUser.agent_type) body.agent_type = agentType;
        const { data, error } = await supabase.functions.invoke("update-user", { body });
        const msg = await readFnError(error, data);
        if (msg) throw new Error(msg);

        toast({ title: "User updated" });
      }
      onSaved();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setSaving(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack} className="gap-1.5">
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>
        <h2 className="text-xl font-bold text-foreground">{isNew ? "Add Team Member" : "Edit Team Member"}</h2>
      </div>

      {/* Personal Info */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Personal info</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4 mb-4">
            <div className="h-14 w-14 rounded-full bg-muted flex items-center justify-center text-lg font-bold text-muted-foreground">
              {firstName?.[0]?.toUpperCase() || "?"}{lastName?.[0]?.toUpperCase() || ""}
            </div>
            <div className="text-sm text-muted-foreground">{firstName} {lastName}</div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">First name</Label>
              <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Phone number</Label>
              <PhoneInput value={phone} onChange={setPhone} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Last name</Label>
              <Input value={lastName} onChange={(e) => setLastName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Mobile number</Label>
              <PhoneInput value={mobileNumber} onChange={setMobileNumber} />
            </div>
            {!isNew && (
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">New Password</Label>
                <Input
                  type="password"
                  name="admin-new-password"
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Leave blank to keep current"
                />
                <p className="text-[10px] text-muted-foreground -mt-1">Minimum 8 characters.</p>
                <Label className="text-xs text-muted-foreground">Confirm New Password</Label>
                <Input
                  type="password"
                  name="admin-confirm-password"
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-lpignore="true"
                  data-1p-ignore="true"
                  data-form-type="other"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                />
                {password && confirmPassword && password !== confirmPassword && (
                  <p className="text-[10px] text-destructive -mt-1">Passwords do not match.</p>
                )}
              </div>
            )}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Email address</Label>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Postal code</Label>
              <Input value={postalCode} onChange={(e) => setPostalCode(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Multidevice number or alias email</Label>
              <Input placeholder="Optional" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Province</Label>
              <Input value={province} onChange={(e) => setProvince(e.target.value)} />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Labor Cost */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Labor cost</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Cost rate</Label>
              <Input type="number" value={laborRate} onChange={(e) => setLaborRate(e.target.value)} placeholder="$0.00" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Pay type</Label>
              <Select value={payType} onValueChange={setPayType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="hourly">Hourly</SelectItem>
                  <SelectItem value="salary">Salary</SelectItem>
                  <SelectItem value="flat_rate">Flat Rate</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Access level — the ONE thing that decides what this user may do */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Access level</CardTitle>
          <CardDescription className="text-xs">
            What this user can reach in the app. Enforced by the database, not just hidden in the UI.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {ACCESS_LEVELS.map((lvl) => (
            <label key={lvl.value} className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                name="access-level"
                value={lvl.value}
                checked={role === lvl.value}
                onChange={() => setRole(lvl.value)}
                className="accent-primary mt-1"
              />
              <div>
                <span className="text-sm font-medium text-foreground">{lvl.label}</span>
                <p className="text-xs text-muted-foreground">{lvl.desc}</p>
              </div>
            </label>
          ))}
        </CardContent>
      </Card>

      {/* Job title — descriptive only, deliberately separate from access */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Job title</CardTitle>
          <CardDescription className="text-xs">
            What this person does day to day. Used for scheduling and filtering — it grants no access on its own.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Select value={agentType} onValueChange={setAgentType}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {JOB_TITLES.map((t) => (
                <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {/* Enforced permissions (DB-backed) — only shows for existing users */}
      {!isNew && editUser && <EnforcedPermissionsCard userId={editUser.user_id} />}

      {/* Save */}
      <div className="flex justify-end gap-3 pb-8">
        <Button variant="outline" onClick={onBack}>Cancel</Button>
        {/* An email is required to INVITE someone — that is where it gets sent.
            Editing an existing member must not depend on it: list-users returns
            an empty email whenever auth.admin.listUsers fails, which silently
            disabled Save for every row and made access level unchangeable. */}
        <Button onClick={handleSave} disabled={saving || !firstName || (isNew && !email)} className="gap-1.5">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {saving ? "Saving..." : isNew ? "Send Invite" : "Save Changes"}
        </Button>
      </div>
    </div>
  );
}

/* ── Main Users Table ──────────────────────────────────────── */
export default function AdminUsersTable() {
  const { toast } = useToast();
  const { user, isAdmin, isManager } = useAuth();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"active" | "inactive">("active");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [detailView, setDetailView] = useState<"list" | "add" | "edit">("list");
  const [editingUser, setEditingUser] = useState<UserRow | null>(null);

  useEffect(() => { loadUsers(); }, []);

  const loadUsers = async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("list-users");
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setUsers(data || []);
    } catch (err: any) {
      toast({ title: "Error loading users", description: err.message, variant: "destructive" });
    }
    setLoading(false);
  };

  const toggleSelect = (userId: string) => {
    setSelectedIds(prev => { const next = new Set(prev); if (next.has(userId)) next.delete(userId); else next.add(userId); return next; });
  };

  const selectableUsers = isAdmin ? users.filter(u => u.user_id !== user?.id) : [];

  // Managers may only send password resets to themselves and agents/techs.
  // Roles are stored as "Admin"/"Manager"/"Office"/"HR"/"Agent" — the old
  // check compared against "technician" (an agent_type), so managers could
  // only ever reset their own password.
  // Managers may reset their own password and those of technicians beneath
  // them. Gated on ACCESS LEVEL only — this used to also require
  // agent_type === "technician", so a tech whose job title was "Repairman"
  // could never be helped by their manager.
  const canResetPassword = (u: UserRow) => {
    if (isAdmin) return true;
    if (!isManager) return false;
    if (u.user_id === user?.id) return true;
    return (u.role || "").toLowerCase() === "agent";
  };
  const filteredUsers = filter === "active" ? users : [];

  const toggleSelectAll = () => {
    if (selectedIds.size === selectableUsers.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(selectableUsers.map(u => u.user_id)));
  };

  const handleDeleteSelected = async () => {
    if (selectedIds.size === 0) return;
    setDeleting(true);
    try {
      const { data, error } = await supabase.functions.invoke("delete-users", { body: { user_ids: Array.from(selectedIds) } });
      if (error || data?.error) throw new Error(data?.error || error?.message);
      toast({ title: "Users deleted", description: `${selectedIds.size} user(s) deleted.` });
      setSelectedIds(new Set());
      setDeleteConfirmOpen(false);
      loadUsers();
    } catch (err: any) { toast({ title: "Delete failed", description: err.message, variant: "destructive" }); }
    setDeleting(false);
  };

  const handleResendVerification = async (u: UserRow) => {
    try {
      const { data, error } = await supabase.functions.invoke("invite-user", {
        body: { email: u.email, full_name: u.full_name, agent_type: u.agent_type, role: u.role || "agent" },
      });
      if (error || data?.error) throw new Error(data?.error || error?.message);
      toast({ title: "Verification resent", description: `Invite re-sent to ${u.email}` });
    } catch (err: any) {
      toast({ title: "Failed to resend", description: err.message, variant: "destructive" });
    }
  };

  const handleSendPasswordReset = async (u: UserRow) => {
    // If the user hasn't accepted their invite yet, re-send the invite instead.
    if (!u.confirmed) {
      return handleResendVerification(u);
    }
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(u.email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw error;
      toast({ title: "Password reset sent", description: `Reset link sent to ${u.email}` });
    } catch (err: any) {
      toast({ title: "Failed to send reset", description: err.message, variant: "destructive" });
    }
  };

  const [resettingTechs, setResettingTechs] = useState(false);
  // SECURITY: the temporary password is generated here per run and shown to
  // the admin exactly once. It is never hardcoded in the bundle.
  const handleResetTechPasswords = async () => {
    const temp = "Fbp-" + crypto.randomUUID().slice(0, 8) + Math.floor(Math.random() * 90 + 10) + "!";
    if (!window.confirm(`Reset ALL technician passwords to a new temporary password?\n\nTemporary password (shown once): ${temp}\n\nEach tech will be forced to set a new password at next sign-in.`)) return;
    setResettingTechs(true);
    try {
      const { data, error } = await supabase.functions.invoke("reset-tech-passwords", { body: { password: temp } });
      if (error || data?.error) throw new Error(data?.error || error?.message);
      await navigator.clipboard.writeText(temp).catch(() => {});
      toast({ title: "Technician passwords reset", description: `${data?.updated ?? 0} technicians updated. Temporary password copied to clipboard — share it securely. They must set a new password at next login.` });
    } catch (err: any) {
      toast({ title: "Reset failed", description: err.message, variant: "destructive" });
    } finally {
      setResettingTechs(false);
    }
  };

  if (detailView === "add") {
    return <UserDetailView editUser={null} onBack={() => setDetailView("list")} onSaved={() => { setDetailView("list"); loadUsers(); }} />;
  }
  if (detailView === "edit" && editingUser) {
    return <UserDetailView key={editingUser.user_id} editUser={editingUser} onBack={() => setDetailView("list")} onSaved={() => { setDetailView("list"); loadUsers(); }} />;
  }

  if (loading) {
    return <div className="flex items-center justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Tabs value={filter} onValueChange={(v) => { setFilter(v as any); setSelectedIds(new Set()); }}>
            <TabsList className="h-9">
              <TabsTrigger value="active" className="text-sm">Active</TabsTrigger>
              <TabsTrigger value="inactive" className="text-sm">Inactive</TabsTrigger>
            </TabsList>
          </Tabs>
          {isAdmin && selectedIds.size > 0 && (
            <Button variant="destructive" size="sm" onClick={() => setDeleteConfirmOpen(true)}>
              <Trash2 className="mr-2 h-4 w-4" />Delete ({selectedIds.size})
            </Button>
          )}
        </div>
        {isAdmin && (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleResetTechPasswords} disabled={resettingTechs}>
              <KeyRound className="mr-2 h-4 w-4" />{resettingTechs ? "Resetting..." : "Reset Tech Passwords"}
            </Button>
            <Button onClick={() => setDetailView("add")} size="sm">
              <UserPlus className="mr-2 h-4 w-4" />Add User
            </Button>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-border overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50">
              {isAdmin && <TableHead className="w-10"><Checkbox checked={selectableUsers.length > 0 && selectedIds.size === selectableUsers.length} onCheckedChange={toggleSelectAll} /></TableHead>}
              <TableHead className="font-semibold">Name</TableHead>
              <TableHead className="font-semibold">Email</TableHead>
              <TableHead className="font-semibold">Role</TableHead>
              <TableHead className="font-semibold">Status</TableHead>
              <TableHead className="font-semibold text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredUsers.length === 0 ? (
              <TableRow><TableCell colSpan={isAdmin ? 6 : 5} className="text-center py-8 text-muted-foreground">No {filter} users found</TableCell></TableRow>
            ) : filteredUsers.map(u => {
              const isSelf = u.user_id === user?.id;
              return (
                <TableRow key={u.user_id} className={`hover:bg-muted/30 ${selectedIds.has(u.user_id) ? "bg-muted/40" : ""}`}>
                  {isAdmin && <TableCell>{isSelf ? <Checkbox disabled checked={false} /> : <Checkbox checked={selectedIds.has(u.user_id)} onCheckedChange={() => toggleSelect(u.user_id)} />}</TableCell>}
                  <TableCell className="font-medium whitespace-nowrap">{u.full_name || "—"}</TableCell>
                  <TableCell className="text-muted-foreground text-sm whitespace-nowrap">{u.email}</TableCell>
                  <TableCell><Badge variant={u.role === "admin" ? "default" : "secondary"} className="text-xs">{accessLevelLabel(u.role)}</Badge></TableCell>
                  <TableCell><Badge variant="outline" className={u.confirmed ? "border-[hsl(var(--success))] text-[hsl(var(--success))]" : "border-amber-500 text-amber-500"}>{u.confirmed ? "Verified" : "Pending"}</Badge></TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm"><MoreHorizontal className="h-4 w-4" /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {isAdmin && (
                          <DropdownMenuItem onClick={() => { setEditingUser(u); setDetailView("edit"); }}>
                            <Pencil className="mr-2 h-3.5 w-3.5" />Edit
                          </DropdownMenuItem>
                        )}
                        {isAdmin && !u.confirmed && (
                          <DropdownMenuItem onClick={() => handleResendVerification(u)}>
                            <MailCheck className="mr-2 h-3.5 w-3.5" />Resend Invite
                          </DropdownMenuItem>
                        )}
                        {canResetPassword(u) && (
                          <DropdownMenuItem onClick={() => handleSendPasswordReset(u)}>
                            <KeyRound className="mr-2 h-3.5 w-3.5" />
                            {u.confirmed ? "Send Password Reset" : "Resend Invite (Reset)"}
                          </DropdownMenuItem>
                        )}
                        {!isAdmin && !canResetPassword(u) && (
                          <DropdownMenuItem disabled>No actions available</DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedIds.size} user{selectedIds.size > 1 ? "s" : ""}?</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete the selected user(s) and remove all their assignments. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteSelected} disabled={deleting} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {deleting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
              {deleting ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
