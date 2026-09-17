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
  RotateCcw, RotateCw, Loader2, PlusCircle, CheckSquare,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { toast as sonnerToast } from "sonner";
import { softDeletePhotos, restorePhotos } from "@/lib/photo-trash";
import { useAuth } from "@/hooks/useAuth";
import { injectExif } from "@/lib/exif";
import { rotateStoredImage } from "@/lib/rotate-image";
import { saveBlob } from "@/lib/save-file";
import { PHOTO_TAGS, normalizePhotoPhase, photoPhaseLabel } from "@/lib/photo-tags";

export interface LightboxPhoto {
  id: string;
  photo_url: string;
  caption: string | null;
  category: string | null;
  created_at: string;
  // Named for the normalized column (location_photos exposes property_id like
  // every other view). Optional: the lightbox never reads it, so callers that
  // do not have it to hand should not be forced to invent one.
  property_id?: string | null;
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

// The one tag list (src/lib/photo-tags.ts): values are stored, labels shown.
// This used to be a private list of title-cased labels written straight into
// the column, which the CHECK on visit_photos.phase refused every time.
const TAG_OPTIONS = PHOTO_TAGS;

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
      const { data, error } = await supabase
        .from("photo_comments")
        .select("id, photo_id, user_id, body, created_at")
        .eq("photo_id", photo.id)
        .order("created_at", { ascending: true });
      if (cancelled) return;
      if (error) {
        // Without this the thread rendered EMPTY on a failed read, which is
        // exactly what a photo with no comments looks like. Say so instead:
        // "no comments" and "we could not load the comments" are different
        // facts and the reader cannot tell them apart from a blank panel.
        toast({ title: "Comments unavailable", description: error.message, variant: "destructive" });
        return;
      }
      const rows = (data as PhotoComment[]) || [];
      setComments(rows);
      await loadCommenterNames(rows.map((c) => c.user_id));
    })();

    // Posting and deleting update `comments` directly. This used to lean on a
    // postgres_changes subscription to render even your own comment, but
    // photo_comments was never added to the supabase_realtime publication, so
    // that event never arrived and a posted comment simply vanished until the
    // lightbox was reopened. Publishing the table for a thread only two people
    // ever read is not worth the WAL it would put through the poller.
    return () => {
      cancelled = true;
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
    const { data, error } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", missing);
    // A failed lookup leaves every author reading "Unknown", which is also what
    // a genuinely missing profile row looks like. Nothing is deleted or
    // subtracted here, so the comments still render -- but the failure gets a
    // name in the console instead of being indistinguishable from real data.
    if (error) {
      console.error("PhotoLightbox: commenter name lookup failed", error);
      return;
    }
    setCommenters((prev) => {
      const next = new Map(prev);
      for (const p of data || []) next.set(p.user_id, p.full_name || "Unknown");
      return next;
    });
  }

  async function setTag(tag: string | null) {
    if (!photo || readOnly) return;
    const { data, error } = await supabase
      .from("location_photos")
      .update({ category: normalizePhotoPhase(tag) })
      .eq("id", photo.id)
      // The lightbox is opened from whatever feed the caller passed in. If that
      // feed leaked a trashed photo, this would write to a row the operator
      // believes is gone -- so refuse it here as well, rather than trusting
      // every present and future caller to have fenced its own query.
      .is("deleted_at", null)
      // `.select()` is what makes the fence observable. A filtered-out UPDATE
      // is a SUCCESS in Postgres -- {data: [], error: null} -- so without this
      // the tag would appear to save and simply not be there on reload.
      .select("id");
    if (error) {
      toast({ title: "Error", description: "Failed to update tag", variant: "destructive" });
    } else if (!data || data.length === 0) {
      toast({
        title: "Photo is in the trash",
        description: "It has to be restored before its tag can be changed.",
        variant: "destructive",
      });
      onChanged?.();
    } else {
      onChanged?.();
    }
  }

  async function saveCaption() {
    if (!photo || readOnly) return;
    const v = captionDraft.trim();
    const { data, error } = await supabase
      .from("location_photos")
      .update({ caption: v || null })
      .eq("id", photo.id)
      // Same reasoning as setTag above: do not caption a trashed photo, and
      // `.select()` so the filtered-out write is not mistaken for a saved one.
      .is("deleted_at", null)
      .select("id");
    if (error) {
      toast({ title: "Error", description: "Failed to save description", variant: "destructive" });
    } else if (!data || data.length === 0) {
      toast({
        title: "Photo is in the trash",
        description: "It has to be restored before its description can be changed.",
        variant: "destructive",
      });
      onChanged?.();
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
    // Take the row back from the insert so the thread can show it immediately —
    // id and created_at are server-assigned and the list is ordered by them.
    const { data, error } = await supabase
      .from("photo_comments")
      .insert({ photo_id: photo.id, user_id: user.id, body })
      .select("id, photo_id, user_id, body, created_at")
      .single();
    setPosting(false);
    if (error || !data) {
      toast({ title: "Error", description: "Failed to post comment", variant: "destructive" });
      setCommentDraft(body);
      return;
    }
    const row = data as PhotoComment;
    setComments((prev) => (prev.some((c) => c.id === row.id) ? prev : [...prev, row]));
    await loadCommenterNames([row.user_id]);
  }

  async function deleteComment(id: string) {
    if (readOnly) return;
    // A delete that RLS refuses matches no rows and returns no error, so ask for
    // the deleted row back and treat none as a refusal.
    const { data, error } = await supabase.from("photo_comments").delete().eq("id", id).select("id");
    if (error) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
      return;
    }
    if (!data?.length) {
      toast({ title: "Comment not deleted", description: "You can only delete your own comments.", variant: "destructive" });
      return;
    }
    setComments((prev) => prev.filter((c) => c.id !== id));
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
    : "grid grid-cols-1 grid-rows-[55vh_1fr] md:grid-rows-1 md:grid-cols-[1fr_380px] h-full min-h-0 bg-background";

  return (
    <Dialog open={!!photo} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="p-0 w-screen h-[100dvh] max-w-[100vw] rounded-none overflow-hidden gap-0 md:w-[96vw] md:h-[92vh] md:max-w-[1400px] md:rounded-2xl border-border shadow-2xl"
      >
        <div className={gridClass}>
          <div
            ref={mediaWrapRef}
            className="relative bg-slate-950 flex items-center justify-center overflow-hidden min-h-0 group/media"
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerCancel={() => { swipeStartX.current = null; }}
          >
            {photo.media_type === "photo" && (
              <div className="absolute top-4 left-4 z-20 opacity-100 md:opacity-0 md:group-hover/media:opacity-100 transition-opacity">
                <div className="flex items-center gap-1 bg-slate-900/90 backdrop-blur rounded-full shadow-2xl border border-white/10 px-2 py-1 text-white/80">
                  <ToolbarBtn label="Rotate left" onClick={() => rotatePhoto(-90)}>
                    <RotateCcw className="h-4 w-4 text-white/90" strokeWidth={2.2} />
                  </ToolbarBtn>
                  <ToolbarBtn label="Rotate right" onClick={() => rotatePhoto(90)}>
                    <RotateCw className="h-4 w-4 text-white/90" strokeWidth={2.2} />
                  </ToolbarBtn>
                  <div className="w-px h-3.5 bg-white/20 mx-0.5" />
                  <ToolbarBtn label="Zoom in" onClick={() => setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))}>
                    <ZoomIn className="h-4 w-4 text-white/90" strokeWidth={2.2} />
                  </ToolbarBtn>
                  <ToolbarBtn label="Zoom out" onClick={() => setZoom((z) => Math.max(1, +(z - 0.25).toFixed(2)))}>
                    <ZoomOut className="h-4 w-4 text-white/90" strokeWidth={2.2} />
                  </ToolbarBtn>
                  <ToolbarBtn label="Fullscreen" onClick={toggleFullscreen}>
                    <Maximize2 className="h-4 w-4 text-white/90" strokeWidth={2.2} />
                  </ToolbarBtn>
                  <div className="w-px h-3.5 bg-white/20 mx-0.5" />
                  <ToolbarBtn label="Download" onClick={downloadPhoto}>
                    <Download className="h-4 w-4 text-white/90" strokeWidth={2.2} />
                  </ToolbarBtn>
                  {!readOnly && (
                    <ToolbarBtn label="Delete" onClick={deletePhoto} danger>
                      <Trash2 className="h-4 w-4 text-rose-400" strokeWidth={2.2} />
                    </ToolbarBtn>
                  )}
                </div>
              </div>
            )}

            {/* Rotation status */}
            {rotating && (
              <div className="absolute bottom-4 left-4 z-20 flex items-center gap-2 rounded-full bg-slate-900/90 backdrop-blur px-3 py-1.5 text-xs font-medium text-white shadow-lg border border-white/10">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" strokeWidth={2.5} />
                Saving rotation…
              </div>
            )}

            {canNavigate && (
              <>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); goPrev(); }}
                  aria-label="Previous photo"
                  className="absolute left-4 top-1/2 -translate-y-1/2 z-20 h-10 w-10 rounded-full bg-white/10 hover:bg-white/25 text-white flex items-center justify-center shadow-lg backdrop-blur transition-all"
                >
                  <ChevronLeft className="h-6 w-6" strokeWidth={2.5} />
                </button>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); goNext(); }}
                  aria-label="Next photo"
                  className="absolute right-4 top-1/2 -translate-y-1/2 z-20 h-10 w-10 rounded-full bg-white/10 hover:bg-white/25 text-white flex items-center justify-center shadow-lg backdrop-blur transition-all"
                >
                  <ChevronRight className="h-6 w-6" strokeWidth={2.5} />
                </button>
                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 text-xs font-medium px-2.5 py-1 rounded-full bg-slate-900/80 backdrop-blur border border-white/10 text-white/90">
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
                className="absolute top-4 right-4 z-30 p-1.5 rounded-full bg-black/60 text-white hover:bg-black/80 transition-colors"
                aria-label="Close"
              >
                <X className="h-5 w-5" strokeWidth={2.5} />
              </button>
            )}
            {!readOnly && (
              <button
                onClick={onClose}
                className="absolute top-4 right-4 z-30 p-1.5 rounded-full bg-black/60 text-white hover:bg-black/80 transition-colors md:hidden"
                aria-label="Close"
              >
                <X className="h-5 w-5" strokeWidth={2.5} />
              </button>
            )}
          </div>

          {!readOnly && (
          <div className="relative flex flex-col h-full bg-card border-l border-border min-h-0 justify-between shadow-lg">
            
            {/* Scrollable Inspector Body */}
            <div className="overflow-y-auto flex-1 min-h-0 p-5 space-y-5">
              
              {/* Header: Location & Close Button */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h2 className="text-lg font-bold text-foreground leading-snug truncate">
                    {location?.name || "Untitled location"}
                  </h2>
                  {addressLine && (
                    <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1 truncate">
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={2.2} />
                      <span className="truncate">{addressLine}</span>
                    </p>
                  )}
                  {photo.lat != null && photo.lng != null && (
                    <a
                      href={getNavigationUrl(`${photo.lat},${photo.lng}`)}
                      onClick={(e) => openNavigation(`${photo.lat},${photo.lng}`, e)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-primary hover:underline mt-1 inline-flex items-center gap-1 font-mono"
                    >
                      <MapPin className="h-3 w-3" strokeWidth={2.5} />
                      {photo.lat.toFixed(6)}, {photo.lng.toFixed(6)}
                    </a>
                  )}
                </div>

                <button
                  onClick={onClose}
                  className="text-muted-foreground hover:text-foreground p-1.5 rounded-lg hover:bg-muted transition-colors shrink-0"
                  aria-label="Close"
                >
                  <X className="h-5 w-5" strokeWidth={2.5} />
                </button>
              </div>

              {/* Uploader Card */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-muted/60 border border-border/80">
                <div className="flex items-center gap-2.5">
                  <Avatar className="h-8 w-8">
                    <AvatarFallback className="bg-primary text-primary-foreground text-xs font-bold">
                      {uploaderInitials}
                    </AvatarFallback>
                  </Avatar>
                  <div className="leading-tight">
                    <p className="text-xs font-bold text-foreground">{uploaderName}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {format(parseISO(photo.taken_at || photo.created_at), "MM/dd/yyyy, h:mm a")} {localTimeZone}
                    </p>
                  </div>
                </div>
              </div>

              {/* Tags Section */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1">
                    <Tag className="h-3.5 w-3.5 text-primary" strokeWidth={2.2} />
                    Tags
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {photo.category && (
                    <Badge variant="default" className="gap-1 pr-1 bg-primary text-primary-foreground font-semibold text-xs">
                      {photoPhaseLabel(photo.category)}
                      <button
                        onClick={() => setTag(null)}
                        className="ml-0.5 p-0.5 rounded hover:bg-primary-foreground/20"
                        aria-label="Remove tag"
                      >
                        <X className="h-3 w-3" strokeWidth={2.5} />
                      </button>
                    </Badge>
                  )}
                  {TAG_OPTIONS.filter((t) => t.value !== normalizePhotoPhase(photo.category)).map((t) => (
                    <button
                      key={t.value}
                      onClick={() => setTag(t.value)}
                      className="text-xs px-2.5 py-1 rounded-lg border border-border bg-card hover:bg-muted font-medium transition-colors text-muted-foreground hover:text-foreground"
                    >
                      + {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Tasks Section (CompanyCam style) */}
              <div className="pt-2 border-t border-border/60">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1">
                    <CheckSquare className="h-3.5 w-3.5 text-primary" strokeWidth={2.2} />
                    Tasks
                  </span>
                  <button
                    type="button"
                    onClick={() => toast({ title: "Tasks", description: "Attach task to location" })}
                    className="text-xs font-bold text-primary hover:underline inline-flex items-center gap-1"
                  >
                    <PlusCircle className="h-3.5 w-3.5" />
                    New Task
                  </button>
                </div>
                <div className="text-xs text-muted-foreground italic bg-muted/40 p-2.5 rounded-lg border border-dashed border-border text-center">
                  No tasks attached to this photo.
                </div>
              </div>

              {/* Description Section */}
              <div className="pt-2 border-t border-border/60">
                <div className="flex items-center justify-between mb-1.5">
                  <h3 className="text-xs font-bold text-foreground">Description</h3>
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
                      className="text-xs"
                      autoFocus
                    />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setEditingCaption(false)}>Cancel</Button>
                      <Button size="sm" className="h-7 text-xs" onClick={saveCaption}>
                        <Check className="h-3.5 w-3.5 mr-1" strokeWidth={2.5} /> Save
                      </Button>
                    </div>
                  </div>
                ) : photo.caption ? (
                  <p className="text-xs text-foreground bg-muted/50 p-2.5 rounded-lg border border-border whitespace-pre-wrap">{photo.caption}</p>
                ) : (
                  <p className="text-xs text-muted-foreground italic">No description yet.</p>
                )}
              </div>

              {/* Comments Section */}
              <div className="pt-2 border-t border-border/60">
                <h3 className="text-xs font-bold text-foreground flex items-center gap-1.5 mb-2.5">
                  <MessageCircle className="h-3.5 w-3.5 text-primary" strokeWidth={2.2} />
                  Comments
                  {comments.length > 0 && (
                    <span className="text-xs font-normal text-muted-foreground">({comments.length})</span>
                  )}
                </h3>
                {comments.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">No comments yet.</p>
                ) : (
                  <ul className="space-y-3">
                    {comments.map((c) => {
                      const name = commenters.get(c.user_id) || "Unknown";
                      const initials = name.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2);
                      const mine = c.user_id === user?.id;
                      return (
                        <li key={c.id} className="flex gap-2">
                          <Avatar className="h-6 w-6 shrink-0 mt-0.5">
                            <AvatarFallback className="bg-primary/10 text-primary text-[9px] font-bold">
                              {initials || "??"}
                            </AvatarFallback>
                          </Avatar>
                          <div className="flex-1 min-w-0 bg-muted/40 p-2 rounded-lg border border-border/50">
                            <div className="flex items-baseline gap-2">
                              <span className="text-[11px] font-bold text-foreground truncate">{name}</span>
                              <span className="text-[9px] text-muted-foreground">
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
                            <p className="text-xs text-foreground whitespace-pre-wrap break-words mt-0.5">{c.body}</p>
                          </div>
                        </li>
                      );
                    })}
                    <div ref={commentsEndRef} />
                  </ul>
                )}
              </div>

            </div>

            {/* Bottom Sticky Comment Input */}
            <div className="border-t border-border p-3 bg-muted/30">
              <form
                onSubmit={(e) => { e.preventDefault(); postComment(); }}
                className="flex gap-2"
              >
                <Input
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  placeholder="Add a comment… (@ to mention)"
                  className="h-8 text-xs bg-background"
                  disabled={posting}
                />
                <Button
                  type="submit"
                  size="sm"
                  className="h-8 px-3 text-xs font-bold gap-1"
                  disabled={!commentDraft.trim() || posting}
                  aria-label="Post comment"
                >
                  <Send className="h-3.5 w-3.5" strokeWidth={2.5} />
                  Post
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