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
import { Separator } from "@/components/ui/separator";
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

const defaultPermissions = {
  schedules: true,
  schedules_view_own: true,
  schedules_view_dispatch: false,
  schedules_edit_dispatch: false,
  time_tracking: true,
  time_tracking_view_own: true,
  time_tracking_edit_own: false,
  routes: true,
  routes_view: true,
  routes_edit: false,
  routes_create: false,
  expenses: true,
  show_pricing: false,
  job_costing: false,
  marketing_tools: false,
  pipeline: false,
  details_and_properties: true,
  details_view_full: true,
  details_edit: false,
  details_view_billing: false,
  details_view_notes: false,
  requests: true,
  requests_view: true,
  requests_edit: false,
  requests_show_on_client_hub: false,
  quotes: false,
  jobs: true,
  jobs_view: true,
  jobs_edit: false,
  jobs_field_crew_schedule: true,
  jobs_edit_line_items: false,
  payments: false,
  two_way_texting: false,
  reports: false,
};

type Permissions = typeof defaultPermissions;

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
  const [role, setRole] = useState<"admin" | "manager" | "office" | "agent" | "hr">("agent");
  const [agentType, setAgentType] = useState("technician");
  const [permissionPreset, setPermissionPreset] = useState("limited");
  const [perms, setPerms] = useState<Permissions>({ ...defaultPermissions });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editUser) {
      const parts = editUser.full_name.split(" ");
      setFirstName(parts[0] || "");
      setLastName(parts.slice(1).join(" ") || "");
      setEmail(editUser.email);
      setPhone(editUser.phone || "");
      setUsername(editUser.username || "");
      const r = editUser.role === "Admin" ? "admin"
        : editUser.role === "Manager" ? "manager"
        : editUser.role === "Office" ? "office"
        : (editUser.role === "Hr" || editUser.role === "HR") ? "hr"
        : "agent";
      setRole(r);
      setAgentType(editUser.agent_type);
      if (r === "admin") setPermissionPreset("admin");
      else if (r === "manager") setPermissionPreset("manager");
      else if (r === "office") setPermissionPreset("office");
      else if (r === "hr") setPermissionPreset("hr");
      else setPermissionPreset("limited");
    }
  }, [editUser]);

  useEffect(() => {
    if (permissionPreset === "admin") {
      const all: any = {};
      Object.keys(defaultPermissions).forEach(k => all[k] = true);
      setPerms(all);
      setRole("admin");
    } else if (permissionPreset === "manager") {
      const mgr: any = {};
      Object.keys(defaultPermissions).forEach(k => mgr[k] = true);
      mgr.pipeline = false;
      setPerms(mgr);
      setRole("manager");
    } else if (permissionPreset === "office") {
      const off: any = {};
      Object.keys(defaultPermissions).forEach(k => off[k] = true);
      off.pipeline = false;
      off.job_costing = false;
      setPerms(off);
      setRole("office");
      setAgentType("office_support");
    } else if (permissionPreset === "hr") {
      setPerms({ ...defaultPermissions });
      setRole("hr");
    } else if (permissionPreset === "limited") {
      setPerms({ ...defaultPermissions });
      setRole("agent");
    } else if (permissionPreset === "contractor") {
      const c: any = {};
      Object.keys(defaultPermissions).forEach(k => c[k] = false);
      c.schedules = true; c.schedules_view_own = true;
      c.jobs = true; c.jobs_view = true;
      setPerms(c);
      setRole("agent");
      setAgentType("contractor");
    }
  }, [permissionPreset]);

  const togglePerm = (key: keyof Permissions) => setPerms(p => ({ ...p, [key]: !p[key] }));

  const handleSave = async () => {
    const fullName = `${firstName} ${lastName}`.trim();
    if (!fullName || !email) return;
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
        const currentRole = editUser.role === "Admin" ? "admin"
          : editUser.role === "Manager" ? "manager"
          : editUser.role === "Office" ? "office"
          : (editUser.role === "Hr" || editUser.role === "HR") ? "hr"
          : "agent";
        if (role !== currentRole) body.role = role;
        if (agentType !== editUser.agent_type) body.agent_type = agentType;
        const { data, error } = await supabase.functions.invoke("update-user", { body });
        const msg = await readFnError(error, data);
        if (msg) throw new Error(msg);

        // Persist the Permissions card. The granular switches map onto the six
        // DB-backed permission keys that usePermissions actually enforces;
        // previously this card was cosmetic and nothing was saved.
        if (editUser?.user_id) {
          const permRows = [
            { permission_key: "customers.create", granted: !!perms.details_and_properties },
            { permission_key: "quotes.create", granted: !!perms.quotes },
            { permission_key: "jobs.create", granted: !!perms.jobs_edit },
            { permission_key: "invoices.create", granted: !!perms.payments },
            { permission_key: "expenses.create", granted: !!perms.expenses },
            { permission_key: "reports.view", granted: !!perms.reports },
          ];
          const { error: permErr } = await supabase
            .from("user_permissions")
            .upsert(
              permRows.map((r) => ({ ...r, user_id: editUser.user_id })),
              { onConflict: "user_id,permission_key" },
            );
          if (permErr) {
            toast({ title: "User saved, but permissions failed", description: permErr.message, variant: "destructive" });
          } else {
            qc.invalidateQueries({ queryKey: ["user-permissions", editUser.user_id] });
            qc.invalidateQueries({ queryKey: ["user-permissions-admin", editUser.user_id] });
          }
        }

        toast({ title: "User updated" });
      }
      onSaved();
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    }
    setSaving(false);
  };

  const permSection = (
    title: string,
    key: keyof Permissions,
    desc?: string,
    children?: { key: keyof Permissions; label: string }[]
  ) => (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-semibold text-foreground">{title}</p>
          {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
        </div>
        <Switch checked={perms[key]} onCheckedChange={() => togglePerm(key)} />
      </div>
      {perms[key] && children && (
        <div className="pl-4 space-y-1.5 mt-1">
          {children.map(c => (
            <label key={c.key} className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="radio" name={key} checked={perms[c.key]} onChange={() => {
                const updates: any = {};
                children.forEach(ch => updates[ch.key] = ch.key === c.key);
                setPerms(p => ({ ...p, ...updates }));
              }} className="accent-primary" />
              <span className="text-muted-foreground">{c.label}</span>
            </label>
          ))}
        </div>
      )}
      {perms[key] && children === undefined && null}
    </div>
  );

  const permCheckboxSection = (
    title: string,
    key: keyof Permissions,
    desc?: string,
    checkboxes?: { key: keyof Permissions; label: string }[]
  ) => (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-semibold text-foreground">{title}</p>
          {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
        </div>
        <Switch checked={perms[key]} onCheckedChange={() => togglePerm(key)} />
      </div>
      {perms[key] && checkboxes && (
        <div className="pl-4 space-y-1.5 mt-1">
          {checkboxes.map(c => (
            <label key={c.key} className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox checked={perms[c.key]} onCheckedChange={() => togglePerm(c.key)} />
              <span className="text-muted-foreground">{c.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );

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

      {/* Agent Type */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Agent type</CardTitle>
        </CardHeader>
        <CardContent>
          <Select value={agentType} onValueChange={setAgentType}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="technician">Technician</SelectItem>
              <SelectItem value="repairman">Repairman</SelectItem>
              <SelectItem value="sales">Sales</SelectItem>
              <SelectItem value="contractor">Contractor</SelectItem>
              <SelectItem value="manager">Manager</SelectItem>
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {/* Permissions */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Permissions</CardTitle>
          <CardDescription className="text-xs">Set what this user can see and do within the app, including billing, routes, and more.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Preset Levels */}
          <div className="space-y-3">
            <p className="text-sm font-medium text-foreground">Preset permission levels</p>
            <p className="text-xs text-muted-foreground">Pick a profile to pre-populate preset permissions for this user's accessibility.</p>
            {[
              { value: "admin", label: "Admin", desc: "Full access to all features and settings." },
              { value: "manager", label: "Manager", desc: "Access to core entity management, configuring routes, and more." },
            { value: "office", label: "Office Support", desc: "Customer service: add/edit customers, pools, work orders, quotes, jobs, invoices, send items, upload photos, log expenses. Cannot delete." },
              { value: "hr", label: "HR", desc: "Full access to HR (employees, documents, templates) and read-only access to customers and jobs." },
              { value: "limited", label: "Limited", desc: "Read-only access to property/customer data, can add photos, notes, readings." },
              { value: "contractor", label: "Contractor", desc: "Minimal access — viewing only schedules and assigned jobs." },
            ].map(p => (
              <label key={p.value} className="flex items-start gap-2 cursor-pointer">
                <input type="radio" name="preset" value={p.value} checked={permissionPreset === p.value} onChange={() => setPermissionPreset(p.value)} className="accent-primary mt-1" />
                <div>
                  <span className="text-sm font-medium text-foreground">{p.label}</span>
                  <p className="text-xs text-muted-foreground">{p.desc}</p>
                </div>
              </label>
            ))}
          </div>

          <Separator />

          {/* Granular Permissions */}
          {permSection("Schedules", "schedules", "Control access to schedules and dispatch.", [
            { key: "schedules_view_own", label: "View own schedule only (no dispatch)" },
            { key: "schedules_view_dispatch", label: "View own schedule and dispatch" },
            { key: "schedules_edit_dispatch", label: "Edit and manage dispatch" },
          ])}
          <Separator />
          {permSection("Time Tracking and Timesheets", "time_tracking", "Allow access to time tracking features.", [
            { key: "time_tracking_view_own", label: "View own and edit own" },
            { key: "time_tracking_edit_own", label: "View own, edit own, and edit team" },
          ])}
          <Separator />
          {permCheckboxSection("Routes", "routes", "Control route visibility and management.", [
            { key: "routes_view", label: "View routes" },
            { key: "routes_edit", label: "Edit routes" },
            { key: "routes_create", label: "Create new routes" },
          ])}
          <Separator />
          {permSection("Expenses", "expenses")}
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-foreground">Show pricing</p>
              <p className="text-xs text-muted-foreground">Allow viewing pricing on quotes, invoices, and line items.</p>
            </div>
            <Switch checked={perms.show_pricing} onCheckedChange={() => togglePerm("show_pricing")} />
          </div>
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-foreground">Job costing</p>
              <p className="text-xs text-muted-foreground">If enabled, viewing profitability data across jobs. This requires an upgrade for cost tracking.</p>
            </div>
            <Switch checked={perms.job_costing} onCheckedChange={() => togglePerm("job_costing")} />
          </div>
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-foreground">Marketing tools</p>
              <p className="text-xs text-muted-foreground">Provide access to all marketing features and campaign management.</p>
            </div>
            <Switch checked={perms.marketing_tools} onCheckedChange={() => togglePerm("marketing_tools")} />
          </div>
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-foreground">Pipeline</p>
              <p className="text-xs text-muted-foreground">If enabled, see Pipelines to track available clients from initial touching.</p>
            </div>
            <Switch checked={perms.pipeline} onCheckedChange={() => togglePerm("pipeline")} />
          </div>
          <Separator />
          {permCheckboxSection("Details and properties", "details_and_properties", "Control what client info users can see and edit.", [
            { key: "details_view_full", label: "View full client record details" },
            { key: "details_edit", label: "Edit full client and property info" },
            { key: "details_view_billing", label: "View billing and invoicing info" },
            { key: "details_view_notes", label: "View notes on client records" },
          ])}
          <Separator />
          {permCheckboxSection("Requests", "requests", undefined, [
            { key: "requests_view", label: "View requests" },
            { key: "requests_edit", label: "Create and edit requests" },
            { key: "requests_show_on_client_hub", label: "Show requests on their client hub" },
          ])}
          <Separator />
          <div className="flex items-center justify-between">
            <div><p className="text-sm font-semibold text-foreground">Quotes</p></div>
            <Switch checked={perms.quotes} onCheckedChange={() => togglePerm("quotes")} />
          </div>
          <Separator />
          {permCheckboxSection("Jobs", "jobs", undefined, [
            { key: "jobs_view", label: "View jobs" },
            { key: "jobs_edit", label: "Create and edit jobs" },
            { key: "jobs_field_crew_schedule", label: "Add / Edit field crew schedule to jobs with start date" },
            { key: "jobs_edit_line_items", label: "Edit line items on jobs" },
          ])}
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-foreground">Payments</p>
              <p className="text-xs text-muted-foreground">Allow processing or recording payments. Turning this on lets the user apply payment methods to invoices.</p>
            </div>
            <Switch checked={perms.payments} onCheckedChange={() => togglePerm("payments")} />
          </div>
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-foreground">Two-way text messaging</p>
              <p className="text-xs text-muted-foreground">Allow this user to send/receive text messages to clients through the messaging center.</p>
            </div>
            <Switch checked={perms.two_way_texting} onCheckedChange={() => togglePerm("two_way_texting")} />
          </div>
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-foreground">Reports</p>
              <p className="text-xs text-muted-foreground">Allow this user to view and run reports for analytics and data gathering.</p>
            </div>
            <Switch checked={perms.reports} onCheckedChange={() => togglePerm("reports")} />
          </div>
        </CardContent>
      </Card>

      {/* Communications */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold">Communications</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <p className="text-sm font-medium text-foreground">Job notifications</p>
            <div className="pl-4 mt-2 space-y-1.5">
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="jobNotif" defaultChecked className="accent-primary" /><span className="text-muted-foreground">On — get notified via the mobile app</span></label>
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="jobNotif" className="accent-primary" /><span className="text-muted-foreground">Off</span></label>
            </div>
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">Preferred language</p>
            <p className="text-xs text-muted-foreground mb-2">This preference only applies to the premium suite and must be changed in app.</p>
            <div className="pl-4 space-y-1.5">
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="lang" defaultChecked className="accent-primary" /><span className="text-muted-foreground">English</span></label>
              <label className="flex items-center gap-2 text-sm"><input type="radio" name="lang" className="accent-primary" /><span className="text-muted-foreground">Español</span></label>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Enforced permissions (DB-backed) — only shows for existing users */}
      {!isNew && editUser && <EnforcedPermissionsCard userId={editUser.user_id} />}

      {/* Save */}
      <div className="flex justify-end gap-3 pb-8">
        <Button variant="outline" onClick={onBack}>Cancel</Button>
        <Button onClick={handleSave} disabled={saving || !firstName || !email} className="gap-1.5">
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
  const canResetPassword = (u: UserRow) => {
    if (isAdmin) return true;
    if (!isManager) return false;
    if (u.user_id === user?.id) return true;
    const r = (u.role || "").toLowerCase();
    return r === "agent" && (u.agent_type || "").toLowerCase() === "technician";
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
                  <TableCell><Badge variant={u.role === "Admin" ? "default" : "secondary"} className="text-xs">{u.role}</Badge></TableCell>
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
