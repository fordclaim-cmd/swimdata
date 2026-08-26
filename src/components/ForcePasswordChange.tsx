import { isSamePasswordError } from "@/lib/password-errors";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";

/**
 * Blocks the app with a full-screen prompt when the signed-in user's profile
 * has must_change_password = true (e.g. after an admin-issued temporary password).
 */
  // SECURITY: the shared fallback password lives in the client bundle, so the
  // must_change_password gate MUST stay on whenever that reset flow is used.
  const FORCE_PASSWORD_CHANGE_ENABLED = true;

export default function ForcePasswordChange({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const [required, setRequired] = useState(false);
  const [checked, setChecked] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!FORCE_PASSWORD_CHANGE_ENABLED || !user) {
      setRequired(false);
      setChecked(true);
      return;
    }
    setChecked(false);
    // This is a gate, and an unbound error made it fail open silently: a failed
    // read left `data` null, `required` false, and the user walked straight past
    // a password change the admin had mandated. One retry covers the transient
    // case; a persistent failure still lets the user through (locking everyone
    // out of the app over a read blip is worse) but says so loudly instead of
    // looking like a clean "not required".
    const check = async (attempt: number): Promise<void> => {
      const { data, error } = await supabase
        .from("profiles")
        .select("must_change_password")
        .eq("user_id", user.id)
        .maybeSingle();
      if (cancelled) return;
      if (error) {
        if (attempt === 0) return check(1);
        console.error("Forced password-change check failed; proceeding UNVERIFIED", error);
        toast.error("Couldn't verify your password status", {
          description: "You may be prompted to change it next time you sign in.",
        });
        setRequired(false);
        setChecked(true);
        return;
      }
      setRequired(Boolean(data?.must_change_password));
      setChecked(true);
    };
    void check(0);
    return () => { cancelled = true; };
  }, [user]);

  const handleSubmit = async () => {
    if (password.length < 8) {
      toast.error("Password must be at least 8 characters");
      return;
    }
    if (password !== confirm) {
      toast.error("Passwords do not match");
      return;
    }
    setSaving(true);
    const { error } = await supabase.auth.updateUser({ password });
    if (error && !isSamePasswordError(error)) {
      setSaving(false);
      toast.error(error.message);
      return;
    }
    const { error: pErr } = await supabase
      .from("profiles")
      .update({ must_change_password: false })
      .eq("user_id", user!.id);
    setSaving(false);
    if (pErr) {
      toast.error(pErr.message);
      return;
    }
    toast.success("Password updated");
    setRequired(false);
  };

  if (loading || !user || !checked || !required) return <>{children}</>;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 p-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6 card-shadow space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-primary" />
          <h1 className="text-lg font-bold text-card-foreground">Set a new password</h1>
        </div>
        <p className="text-sm text-muted-foreground">
          For security, you must choose your own password before using the app.
        </p>
        <div>
          <Label>New password</Label>
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 6 characters"
            autoComplete="new-password"
          />
        </div>
        <div>
          <Label>Confirm new password</Label>
          <Input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Re-enter new password"
            autoComplete="new-password"
          />
        </div>
        <Button onClick={handleSubmit} disabled={saving} className="w-full">
          {saving ? "Saving..." : "Update password"}
        </Button>
        <button
          onClick={() => supabase.auth.signOut()}
          className="w-full text-center text-sm text-muted-foreground hover:text-foreground"
        >
          Sign out
        </button>
      </div>
    </div>
  );
}
