import { cacheSet } from "@/lib/offline-cache";

export function cacheLocationDetail(location: any, assignedTechName: string | null = null) {
  if (!location?.id) return;
  cacheSet(`location-detail-${location.id}`, {
    location,
    equipment: [],
    readings: [],
    photos: [],
    templates: [],
    history: [],
    poolGuide: null,
    guideMedia: [],
    assignedTechName,
  });
}

export function cacheVisitDetail(visit: any) {
  if (!visit?.id || String(visit.id).startsWith("job-")) return;
  cacheSet(`visit-detail-${visit.id}`, visit);
  if (visit.locations) cacheLocationDetail(visit.locations);
}