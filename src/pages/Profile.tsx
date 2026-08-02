import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { fetchProfile, AGENT_TYPE_LABELS } from "@/lib/pool-data";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Droplets, LogOut, Save, UserPlus, Send, KeyRound, Mail, User as UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import PhoneInput from "@/components/PhoneInput";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

function InviteUserSection() {
  const { toast } = useToast();
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"agent" | "admin">("agent");
  const [inviteAgentType, setInviteAgentType] = useState("technician");
  const [inviteFullName, setInviteFullName] = useState("");
  const [sending, setSending] = useState(false);

  const handleInvite = async () => {
    if (!inviteEmail) {
      toast({ title: "Email is required", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      const res = await supabase.functions.invoke("invite-user", {
        body: {
          email: inviteEmail,
          role: inviteRole,
          agent_type: inviteAgentType,
          full_name: inviteFullName,
        },
      });
      if (res.error || res.data?.error) {
        throw new Error(res.data?.error || res.error?.message || "Failed to invite");
      }
      toast({ title: "Invite sent!", description: `Invitation sent to ${inviteEmail}` });
      setInviteEmail("");
      setInviteFullName("");
      setInviteRole("agent");
      setInviteAgentType("technician");
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="mt-6 rounded-xl border border-border bg-card p-5 card-shadow space-y-4">
      <div className="flex items-center gap-2">
        <UserPlus className="h-5 w-5 text-primary" />
        <h2 className="font-semibold text-card-foreground">Invite New User</h2>
      </div>
      <p className="text-sm text-muted-foreground">
        Send an email invitation. The user will set their password when they accept.
      </p>

      <div>
        <Label>Full Name</Label>
        <Input value={inviteFullName} onChange={(e) => setInviteFullName(e.target.value)} placeholder="John Doe" />
      </div>

      <div>
        <Label>Email</Label>
        <Input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="user@example.com" />
      </div>

      <div>
        <Label>App Role</Label>
        <Select value={inviteRole} onValueChange={(v) => setInviteRole(v as "agent" | "admin")}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="agent">Agent</SelectItem>
            <SelectItem value="admin">Admin</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div>
        <Label>Agent Type</Label>
        <Select value={inviteAgentType} onValueChange={setInviteAgentType}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="technician">Pool Technician</SelectItem>
            <SelectItem value="repairman">Pool Repairman</SelectItem>
            <SelectItem value="sales">Sales</SelectItem>
            <SelectItem value="contractor">Contractor</SelectItem>
            <SelectItem value="manager">Manager</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Button onClick={handleInvite} disabled={sending} className="w-full">
        <Send className="mr-2 h-4 w-4" /> {sending ? "Sending..." : "Send Invite"}
      </Button>
    </div>
  );
}

export default function Profile() {
  const { user, isAdmin, signOut } = useAuth();
  const { toast } = useToast();
  const [profile, setProfile] = useState<any>(null);
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [agentType, setAgentType] = useState("technician");
  const [username, setUsername] = useState("");
  const [saving, setSaving] = useState(false);

  // Email change
  const [newEmail, setNewEmail] = useState("");
  const [changingEmail, setChangingEmail] = useState(false);

  // Password change
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);

  useEffect(() => {
    if (user) {
      fetchProfile().then((p) => {
        setProfile(p);
        if (p) {
          setFullName(p.full_name || "");
          setPhone(p.phone || "");
          setAgentType(p.agent_type || "technician");
          setUsername(p.username || "");
        }
      });
    }
  }, [user]);

  const handleSave = async () => {
    if (!profile) return;
    const trimmedUsername = username.trim();
    if (trimmedUsername && !/^[A-Za-z0-9_]{3,30}$/.test(trimmedUsername)) {
      toast({
        title: "Invalid username",
        description: "Use 3–30 letters, numbers, or underscores.",
        variant: "destructive",
      });
      return;
    }
    setSaving(true);
    const { error } = await supabase
      .from("profiles")
      .update({
        full_name: fullName,
        phone: phone || null,
        agent_type: agentType as any,
        username: trimmedUsername || null,
      })
      .eq("user_id", user!.id);
    setSaving(false);
    if (error) {
      const msg = /unique|duplicate/i.test(error.message)
        ? "That username is already taken."
        : error.message;
      toast({ title: "Error", description: msg, variant: "destructive" });
    } else {
      toast({ title: "Profile updated" });
      setProfile({ ...profile, full_name: fullName, phone, agent_type: agentType, username: trimmedUsername || null });
    }
  };

  const handleChangeEmail = async () => {
    const trimmed = newEmail.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      toast({ title: "Enter a valid email", variant: "destructive" });
      return;
    }
    if (trimmed === user?.email?.toLowerCase()) {
      toast({ title: "That's already your email", variant: "destructive" });
      return;
    }
    setChangingEmail(true);
    const { error } = await supabase.auth.updateUser(
      { email: trimmed },
      { emailRedirectTo: `${window.location.origin}/profile` }
    );
    setChangingEmail(false);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    } else {
      toast({
        title: "Confirmation sent",
        description: `Check ${trimmed} for a confirmation link to finish the change.`,
      });
      setNewEmail("");
    }
  };

  const handleChangePassword = async () => {
    if (newPassword.length < 6) {
      toast({ title: "Password must be at least 6 characters", variant: "destructive" });
      return;
    }
    if (newPassword !== confirmPassword) {
      toast({ title: "Passwords do not match", variant: "destructive" });
      return;
    }
    setChangingPassword(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    setChangingPassword(false);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    } else {
      toast({ title: "Password updated" });
      setNewPassword("");
      setConfirmPassword("");
    }
  };

  return (
    <div className="min-h-screen pb-20 pt-6 md:pt-12 bg-background">
      <div className="mx-auto max-w-lg px-4">
        <div className="flex items-center gap-3">
          <div className="flex h-14 w-14 items-center justify-center rounded-full pool-gradient">
            <Droplets className="h-7 w-7 text-primary-foreground" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-foreground">
              {profile?.full_name || "Loading..."}
            </h1>
            <p className="text-sm text-muted-foreground">
              {isAdmin ? "Admin" : (profile ? AGENT_TYPE_LABELS[profile.agent_type] || profile.agent_type : "")}
            </p>
          </div>
        </div>

        {/* Profile details */}
        <div className="mt-6 rounded-xl border border-border bg-card p-5 card-shadow space-y-4">
          <div className="flex items-center gap-2">
            <UserIcon className="h-5 w-5 text-primary" />
            <h2 className="font-semibold text-card-foreground">Profile Details</h2>
          </div>
          <p className="text-sm text-muted-foreground">{user?.email}</p>

          <div>
            <Label>Full Name</Label>
            <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="First Last" />
          </div>

          <div>
            <Label>Phone</Label>
            <PhoneInput value={phone} onChange={setPhone} placeholder="(555) 123-4567" />
          </div>

          <div>
            <Label>Username (optional)</Label>
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. floridamatt"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              3–30 letters, numbers, or underscores. Use this instead of your email to sign in.
            </p>
          </div>

          {isAdmin && (
            <div>
              <Label>Role</Label>
              <Select value={agentType} onValueChange={setAgentType}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="technician">Pool Technician</SelectItem>
                  <SelectItem value="repairman">Pool Repairman</SelectItem>
                  <SelectItem value="sales">Sales</SelectItem>
                  <SelectItem value="contractor">Contractor</SelectItem>
                  <SelectItem value="manager">Manager</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          <Button onClick={handleSave} disabled={saving} className="w-full">
            <Save className="mr-2 h-4 w-4" /> {saving ? "Saving..." : "Save Changes"}
          </Button>
        </div>

        {/* Change email */}
        <div className="mt-6 rounded-xl border border-border bg-card p-5 card-shadow space-y-4">
          <div className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-primary" />
            <h2 className="font-semibold text-card-foreground">Change Email</h2>
          </div>
          <p className="text-sm text-muted-foreground">
            We'll send a confirmation link to your new email. Your address won't change until you click it.
          </p>
          <div>
            <Label>New email</Label>
            <Input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="new@example.com" />
          </div>
          <Button onClick={handleChangeEmail} disabled={changingEmail} variant="outline" className="w-full">
            {changingEmail ? "Sending..." : "Send confirmation link"}
          </Button>
        </div>

        {/* Change password */}
        <div className="mt-6 rounded-xl border border-border bg-card p-5 card-shadow space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            <h2 className="font-semibold text-card-foreground">Change Password</h2>
          </div>
          <div>
            <Label>New password</Label>
            <Input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="At least 8 characters" />
          </div>
          <div>
            <Label>Confirm new password</Label>
            <Input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Re-enter new password" />
          </div>
          <Button onClick={handleChangePassword} disabled={changingPassword} variant="outline" className="w-full">
            {changingPassword ? "Updating..." : "Update password"}
          </Button>
        </div>

        {isAdmin && <InviteUserSection />}

        <button
          onClick={signOut}
          className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 py-3 text-sm font-semibold text-destructive transition-colors hover:bg-destructive/20"
        >
          <LogOut className="h-4 w-4" /> Sign Out
        </button>
      </div>
    </div>
  );
}
