import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Camera, ImagePlus, Loader2, Image as ImageIcon } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { uploadLocationPhoto } from "@/lib/upload-location-photo";
import { uploadPhotoWithOutbox } from "@/lib/photo-outbox";
import { getSignedUrl } from "@/lib/storage-utils";
import { PhotoLightbox, type LightboxPhoto, type LightboxLocation } from "@/components/PhotoLightbox";
import { captureGeotag } from "@/lib/image-compress";


interface Props {
  requestId: string;
  locationId: string | null;
  location?: LightboxLocation;
}

export function RequestPhotos({ requestId, locationId, location }: Props) {
  // A read-only seat can add no photo (visit_photos refuses its insert), so it
  // is shown the gallery without Camera, Upload or tap-to-add.
  const { user, companyId, isReporter } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());
  const [lightbox, setLightbox] = useState<LightboxPhoto | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number>(0);
  const [videoUrl, setVideoUrl] = useState<string | undefined>();

  

  // This card is this work order's photos: the ones taken on it, the same way
  // JobPhotos shows a job's photos by job_id. location_photos.request_id is the
  // compat view's name for visit_photos.work_order_id.
  //
  // It used to read every photo at the property, keyed on a property id that
  // RequestDetail read from a column work_orders does not have. That id was
  // always null, so the card never showed a single photo and nothing a tech
  // could see is lost by narrowing it; the property's whole history is still on
  // the pool page. A work order with no property shows its photos too.
  //
  // What customers see does not change: both visit reports leave work order
  // photos out of their same-day fallback, as VisitDetail does in the app.
  const { data: allMedia = [] } = useQuery({
    queryKey: ["request-photos", requestId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("location_photos")
        .select("id, photo_url, caption, category, created_at, property_id:property_id, uploaded_by, media_type, taken_at, lat, lng")
        .eq("request_id", requestId)
        // Trashed photos are not part of the work order's gallery -- techs use
        // this screen daily, and a withdrawn photo should not come back on it.
        .is("deleted_at", null)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as LightboxPhoto[];
    },
  });

  const photos = allMedia.filter((p) => (p.media_type as string) !== "audio");

  // Generate signed thumb URLs
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const next = new Map<string, string>();
      await Promise.all(
        photos.map(async (p) => {
          if (thumbs.has(p.photo_url)) {
            next.set(p.photo_url, thumbs.get(p.photo_url)!);
            return;
          }
          const url = await getSignedUrl(p.photo_url, 3600, { width: 300, height: 300, quality: 70 });
          if (url) next.set(p.photo_url, url);
        })
      );
      if (!cancelled) setThumbs(next);
    })();
    return () => { cancelled = true; };
  }, [photos.map((p) => p.id).join(",")]);

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    // Every object path starts with the tenant; storage rejects one without it.
    if (!companyId) {
      toast({ title: "Upload failed", description: "Your account isn't linked to a company yet.", variant: "destructive" });
      return;
    }
    const list = Array.from(files);
    setUploading(list.length);
    const geoP = captureGeotag();
    let ok = 0;
    let queued = 0;
    let lastErr: string | null = null;
    for (const f of list) {
      try {
        const r = await uploadPhotoWithOutbox(f, {
          // The pool (or null): the row's property_id and the storage folder.
          locationId,
          uploadedBy: user?.id ?? null,
          companyId,
          // Without it the photo was saved against no work order, so this
          // card, which reads by work order, could never show it.
          workOrderId: requestId,
        }, geoP);
        if (r.queued) queued++;
        else if (r.ok) ok++;
        else lastErr = r.error?.message || "Upload failed";
      } catch (e: any) {
        lastErr = e?.message || "Upload failed";
      }
      setUploading((n) => n - 1);
    }
    setUploading(0);
    if (queued > 0) {
      toast({
        title: navigator.onLine
          ? `${queued} photo${queued > 1 ? "s" : ""} saved`
          : `${queued} photo${queued > 1 ? "s" : ""} saved offline`,
        description: navigator.onLine
          ? "Uploading in the background — you can keep working."
          : "They'll upload automatically when you're back in range.",
      });
    }
    if (ok === 0 && queued === 0 && lastErr) {
      toast({ title: "Upload failed", description: lastErr, variant: "destructive" });
      return;
    }
    if (ok > 0) {
      const geo = await geoP;
      toast({
        title: `${ok} photo${ok > 1 ? "s" : ""} uploaded`,
        description: lastErr
          ? `Some failed: ${lastErr}`
          : geo
            ? `GPS: ${geo.lat.toFixed(5)}, ${geo.lng.toFixed(5)}`
            : "No GPS — enable Location permission to geotag photos.",
        variant: lastErr ? "destructive" : "default",
      });
      qc.invalidateQueries({ queryKey: ["request-photos", requestId] });
    }
  }

  async function openPhoto(p: LightboxPhoto) {
    setLightbox(p);
    const idx = photos.findIndex((x) => x.id === p.id);
    setLightboxIndex(idx >= 0 ? idx : 0);
    if (p.media_type === "video") {
      const u = await getSignedUrl(p.photo_url);
      setVideoUrl(u ?? undefined);
    } else {
      setVideoUrl(undefined);
    }
  }

  return (
    <Card className="rounded-2xl">
      <CardContent className="p-3 md:p-4">
        <div className="flex items-center justify-between gap-2 mb-2">
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5 min-w-0">
            <ImageIcon className="h-3.5 w-3.5" strokeWidth={2.5} />
            Photos
            {photos.length > 0 && (
              <span className="font-normal">({photos.length})</span>
            )}
          </h2>
          {!isReporter && (
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              size="sm"
              variant="outline"
              onClick={() => cameraInputRef.current?.click()}
              disabled={!!uploading}
              className="md:hidden h-8 px-2.5"
            >
              <Camera className="h-4 w-4 mr-1" strokeWidth={2.5} />
              Camera
            </Button>
            <Button
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={!!uploading}
              className="h-8 px-2.5"
            >
              {uploading ? (
                <><Loader2 className="h-4 w-4 mr-1 animate-spin" /> Uploading…</>
              ) : (
                <><ImagePlus className="h-4 w-4 mr-1" strokeWidth={2.5} /> Upload</>
              )}
            </Button>
          </div>
          )}
        </div>

        {!isReporter && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*"
              multiple
              className="hidden"
              onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }}
            />
          </>
        )}

        {photos.length === 0 && isReporter ? (
          <p className="py-3 text-center text-xs text-muted-foreground">No photos yet.</p>
        ) : photos.length === 0 ? (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full border border-dashed border-border rounded-lg py-3 text-center text-xs text-muted-foreground hover:bg-muted/50 transition-colors"
          >
            No photos yet — tap to add
          </button>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2">
            {photos.map((p) => {
              const url = thumbs.get(p.photo_url);
              return (
                <button
                  key={p.id}
                  onClick={() => openPhoto(p)}
                  className="relative aspect-square bg-muted rounded-md overflow-hidden group hover:ring-2 hover:ring-primary transition-all"
                >
                  {url ? (
                    <img src={url} alt={p.caption || "Photo"} className="w-full h-full object-cover" loading="lazy" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center">
                      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                    </div>
                  )}
                  {p.media_type === "video" && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                      <div className="w-0 h-0 border-y-[8px] border-y-transparent border-l-[12px] border-l-white ml-1" />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <PhotoLightbox
          photos={lightbox ? photos : undefined}
          index={lightboxIndex}
          onIndexChange={(i) => {
            const next = photos[i];
            if (next) openPhoto(next);
          }}
          photo={lightbox}
          onClose={() => setLightbox(null)}
          location={location}
          uploaderName=""
          uploaderInitials="?"
          videoUrl={videoUrl}
          onChanged={() => qc.invalidateQueries({ queryKey: ["request-photos", requestId] })}
        />
      </CardContent>
    </Card>
  );
}