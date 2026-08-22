import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ShieldCheck, ShieldAlert, RefreshCw, CloudUpload, ImageOff, PauseCircle, Wifi, BatteryLow, Trash2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  isNativeQueueAvailable,
  subscribeNativeQueue,
  flushNativeQueue,
  retryNativeQueueItem,
  discardNativeQueueItem,
  type NativeQueueItem,
} from "@/lib/native-photo-queue";
import {
  listPhotoOps,
  drainPhotoOutbox,
  retryPhotoOp,
  discardPhotoOp,
  type PhotoOp,
} from "@/lib/photo-outbox";
import { toast } from "sonner";
import {
  subscribeUploadConditions,
  startUploadConditionsWatch,
  getUploadPrefs,
  setUploadPrefs,
  pauseLabel,
  type UploadConditions,
  type UploadPrefs,
} from "@/lib/upload-conditions";

interface UploadHealthWidgetProps {
  /** Hide the "View pending" button (use on the Pending Photos page itself). */
  hideActions?: boolean;
}

/**
 * At-a-glance diagnostics for the photo upload pipeline:
 *   - Is the native background uploader active (keeps going with app closed)?
 *   - How many photos are queued awaiting retry, and in what state?
 */
export default function UploadHealthWidget({ hideActions = false }: UploadHealthWidgetProps) {
  const navigate = useNavigate();
  const native = isNativeQueueAvailable();
  const [nativeItems, setNativeItems] = useState<NativeQueueItem[]>([]);
  const [webItems, setWebItems] = useState<PhotoOp[]>([]);
  const [conditions, setConditions] = useState<UploadConditions | null>(null);
  const [prefs, setPrefs] = useState<UploadPrefs>(() => getUploadPrefs());
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    startUploadConditionsWatch();
    return subscribeUploadConditions(setConditions);
  }, []);

  const updatePref = (patch: Partial<UploadPrefs>) => {
    setUploadPrefs(patch);
    setPrefs(getUploadPrefs());
  };

  useEffect(() => {
    if (native) {
      const un = subscribeNativeQueue(setNativeItems);
      return un;
    }
  }, [native]);

  const refreshWeb = () => { void listPhotoOps().then(setWebItems); };
  useEffect(() => {
    refreshWeb();
    const t = setInterval(refreshWeb, 5000);
    return () => clearInterval(t);
  }, []);

  const queued = nativeItems.length + webItems.length;
  const uploading = nativeItems.filter((i) => i.status === "uploading").length;
  const errored = nativeItems.filter((i) => i.status === "error").length +
    webItems.filter((i) => !!i.lastError).length;

  const retryAll = async () => {
    void flushNativeQueue();
    await drainPhotoOutbox();
    refreshWeb();
  };

  const paused = !!conditions && !conditions.allowed;

  // Unified per-item view so a tech can fix one stuck photo in place.
  const items = [
    ...nativeItems.map((i) => ({
      id: i.id,
      kind: "native" as const,
      label: i.mediaType === "video" ? "Video" : "Photo",
      detail: i.opts.category ?? undefined,
      at: i.capturedAt ? new Date(i.capturedAt).getTime() : 0,
      status: i.status,
      error: i.lastError,
    })),
    ...webItems.map((o) => ({
      id: o.id,
      kind: "web" as const,
      label: o.contentType.startsWith("video/") ? "Video" : "Photo",
      detail: o.opts.category ?? undefined,
      at: o.createdAt,
      status: o.lastError ? ("error" as const) : ("pending" as const),
      error: o.lastError,
    })),
  ].sort((a, b) => a.at - b.at);

  const retryOne = async (item: (typeof items)[number]) => {
    setBusyId(item.id);
    try {
      if (item.kind === "native") {
        await retryNativeQueueItem(item.id);
        toast.success("Retrying upload…");
      } else {
        const ok = await retryPhotoOp(item.id);
        refreshWeb();
        toast[ok ? "success" : "error"](ok ? "Photo uploaded" : "Still can't upload — will keep retrying");
      }
    } finally {
      setBusyId(null);
    }
  };

  const discardOne = async (item: (typeof items)[number]) => {
    setBusyId(item.id);
    try {
      if (item.kind === "native") await discardNativeQueueItem(item.id);
      else { await discardPhotoOp(item.id); refreshWeb(); }
      toast.success("Removed from queue");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-start gap-3">
        <div
          className={
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl " +
            (native
              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : "bg-amber-500/10 text-amber-600 dark:text-amber-400")
          }
        >
          {native
            ? <ShieldCheck className="h-5 w-5" strokeWidth={2.5} />
            : <ShieldAlert className="h-5 w-5" strokeWidth={2.5} />}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-card-foreground flex items-center gap-2">
            Upload Health
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {native
              ? "Background uploads enabled — photos keep uploading even with the app closed."
              : "Background uploads disabled — photos retry only while the app is open (web fallback)."}
          </p>
        </div>
        <Badge
          variant={paused ? "outline" : native ? "secondary" : "outline"}
          className={
            paused
              ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20"
              : native
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20"
              : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20"
          }
        >
          {paused ? "Paused" : native ? "Enabled" : "Fallback"}
        </Badge>
      </div>

      {paused && conditions && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          <PauseCircle className="h-4 w-4 shrink-0 mt-0.5" strokeWidth={2.5} />
          <span>{pauseLabel(conditions.reason)}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5">
          <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">Queued</p>
          <p className="text-xl font-extrabold text-card-foreground leading-tight mt-0.5">{queued}</p>
          <p className="text-[11px] text-muted-foreground">awaiting retry</p>
        </div>
        <div className="rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5">
          <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">Uploading</p>
          <p className="text-xl font-extrabold text-card-foreground leading-tight mt-0.5">{uploading}</p>
          <p className="text-[11px] text-muted-foreground">in progress</p>
        </div>
      </div>

      {errored > 0 && (
        <div className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
          <ImageOff className="h-3.5 w-3.5" strokeWidth={2.5} />
          <span>{errored} item{errored === 1 ? "" : "s"} hit an error and will retry automatically.</span>
        </div>
      )}

      {!hideActions && queued === 0 && errored === 0 && (
        <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
          <CloudUpload className="h-3.5 w-3.5" strokeWidth={2.5} />
          <span>All photos uploaded. Queue is clear.</span>
        </div>
      )}

      {!hideActions && (queued > 0 || errored > 0) && (
        <div className="flex items-center gap-2 pt-0.5">
          <Button size="sm" variant="outline" onClick={retryAll}>
            <RefreshCw className="h-3.5 w-3.5 mr-1" strokeWidth={2.5} /> Retry all
          </Button>
          <Button size="sm" variant="ghost" onClick={() => navigate("/photos/pending")}>
            View pending
          </Button>
        </div>
      )}

      {!hideActions && items.length > 0 && (
        <div className="space-y-1.5 border-t border-border/60 pt-3">
          <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">
            Queued items
          </p>
          <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
            {items.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-card-foreground truncate">
                    {item.label}{item.detail ? ` — ${item.detail}` : ""}
                  </p>
                  <p className="text-[11px] text-muted-foreground truncate">
                    {item.status === "uploading"
                      ? "Uploading…"
                      : item.error
                        ? item.error
                        : item.at
                          ? `Queued ${new Date(item.at).toLocaleString()}`
                          : "Waiting to upload"}
                  </p>
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 shrink-0"
                  aria-label="Retry upload"
                  disabled={busyId === item.id || item.status === "uploading"}
                  onClick={() => void retryOne(item)}
                >
                  {busyId === item.id
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.5} />
                    : <RefreshCw className="h-3.5 w-3.5" strokeWidth={2.5} />}
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 shrink-0 text-destructive hover:text-destructive"
                  aria-label="Discard upload"
                  disabled={busyId === item.id}
                  onClick={() => void discardOne(item)}
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={2.5} />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2 border-t border-border/60 pt-3">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="upload-wifi-only" className="flex items-center gap-2 text-xs font-medium text-card-foreground">
            <Wifi className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={2.5} />
            Upload on Wi-Fi only
          </Label>
          <Switch
            id="upload-wifi-only"
            checked={prefs.wifiOnly}
            onCheckedChange={(v) => updatePref({ wifiOnly: v })}
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="upload-low-power" className="flex items-center gap-2 text-xs font-medium text-card-foreground">
            <BatteryLow className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={2.5} />
            Pause when battery is low
          </Label>
          <Switch
            id="upload-low-power"
            checked={prefs.pauseOnLowPower}
            onCheckedChange={(v) => updatePref({ pauseOnLowPower: v })}
          />
        </div>
        {conditions && (
          <p className="text-[11px] text-muted-foreground">
            {conditions.connectionType === "wifi" ? "On Wi-Fi" : conditions.connectionType === "cellular" ? "On cellular" : conditions.online ? "Online" : "Offline"}
            {conditions.metered ? " · metered" : ""}
            {conditions.batteryLevel !== null
              ? ` · battery ${Math.round(conditions.batteryLevel * 100)}%${conditions.charging ? " (charging)" : ""}`
              : ""}
          </p>
        )}
      </div>
    </Card>
  );
}
