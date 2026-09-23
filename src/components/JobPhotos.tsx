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
import QueryErrorState from "@/components/patterns/QueryErrorState";

interface Props {
  jobId: string;
  locationId: string | null;
  location?: LightboxLocation;
}

export function JobPhotos({ jobId, locationId, location }: Props) {
  // A read-only seat can add no photo (visit_photos refuses its insert), so it
  // is shown the gallery without Camera or Upload.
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

  const {
    data: photos = [],
    isPending: photosLoading,
    isError: photosFailed,
    error: photosError,
    refetch: refetchPhotos,
  } = useQuery({
    queryKey: ["job-photos", jobId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("location_photos")
        // `property_id` is a select alias over the real property_id column,
        // kept only because LightboxPhoto is shared with other call sites.
        .select("id, photo_url, caption, category, created_at, property_id:property_id, uploaded_by, media_type, taken_at, lat, lng")
        .eq("job_id", jobId)
        // Trashed photos are not part of the job's gallery. Without this they
        // are shown to everyone who opens the job, and the lightbox they open
        // from here can then retag and recaption them.
        .is("deleted_at", null)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as LightboxPhoto[];
    },
  });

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
    let dupes = 0;
    let lastErr: string | null = null;
    for (const f of list) {
      try {
        const r = await uploadPhotoWithOutbox(f, {
          locationId,
          uploadedBy: user?.id ?? null,
          companyId,
          jobId,
        }, geoP);
        if (r.duplicate) dupes++;
        else if (r.queued) queued++;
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
    if (dupes > 0) {
      toast({
        title: `${dupes} duplicate photo${dupes > 1 ? "s" : ""} skipped`,
        description: "Those exact photos are already saved here.",
      });
    }
    if (ok === 0 && queued === 0 && dupes === 0 && lastErr) {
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
      qc.invalidateQueries({ queryKey: ["job-photos", jobId] });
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
    <Card>
      <CardContent className="p-4 md:p-6">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-base font-bold text-foreground flex items-center gap-2">
              <ImageIcon className="h-4 w-4" strokeWidth={2.5} />
              Photos
              {!photosFailed && photos.length > 0 && (
                <span className="text-xs font-normal text-muted-foreground">({photos.length})</span>
              )}
            </h2>
            {!isReporter && <p className="text-xs text-muted-foreground mt-0.5">Attach photos to this job.</p>}
          </div>
          {!isReporter && (
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => cameraInputRef.current?.click()}
              disabled={!!uploading}
              className="md:hidden"
            >
              <Camera className="h-4 w-4 mr-1.5" strokeWidth={2.5} />
              Camera
            </Button>
            <Button
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={!!uploading}
            >
              {uploading ? (
                <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> Uploading…</>
              ) : (
                <><ImagePlus className="h-4 w-4 mr-1.5" strokeWidth={2.5} /> Upload</>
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

        {/* A failed read must not look like an empty gallery, or staff conclude
            no photos were taken. Uploads stay enabled: they do not need it. */}
        {photosFailed ? (
          <QueryErrorState
            variant="inline"
            title="Couldn't load photos"
            error={photosError}
            onRetry={() => void refetchPhotos()}
          />
        ) : photosLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : photos.length === 0 ? (
          <div className="border-2 border-dashed border-border rounded-lg p-8 text-center">
            <ImageIcon className="h-8 w-8 text-muted-foreground mx-auto mb-2" strokeWidth={2} />
            <p className="text-sm text-muted-foreground">No photos yet.</p>
            {!isReporter && (
              <p className="text-xs text-muted-foreground mt-0.5">Upload from your device or take one with your camera.</p>
            )}
          </div>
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
          onChanged={() => qc.invalidateQueries({ queryKey: ["job-photos", jobId] })}
        />
      </CardContent>
    </Card>
  );
}