import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Save, Smartphone, Globe } from "lucide-react";

type AppVersionRow = {
  id: string;
  platform: "ios" | "android" | "web";
  minimum_version: string;
  latest_version: string;
  store_url: string | null;
  release_notes: string | null;
  is_blocking: boolean;
  enabled: boolean;
};

const PLATFORM_LABELS: Record<string, string> = {
  ios: "iOS",
  android: "Android",
  web: "Web",
};

export default function AppVersionManager() {
  const { isAdmin } = useAuth();
  const { toast } = useToast();
  const [rows, setRows] = useState<AppVersionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    (supabase as any)
      .from("app_versions")
      .select("*")
      .order("platform")
      .then(({ data, error }: { data: AppVersionRow[] | null; error: Error | null }) => {
        if (error) {
          toast({
            title: "Could not load app versions",
            description: error.message,
            variant: "destructive",
          });
        } else if (data) {
          setRows(data);
        }
        setLoading(false);
      });
  }, [isAdmin, toast]);

  const updateRow = (id: string, patch: Partial<AppVersionRow>) => {
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row))
    );
  };

  const handleSave = async () => {
    if (!isAdmin) return;
    setSaving(true);
    try {
      for (const row of rows) {
        const { error } = await (supabase as any)
          .from("app_versions")
          .update({
            minimum_version: row.minimum_version,
            latest_version: row.latest_version,
            store_url: row.store_url,
            release_notes: row.release_notes,
            is_blocking: row.is_blocking,
            enabled: row.enabled,
          })
          .eq("id", row.id);
        if (error) throw error;
      }
      toast({ title: "App versions saved" });
    } catch (err) {
      toast({
        title: "Save failed",
        description: (err as Error)?.message || "Unknown error",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  if (!isAdmin) {
    return (
      <p className="text-sm text-muted-foreground">
        Only admins can manage app version prompts.
      </p>
    );
  }

  if (loading) {
    return (
      <div className="flex justify-center py-8">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-foreground">App Version Prompts</h2>
          <p className="text-sm text-muted-foreground">
            Set the minimum required and latest optional versions for each platform.
            Users on older versions see an in-app update prompt when they open the app.
          </p>
        </div>
        <Button onClick={handleSave} disabled={saving}>
          <Save className="mr-2 h-4 w-4" />
          {saving ? "Saving..." : "Save changes"}
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {rows.map((row) => (
          <Card key={row.id} className="border-border">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  {row.platform === "web" ? (
                    <Globe className="h-4 w-4 text-primary" />
                  ) : (
                    <Smartphone className="h-4 w-4 text-primary" />
                  )}
                  {PLATFORM_LABELS[row.platform]}
                </CardTitle>
                <Badge variant={row.enabled ? "default" : "secondary"}>
                  {row.enabled ? "Enabled" : "Disabled"}
                </Badge>
              </div>
              <CardDescription className="text-xs">
                {row.platform === "ios" && "Update the App Store URL once published."}
                {row.platform === "android" &&
                  "Play Store URL uses package app.swimdata.crm."}
                {row.platform === "web" && "Web users are only prompted when out of date."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor={`${row.id}-min`} className="text-xs">
                    Minimum version
                  </Label>
                  <Input
                    id={`${row.id}-min`}
                    value={row.minimum_version}
                    onChange={(e) =>
                      updateRow(row.id, { minimum_version: e.target.value })
                    }
                    placeholder="1.0.0"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${row.id}-latest`} className="text-xs">
                    Latest version
                  </Label>
                  <Input
                    id={`${row.id}-latest`}
                    value={row.latest_version}
                    onChange={(e) =>
                      updateRow(row.id, { latest_version: e.target.value })
                    }
                    placeholder="1.1.0"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${row.id}-url`} className="text-xs">
                  Store / update URL
                </Label>
                <Input
                  id={`${row.id}-url`}
                  value={row.store_url || ""}
                  onChange={(e) => updateRow(row.id, { store_url: e.target.value })}
                  placeholder="https://..."
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${row.id}-notes`} className="text-xs">
                  Release notes
                </Label>
                <Textarea
                  id={`${row.id}-notes`}
                  value={row.release_notes || ""}
                  onChange={(e) =>
                    updateRow(row.id, { release_notes: e.target.value })
                  }
                  rows={3}
                  placeholder="What's new in this version..."
                />
              </div>

              <div className="flex items-center justify-between rounded-md border border-border p-3">
                <div className="space-y-0.5">
                  <Label className="text-xs">Block app until updated</Label>
                  <p className="text-[11px] text-muted-foreground">
                    Users cannot dismiss the prompt.
                  </p>
                </div>
                <Switch
                  checked={row.is_blocking}
                  onCheckedChange={(checked) =>
                    updateRow(row.id, { is_blocking: checked })
                  }
                />
              </div>

              <div className="flex items-center justify-between rounded-md border border-border p-3">
                <div className="space-y-0.5">
                  <Label className="text-xs">Enabled</Label>
                  <p className="text-[11px] text-muted-foreground">
                    Show update prompts for this platform.
                  </p>
                </div>
                <Switch
                  checked={row.enabled}
                  onCheckedChange={(checked) =>
                    updateRow(row.id, { enabled: checked })
                  }
                />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
