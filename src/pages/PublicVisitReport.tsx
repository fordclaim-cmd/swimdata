import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Loader2, Camera, Calendar, User, MapPin } from "lucide-react";
import { PhotoLightbox, type LightboxPhoto } from "@/components/PhotoLightbox";

// Whitelist — this page is emailed to homeowners, so it must render ONLY these columns.
// Anything else on the readings row (recorded_by, visit_id, property_id, ...) is internal
// and must never reach a customer, so we opt fields in rather than filtering ids out.
const READING_FIELDS: { key: string; label: string; unit?: string; target?: string }[] = [
  { key: "ph", label: "pH", target: "7.2 – 7.8" },
  { key: "free_chlorine", label: "Free Chlorine", unit: "ppm", target: "1 – 5 ppm" },
  { key: "total_chlorine", label: "Total Chlorine", unit: "ppm", target: "1 – 5 ppm" },
  { key: "alkalinity", label: "Total Alkalinity", unit: "ppm", target: "80 – 120 ppm" },
  { key: "calcium_hardness", label: "Calcium Hardness", unit: "ppm", target: "200 – 400 ppm" },
  { key: "cya", label: "Cyanuric Acid", unit: "ppm", target: "30 – 50 ppm" },
  { key: "salt_level", label: "Salt", unit: "ppm", target: "2,700 – 3,400 ppm" },
  { key: "tds", label: "Total Dissolved Solids", unit: "ppm", target: "Below 1,500 ppm" },
  { key: "water_temperature", label: "Water Temp", unit: "°F" },
];

const formatReading = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(value);
};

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

  // Drop rows that carry no whitelisted chemistry at all — an empty card tells the customer nothing.
  const readingCards = ((data.readings ?? []) as any[])
    .map((r) => ({
      row: r,
      fields: READING_FIELDS.filter((f) => r[f.key] != null && r[f.key] !== ""),
    }))
    .filter((c) => c.fields.length > 0);

  const visitDate = data.visit.visit_date
    ? new Date(data.visit.visit_date).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
    : "";

  return (
    <div className="min-h-screen bg-background">
      <header className="relative overflow-hidden pool-gradient text-primary-foreground py-10 px-4">
        <div className="pointer-events-none absolute -top-24 -right-16 h-72 w-72 rounded-full bg-aqua/25 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-16 h-72 w-72 rounded-full bg-gold/20 blur-3xl" />
        <div className="relative max-w-3xl mx-auto">
          {data.company_name && <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-primary-foreground/80">{data.company_name}</p>}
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

        {readingCards.length > 0 && (
          <div className="glass-panel rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-bold">Water Chemistry</h2>
            {readingCards.map((card, ci) => (
              <div key={card.row.id ?? ci} className="space-y-2">
                {readingCards.length > 1 && card.row.reading_date && (
                  <p className="text-xs font-semibold text-muted-foreground">
                    {new Date(card.row.reading_date).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
                  </p>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {card.fields.map((f) => (
                    <div key={f.key} className="rounded-xl border border-border/60 bg-background/70 p-2.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{f.label}</p>
                      <p className="mt-0.5 text-lg font-bold leading-none">
                        {formatReading(card.row[f.key])}
                        {f.unit && <span className="ml-1 text-xs font-semibold text-muted-foreground">{f.unit}</span>}
                      </p>
                      {f.target && <p className="mt-1 text-[11px] text-muted-foreground">Target {f.target}</p>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <p className="text-[11px] text-muted-foreground">Target ranges are general guidance; your pool may be dialed in differently.</p>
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

        <div className="text-center py-6 space-y-1">
          <p className="text-sm font-semibold">{data.company_name || "Your pool service team"}</p>
          <p className="text-xs text-muted-foreground">Thank you for trusting {data.company_name || "us"} with your pool.</p>
          {/* Phone only renders when the report payload already carries it — no extra query for branding. */}
          {data.company_phone && (
            <p className="text-xs text-muted-foreground">
              Questions?{" "}
              <a href={`tel:${String(data.company_phone).replace(/[^\d+]/g, "")}`} className="font-medium text-primary underline-offset-2 hover:underline">
                {data.company_phone}
              </a>
            </p>
          )}
        </div>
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
            property_id: "",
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