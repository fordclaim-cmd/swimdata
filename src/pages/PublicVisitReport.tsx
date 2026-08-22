import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Loader2, Camera, Calendar, User, MapPin } from "lucide-react";
import { PhotoLightbox, type LightboxPhoto } from "@/components/PhotoLightbox";
import { parseDateOnly } from "@/lib/date-only";

export default function PublicVisitReport() {
  const { token } = useParams<{ token: string }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<any>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!token) return;
    const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/get-visit-report?token=${encodeURIComponent(token)}`;
    fetch(url, {
      headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
    })
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error || "Could not load report");
        setData(json);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center p-6 text-center">
        <h1 className="text-xl font-bold mb-2">Report unavailable</h1>
        <p className="text-sm text-muted-foreground">{error || "Link is invalid."}</p>
      </div>
    );
  }

  const visitDate = data.visit.visit_date
    ? parseDateOnly(data.visit.visit_date).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
    : "";

  return (
    <div className="min-h-screen bg-background">
      <header className="relative overflow-hidden pool-gradient text-primary-foreground py-10 px-4">
        <div className="pointer-events-none absolute -top-24 -right-16 h-72 w-72 rounded-full bg-aqua/25 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-16 h-72 w-72 rounded-full bg-gold/20 blur-3xl" />
        <div className="relative max-w-3xl mx-auto">
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-primary-foreground/80">{data.company_name}</p>
          <h1 className="mt-2 text-3xl font-extrabold tracking-tight font-display">Pool Service Report</h1>
          {data.customer_name && <p className="mt-1.5 text-sm text-primary-foreground/85">For {data.customer_name}</p>}
        </div>
      </header>

      <main className="max-w-3xl mx-auto p-4 -mt-6 relative space-y-4">
        <div className="glass-panel rounded-2xl p-5 space-y-2">
          <div className="flex items-center gap-2 text-sm"><Calendar className="h-4 w-4 text-primary" strokeWidth={2.5} /><span className="font-semibold">{visitDate}</span></div>
          {data.technician_name && <div className="flex items-center gap-2 text-sm"><User className="h-4 w-4 text-primary" strokeWidth={2.5} /><span>{data.technician_name}</span></div>}
          {data.location.name && <div className="flex items-center gap-2 text-sm"><MapPin className="h-4 w-4 text-primary" strokeWidth={2.5} /><span>{data.location.name}{data.location.address ? ` — ${data.location.address}` : ""}</span></div>}
        </div>

        {data.visit.notes && (
          <div className="glass-panel rounded-2xl p-5">
            <h2 className="text-sm font-bold mb-2">Technician Notes</h2>
            <p className="text-sm whitespace-pre-wrap text-foreground">{data.visit.notes}</p>
          </div>
        )}

        {data.readings?.length > 0 && (
          <div className="glass-panel rounded-2xl p-5">
            <h2 className="text-sm font-bold mb-3">Chemical Readings</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {data.readings.map((r: any) => (
                <div key={r.id} className="rounded-xl border border-border/60 bg-background/70 p-2.5">
                  {Object.entries(r).filter(([k, v]) => !["id","visit_id","location_id","reading_date","created_at","updated_at"].includes(k) && v != null).map(([k, v]) => (
                    <div key={k} className="flex justify-between text-xs"><span className="text-muted-foreground capitalize">{k.replace(/_/g, " ")}</span><span className="font-semibold">{String(v)}</span></div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}

        {data.photos?.length > 0 && (
          <div className="glass-panel rounded-2xl p-5">
            <h2 className="text-sm font-bold mb-3 flex items-center gap-2"><Camera className="h-4 w-4 text-primary" strokeWidth={2.5} />Photos ({data.photos.length})</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {data.photos.map((p: any, i: number) => (
                <button key={p.id} onClick={() => setLightboxIndex(i)} className="group aspect-square rounded-xl overflow-hidden border border-border/60 bg-muted transition-transform hover:-translate-y-0.5 hover:shadow-lg">
                  <img src={p.thumb || p.url} alt={p.caption || "Visit photo"} className="w-full h-full object-cover" loading="lazy" />
                </button>
              ))}
            </div>
          </div>
        )}

        <p className="text-xs text-muted-foreground text-center py-4">Thank you for trusting {data.company_name} with your pool.</p>
      </main>

      {lightboxIndex != null && data.photos?.length > 0 && (
        <PhotoLightbox
          readOnly
          photos={(data.photos as any[]).map<LightboxPhoto>((p) => ({
            id: String(p.id),
            photo_url: p.url,
            caption: p.caption ?? null,
            category: null,
            created_at: p.created_at ?? p.taken_at ?? new Date().toISOString(),
            location_id: "",
            uploaded_by: null,
            media_type: p.media_type === "video" ? "video" : "photo",
            taken_at: p.taken_at ?? null,
            lat: p.lat ?? null,
            lng: p.lng ?? null,
          }))}
          index={lightboxIndex}
          onIndexChange={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
          uploaderName=""
          uploaderInitials=""
        />
      )}
    </div>
  );
}