import { supabase } from "@/integrations/supabase/client";
import { parseStoredPath } from "@/lib/storage-utils";

export type EquipmentSlot = {
  key: string;
  label: string;
  required: boolean;
  match: (name: string, type?: string | null) => boolean;
};

/** Every pool must have a Pump and a Filter. Heater / Salt Cell are optional. */
export const EQUIPMENT_SLOTS: EquipmentSlot[] = [
  { key: "pump", label: "Pump", required: true, match: (n, t) => t === "pump" || /pump/i.test(n) },
  { key: "filter", label: "Filter", required: true, match: (n, t) => t === "filter" || /filter/i.test(n) },
  { key: "heater", label: "Heater", required: false, match: (n, t) => t === "heater" || /heater|heat pump/i.test(n) },
  {
    key: "salt_cell",
    label: "Salt Cell",
    required: false,
    match: (n, t) => t === "salt_cell" || /salt|chlorinat/i.test(n),
  },
];

export type ScannedEquipment = {
  name: string;
  equipment_type?: string;
  brand?: string;
  model?: string;
  serial_number?: string;
  horsepower?: string;
  voltage?: string;
  amperage?: string;
  speed_type?: string;
  size?: string;
  year?: string;
  specs?: { label: string; value: string }[];
  condition?: string;
  notes?: string;
};

const clean = (v?: string | null) => {
  const t = (v ?? "").trim();
  const l = t.toLowerCase();
  const junk = ["unknown", "n/a", "na", "none", "illegible", "not legible", "unreadable", "not visible", "-", "--"];
  if (!t || junk.includes(l)) return null;
  // A spec table that lists several models side by side (e.g. "C900 / C1200 / C1750")
  // is the product family, not this unit's identifier.
  if (/^[^/|,]+([/|,]\s*[^/|,]+){2,}$/.test(t) && /\d/.test(t) && t.length < 40 && !/[vV]\b|amp|hp/i.test(t)) {
    return null;
  }
  return t;
};

/**
 * Pull structured specs out of free text (AI notes, data-plate transcription)
 * so values the model dumped into `notes` still land in the right fields.
 */
export function parseSpecsFromText(text?: string | null) {
  const t = (text ?? "").replace(/\s+/g, " ");
  if (!t) return {} as Record<string, string | null>;

  const grab = (re: RegExp) => {
    const m = t.match(re);
    return m ? m[1].trim() : null;
  };

  const speedMatch = t.match(/\b(variable|dual|two|2|single|1)[-\s]?speed\b/i);
  const speed = speedMatch
    ? /var/i.test(speedMatch[1])
      ? "Variable speed"
      : /^(dual|two|2)$/i.test(speedMatch[1])
        ? "Two speed"
        : "Single speed"
    : null;

  return {
    horsepower: grab(/([\d.]+)\s*(?:total\s*)?(?:hp|horsepower)\b/i),
    voltage: grab(/([\d]{2,3}(?:\s*\/\s*[\d]{2,3})*)\s*(?:v\b|volts?\b|vac\b)/i),
    amperage: grab(/([\d.]+(?:\s*\/\s*[\d.]+)*)\s*(?:a\b|amps?\b|amperes?\b)/i),
    speed_type: speed,
    size: grab(/([\d.,]+\s*(?:sq\.?\s?ft|sf|gpm|btu\/?h?r?|lbs?|gal(?:lons?)?|["”]|in(?:ch(?:es)?)?)\b)/i),
    // Never read a label's copyright year as a manufacture year — it is the
    // label design year and would systematically age equipment wrong.
    year: grab(/(?<!©\s?)(?<!\(c\)\s?)(?<!copyright\s)\b((?:19|20)\d{2})\b/i),
  } as Record<string, string | null>;
}

/** True when the only year evidence is a label copyright notice. */
export function isCopyrightYear(text?: string | null, year?: string | null) {
  if (!year || !text) return false;
  return new RegExp(`(©|\\(c\\)|copyright)\\s*${year}`, "i").test(text);
}

export function toEquipmentRow(
  eq: ScannedEquipment,
  ctx: { locationId: string; waterBodyId?: string | null; photoPath?: string | null; photoId?: string | null },
) {
  const specs: Record<string, string> = {};
  for (const s of eq.specs ?? []) {
    const label = clean(s?.label);
    const value = clean(s?.value);
    if (label && value) specs[label] = value;
  }
  const fromText = parseSpecsFromText(
    [eq.notes, Object.entries(specs).map(([k, v]) => `${k}: ${v}`).join(", ")].filter(Boolean).join(". "),
  );
  const rawText = [eq.notes, Object.entries(specs).map(([k, v]) => `${k}: ${v}`).join(", ")].filter(Boolean).join(". ");
  let year = clean(eq.year) ?? fromText.year;
  if (isCopyrightYear(rawText, year) || isCopyrightYear(eq.year, year)) year = null;
  return {
    property_id: ctx.locationId,
    body_of_water_id: ctx.waterBodyId ?? null,
    name: eq.name?.trim() || "Equipment",
    category: clean(eq.equipment_type),
    brand: clean(eq.brand),
    model: clean(eq.model),
    serial_number: clean(eq.serial_number),
    horsepower: clean(eq.horsepower) ?? fromText.horsepower,
    voltage: clean(eq.voltage) ?? fromText.voltage,
    amperage: clean(eq.amperage) ?? fromText.amperage,
    speed_type: clean(eq.speed_type) ?? fromText.speed_type,
    size: clean(eq.size) ?? fromText.size,
    year,
    specs,
    condition: clean(eq.condition),
    notes: clean(eq.notes),
    photo_url: ctx.photoPath ?? null,
    source_photo_id: ctx.photoId ?? null,
    ai_detected: true,
  };
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

type EquipRow = ReturnType<typeof toEquipmentRow>;

/**
 * One physical device = one record. A pump wet-end label and its motor plate
 * are two photos of the same pump, so both must collapse onto the same slot.
 */
export function slotKeyFor(name?: string | null, type?: string | null, brand?: string | null, model?: string | null) {
  const n = (name ?? "").toLowerCase();
  const slot = EQUIPMENT_SLOTS.find((s) => s.match(n, type ?? null));
  if (slot) return slot.key;
  const t = (type ?? "").toLowerCase();
  if (t && t !== "other") return t;
  const ident = [brand, model].filter(Boolean).join(" ").toLowerCase().trim();
  return `other:${ident || n.replace(/\s+/g, " ").trim() || "equipment"}`;
}

const SPEC_FIELDS = [
  "brand",
  "model",
  "serial_number",
  "horsepower",
  "voltage",
  "amperage",
  "speed_type",
  "size",
  "year",
  "condition",
  "photo_url",
  "source_photo_id",
] as const;

/** Fill blanks on `base` from `incoming` — never overwrite a value we already trust. */
export function mergeEquipment(base: Record<string, any>, incoming: Record<string, any>) {
  const patch: Record<string, any> = {};
  for (const f of SPEC_FIELDS) {
    const cur = base[f];
    const next = incoming[f];
    if (next && (cur === null || cur === undefined || cur === "")) patch[f] = next;
    // Prefer the longer serial — glare usually truncates the tail.
    if (f === "serial_number" && cur && next && String(next).length > String(cur).length) patch[f] = next;
  }
  const specs = { ...(base.specs || {}) };
  let specsChanged = false;
  for (const [k, v] of Object.entries(incoming.specs || {})) {
    if (v && !specs[k]) {
      specs[k] = v;
      specsChanged = true;
    }
  }
  if (specsChanged) patch.specs = specs;
  const curNotes: string = base.notes || "";
  const nextNotes: string = incoming.notes || "";
  if (nextNotes && !curNotes.includes(nextNotes)) {
    patch.notes = curNotes ? `${curNotes}\n${nextNotes}` : nextNotes;
  }
  if (!base.name || /^equipment$/i.test(base.name)) {
    if (incoming.name) patch.name = incoming.name;
  }
  return patch;
}

/**
 * Insert scanned equipment while collapsing duplicates: multiple photos of the
 * same pump/filter/heater merge into a single record instead of stacking up.
 */
export async function upsertScannedEquipment(
  items: ScannedEquipment[],
  ctx: { locationId: string; waterBodyId?: string | null; photoPath?: string | null; photoId?: string | null },
): Promise<{ created: number; updated: number }> {
  if (!items.length) return { created: 0, updated: 0 };

  // Collapse the items returned for a single photo first.
  const byKey = new Map<string, EquipRow>();
  for (const eq of items) {
    const row = toEquipmentRow(eq, ctx);
    const key = slotKeyFor(row.name, row.category, row.brand, row.model);
    const existing = byKey.get(key);
    if (existing) Object.assign(existing, mergeEquipment(existing, row));
    else byKey.set(key, row);
  }

  let query = supabase.from("equipment").select("*").eq("property_id", ctx.locationId).eq("status", "active");
  query = ctx.waterBodyId ? query.eq("body_of_water_id", ctx.waterBodyId) : query;
  // This read is the match set. A failed read used to leave `existingRows`
  // null, `existingByKey` empty, and every scanned item then missed its match
  // and was CREATED instead of UPDATED -- duplicate equipment rows against the
  // same pool, with nothing anywhere saying the lookup had failed. Refuse
  // instead: all three callers already wrap this in try/catch and surface
  // "Scan failed", and creating nothing is recoverable where duplicating is not.
  const { data: existingRows, error: existingError } = await query;
  if (existingError) throw existingError;
  const existingByKey = new Map<string, any>();
  for (const r of existingRows ?? []) {
    const key = slotKeyFor(r.name, r.category, r.brand, r.model);
    if (!existingByKey.has(key)) existingByKey.set(key, r);
  }

  let created = 0;
  let updated = 0;
  for (const [key, row] of byKey) {
    const match = existingByKey.get(key);
    if (match) {
      const patch = mergeEquipment(match, row);
      if (Object.keys(patch).length) {
        const { error } = await supabase.from("equipment").update(patch as never).eq("id", match.id);
        if (!error) {
          Object.assign(match, patch);
          updated++;
        }
      }
    } else {
      const { data, error } = await supabase.from("equipment").insert(row as never).select("*").single();
      if (!error) {
        created++;
        if (data) existingByKey.set(key, data);
      }
    }
  }
  return { created, updated };
}

/** Merge already-duplicated equipment rows for a pool down to one per device. */
export async function consolidateEquipment(locationId: string): Promise<number> {
  const { data: rows, error: rowsError } = await supabase
    .from("equipment")
    .select("*")
    .eq("property_id", locationId)
    .eq("status", "active")
    .order("created_at");
  if (rowsError) console.error("Couldn't read equipment", rowsError);
  if (!rows?.length) return 0;

  const groups = new Map<string, any[]>();
  for (const r of rows as any[]) {
    const key = `${r.body_of_water_id ?? "none"}::${slotKeyFor(r.name, r.category, r.brand, r.model)}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  let removed = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Keep the manually-entered record if there is one, else the oldest.
    const keeper = group.find((g) => !g.ai_detected) ?? group[0];
    const merged: Record<string, any> = { ...keeper };
    for (const dup of group) {
      if (dup.id === keeper.id) continue;
      Object.assign(merged, mergeEquipment(merged, dup));
    }
    const patch: Record<string, any> = {};
    for (const [k, v] of Object.entries(merged)) {
      if (k !== "id" && JSON.stringify(v) !== JSON.stringify((keeper as any)[k])) patch[k] = v;
    }
    if (Object.keys(patch).length) {
      await supabase.from("equipment").update(patch as never).eq("id", keeper.id);
    }
    const dupIds = group.filter((g) => g.id !== keeper.id).map((g) => g.id);
    const { error } = await supabase.from("equipment").delete().in("id", dupIds);
    if (!error) removed += dupIds.length;
  }
  return removed;
}

export async function scanImage(imageBase64: string): Promise<ScannedEquipment[]> {
  const { data, error } = await supabase.functions.invoke("scan-equipment", { body: { imageBase64 } });
  if (error) throw error;
  return (data?.equipment ?? []) as ScannedEquipment[];
}

/**
 * Scan the "equipment" tagged photos for a pool.
 *
 * Read straight from visit_photos rather than the location_photos compat view,
 * which does not expose body_of_water_id — without it every scanned photo
 * would lose the pool/spa it belongs to.
 *
 * NOTE: visit_photos has no `equipment_scanned_at` column, so a photo cannot be
 * stamped as analyzed and the sweep is not once-per-photo any more. The caller
 * fires this at most once per Equipment-tab mount and upsertScannedEquipment
 * merges rather than duplicates, so repeats cost model calls, not bad data.
 * Restoring "exactly once" needs that column on visit_photos.
 */
export async function scanPendingEquipmentPhotos(
  locationId: string,
  waterBodyId?: string | null,
): Promise<{ scanned: number; created: number; updated: number }> {
  const { data: photos, error } = await supabase
    .from("visit_photos")
    .select("id, storage_path, body_of_water_id")
    // visit_photos_phase_check only permits lowercase
    // 'before'|'after'|'issue'|'equipment'|'other'. Filtering on "Equipment"
    // matched zero rows, so the scanner silently never ran.
    .eq("property_id", locationId)
    .eq("phase", "equipment")
    // A trashed photo must not become equipment. This sweep does not just read:
    // it feeds the vision model and then creates or updates rows in `equipment`
    // from whatever it finds, so an unfenced read turns a photo the company
    // withdrew into a permanent record of the customer's hardware.
    .is("deleted_at", null)
    .limit(10);
  if (error || !photos?.length) return { scanned: 0, created: 0, updated: 0 };

  let created = 0;
  let updated = 0;
  let scanned = 0;
  for (const photo of photos) {
    try {
      const parsed = photo.storage_path ? parseStoredPath(photo.storage_path) : null;
      if (!parsed) continue;
      const { data: blob, error: blobError } = await supabase.storage.from(parsed.bucket).download(parsed.path);
      if (blobError) console.error("Couldn't download the equipment photo from storage", blobError);
      if (!blob) continue;
      const items = await scanImage(await blobToDataUrl(blob));
      const res = await upsertScannedEquipment(items, {
        locationId,
        waterBodyId: photo.body_of_water_id ?? waterBodyId ?? null,
        photoPath: photo.storage_path,
        photoId: photo.id,
      });
      created += res.created;
      updated += res.updated;
      scanned++;
    } catch (e) {
      console.error("equipment photo scan failed", e);
    }
  }
  return { scanned, created, updated };
}