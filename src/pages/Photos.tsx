import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { StorageImage } from "@/components/StorageImage";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchRouteTechs } from "@/lib/route-techs";
import { getSignedUrl, removeStoredPaths } from "@/lib/storage-utils";
import { resolveSignedUrls, getCachedSignedUrl } from "@/lib/signed-url-cache";
import { fetchThumbViaCache, transformKeyOf, cacheStorageAvailable, purgeCachedThumbs } from "@/lib/thumb-cache";
import { format, parseISO } from "date-fns";
import { Tag, Calendar, X, Check, Download, Trash2, Search, ChevronsUpDown, Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar as CalendarPicker } from "@/components/ui/calendar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { toast } from "sonner";
import { PhotoLightbox } from "@/components/PhotoLightbox";
import { injectExif } from "@/lib/exif";
import { useAuth } from "@/hooks/useAuth";
import { softDeletePhotos, restorePhotos } from "@/lib/photo-trash";
import { PhotoCaptureBar } from "@/components/PhotoCaptureBar";

interface Photo {
  id: string;
  photo_url: string;
  caption: string | null;
  category: string | null;
  created_at: string;
  location_id: string;
  uploaded_by: string | null;
  media_type: "photo" | "video";
  job_id: string | null;
  taken_at: string | null;
  lat: number | null;
  lng: number | null;
  /** True when d320/d1200 pre-baked derivatives exist for this row. */
  derivatives_ready?: boolean;
}

interface Profile {
  user_id: string;
  full_name: string;
}

interface Location {
  id: string;
  name: string;
  customer_id: string;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

interface Customer {
  id: string;
  name: string;
}

interface Job {
  id: string;
  title: string;
  job_number: number;
}

const TAG_OPTIONS = ["Before & After", "Equipment", "Water Condition", "Repair", "General", "Issue"];

async function prepareDownloadBlob(photo: Photo, blob: Blob): Promise<Blob> {
  if (photo.media_type === "video") return blob;
  const jpegBlob = blob.type ? blob : new Blob([blob], { type: "image/jpeg" });
  return injectExif(jpegBlob, {
    lat: photo.lat,
    lng: photo.lng,
    takenAt: photo.taken_at ?? photo.created_at,
    caption: photo.caption ?? null,
  });
}

function downloadExtension(photo: Photo, blob: Blob): string {
  if (photo.media_type === "video") {
    if (blob.type.includes("quicktime")) return "mov";
    if (blob.type.includes("webm")) return "webm";
    return "mp4";
  }
  return "jpg";
}

export default function Photos() {
  const queryClient = useQueryClient();
  const { user, isAdmin, isManager } = useAuth();
  // Techs (and other non-admin roles) only ever see their own uploads.
  const ownUploadsOnly = !isAdmin && !isManager;
  const scopedUserId = ownUploadsOnly ? user?.id ?? null : null;
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Filters
  const [startDate, setStartDate] = useState<Date | undefined>();
  const [endDate, setEndDate] = useState<Date | undefined>();
  const [selectedPool, setSelectedPool] = useState<string>("all");
  const [selectedUser, setSelectedUser] = useState<string>("all");
  const [selectedTag, setSelectedTag] = useState<string>("all");
  const [selectedCustomer, setSelectedCustomer] = useState<string>("all");

  // Combobox open states
  const [poolsOpen, setPoolsOpen] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const [jobOpen, setJobOpen] = useState(false);
  const [selectedJob, setSelectedJob] = useState<string>("all");

  // Tag assignment dialog
  const [tagDialogPhoto, setTagDialogPhoto] = useState<Photo | null>(null);
  const [bulkTagDialog, setBulkTagDialog] = useState(false);

  // Lightbox
  const [lightboxPhoto, setLightboxPhoto] = useState<Photo | null>(null);
  const [lightboxPhotos, setLightboxPhotos] = useState<Photo[] | null>(null);

  // Tile density. Compact = smaller thumbnails (fewer bytes, faster grid).
  const [compact, setCompact] = useState(true);
  const thumbSize = compact ? 200 : 300;
  const thumbOpts = useMemo(
    () => ({ width: thumbSize, height: thumbSize, quality: compact ? 55 : 60 }),
    [thumbSize, compact]
  );

  // Lookup data (profiles / locations / customers) is small and stable —
  // load once, cache aggressively. Photos use keyset pagination below.
  const { data: lookupData } = useQuery({
    queryKey: ["photos-lookups"],
    queryFn: async () => {
      const [profilesRes, locationsRes, customersRes, jobsRes, requestsRes] = await Promise.all([
        fetchRouteTechs().then((rows) => ({ data: rows })),
        supabase.from("locations").select("id, name, customer_id, address, city, state, zip"),
        supabase.from("customers").select("id, name"),
        supabase.from("jobs").select("id, title, job_number").is("deleted_at", null).order("job_number", { ascending: false }),
        supabase
          .from("requests")
          .select("id, title, request_type")
          .not("status", "in", "(converted,archived)")
          .order("created_at", { ascending: false })
          .limit(200),
      ]);
      return {
        profiles: (profilesRes.data || []) as Profile[],
        locations: (locationsRes.data || []) as Location[],
        customers: (customersRes.data || []) as Customer[],
        jobs: (jobsRes.data || []) as Job[],
        requests: (requestsRes.data || []) as { id: string; title: string | null; request_type: string | null }[],
      };
    },
    staleTime: 10 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
  });

  const profiles = lookupData?.profiles ?? [];
  const locations = lookupData?.locations ?? [];
  const customers = lookupData?.customers ?? [];
  const jobs = lookupData?.jobs ?? [];

  // Location ids belonging to the selected customer (server-side filter input).
  const customerLocationIdList = useMemo(() => {
    if (selectedCustomer === "all") return null;
    return locations.filter((l) => l.customer_id === selectedCustomer).map((l) => l.id);
  }, [selectedCustomer, locations]);

  // Keyset-paginated photo feed. Each page is 60 rows ordered by created_at
  // desc; the cursor is the last row's created_at — stays O(1) at 100k+ rows.
  // IMPORTANT: every filter is applied server-side. Filtering only the loaded
  // pages made narrow filters (e.g. one tech) look empty when their photos
  // lived deeper in the feed.
  const PAGE_SIZE = 60;
  const startIso = startDate ? new Date(new Date(startDate).setHours(0, 0, 0, 0)).toISOString() : null;
  const endIso = endDate ? new Date(new Date(endDate).setHours(23, 59, 59, 999)).toISOString() : null;
  const {
    data: photoPages,
    isLoading: loading,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: [
      "photos-feed",
      scopedUserId ?? "all",
      startIso,
      endIso,
      selectedPool,
      selectedUser,
      selectedTag,
      selectedJob,
      customerLocationIdList?.join(",") ?? "all",
    ],
    initialPageParam: null as { created_at: string; id: string } | null,
    queryFn: async ({ pageParam }) => {
      let q = supabase
        .from("location_photos")
        .select("id, photo_url, caption, category, created_at, location_id, uploaded_by, media_type, job_id, taken_at, lat, lng, derivatives_ready")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(PAGE_SIZE);
      if (scopedUserId) q = q.eq("uploaded_by", scopedUserId);
      else if (selectedUser !== "all") q = q.eq("uploaded_by", selectedUser);
      // Date filters match the CAPTURE date (taken_at), falling back to
      // created_at for legacy rows without it. Filtering on upload time made
      // photos taken in the field one day and uploaded the next impossible to
      // find on the day they were actually taken.
      if (startIso || endIso) {
        const takenParts: string[] = [];
        const createdParts: string[] = ["taken_at.is.null"];
        if (startIso) { takenParts.push(`taken_at.gte.${startIso}`); createdParts.push(`created_at.gte.${startIso}`); }
        if (endIso) { takenParts.push(`taken_at.lte.${endIso}`); createdParts.push(`created_at.lte.${endIso}`); }
        q = q.or(`and(${takenParts.join(",")}),and(${createdParts.join(",")})`);
      }
      if (selectedPool === "unassigned") q = q.is("location_id", null);
      else if (selectedPool !== "all") q = q.eq("location_id", selectedPool);
      if (selectedJob !== "all") q = q.eq("job_id", selectedJob);
      if (selectedTag !== "all") q = q.eq("category", selectedTag);
      if (customerLocationIdList) {
        if (customerLocationIdList.length === 0) return [] as Photo[];
        q = q.in("location_id", customerLocationIdList);
      }
      // Keyset cursor on (created_at, id). Using created_at alone silently
      // dropped rows whenever two photos shared the exact same timestamp
      // (bulk uploads), because `.lt(created_at)` skipped the whole tie group.
      if (pageParam) {
        q = q.or(
          `created_at.lt.${pageParam.created_at},and(created_at.eq.${pageParam.created_at},id.lt.${pageParam.id})`,
        );
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data || []) as Photo[];
    },
    getNextPageParam: (last) => {
      if (last.length < PAGE_SIZE) return undefined;
      const tail = last[last.length - 1];
      return { created_at: tail.created_at, id: tail.id };
    },
    staleTime: 2 * 60 * 1000,
    gcTime: 10 * 60 * 1000,
  });

  // Dedupe by id: a photo uploaded while paging can shift page boundaries and
  // otherwise appear twice (duplicate React keys + double-counted selections).
  const photos = useMemo(() => {
    const seen = new Set<string>();
    const out: Photo[] = [];
    for (const p of photoPages?.pages.flat() ?? []) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
    return out;
  }, [photoPages]);

  const invalidatePhotos = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["photos-feed"] });
  }, [queryClient]);

  // O(1) profile lookup map
  const profileMap = useMemo(() => {
    const map = new Map<string, Profile>();
    for (const p of profiles) map.set(p.user_id, p);
    return map;
  }, [profiles]);

  // O(1) location lookup map (was .find() per tile per render)
  const locationMap = useMemo(() => {
    const map = new Map<string, Location>();
    for (const l of locations) map.set(l.id, l);
    return map;
  }, [locations]);

  // O(1) customer lookup map
  const customerMap = useMemo(() => {
    const map = new Map<string, Customer>();
    for (const c of customers) map.set(c.id, c);
    return map;
  }, [customers]);

  // Contact names keyed by customer id — lets the capture picker search pools
  // by the contact/business name as well as the pool name.
  const customerNameMap = useMemo(() => {
    const rec: Record<string, string> = {};
    for (const c of customers) if (c.name) rec[c.id] = c.name;
    return rec;
  }, [customers]);

  function getInitials(userId: string | null): string {
    if (!userId) return "??";
    const profile = profileMap.get(userId);
    if (!profile?.full_name) return "??";
    return profile.full_name.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2);
  }

  function getUploaderName(userId: string | null): string {
    if (!userId) return "Unknown";
    return profileMap.get(userId)?.full_name || "Unknown";
  }

  const toggleSelect = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const clearSelection = () => setSelectedIds(new Set());

  // All filters run server-side (see the feed query) — the loaded rows already
  // match the active filters.
  const filteredPhotos = photos;

  const groupedPhotos = useMemo(() => {
    const groups: Record<string, Photo[]> = {};
    for (const photo of filteredPhotos) {
      const dateKey = format(parseISO(photo.taken_at ?? photo.created_at), "yyyy-MM-dd");
      if (!groups[dateKey]) groups[dateKey] = [];
      groups[dateKey].push(photo);
    }
    return Object.entries(groups).sort(([a], [b]) => b.localeCompare(a));
  }, [filteredPhotos]);

  // Within each day, split photos by the tech who uploaded them.
  const groupedByDateAndTech = useMemo(() => {
    return groupedPhotos.map(([dateKey, datePhotos]) => {
      const byTech = new Map<string, Photo[]>();
      for (const p of datePhotos) {
        const key = p.uploaded_by || "unknown";
        if (!byTech.has(key)) byTech.set(key, []);
        byTech.get(key)!.push(p);
      }
      const techGroups = [...byTech.entries()]
        .map(([techId, techPhotos]) => ({
          techId,
          name: techId === "unknown" ? "Unknown" : (profileMap.get(techId)?.full_name || "Unknown"),
          photos: techPhotos,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { dateKey, datePhotos, techGroups };
    });
  }, [groupedPhotos, profileMap]);

  async function assignTag(photo: Photo, tag: string) {
    const { error } = await supabase.from("location_photos").update({ category: tag }).eq("id", photo.id);
    if (error) {
      toast.error("Error", { description: "Failed to assign tag" });
    } else {
      invalidatePhotos();
      toast.success("Tag assigned", { description: `Tagged as "${tag}"` });
    }
    setTagDialogPhoto(null);
  }

  async function bulkAssignTag(tag: string) {
    const ids = [...selectedIds];
    const { error } = await supabase.from("location_photos").update({ category: tag }).in("id", ids);
    if (error) {
      toast.error("Error", { description: "Failed to assign tags" });
    } else {
      invalidatePhotos();
      toast.success("Tags assigned", { description: `${ids.length} photos tagged as "${tag}"` });
    }
    setBulkTagDialog(false);
  }

  async function bulkRemoveTags() {
    const ids = [...selectedIds];
    const { error } = await supabase.from("location_photos").update({ category: null }).in("id", ids);
    if (error) {
      toast.error("Error", { description: "Failed to remove tags" });
    } else {
      invalidatePhotos();
      toast.success("Tags removed", { description: `Removed tags from ${ids.length} photos` });
    }
  }

  async function bulkDelete() {
    const ids = [...selectedIds];
    const { error } = await softDeletePhotos(ids, user?.id ?? null);
    if (error) {
      toast.error("Error", { description: "Failed to delete photos" });
    } else {
      // Evict the deleted photos' thumbs from the persistent disk cache so
      // they don't linger as stale tiles.
      for (const p of photos) {
        if (ids.includes(p.id)) void purgeCachedThumbs(p.photo_url);
      }
      setSelectedIds(new Set());
      invalidatePhotos();
      toast.success("Deleted", {
        description: `${ids.length} photo${ids.length > 1 ? "s" : ""} moved to trash — nothing is erased.`,
        action: {
          label: "Undo",
          onClick: async () => { await restorePhotos(ids); invalidatePhotos(); },
        },
        duration: 10000,
      });
    }
  }

  const [downloading, setDownloading] = useState(false);

  async function bulkDownload() {
    const selected = photos.filter((p) => selectedIds.has(p.id));
    if (selected.length === 0) return;
    setDownloading(true);

    try {
      // Lazy-load heavy deps only when the user actually downloads.
      const [{ default: JSZip }, { saveAs }] = await Promise.all([
        import("jszip"),
        import("file-saver"),
      ]);
      if (selected.length === 1) {
        // Single file: download directly
        const url = await getSignedUrl(selected[0].photo_url);
        if (!url) throw new Error("Failed to get URL");
        const resp = await fetch(url);
        const rawBlob = await resp.blob();
        const blob = await prepareDownloadBlob(selected[0], rawBlob);
        const ext = downloadExtension(selected[0], blob);
        saveAs(blob, `photo-${selected[0].id}.${ext}`);
        toast.success("Downloaded", { description: "Photo saved" });
      } else {
        // Multiple files: create zip
        const zip = new JSZip();
        const results = await Promise.allSettled(
          selected.map(async (photo, i) => {
            const url = await getSignedUrl(photo.photo_url);
            if (!url) return;
            const resp = await fetch(url);
            const rawBlob = await resp.blob();
            const blob = await prepareDownloadBlob(photo, rawBlob);
            const ext = downloadExtension(photo, blob);
            zip.file(`photo-${i + 1}-${photo.id.slice(0, 8)}.${ext}`, blob);
          })
        );
        const zipBlob = await zip.generateAsync({ type: "blob" });
        saveAs(zipBlob, `photos-${format(new Date(), "yyyy-MM-dd")}.zip`);
        toast.success("Downloaded", { description: `${selected.length} photos in zip` });
      }
    } catch (err) {
      toast.error("Error", { description: "Download failed" });
    } finally {
      setDownloading(false);
    }
  }

  const allUsers = useMemo(() => {
    return profiles
      .filter((p) => p.full_name)
      .map((p) => ({ id: p.user_id, name: p.full_name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [profiles]);

  const hasActiveFilters = startDate || endDate || selectedPool !== "all" || selectedUser !== "all" || selectedTag !== "all" || selectedCustomer !== "all" || selectedJob !== "all";

  function clearFilters() {
    setStartDate(undefined);
    setEndDate(undefined);
    setSelectedPool("all");
    setSelectedUser("all");
    setSelectedTag("all");
    setSelectedCustomer("all");
    setSelectedJob("all");
  }

  const hasSelection = selectedIds.size > 0;
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Infinite scroll: drive react-query's keyset cursor instead of a local slice.
  useEffect(() => {
    if (!sentinelRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasNextPage && !isFetchingNextPage) {
          fetchNextPage();
        }
      },
      { threshold: 0.1 }
    );
    observer.observe(sentinelRef.current);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const visibleGroups = groupedPhotos;

  // CompanyCam-style: batch-resolve signed URLs for every visible tile in
  // ONE round-trip per bucket, instead of one per <img>. Results are cached.
  // Hydrate synchronously from the persistent cache so revisiting /photos
  // shows tiles instantly instead of re-signing every URL.
  const [thumbUrls, setThumbUrls] = useState<Map<string, string>>(() => {
    const m = new Map<string, string>();
    for (const p of photos) {
      const u = getCachedSignedUrl(p.photo_url, { width: 200, height: 200, quality: 55 });
      if (u) m.set(p.photo_url, u);
    }
    return m;
  });

  // When the photos query first resolves (after a fresh page load), prime
  // any cached URLs into state synchronously.
  useEffect(() => {
    if (!photos.length) return;
    setThumbUrls((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const p of photos) {
        if (next.has(p.photo_url)) continue;
        const u = getCachedSignedUrl(p.photo_url, thumbOpts);
        if (u) { next.set(p.photo_url, u); changed = true; }
      }
      return changed ? next : prev;
    });
  }, [photos, thumbOpts]);

  useEffect(() => {
    // Only request thumbnails for photos — videos have no server-side
    // thumbnail; we render a <video preload="metadata"> instead.
    const photoRows = visibleGroups
      .flatMap(([, ps]) => ps.filter((p) => p.media_type !== "video"));
    if (photoRows.length === 0) return;
    let cancelled = false;

    // CompanyCam model, per row:
    //   derivatives_ready → sign the pre-baked d320 object (no resize step)
    //   legacy row        → on-the-fly transform URL (unchanged behavior)
    // Both then route through the persistent disk cache so revisits paint
    // from local bytes with zero network.
    const tKey = transformKeyOf(thumbOpts);
    const useDiskCache = cacheStorageAvailable();

    const derivPathOf = (p: Photo): string | null => {
      const stripped = p.photo_url.replace(/^location-photos\//, "");
      const folder = stripped.split("/")[0];
      const id = stripped.split("/").pop()?.replace(/\.[^.]+$/, "");
      return folder && id && folder !== stripped && id !== folder
        ? `location-photos/${folder}/d320/${id}.jpg`
        : null;
    };

    const readyRows = photoRows.filter((p) => p.derivatives_ready);
    const legacyPaths = photoRows
      .filter((p) => !p.derivatives_ready)
      .map((p) => p.photo_url)
      .filter(Boolean);

    (async () => {
      const urlMap = new Map<string, string>();
      const pathToRowPath = new Map<string, string>();

      if (readyRows.length > 0) {
        const derivPaths = readyRows
          .map((p) => derivPathOf(p))
          .filter((v): v is string => !!v);
        const derivMap = await resolveSignedUrls(derivPaths);
        for (const p of readyRows) {
          const dp = derivPathOf(p);
          const url = dp ? derivMap.get(dp) : undefined;
          if (url) {
            urlMap.set(p.photo_url, url);
            pathToRowPath.set(dp!, p.photo_url);
          }
        }
      }

      if (legacyPaths.length > 0) {
        const legacyMap = await resolveSignedUrls(legacyPaths, thumbOpts);
        for (const [k, v] of legacyMap) {
          urlMap.set(k, v);
          pathToRowPath.set(k, k);
        }
      }

      if (cancelled) return;
      setThumbUrls((prev) => {
        const next = new Map(prev);
        for (const [k, v] of urlMap) next.set(k, v);
        return next;
      });

      if (!useDiskCache) return;
      // Warm local bytes for every tile not yet hydrated from the disk cache.
      for (const [storedPath, url] of urlMap) {
        if (cancelled) return;
        const rowPath = pathToRowPath.get(storedPath) ?? storedPath;
        fetchThumbViaCache(url, storedPath, tKey).then((objUrl) => {
          if (!objUrl || cancelled) { if (objUrl) URL.revokeObjectURL(objUrl); return; }
          setThumbUrls((prev2) => {
            const next = new Map(prev2);
            next.set(rowPath, objUrl);
            return next;
          });
        });
      }
    })();

    return () => { cancelled = true; };
  }, [visibleGroups, thumbOpts]);

  // Untransformed signed URLs for video tiles + the lightbox.
  const [videoUrls, setVideoUrls] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    const paths = visibleGroups
      .flatMap(([, ps]) => ps.filter((p) => p.media_type === "video").map((p) => p.photo_url))
      .filter(Boolean);
    if (paths.length === 0) return;
    let cancelled = false;
    resolveSignedUrls(paths).then((map) => {
      if (cancelled) return;
      setVideoUrls((prev) => {
        const next = new Map(prev);
        for (const [k, v] of map) next.set(k, v);
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [visibleGroups]);

  const toggleDateSelect = useCallback((datePhotos: Photo[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = datePhotos.every((p) => next.has(p.id));
      if (allSelected) {
        datePhotos.forEach((p) => next.delete(p.id));
      } else {
        datePhotos.forEach((p) => next.add(p.id));
      }
      return next;
    });
  }, []);

  return (
    <div className="p-4 md:p-6 pb-28 md:pb-6 w-full space-y-6">
      {/* Selection toolbar */}
      {hasSelection && (
        <div className="sticky top-0 z-30 -mx-4 md:-mx-6 -mt-4 md:-mt-6 px-4 md:px-6 py-3 flex items-center gap-4 text-primary-foreground" style={{ background: "var(--pool-gradient)" }}>
          <button onClick={clearSelection} className="p-1 rounded hover:bg-white/20 transition-colors">
            <X className="h-5 w-5" />
          </button>
          <span className="font-semibold text-sm">{selectedIds.size} Selected</span>
          <div className="h-5 w-px bg-white/30" />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="text-primary-foreground hover:bg-white/20 hover:text-primary-foreground gap-1.5">
                Actions
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel className="text-muted-foreground text-xs uppercase tracking-wide">Photos</DropdownMenuLabel>
              <DropdownMenuItem onClick={bulkDownload} disabled={downloading}>
                {downloading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}
                {downloading ? "Downloading…" : "Download"}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setBulkTagDialog(true)}>
                <Tag className="h-4 w-4 mr-2" /> Tag
              </DropdownMenuItem>
              <DropdownMenuItem onClick={bulkRemoveTags}>
                <X className="h-4 w-4 mr-2" /> Remove Tags
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-muted-foreground text-xs uppercase tracking-wide">Manage</DropdownMenuLabel>
              <DropdownMenuItem onClick={bulkDelete} className="text-destructive focus:text-destructive">
                <Trash2 className="h-4 w-4 mr-2" /> Move to Trash
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {!hasSelection && (
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-extrabold text-foreground tracking-tight">Photos</h1>
            <p className="text-sm text-muted-foreground mt-0.5">Browse and organize every photo captured in the field</p>
          </div>
          {/* Capture: desktop buttons here, floating pill on mobile */}
          <PhotoCaptureBar
            locations={locations}
            customerNames={customerNameMap}
            tagOptions={TAG_OPTIONS}
            onUploaded={invalidatePhotos}
          />
        </div>
      )}

      {/* Filters */}
      {!hasSelection && (
        <div className="rounded-2xl glass-panel overflow-hidden">
          <div className="pool-gradient px-4 py-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-primary-foreground tracking-tight">Filters</h2>
            {hasActiveFilters && (
              <button
                onClick={clearFilters}
                className="h-7 inline-flex items-center gap-1 px-2.5 rounded-full text-[11px] font-semibold bg-primary-foreground/10 border border-primary-foreground/20 text-primary-foreground hover:bg-primary-foreground/15 transition-colors"
              >
                <X className="h-3.5 w-3.5" /> Clear
              </button>
            )}
          </div>
          <div className="p-3 flex flex-wrap items-center gap-2">
          {/* Date range: pick two dates */}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="gap-1.5 text-sm">
                <Calendar className="h-3.5 w-3.5" />
                {startDate && endDate
                  ? `${format(startDate, "MMM d")} – ${format(endDate, "MMM d")}`
                  : startDate
                    ? `${format(startDate, "MMM d")} – …`
                    : "Date Range"}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <CalendarPicker
                mode="range"
                numberOfMonths={2}
                defaultMonth={startDate}
                selected={{ from: startDate, to: endDate }}
                onSelect={(range) => {
                  setStartDate(range?.from);
                  setEndDate(range?.to);
                }}
                className="p-3 pointer-events-auto"
              />
            </PopoverContent>
          </Popover>

          {/* Single day */}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="gap-1.5 text-sm">
                <Calendar className="h-3.5 w-3.5" />
                {startDate && endDate && format(startDate, "yyyy-MM-dd") === format(endDate, "yyyy-MM-dd")
                  ? format(startDate, "MMM d")
                  : "Single Date"}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="start">
              <CalendarPicker
                mode="single"
                selected={
                  startDate && endDate && format(startDate, "yyyy-MM-dd") === format(endDate, "yyyy-MM-dd")
                    ? startDate
                    : undefined
                }
                onSelect={(day) => {
                  setStartDate(day);
                  setEndDate(day);
                }}
                className="p-3 pointer-events-auto"
              />
            </PopoverContent>
          </Popover>

          {/* Pools - searchable combobox */}
          <Popover open={poolsOpen} onOpenChange={setPoolsOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="w-[160px] justify-between text-sm h-8">
                {selectedPool === "all"
                  ? "All Pools"
                  : selectedPool === "unassigned"
                    ? "Unassigned"
                    : locations.find((l) => l.id === selectedPool)?.name || "Pool"}
                <ChevronsUpDown className="ml-1 h-3.5 w-3.5 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[220px] p-0" align="start">
              <Command>
                <CommandInput placeholder="Search pools…" />
                <CommandList>
                  <CommandEmpty>No pools found.</CommandEmpty>
                  <CommandGroup>
                    <CommandItem onSelect={() => { setSelectedPool("all"); setPoolsOpen(false); }}>All Pools</CommandItem>
                    <CommandItem onSelect={() => { setSelectedPool("unassigned"); setPoolsOpen(false); }}>Unassigned</CommandItem>
                    {locations.map((loc) => (
                      <CommandItem key={loc.id} onSelect={() => { setSelectedPool(loc.id); setPoolsOpen(false); }}>
                        {loc.name}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>

          {/* Customer - searchable combobox */}
          <Popover open={customerOpen} onOpenChange={setCustomerOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="w-[160px] justify-between text-sm h-8">
                {selectedCustomer === "all" ? "All Customers" : customers.find((c) => c.id === selectedCustomer)?.name || "Customer"}
                <ChevronsUpDown className="ml-1 h-3.5 w-3.5 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[220px] p-0" align="start">
              <Command>
                <CommandInput placeholder="Search customers…" />
                <CommandList>
                  <CommandEmpty>No customers found.</CommandEmpty>
                  <CommandGroup>
                    <CommandItem onSelect={() => { setSelectedCustomer("all"); setCustomerOpen(false); }}>All Customers</CommandItem>
                    {customers.map((c) => (
                      <CommandItem key={c.id} onSelect={() => { setSelectedCustomer(c.id); setCustomerOpen(false); }}>
                        {c.name}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>

          {/* Jobs - searchable combobox */}
          <Popover open={jobOpen} onOpenChange={setJobOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="w-[160px] justify-between text-sm h-8">
                {selectedJob === "all"
                  ? "All Jobs"
                  : (() => {
                      const j = jobs.find((x) => x.id === selectedJob);
                      return j ? `#${j.job_number} ${j.title}` : "Job";
                    })()}
                <ChevronsUpDown className="ml-1 h-3.5 w-3.5 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[280px] p-0" align="start">
              <Command>
                <CommandInput placeholder="Search jobs…" />
                <CommandList>
                  <CommandEmpty>No jobs found.</CommandEmpty>
                  <CommandGroup>
                    <CommandItem onSelect={() => { setSelectedJob("all"); setJobOpen(false); }}>All Jobs</CommandItem>
                    {jobs.map((j) => (
                      <CommandItem
                        key={j.id}
                        value={`#${j.job_number} ${j.title}`}
                        onSelect={() => { setSelectedJob(j.id); setJobOpen(false); }}
                      >
                        #{j.job_number} {j.title}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>

          {/* Users - all CRM users (hidden when scoped to own uploads) */}
          {!ownUploadsOnly && (
          <Select value={selectedUser} onValueChange={setSelectedUser}>
            <SelectTrigger className="w-[140px] h-8 text-sm">
              <SelectValue placeholder="Users" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Users</SelectItem>
              {allUsers.map((u) => (
                <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          )}

          <Select value={selectedTag} onValueChange={setSelectedTag}>
            <SelectTrigger className="w-[120px] h-8 text-sm">
              <SelectValue placeholder="Tags" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Tags</SelectItem>
              {TAG_OPTIONS.map((t) => (
                <SelectItem key={t} value={t}>{t}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          </div>
        </div>
      )}

      {/* Photo Gallery */}
      {loading ? (
        <div className="text-center py-12 text-muted-foreground">Loading photos…</div>
      ) : groupedPhotos.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">No photos found</div>
      ) : (
        <div className="space-y-8">
          <div className="flex justify-end">
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setCompact((c) => !c)}>
              {compact ? "Larger thumbnails" : "Smaller thumbnails"}
            </Button>
          </div>
          {groupedByDateAndTech.map(({ dateKey, datePhotos, techGroups }) => {
            const allDateSelected = datePhotos.every((p) => selectedIds.has(p.id));
            const someDateSelected = datePhotos.some((p) => selectedIds.has(p.id));
            return (
              <div
                key={dateKey}
                style={{
                  contentVisibility: "auto",
                  // Reserve ~one row of tiles + header so scrollbar/scroll
                  // anchor stays stable while offscreen groups are skipped.
                  containIntrinsicSize: `${220 + Math.ceil(datePhotos.length / 6) * 180}px`,
                }}
              >
                <div className="flex items-center gap-2.5 mb-3">
                  <Checkbox
                    checked={allDateSelected}
                    className={someDateSelected && !allDateSelected ? "opacity-60" : ""}
                    onCheckedChange={() => toggleDateSelect(datePhotos)}
                  />
                  <h2 className="text-sm font-semibold text-foreground">
                    {format(parseISO(dateKey), "EEEE, MMMM do, yyyy")}
                  </h2>
                  <span className="text-xs text-muted-foreground">({datePhotos.length})</span>
                </div>
                <div className="space-y-5">
                {techGroups.map((techGroup) => {
                  const allTechSelected = techGroup.photos.every((p) => selectedIds.has(p.id));
                  const someTechSelected = techGroup.photos.some((p) => selectedIds.has(p.id));
                  return (
                  <div key={techGroup.techId}>
                    <div className="flex items-center gap-2 mb-2 pl-0.5">
                      <Checkbox
                        checked={allTechSelected}
                        className={someTechSelected && !allTechSelected ? "opacity-60" : ""}
                        onCheckedChange={() => toggleDateSelect(techGroup.photos)}
                      />
                      <div
                        className="h-5 w-5 rounded-full flex items-center justify-center text-[9px] font-bold text-primary-foreground shrink-0"
                        style={{ background: "var(--pool-gradient)" }}
                      >
                        {techGroup.techId === "unknown" ? "??" : getInitials(techGroup.techId)}
                      </div>
                      <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                        {techGroup.name}
                      </h3>
                      <span className="text-[11px] text-muted-foreground">({techGroup.photos.length})</span>
                    </div>
                <div className={`grid gap-3 ${compact
                  ? "grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 xl:grid-cols-12"
                  : "grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7"}`}>
                  {techGroup.photos.map((photo) => {
                    const isSelected = selectedIds.has(photo.id);
                    return (
                      <div key={photo.id} className="group relative">
                        <div
                          className={`relative aspect-square rounded-lg overflow-hidden bg-muted cursor-pointer border-2 transition-all hover:shadow-md ${
                            isSelected ? "border-primary ring-2 ring-primary/30" : "border-transparent hover:border-primary/40"
                          }`}
                          onClick={() => {
                            if (hasSelection) {
                              toggleSelect(photo.id, { stopPropagation: () => {} } as React.MouseEvent);
                            } else {
                              setLightboxPhotos(techGroup.photos);
                              setLightboxPhoto(photo);
                            }
                          }}
                        >
                          {photo.media_type === "video" ? (
                            videoUrls.get(photo.photo_url) ? (
                              <>
                                <video
                                  src={videoUrls.get(photo.photo_url)}
                                  className="w-full h-full object-cover bg-black"
                                  preload="metadata"
                                  muted
                                  playsInline
                                />
                                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                                  <div className="h-10 w-10 rounded-full bg-black/60 flex items-center justify-center">
                                    <Play className="h-5 w-5 text-white fill-white" />
                                  </div>
                                </div>
                              </>
                            ) : (
                              <div className="w-full h-full bg-muted animate-pulse" />
                            )
                          ) : thumbUrls.get(photo.photo_url) ? (
                            <img
                              src={thumbUrls.get(photo.photo_url)}
                              alt={photo.caption || "Location photo"}
                              className="w-full h-full object-cover"
                              loading="lazy"
                              decoding="async"
                              width={thumbSize}
                              height={thumbSize}
                              onError={async (e) => {
                                // Render-image transform can fail for HEIC,
                                // oversized files, or non-image MIME. Fall
                                // back to the original untransformed signed URL.
                                const img = e.currentTarget;
                                if (img.dataset.fallback === "1") return;
                                img.dataset.fallback = "1";
                                const original = await getSignedUrl(photo.photo_url);
                                if (original) img.src = original;
                              }}
                            />
                          ) : (
                            <div className="w-full h-full bg-muted animate-pulse" />
                          )}
                          <div
                            className={`absolute top-1.5 left-1.5 h-6 w-6 rounded border-2 flex items-center justify-center cursor-pointer transition-all ${
                              isSelected
                                ? "bg-primary border-primary"
                                : "border-white/80 bg-black/20 opacity-0 group-hover:opacity-100"
                            }`}
                            onClick={(e) => toggleSelect(photo.id, e)}
                          >
                            {isSelected && <Check className="h-3.5 w-3.5 text-primary-foreground" />}
                          </div>
                          <div className="absolute bottom-0 left-0 right-0 flex items-center justify-between px-1.5 py-1 bg-gradient-to-t from-black/60 to-transparent">
                            <div
                              className="h-6 w-6 rounded-full flex items-center justify-center text-[10px] font-bold text-primary-foreground shrink-0"
                              style={{ background: "var(--pool-gradient)" }}
                              title={getUploaderName(photo.uploaded_by)}
                            >
                              {getInitials(photo.uploaded_by)}
                            </div>
                            <button
                              className="h-6 w-6 rounded-full flex items-center justify-center bg-black/30 hover:bg-black/50 transition-colors"
                              title="Assign tag"
                              onClick={(e) => { e.stopPropagation(); setTagDialogPhoto(photo); }}
                            >
                              <Tag className="h-3 w-3 text-white" />
                            </button>
                          </div>
                          {photo.category && !isSelected && (
                            <div className="absolute top-1.5 right-1.5">
                              <Badge variant="secondary" className="text-[9px] px-1.5 py-0 bg-white/90 text-foreground shadow-sm">
                                {photo.category}
                              </Badge>
                            </div>
                          )}
                        </div>
                        <div className="mt-1.5 px-0.5">
                          {(() => {
                            const loc = locationMap.get(photo.location_id);
                            const customer = loc ? customerMap.get(loc.customer_id) : undefined;
                            return customer ? (
                              <p className="text-[10px] font-medium text-muted-foreground truncate">
                                {customer.name}
                              </p>
                            ) : null;
                          })()}
                          <p className="text-xs font-medium text-foreground truncate">
                            {locationMap.get(photo.location_id)?.name || "Unassigned"}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {format(parseISO(photo.taken_at ?? photo.created_at), "h:mm a")} • {getUploaderName(photo.uploaded_by)}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                  </div>
                  );
                })}
                </div>
              </div>
            );
          })}
          {/* Infinite scroll sentinel */}
          {hasNextPage && (
            <div ref={sentinelRef} className="py-8 text-center text-sm text-muted-foreground">
              {isFetchingNextPage ? "Loading more photos…" : ""}
            </div>
          )}
        </div>
      )}

      {/* Single Tag Assignment Dialog */}
      <Dialog open={!!tagDialogPhoto} onOpenChange={() => setTagDialogPhoto(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Assign Tag</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2 pt-2">
            {TAG_OPTIONS.map((tag) => (
              <Button
                key={tag}
                variant={tagDialogPhoto?.category === tag ? "default" : "outline"}
                size="sm"
                className="justify-start text-sm"
                onClick={() => tagDialogPhoto && assignTag(tagDialogPhoto, tag)}
              >
                <Tag className="h-3.5 w-3.5 mr-2" />
                {tag}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Bulk Tag Assignment Dialog */}
      <Dialog open={bulkTagDialog} onOpenChange={setBulkTagDialog}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Tag {selectedIds.size} Photos</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2 pt-2">
            {TAG_OPTIONS.map((tag) => (
              <Button key={tag} variant="outline" size="sm" className="justify-start text-sm" onClick={() => bulkAssignTag(tag)}>
                <Tag className="h-3.5 w-3.5 mr-2" />
                {tag}
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* CompanyCam-style lightbox with side panel */}
      <PhotoLightbox
        photos={lightboxPhotos ?? undefined}
        index={lightboxPhotos && lightboxPhoto ? Math.max(0, lightboxPhotos.findIndex((p) => p.id === lightboxPhoto.id)) : 0}
        onIndexChange={(i) => { if (lightboxPhotos) setLightboxPhoto(lightboxPhotos[i] ?? null); }}
        photo={lightboxPhoto}
        onClose={() => { setLightboxPhoto(null); setLightboxPhotos(null); }}
        location={lightboxPhoto ? locationMap.get(lightboxPhoto.location_id) : undefined}
        uploaderName={lightboxPhoto ? getUploaderName(lightboxPhoto.uploaded_by) : ""}
        uploaderInitials={lightboxPhoto ? getInitials(lightboxPhoto.uploaded_by) : ""}
        videoUrl={lightboxPhoto ? videoUrls.get(lightboxPhoto.photo_url) : undefined}
        thumbUrl={lightboxPhoto ? thumbUrls.get(lightboxPhoto.photo_url) : undefined}
        thumbUrls={thumbUrls}
        onChanged={invalidatePhotos}
      />
    </div>
  );
}