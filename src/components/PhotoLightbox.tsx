import { openNavigation, getNavigationUrl, getMultiStopNavigationUrl } from "@/lib/pool-data";
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { getSignedUrl, removeStoredPaths } from "@/lib/storage-utils";
import { format, parseISO, formatDistanceToNow } from "date-fns";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import {
  Tag, X, MapPin, Send, Trash2, Pencil, Check, MessageCircle,
  Maximize2, ZoomIn, ZoomOut, Download, ChevronLeft, ChevronRight,
  RotateCcw, RotateCw, Loader2,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { toast as sonnerToast } from "sonner";
import { softDeletePhotos, restorePhotos } from "@/lib/photo-trash";
import { useAuth } from "@/hooks/useAuth";
import { injectExif } from "@/lib/exif";
import { rotateStoredImage } from "@/lib/rotate-image";
import { saveBlob } from "@/lib/save-file";

export interface LightboxPhoto {
  id: string;
  photo_url: string;
  caption: string | null;
  category: string | null;
  created_at: string;
  location_id: string;
  uploaded_by: string | null;
  media_type: "photo" | "video";
  taken_at?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export interface LightboxLocation {
  id: string;
  name: string;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

interface PhotoComment {
  id: string;
  photo_id: string;
  user_id: string;
  body: string;
  created_at: string;
}

const TAG_OPTIONS = ["Before & After", "Equipment", "Water Condition", "Repair", "General", "Issue"];

const localTimeZone = (() => {
  try {
    const parts = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(new Date());
    return parts.find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
})();

function ToolbarBtn({
  label, onClick, children, danger, disabled,
}: { label: string; onClick: () => void; children: React.ReactNode; danger?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`p-2 rounded-md transition-colors disabled:opacity-40 disabled:pointer-events-none ${danger ? "text-destructive hover:bg-destructive/10" : "text-foreground hover:bg-muted"}`}
    >
      {children}
    </button>
  );
}

interface Props {
  // Legacy single-photo API (still supported).
  photo?: LightboxPhoto | null;
  // Preferred: array + index for prev/next navigation.
  photos?: LightboxPhoto[];
  index?: number;
  onIndexChange?: (i: number) => void;
  onClose: () => void;
  location?: LightboxLocation;
  uploaderName: string;
  uploaderInitials: string;
  videoUrl?: string;
  thumbUrl?: string;
  /** photo_url -> already-loaded grid thumbnail, used as an instant placeholder. */
  thumbUrls?: Map<string, string>;
  onChanged?: () => void;
  /**
   * Read-only mode for unauthenticated / public views. Hides destructive
   * actions, caption editing, tag mutations, and comments. Uses the
   * provided photo_url as-is (no signed URL fetch) so no auth is required.
   */
  readOnly?: boolean;
}

export function PhotoLightbox({
  photo: legacyPhoto,
  photos,
  index,
  onIndexChange,
  onClose, location, uploaderName, uploaderInitials, videoUrl, thumbUrl, thumbUrls,
  onChanged,
  readOnly = false,
}: Props) {
  const { user } = useAuth();
  const { toast } = useToast();

  const hasList = Array.isArray(photos) && photos.length > 0;
  const safeIndex = hasList
    ? Math.min(Math.max(index ?? 0, 0), (photos!.length - 1))
    : 0;
  const photo: LightboxPhoto | null = hasList ? photos![safeIndex] : (legacyPhoto ?? null);
  const canNavigate = hasList && photos!.length > 1 && typeof onIndexChange === "function";

  const [fullUrl, setFullUrl] = useState<string | null>(null);
  // The URL actually painted. It only swaps once the next image has fully
  // decoded, so the current photo stays on screen during navigation.
  const [displayedUrl, setDisplayedUrl] = useState<string | null>(null);
  // True while the painted image is only the low-res grid thumbnail.
  const [showingPlaceholder, setShowingPlaceholder] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [zoom, setZoom] = useState(1);
  // Live preview rotation (degrees clockwise) while the corrected file saves.
  const [previewRotation, setPreviewRotation] = useState(0);
  const [rotating, setRotating] = useState(false);
  // Net degrees tapped but not yet written to storage, plus a guard so only
  // one download/rotate/upload cycle runs at a time (concurrent cycles would
  // each start from the pre-rotation file and clobber each other).
  const pendingRotationRef = useRef(0);
  const rotationRunningRef = useRef(false);
  const mediaWrapRef = useRef<HTMLDivElement>(null);
  // photo.id -> signed URL, so revisiting a neighbour is instant.
  const urlCacheRef = useRef<Map<string, string>>(new Map());
  // photo.id -> decoded <img>, keeps bitmaps warm so swipes paint instantly.
  const decodedRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const [editingCaption, setEditingCaption] = useState(false);
  const [captionDraft, setCaptionDraft] = useState("");

  const [comments, setComments] = useState<PhotoComment[]>([]);
  const [commenters, setCommenters] = useState<Map<string, string>>(new Map());
  const [commentDraft, setCommentDraft] = useState("");
  const [posting, setPosting] = useState(false);
  const commentsEndRef = useRef<HTMLDivElement>(null);

  const goPrev = useCallback(() => {
    if (!canNavigate) return;
    const len = photos!.length;
    onIndexChange!((safeIndex - 1 + len) % len);
  }, [canNavigate, photos, safeIndex, onIndexChange]);
  const goNext = useCallback(() => {
    if (!canNavigate) return;
    const len = photos!.length;
    onIndexChange!((safeIndex + 1) % len);
  }, [canNavigate, photos, safeIndex, onIndexChange]);

  useEffect(() => {
    if (!photo || photo.media_type === "video") return;
    setImgLoaded(false);
    setZoom(1);
    setPreviewRotation(0);
    pendingRotationRef.current = 0;
    // Paint the already-cached grid thumbnail instantly so the lightbox never
    // opens empty while the full-size signed URL is being fetched.
    const cachedFull = urlCacheRef.current.get(photo.id);
    if (!cachedFull) {
      const thumb = thumbUrls?.get(photo.photo_url) ?? thumbUrl;
      if (thumb) { setDisplayedUrl(thumb); setShowingPlaceholder(true); }
    } else {
      setShowingPlaceholder(false);
    }
    if (readOnly) {
      setFullUrl(photo.photo_url);
      return;
    }
    if (cachedFull) {
      setFullUrl(cachedFull);
      return;
    }
    let cancelled = false;
    // Prefer the pre-baked d1200 derivative (CompanyCam model): a plain object
    // fetch with no resize step. Falls back to the transform path when the
    // ladder isn't present (legacy rows / failed generation).
    const folder = photo.photo_url.includes("/")
      ? photo.photo_url.replace(/^location-photos\//, "").split("/")[0]
      : null;
    const photoId = photo.photo_url.split("/").pop()?.replace(/\.[^.]+$/, "");
    if (folder && photoId && !readOnly) {
      const derivPath = `location-photos/${folder}/d1200/${photoId}.jpg`;
      getSignedUrl(derivPath, 3600).then((u) => {
        if (cancelled) return;
        if (u) {
          urlCacheRef.current.set(photo.id, u);
          setFullUrl(u);
          return;
        }
        // No derivative — legacy transform path.
        return getSignedUrl(photo.photo_url, 3600, { width: 1600, height: 1600, quality: 80 }).then((u2) => {
          if (cancelled) return;
          if (u2) urlCacheRef.current.set(photo.id, u2);
          setFullUrl(u2);
        });
      });
      return () => { cancelled = true; };
    }
    getSignedUrl(photo.photo_url, 3600, { width: 1600, height: 1600, quality: 80 }).then((u) => {
      if (cancelled) return;
      if (u) urlCacheRef.current.set(photo.id, u);
      setFullUrl(u);
    });
    return () => { cancelled = true; };
  }, [photo?.id, photo?.photo_url, photo?.media_type, readOnly, thumbUrl, thumbUrls]);

  // Prefetch a window of photos around the current one and keep the decoded
  // bitmaps referenced, so swiping never waits on a network round-trip.
  useEffect(() => {
    if (!hasList || !photos || photos.length < 2) return;
    const len = photos.length;
    const WINDOW = 4;
    const offsets: number[] = [];
    for (let i = 1; i <= WINDOW; i++) { offsets.push(i, -i); }
    const neighbours = offsets.map((o) => photos[(safeIndex + o + len * WINDOW) % len]);
    let cancelled = false;
    (async () => {
      for (const p of neighbours) {
        if (cancelled || !p || p.media_type === "video" || p.id === photo?.id) continue;
        if (decodedRef.current.has(p.id)) continue;
        let url = urlCacheRef.current.get(p.id) || null;
        if (!url) {
          if (readOnly) url = p.photo_url;
          else url = await getSignedUrl(p.photo_url, 3600, { width: 1600, height: 1600, quality: 80 });
          if (cancelled || !url) continue;
          urlCacheRef.current.set(p.id, url);
        }
        const img = new Image();
        img.decoding = "async";
        img.src = url;
        try { await img.decode(); } catch { /* ignore */ }
        if (cancelled) continue;
        // Hold a reference so the browser keeps the decoded bitmap around.
        decodedRef.current.set(p.id, img);
        if (decodedRef.current.size > 24) {
          const oldest = decodedRef.current.keys().next().value as string | undefined;
          if (oldest) decodedRef.current.delete(oldest);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [hasList, photos, safeIndex, photo?.id, readOnly]);

  useEffect(() => {
    if (!photo || readOnly) return;
    setComments([]);
    let cancelled = false;

    (async () => {
      const { data } = await supabase
        .from("photo_comments")
        .select("id, photo_id, user_id, body, created_at")
        .eq("photo_id", photo.id)
        .order("created_at", { ascending: true });
      if (cancelled) return;
      const rows = (data as PhotoComment[]) || [];
      setComments(rows);
      await loadCommenterNames(rows.map((c) => c.user_id));
    })();

    const channel = supabase
      .channel(`photo-comments-${photo.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "photo_comments", filter: `photo_id=eq.${photo.id}` },
        async (payload) => {
          if (payload.eventType === "INSERT") {
            const row = payload.new as PhotoComment;
            setComments((prev) => prev.some((c) => c.id === row.id) ? prev : [...prev, row]);
            await loadCommenterNames([row.user_id]);
          } else if (payload.eventType === "DELETE") {
            setComments((prev) => prev.filter((c) => c.id !== (payload.old as PhotoComment).id));
          } else if (payload.eventType === "UPDATE") {
            const row = payload.new as PhotoComment;
            setComments((prev) => prev.map((c) => c.id === row.id ? row : c));
          }
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [photo?.id, readOnly]);

  useEffect(() => {
    commentsEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [comments.length]);

  useEffect(() => {
    if (!photo || !canNavigate) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); goPrev(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); goNext(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [photo?.id, canNavigate, goPrev, goNext]);

  const swipeStartX = useRef<number | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (!canNavigate) return;
    if (zoom > 1) return;
    swipeStartX.current = e.clientX;
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (swipeStartX.current == null) return;
    const dx = e.clientX - swipeStartX.current;
    swipeStartX.current = null;
    if (Math.abs(dx) < 50) return;
    if (dx > 0) goPrev(); else goNext();
  };

  async function loadCommenterNames(userIds: string[]) {
    const missing = userIds.filter((id) => id && !commenters.has(id));
    if (missing.length === 0) return;
    const { data } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", missing);
    setCommenters((prev) => {
      const next = new Map(prev);
      for (const p of data || []) next.set(p.user_id, p.full_name || "Unknown");
      return next;
    });
  }

  async function setTag(tag: string | null) {
    if (!photo || readOnly) return;
    const { error } = await supabase
      .from("location_photos")
      .update({ category: tag })
      .eq("id", photo.id);
    if (error) {
      toast({ title: "Error", description: "Failed to update tag", variant: "destructive" });
    } else {
      onChanged?.();
    }
  }

  async function saveCaption() {
    if (!photo || readOnly) return;
    const v = captionDraft.trim();
    const { error } = await supabase
      .from("location_photos")
      .update({ caption: v || null })
      .eq("id", photo.id);
    if (error) {
      toast({ title: "Error", description: "Failed to save description", variant: "destructive" });
    } else {
      setEditingCaption(false);
      onChanged?.();
    }
  }

  async function postComment() {
    if (!photo || !user || !commentDraft.trim() || readOnly) return;
    setPosting(true);
    const body = commentDraft.trim();
    setCommentDraft("");
    const { error } = await supabase
      .from("photo_comments")
      .insert({ photo_id: photo.id, user_id: user.id, body });
    setPosting(false);
    if (error) {
      toast({ title: "Error", description: "Failed to post comment", variant: "destructive" });
      setCommentDraft(body);
    }
  }

  async function deleteComment(id: string) {
    if (readOnly) return;
    const { error } = await supabase.from("photo_comments").delete().eq("id", id);
    if (error) toast({ title: "Error", description: error.message, variant: "destructive" });
  }

  async function deletePhoto() {
    if (!photo || readOnly) return;
    if (!confirm("Delete this photo? You can undo this right after.")) return;
    const { error } = await softDeletePhotos([photo.id], photo.uploaded_by ?? null);
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    const deletedId = photo.id;
    sonnerToast.success("Photo deleted", {
      description: "It's kept in trash — nothing is erased.",
      action: {
        label: "Undo",
        onClick: async () => {
          await restorePhotos([deletedId]);
          onChanged?.();
        },
      },
      duration: 10000,
    });
    onChanged?.();
    onClose();
  }

  async function downloadPhoto() {
    if (!photo) return;
    try {
      const url = readOnly ? photo.photo_url : await getSignedUrl(photo.photo_url, 3600);
      if (!url) throw new Error("No URL");
      const res = await fetch(url);
      const downloadedBlob = await res.blob();
      const isPhoto = photo.media_type !== "video";
      const blob = isPhoto
        ? await injectExif(
            downloadedBlob.type ? downloadedBlob : new Blob([downloadedBlob], { type: "image/jpeg" }),
            {
              lat: photo.lat,
              lng: photo.lng,
              takenAt: photo.taken_at ?? photo.created_at,
              caption: photo.caption ?? null,
            },
          )
        : downloadedBlob;
      const name =
        photo.photo_url.split("/").pop()?.split("?")[0] ||
        `photo-${photo.id}.${isPhoto ? "jpg" : "mp4"}`;
      await saveBlob(blob, name);
    } catch {
      toast({ title: "Error", description: "Failed to download", variant: "destructive" });
    }
  }

  function toggleFullscreen() {
    const el = mediaWrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      el.requestFullscreen?.();
    }
  }

  /**
   * Free, client-side rotation: spin the preview instantly, then rewrite the
   * stored file so gallery thumbnails and downloads match.
   */
  function rotatePhoto(degrees: number) {
    if (!photo || readOnly || photo.media_type !== "photo") return;
    // The preview always follows the taps 1:1 and instantly.
    setPreviewRotation((r) => (((r + degrees) % 360) + 360) % 360);
    pendingRotationRef.current = (((pendingRotationRef.current + degrees) % 360) + 360) % 360;
    void drainRotations(photo.id, photo.photo_url);
  }

  /**
   * Applies queued rotations one cycle at a time. Rapid taps collapse into a
   * single net rotation, so the saved file can never drift from the preview.
   */
  async function drainRotations(photoId: string, storedPath: string) {
    if (rotationRunningRef.current) return;
    rotationRunningRef.current = true;
    setRotating(true);
    try {
      while (pendingRotationRef.current % 360 !== 0) {
        const net = pendingRotationRef.current;
        pendingRotationRef.current = 0;
        try {
          await rotateStoredImage(storedPath, net);
        } catch (e: any) {
          // Put the failed rotation back on the preview's books and stop.
          setPreviewRotation((r) => (((r - net) % 360) + 360) % 360);
          toast({ title: "Error", description: e?.message || "Couldn't rotate photo", variant: "destructive" });
          return;
        }
      }
      // Storage now matches what's on screen: re-sign (cache-busted) and drop
      // the CSS preview once the corrected file has been swapped in.
      urlCacheRef.current.delete(photoId);
      decodedRef.current.delete(photoId);
      const fresh = await getSignedUrl(storedPath, 3600, { width: 1600, height: 1600, quality: 80 });
      if (fresh) {
        const busted = `${fresh}${fresh.includes("?") ? "&" : "?"}r=${Date.now()}`;
        urlCacheRef.current.set(photoId, busted);
        const img = new Image();
        img.decoding = "async";
        img.src = busted;
        try { await img.decode(); } catch { /* ignore */ }
        if (pendingRotationRef.current % 360 === 0) {
          setDisplayedUrl(busted);
          setFullUrl(busted);
          setShowingPlaceholder(false);
          setPreviewRotation(0);
        }
      }
      onChanged?.();
    } finally {
      rotationRunningRef.current = false;
      setRotating(false);
      // A tap that landed during the final swap starts a fresh cycle.
      if (pendingRotationRef.current % 360 !== 0) void drainRotations(photoId, storedPath);
    }
  }

  if (!photo) return null;

  const addressLine = location
    ? [location.address, [location.city, location.state].filter(Boolean).join(", "), location.zip]
        .filter(Boolean).join(" • ")
    : null;

  const gridClass = readOnly
    ? "grid grid-cols-1 h-full min-h-0 bg-background"
    : "grid grid-cols-1 grid-rows-[55vh_1fr] md:grid-rows-1 md:grid-cols-[1fr_400px] h-full min-h-0 bg-background";

  return (
    <Dialog open={!!photo} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="p-0 w-screen h-[100dvh] max-w-[100vw] rounded-none overflow-hidden gap-0 md:w-[95vw] md:h-[90vh] md:max-w-[1200px] md:rounded-xl"
      >
        <div className={gridClass}>
          <div
            ref={mediaWrapRef}
            className="relative bg-black flex items-center justify-center overflow-hidden min-h-0 group/media"
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerCancel={() => { swipeStartX.current = null; }}
          >
            {photo.media_type === "photo" && (
              <div className="absolute top-3 left-3 z-20 opacity-100 md:opacity-0 md:group-hover/media:opacity-100 transition-opacity">
                <div className="flex items-center gap-0.5 bg-background/95 backdrop-blur rounded-lg shadow-lg border border-border px-1 py-1">
                  <ToolbarBtn label="Fullscreen" onClick={toggleFullscreen}>
                    <Maximize2 className="h-4 w-4" strokeWidth={2.5} />
                  </ToolbarBtn>
                  <ToolbarBtn label="Zoom out" onClick={() => setZoom((z) => Math.max(1, +(z - 0.25).toFixed(2)))}>
                    <ZoomOut className="h-4 w-4" strokeWidth={2.5} />
                  </ToolbarBtn>
                  <ToolbarBtn label="Zoom in" onClick={() => setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))}>
                    <ZoomIn className="h-4 w-4" strokeWidth={2.5} />
                  </ToolbarBtn>
                  {!readOnly && (
                    <>
                      <ToolbarBtn label="Rotate left" onClick={() => rotatePhoto(-90)}>
                        <RotateCcw className="h-4 w-4" strokeWidth={2.5} />
                      </ToolbarBtn>
                      <ToolbarBtn label="Rotate right" onClick={() => rotatePhoto(90)}>
                        <RotateCw className="h-4 w-4" strokeWidth={2.5} />
                      </ToolbarBtn>
                    </>
                  )}
                  <ToolbarBtn label="Download" onClick={downloadPhoto}>
                    <Download className="h-4 w-4" strokeWidth={2.5} />
                  </ToolbarBtn>
                  {!readOnly && (
                    <ToolbarBtn label="Delete" onClick={deletePhoto} danger>
                      <Trash2 className="h-4 w-4" strokeWidth={2.5} />
                    </ToolbarBtn>
                  )}
                </div>
              </div>
            )}

            {/* Rotation status: kept in the media area (bottom-left) so it can
                never cover the toolbar the way a toast does. */}
            {rotating && (
              <div className="absolute bottom-3 left-3 z-20 flex items-center gap-2 rounded-full bg-background/90 backdrop-blur px-3 py-1.5 text-xs font-medium text-foreground shadow-lg border border-border">
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.5} />
                Saving rotation…
              </div>
            )}

            {canNavigate && (
              <>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); goPrev(); }}
                  aria-label="Previous photo"
                  className="absolute left-3 top-1/2 -translate-y-1/2 z-20 p-2 rounded-full bg-background/70 hover:bg-background text-foreground shadow"
                >
                  <ChevronLeft className="h-5 w-5" strokeWidth={2.5} />
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); goNext(); }}
                  aria-label="Next photo"
                  className="absolute right-3 top-1/2 -translate-y-1/2 z-20 p-2 rounded-full bg-background/70 hover:bg-background text-foreground shadow"
                >
                  <ChevronRight className="h-5 w-5" strokeWidth={2.5} />
                </button>
                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 text-xs px-2 py-1 rounded bg-background/70 text-foreground">
                  {safeIndex + 1} / {photos!.length}
                </div>
              </>
            )}

            {photo.media_type === "video" ? (
              <video
                src={videoUrl}
                className="max-w-full max-h-full"
                controls
                autoPlay
                playsInline
              />
            ) : (
              <>
                {displayedUrl && (
                  <img
                    src={displayedUrl}
                    alt={photo.caption || "Photo"}
                    style={{
                      transform: `rotate(${previewRotation}deg) scale(${zoom})`,
                      transition: "transform 0.15s ease-out",
                      filter: showingPlaceholder ? "blur(6px)" : undefined,
                      cursor: zoom > 1 ? "move" : "default",
                    }}
                    className="relative max-w-full max-h-full object-contain select-none"
                    draggable={false}
                  />
                )}
                {/* Hidden loader: swaps the visible image only once decoded. */}
                {fullUrl && fullUrl !== displayedUrl && (
                  <img
                    key={fullUrl}
                    src={fullUrl}
                    alt=""
                    aria-hidden
                    className="hidden"
                    onLoad={() => { setDisplayedUrl(fullUrl); setShowingPlaceholder(false); setImgLoaded(true); }}
                    onError={() => { setDisplayedUrl(fullUrl); setShowingPlaceholder(false); setImgLoaded(true); }}
                  />
                )}
              </>
            )}

            {readOnly && (
              <button
                onClick={onClose}
                className="absolute top-3 right-3 z-30 p-1.5 rounded-md bg-background/80 hover:bg-background transition-colors"
                aria-label="Close"
              >
                <X className="h-5 w-5" strokeWidth={2.5} />
              </button>
            )}
            {!readOnly && (
              <button
                onClick={onClose}
                className="absolute top-3 right-3 z-30 p-1.5 rounded-md bg-background/80 hover:bg-background transition-colors md:hidden"
                aria-label="Close"
              >
                <X className="h-5 w-5" strokeWidth={2.5} />
              </button>
            )}
          </div>

          {!readOnly && (
          <div className="relative flex flex-col h-full border-l border-border min-h-0">
            <button
              onClick={onClose}
              className="absolute top-3 right-3 z-10 p-1.5 rounded-md hover:bg-muted transition-colors"
              aria-label="Close"
            >
              <X className="h-5 w-5" strokeWidth={2.5} />
            </button>

            <div className="overflow-y-auto flex-1 min-h-0">
              <div className="px-5 pt-5 pb-4">
                <h2 className="text-xl font-bold text-foreground pr-8 leading-tight">
                  {location?.name || "Untitled location"}
                </h2>
                {addressLine && (
                  <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                    <MapPin className="h-3 w-3" strokeWidth={2.5} /> {addressLine}
                  </p>
                )}
                {photo.lat != null && photo.lng != null && (
                  <a
                    href={getNavigationUrl(`${photo.lat},${photo.lng}`)} onClick={(e) => openNavigation(`${photo.lat},${photo.lng}`, e)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-primary hover:underline mt-1 flex items-center gap-1 font-mono"
                  >
                    <MapPin className="h-3 w-3" strokeWidth={2.5} />
                    {photo.lat.toFixed(6)}, {photo.lng.toFixed(6)}
                  </a>
                )}

                <div className="mt-4 flex items-center gap-3">
                  <Avatar className="h-9 w-9">
                    <AvatarFallback className="bg-primary text-primary-foreground text-xs font-semibold">
                      {uploaderInitials}
                    </AvatarFallback>
                  </Avatar>
                  <div>
                    <p className="text-sm font-semibold text-foreground">{uploaderName}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="opacity-60">Taken</span>{" "}
                      {format(parseISO(photo.taken_at || photo.created_at), "MM/dd/yyyy, h:mm a")} {localTimeZone}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <span className="opacity-60">Uploaded</span>{" "}
                      {format(parseISO(photo.created_at), "MM/dd/yyyy, h:mm a")} {localTimeZone}
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex items-center flex-wrap gap-2">
                  {photo.category ? (
                    <Badge variant="secondary" className="gap-1 pr-1">
                      <Tag className="h-3 w-3" strokeWidth={2.5} /> {photo.category}
                      <button
                        onClick={() => setTag(null)}
                        className="ml-1 p-0.5 rounded hover:bg-background/50"
                        aria-label="Remove tag"
                      >
                        <X className="h-3 w-3" strokeWidth={2.5} />
                      </button>
                    </Badge>
                  ) : (
                    <span className="text-xs font-semibold text-primary flex items-center gap-1">
                      <Tag className="h-3.5 w-3.5" strokeWidth={2.5} /> Add Tag
                    </span>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {TAG_OPTIONS.filter((t) => t !== photo.category).map((t) => (
                      <button
                        key={t}
                        onClick={() => setTag(t)}
                        className="text-xs px-2 py-1 rounded-md border border-border hover:bg-muted transition-colors"
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <Separator />

              <div className="px-5 py-4">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-bold text-foreground">Description</h3>
                  {!editingCaption && (
                    <button
                      onClick={() => { setCaptionDraft(photo.caption || ""); setEditingCaption(true); }}
                      className="text-xs font-semibold text-primary hover:underline flex items-center gap-1"
                    >
                      <Pencil className="h-3 w-3" strokeWidth={2.5} /> Edit
                    </button>
                  )}
                </div>
                {editingCaption ? (
                  <div className="space-y-2">
                    <Textarea
                      value={captionDraft}
                      onChange={(e) => setCaptionDraft(e.target.value)}
                      placeholder="Add a description…"
                      rows={3}
                      autoFocus
                    />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setEditingCaption(false)}>Cancel</Button>
                      <Button size="sm" onClick={saveCaption}>
                        <Check className="h-3.5 w-3.5 mr-1" strokeWidth={2.5} /> Save
                      </Button>
                    </div>
                  </div>
                ) : photo.caption ? (
                  <p className="text-sm text-foreground whitespace-pre-wrap">{photo.caption}</p>
                ) : (
                  <p className="text-sm text-muted-foreground italic">No description yet.</p>
                )}
              </div>

              <Separator />

              <div className="px-5 py-4">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2 mb-3">
                  <MessageCircle className="h-4 w-4" strokeWidth={2.5} />
                  Comments
                  {comments.length > 0 && (
                    <span className="text-xs font-normal text-muted-foreground">({comments.length})</span>
                  )}
                </h3>
                {comments.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">No comments yet. Be the first.</p>
                ) : (
                  <ul className="space-y-3">
                    {comments.map((c) => {
                      const name = commenters.get(c.user_id) || "Unknown";
                      const initials = name.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2);
                      const mine = c.user_id === user?.id;
                      return (
                        <li key={c.id} className="flex gap-2.5">
                          <Avatar className="h-7 w-7 shrink-0">
                            <AvatarFallback className="bg-muted text-foreground text-[10px] font-semibold">
                              {initials || "??"}
                            </AvatarFallback>
                          </Avatar>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-baseline gap-2">
                              <span className="text-xs font-semibold text-foreground truncate">{name}</span>
                              <span className="text-[10px] text-muted-foreground">
                                {formatDistanceToNow(parseISO(c.created_at), { addSuffix: true })}
                              </span>
                              {mine && (
                                <button
                                  onClick={() => deleteComment(c.id)}
                                  className="ml-auto text-muted-foreground hover:text-destructive"
                                  aria-label="Delete comment"
                                >
                                  <Trash2 className="h-3 w-3" strokeWidth={2.5} />
                                </button>
                              )}
                            </div>
                            <p className="text-sm text-foreground whitespace-pre-wrap break-words">{c.body}</p>
                          </div>
                        </li>
                      );
                    })}
                    <div ref={commentsEndRef} />
                  </ul>
                )}
              </div>
            </div>

            <div className="border-t border-border p-3 bg-background">
              <form
                onSubmit={(e) => { e.preventDefault(); postComment(); }}
                className="flex gap-2"
              >
                <Input
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  placeholder="Add a comment…"
                  disabled={posting}
                />
                <Button
                  type="submit"
                  size="icon"
                  disabled={!commentDraft.trim() || posting}
                  aria-label="Post comment"
                >
                  <Send className="h-4 w-4" strokeWidth={2.5} />
                </Button>
              </form>
            </div>
          </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}