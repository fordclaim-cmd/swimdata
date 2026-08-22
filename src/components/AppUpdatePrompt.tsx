import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useAppUpdateCheck } from "@/hooks/useAppUpdateCheck";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Download } from "lucide-react";
import { safeOpenExternal } from "@/lib/safe-href";

export function AppUpdatePrompt() {
  const { update, checked } = useAppUpdateCheck();
  const [dismissed, setDismissed] = useState(false);

  if (!checked || !update || dismissed) return null;

  const handleUpdate = () => {
    const url =
      update.storeUrl ||
      (Capacitor.getPlatform() === "ios"
        ? "https://apps.apple.com"
        : "https://play.google.com/store/apps");

    // storeUrl comes from the app_versions table (admin-entered) — scheme-check
    // before handing it to the OS. Falls back to the store root if tampered.
    const fallback =
      Capacitor.getPlatform() === "ios"
        ? "https://apps.apple.com"
        : "https://play.google.com/store/apps";
    if (Capacitor.isNativePlatform()) {
      // In the native webview this opens the store page; the OS then offers
      // the native store app when the user taps the store link.
      if (!safeOpenExternal(url)) window.open(fallback, "_blank");
    } else {
      if (!safeOpenExternal(url)) window.open(fallback, "_blank");
    }
  };

  const handleDismiss = () => {
    if (!update.isBlocking) setDismissed(true);
  };

  return (
    <Dialog open onOpenChange={handleDismiss}>
      <DialogContent
        className="sm:max-w-md"
        hideClose={update.isBlocking}
        onInteractOutside={(e) => {
          if (update.isBlocking) e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (update.isBlocking) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Download className="h-5 w-5 text-primary" />
            Update available
          </DialogTitle>
          <DialogDescription>
            A new version of Florida&apos;s Best Pools is available.
            {update.releaseNotes && (
              <span className="mt-2 block text-sm text-muted-foreground">
                {update.releaseNotes}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 text-sm">
          <p>
            Current version:{" "}
            <span className="font-mono text-foreground">{update.currentVersion}</span>
          </p>
          <p>
            Latest version:{" "}
            <span className="font-mono text-foreground">{update.latestVersion}</span>
          </p>
          {update.isBlocking && (
            <div className="flex items-start gap-2 rounded-md bg-destructive/10 p-3 text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>This update is required to continue using the app.</span>
            </div>
          )}
        </div>

        <DialogFooter>
          {!update.isBlocking && (
            <Button variant="outline" onClick={handleDismiss}>
              Later
            </Button>
          )}
          <Button onClick={handleUpdate}>Update now</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
