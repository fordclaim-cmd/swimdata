import { useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Camera as CapCamera, CameraResultType, CameraSource } from "@capacitor/camera";
import { Camera, Plus, Loader2, Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { uploadPhotoWithOutbox } from "@/lib/photo-outbox";
import { normalizePhotoPhase, type PhotoTag } from "@/lib/photo-tags";
import { captureGeotag } from "@/lib/image-compress";
import {
  isNativeQueueAvailable,
  stageNativeCapture,
  finalizeStagedCapture,
  discardStagedCapture,
  isDuplicateCaptureError,
  type StagedCapture,
} from "@/lib/native-photo-queue";
import { hapticLight } from "@/lib/haptics";

export interface CaptureBarLocation {
  id: string;
  name: string;
  address?: string | null;
  city?: string | null;
  customer_id?: string | null;
}

export interface CaptureBarRequest {
  id: string;
  title: string | null;
  work_order_type?: string | null;
}

interface Props {
  locations: CaptureBarLocation[];
  /** Customer (contact) names keyed by id — makes pools searchable by contact. */
  customerNames?: Record<string, string>;
  tagOptions?: ReadonlyArray<PhotoTag>;
  onUploaded?: () => void;
}

/**
 * A capture waiting on the assign dialog. On device it is already written to
 * app storage (survives a force-quit); on web it is still an in-memory File.
 */
type PendingItem =
  | { kind: "file"; file: File }
  | { kind: "staged"; staged: StagedCapture };

/**
 * CompanyCam-style floating capture pill: take a photo or pick from the
 * library, then optionally tie the batch to a pool before it uploads.
 */
export function PhotoCaptureBar({ locations, customerNames = {}, tagOptions = [], onUploaded }: Props) {
  const { user, companyId } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const cancellingRef = useRef(false);
  const [pending, setPending] = useState<PendingItem[]>([]);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [tag, setTag] = useState<string>("none");
  const [poolOpen, setPoolOpen] = useState(false);
  const [uploading, setUploading] = useState(false);

  const selectedLocation = locations.find((l) => l.id === locationId);

  function queue(files: FileList | File[] | null) {
    const list = files ? Array.from(files as any as File[]) : [];
    if (list.length === 0) return;
    setPending(list.map((file) => ({ kind: "file" as const, file })));
    setLocationId(null);
    setTag("none");
  }

  function queueStaged(items: StagedCapture[]) {
    if (items.length === 0) return;
    setPending(items.map((staged) => ({ kind: "staged" as const, staged })));
    setLocationId(null);
    setTag("none");
  }

  async function openCamera() {
    if (!Capacitor.isNativePlatform()) { cameraRef.current?.click(); return; }
    try {
      const shot = await CapCamera.getPhoto({
        quality: 85,
        allowEditing: false,
        // Uri + an immediate copy into app storage: the photo is durable the
        // instant the shutter fires, before the assign dialog is answered.
        resultType: CameraResultType.Uri,
        source: CameraSource.Camera,
      });
      const src = shot.path || shot.webPath;
      if (!src) return;
      const staged = await stageNativeCapture({ uri: src, mimeType: "image/jpeg" });
      queueStaged([staged]);
    } catch (e: any) {
      if (e?.message) console.error("Camera capture failed:", e);
    }
  }

  async function openLibrary() {
    if (!Capacitor.isNativePlatform()) { fileRef.current?.click(); return; }
    try {
      const res = await CapCamera.pickImages({ quality: 85 });
      const staged: StagedCapture[] = [];
      for (const p of res.photos) {
        const url = p.path || p.webPath;
        if (!url) continue;
        staged.push(await stageNativeCapture({ uri: url, mimeType: "image/jpeg" }));
      }
      queueStaged(staged);
    } catch (e: any) {
      if (e?.message) console.error("Library pick failed:", e);
    }
  }

  async function cancelPending() {
    if (cancellingRef.current) return;
    cancellingRef.current = true;
    const staged = pending.filter((p) => p.kind === "staged") as Extract<PendingItem, { kind: "staged" }>[];
    // Let nested portals fully unmount before closing their parent. Closing
    // both in one render can leave Radix's dismissable layer mounted on iOS.
    setPoolOpen(false);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    setPending([]);
    for (const p of staged) {
      try { await discardStagedCapture(p.staged.id); } catch { /* best effort */ }
    }
    cancellingRef.current = false;
  }

  async function confirmUpload() {
    if (pending.length === 0) return;
    // The tenant is the first segment of every object path. Without it the
    // upload is rejected by storage, so say so before the captures are consumed
    // — they stay pending and can be retried once the session resolves.
    if (!companyId) { toast.error("Your account isn't linked to a company yet."); return; }
    setUploading(true);
    const geoP = captureGeotag();
    const geo = await geoP.catch(() => null);
    let ok = 0, queued = 0, dupes = 0;
    let lastErr: string | null = null;
    for (const p of pending) {
      try {
        const opts = {
          locationId,
          uploadedBy: user?.id ?? null,
          companyId,
          category: normalizePhotoPhase(tag),
          geo,
        };
        if (p.kind === "staged" && isNativeQueueAvailable()) {
          await finalizeStagedCapture(p.staged, opts);
          queued++;
        } else {
          const file = p.kind === "file" ? p.file : null;
          if (!file) continue;
          const r = await uploadPhotoWithOutbox(file, opts);
          if (r.duplicate) dupes++;
          else if (r.queued) queued++;
          else if (r.ok) ok++;
          else lastErr = r.error?.message || "Upload failed";
        }
      } catch (e: any) {
        if (isDuplicateCaptureError(e)) {
          dupes++;
          if (p.kind === "staged") { try { await discardStagedCapture(p.staged.id); } catch { /* best effort */ } }
          continue;
        }
        lastErr = e?.message || "Upload failed";
      }
    }
    setUploading(false);
    setPoolOpen(false);
    setPending([]);
    if (queued > 0 || ok > 0) hapticLight();
    if (queued > 0) {
      toast.success(
        `${queued} photo${queued > 1 ? "s" : ""} saved${selectedLocation ? ` to ${selectedLocation.name}` : ""} — uploading in the background.`
      );
      onUploaded?.();
    }
    if (ok > 0) {
      toast.success(
        `${ok} photo${ok > 1 ? "s" : ""} uploaded${selectedLocation ? ` to ${selectedLocation.name}` : " (unassigned)"}`
      );
      onUploaded?.();
    }
    if (dupes > 0) {
      toast.info(
        `${dupes} photo${dupes > 1 ? "s were" : " was"} already saved — skipped the duplicate${dupes > 1 ? "s" : ""}.`
      );
      onUploaded?.();
    }
    if (ok === 0 && queued === 0 && dupes === 0 && lastErr) toast.error(lastErr);
  }

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="image/*,video/*"
        multiple
        className="hidden"
        onChange={(e) => { queue(e.target.files); e.target.value = ""; }}
      />
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => { queue(e.target.files); e.target.value = ""; }}
      />

      {/* Desktop: inline upload / camera buttons (same assign flow) */}
      <div className="hidden md:flex items-center gap-2">
        <Button variant="outline" size="sm" className="gap-1.5" onClick={openLibrary}>
          <Plus className="h-4 w-4" strokeWidth={2.5} /> Upload photos
        </Button>
        <Button size="sm" className="gap-1.5" onClick={openCamera}>
          <Camera className="h-4 w-4" strokeWidth={2.5} /> Take photo
        </Button>
      </div>

      {/* Floating capture pill (mobile only) */}
      <div className="md:hidden fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex justify-center pointer-events-none">
        <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-card border border-border shadow-xl px-3 py-2">
          <button
            onClick={openLibrary}
            aria-label="Upload photos"
            className="h-12 w-12 rounded-full bg-muted flex items-center justify-center active:scale-95 transition-transform"
          >
            <Plus className="h-6 w-6 text-foreground" strokeWidth={2.5} />
          </button>
          <button
            onClick={openCamera}
            aria-label="Take a photo"
            className="h-12 w-24 rounded-full bg-foreground flex items-center justify-center active:scale-95 transition-transform"
          >
            <Camera className="h-6 w-6 text-background" strokeWidth={2.5} />
          </button>
        </div>
      </div>

      {/* Non-modal prevents Radix from mutating body pointer-events. The
          overlay still blocks the page while this panel is visible. */}
      <Dialog modal={false} open={pending.length > 0} onOpenChange={(o) => { if (!o && !uploading) void cancelPending(); }}>
        <DialogContent
          className="max-w-md"
          // Non-modal dialogs dismiss on outside interaction/focus. The pool and
          // work-order pickers render in their own portal, so without these the
          // dialog vanishes the moment a picker opens.
          onInteractOutside={(e) => e.preventDefault()}
          onFocusOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>
              Assign {pending.length} photo{pending.length > 1 ? "s" : ""}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Pool (optional)</p>
              <Popover modal={false} open={poolOpen} onOpenChange={setPoolOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" className="w-full justify-between font-normal">
                    <span className="truncate">
                      {selectedLocation ? selectedLocation.name : "No pool — leave unassigned"}
                    </span>
                    <ChevronsUpDown className="h-4 w-4 opacity-50 shrink-0" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Search by pool or contact name…" />
                    <CommandList>
                      <CommandEmpty>No pools found.</CommandEmpty>
                      <CommandGroup>
                        <CommandItem
                          value="unassigned"
                          onSelect={() => { setLocationId(null); setPoolOpen(false); }}
                        >
                          <Check className={cn("mr-2 h-4 w-4", !locationId ? "opacity-100" : "opacity-0")} />
                          No pool — leave unassigned
                        </CommandItem>
                        {locations.map((l) => {
                          const contact = l.customer_id ? customerNames[l.customer_id] : undefined;
                          return (
                            <CommandItem
                              key={l.id}
                              value={`${l.name} ${contact ?? ""} ${l.address ?? ""} ${l.city ?? ""}`}
                              onSelect={() => { setLocationId(l.id); setPoolOpen(false); }}
                            >
                              <Check className={cn("mr-2 h-4 w-4", locationId === l.id ? "opacity-100" : "opacity-0")} />
                              <span className="truncate">
                                {l.name}
                                {contact && contact !== l.name ? <span className="text-muted-foreground"> · {contact}</span> : null}
                                {l.address ? <span className="text-muted-foreground"> · {l.address}</span> : null}
                              </span>
                            </CommandItem>
                          );
                        })}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              <p className="text-[11px] text-muted-foreground">
                You can skip this — unassigned photos stay in your feed and can be tagged to a pool later.
              </p>
            </div>

            {tagOptions.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Tag (optional)</p>
                <Select value={tag} onValueChange={setTag}>
                  <SelectTrigger><SelectValue placeholder="No tag" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No tag</SelectItem>
                    {tagOptions.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => void cancelPending()} disabled={uploading}>Cancel</Button>
            <Button onClick={confirmUpload} disabled={uploading}>
              {uploading ? <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> Uploading…</> : "Upload"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
