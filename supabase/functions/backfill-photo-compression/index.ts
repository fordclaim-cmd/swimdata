import { createClient } from "npm:@supabase/supabase-js@2";
import { Image } from "https://deno.land/x/imagescript@1.2.17/mod.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/**
 * One-time (re-runnable) backfill that resizes every existing photo in the
 * `location-photos` bucket to max 1600px JPEG q75. Overwrites the file at
 * the same storage path so DB rows + metadata (caption, tag, uploader,
 * taken_at, lat/lng, visit_id, property_id) are untouched.
 *
 * Idempotent via `location_photos.compressed_at` — rows with a non-null
 * value are skipped. Runs in batches; call repeatedly until `remaining=0`.
 *
 * POST body: { "batchSize": 25 }   (default 25, max 100)
 */

const MAX_EDGE = 1600;
const JPEG_QUALITY = 75;
const DEFAULT_BATCH = 3;
// Hard CPU budget per invocation (edge worker limit is ~2s wall / CPU).
// Stop pulling new images once we've burned this much, return what we have.
const TIME_BUDGET_MS = 1200;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

  // Require admin caller
  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userRes } = await userClient.auth.getUser();
  if (!userRes?.user) {
    return json({ error: "unauthorized" }, 401);
  }
  const { data: isAdmin } = await userClient.rpc("has_role", {
    _user_id: userRes.user.id,
    _role: "admin",
  });
  if (!isAdmin) return json({ error: "forbidden" }, 403);

  let batchSize = DEFAULT_BATCH;
  try {
    const body = await req.json();
    if (typeof body?.batchSize === "number") {
      batchSize = Math.min(10, Math.max(1, Math.floor(body.batchSize)));
    }
  } catch { /* no body — use default */ }

  const admin = createClient(supabaseUrl, serviceKey);

  // Pull next batch of un-compressed photos (oldest first)
  const { data: rows, error: selErr } = await admin
    .from("location_photos")
    .select("id, photo_url")
    .is("compressed_at", null)
    .eq("media_type", "photo")
    .order("created_at", { ascending: true })
    .limit(batchSize);

  if (selErr) return json({ error: selErr.message }, 500);

  // Total remaining for progress UI
  const { count: remainingBefore } = await admin
    .from("location_photos")
    .select("id", { count: "exact", head: true })
    .is("compressed_at", null)
    .eq("media_type", "photo");

  let processed = 0;
  let skipped = 0;
  let failed = 0;
  let bytesBefore = 0;
  let bytesAfter = 0;
  const errors: { id: string; error: string }[] = [];

  const startedAt = Date.now();
  for (const row of rows ?? []) {
    if (Date.now() - startedAt > TIME_BUDGET_MS) break;
    try {
      const stored: string = row.photo_url ?? "";
      if (!stored || /^https?:\/\//i.test(stored)) {
        await admin.from("location_photos")
          .update({ compressed_at: new Date().toISOString() })
          .eq("id", row.id);
        skipped += 1;
        continue;
      }

      const path = stored.startsWith("location-photos/")
        ? stored.slice("location-photos/".length)
        : stored;

      const { data: blob, error: dlErr } = await admin.storage
        .from("location-photos").download(path);
      if (dlErr?.message?.toLowerCase().includes("object not found")) {
        await admin.from("location_photos")
          .update({ compressed_at: new Date().toISOString() })
          .eq("id", row.id);
        skipped += 1;
        continue;
      }
      if (dlErr || !blob) throw new Error(dlErr?.message || "download failed");

      const original = new Uint8Array(await blob.arrayBuffer());
      bytesBefore += original.length;

      // Skip files already smaller than 250KB — re-encoding usually makes
      // them larger, not smaller. Mark as compressed so we skip next time.
      if (original.length < 250_000) {
        await admin.from("location_photos")
          .update({ compressed_at: new Date().toISOString() })
          .eq("id", row.id);
        skipped += 1;
        bytesAfter += original.length;
        continue;
      }

      let img;
      try {
        img = await Image.decode(original);
      } catch (e) {
        // Unsupported format (HEIC, weird PNG). Mark compressed so we
        // don't keep retrying it forever.
        await admin.from("location_photos")
          .update({ compressed_at: new Date().toISOString() })
          .eq("id", row.id);
        skipped += 1;
        bytesAfter += original.length;
        continue;
      }

      const maxDim = Math.max(img.width, img.height);
      if (maxDim > MAX_EDGE) {
        if (img.width >= img.height) {
          img.resize(MAX_EDGE, Image.RESIZE_AUTO);
        } else {
          img.resize(Image.RESIZE_AUTO, MAX_EDGE);
        }
      }

      const encoded = await img.encodeJPEG(JPEG_QUALITY);

      // Only overwrite if the new file is actually smaller.
      const finalBytes = encoded.length < original.length ? encoded : original;

      const { error: upErr } = await admin.storage
        .from("location-photos")
        .upload(path, finalBytes, {
          contentType: "image/jpeg",
          upsert: true,
        });
      if (upErr) throw new Error(upErr.message);

      await admin.from("location_photos")
        .update({ compressed_at: new Date().toISOString() })
        .eq("id", row.id);

      bytesAfter += finalBytes.length;
      processed += 1;
    } catch (e) {
      failed += 1;
      errors.push({ id: row.id, error: (e as Error).message });
    }
  }

  return json({
    processed,
    skipped,
    failed,
    batchSize,
    remainingBefore: remainingBefore ?? null,
    remainingAfter: Math.max(0, (remainingBefore ?? 0) - processed - skipped),
    bytesBefore,
    bytesAfter,
    savedBytes: Math.max(0, bytesBefore - bytesAfter),
    errors: errors.slice(0, 10),
  });

  function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});