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
  const { user, companyId } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());
  const [lightbox, setLightbox] = useState<LightboxPhoto | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number>(0);
  const [videoUrl, setVideoUrl] = useState<string | undefined>();

  

  // Photos are scoped to the work order's PROPERTY, not the work order itself.
  //
  // The previous comment here claimed no such column existed. It did, and still
  // does -- visit_photos.work_order_id, surfaced as location_photos.request_id
  // (the compat view keeps the old name). So this is a deliberate-looking choice
  // resting on a false premise: every photo ever taken at the property is shown,
  // not the ones belonging to this job, which on a long-standing account means
  // hundreds of unrelated images.
  //
  // Left as-is rather than changed here: narrowing it alters what techs see on
  // a screen they use daily, which is a product call, not a rename cleanup.
  // `location_id` is a select alias over property_id purely to satisfy
  // LightboxPhoto, which is shared with call sites outside this file.
  const { data: allMedia = [] } = useQuery({
    queryKey: ["request-photos", requestId, locationId],
    queryFn: async () => {
      if (!locationId) return [] as LightboxPhoto[];
      const { data, error } = await supabase
        .from("location_photos")
        .select("id, photo_url, caption, category, created_at, property_id:property_id, uploaded_by, media_type, taken_at, lat, lng")
        .eq("property_id", locationId)
        // Trashed photos are not part of the work order's gallery. The comment
        // above is about how WIDE this read is (whole property, not this job);
        // that stays a product call, but a withdrawn photo should not be in it
        // either way -- techs use this screen daily.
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
          locationId,
          uploadedBy: user?.id ?? null,
          companyId,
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
        </div>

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

        {photos.length === 0 ? (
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