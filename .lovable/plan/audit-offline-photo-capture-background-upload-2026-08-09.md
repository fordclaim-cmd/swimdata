# Audit — Offline photo capture & background upload

Verdict: the native background machinery exists and is well built, but it is only reached **after a failed foreground upload**. Every capture path first tries `supabase.storage...upload()` from the webview — the desk-test path, and the one that dies when the tech pockets the phone. Two further real gaps: the camera returns Base64 (never a file URI copied into `Directory.Data`), and there is no storage-side backstop trigger.

## Item by item

**1. Transfer mechanism — PARTIAL FAIL.** Native transfer exists:
`src/lib/native-photo-queue.ts:300` — `const { id: uploadId } = await Uploader.startUpload({ filePath: uri, serverUrl: ..., method: "POST", uploadType: "binary", maxRetries: 0, ... })`
But it is not the primary path. `src/lib/photo-outbox.ts:190` — `const r = await uploadLocationPhoto(file, resolvedOpts);` runs first on every capture; only `catch (err)` + `isNetworkFailure(err)` routes to `enqueueNativePhoto` (lines 194-199). `uploadLocationPhoto` uses `supabase.storage.from("location-photos").upload(...)` (`src/lib/upload-location-photo.ts:102`). On a weak-but-alive connection the fetch hangs up to 90s and the webview suspends long before the timeout fires — no failure, so nothing is ever handed to the uploader.
Fix: on native, enqueue unconditionally and return immediately; no foreground fetch at all.

**2. Service worker / Background Sync / navigator.onLine — PARTIAL FAIL.** No service worker or Background Sync anywhere (confirmed by search). `@capacitor/network` is used correctly: `src/lib/native-photo-queue.ts:426` — `Network.addListener("networkStatusChange", (s) => { if (s.connected) void flushNativeQueue(); })`. But `navigator.onLine` is still in the photo path: `src/lib/photo-outbox.ts:128`, `src/lib/upload-conditions.ts:87` (`const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;`), `src/lib/upload-location-photo.ts:112`. Unreliable in a Capacitor webview.
Fix: use `Network.getStatus()` on native in those three spots.

**3. Where the bytes live — PARTIAL.** Native queue writes to disk: `src/lib/native-photo-queue.ts:169` — `await Filesystem.writeFile({ path: localPath, directory: Directory.Data, data: await blobToBase64(blob) })`. But the web fallback still parks Blobs in IndexedDB (`src/lib/photo-outbox.ts:204` — `putOp({ id: crypto.randomUUID(), blob, ... })`), and every capture holds files in React state — `src/components/PhotoCaptureBar.tsx:44` — `const [pending, setPending] = useState<File[]>([]);` — until the assign dialog is confirmed. Those are lost on force-quit.
Fix: write to `Directory.Data` at shutter press, before the dialog; the dialog only patches metadata.

**4. CameraResultType — FAIL.** `src/components/PhotoCaptureBar.tsx:66` — `resultType: CameraResultType.Base64,` and `src/lib/camera.ts:31` — `resultType: CameraResultType.Base64,`. Multi-MB images round-trip the JS bridge.
Fix: `CameraResultType.Uri` on native.

**5. Copy out of camera cache — DOES NOT EXIST.** No `Filesystem.copy` from a camera temp path anywhere. `PhotoCaptureBar.openLibrary` instead does `src/components/PhotoCaptureBar.tsx:85` — `const blob = await (await fetch(url)).blob();` on `p.webPath`, reading the purgeable cache into memory. Because of #4 there is no source URI to copy.
Fix: with Uri results, `Filesystem.copy({ from: photo.path, to: 'queued-photos/<uuid>.jpg', toDirectory: Directory.Data })` at capture time.

**6. Queue metadata — PASS.** `src/lib/native-photo-queue.ts:27` — `const QUEUE_KEY = "ppp_photo_queue_v1";` persisted at line 86 — `await Preferences.set({ key: QUEUE_KEY, value: JSON.stringify(updated) });`

**7. Serialized writes — PASS.** `src/lib/native-photo-queue.ts:80-91` — `function mutate<T>(...)` with `writeChain = next.catch(() => undefined);`. Every mutation funnels through it.

**8. Stuck 'uploading' recovery — PASS.** `src/lib/native-photo-queue.ts:265-272` — `i.status === "uploading" && i.startedAt && now - i.startedAt > STUCK_MS ? { ...i, status: "pending", startedAt: undefined, uploadId: undefined } : i` (STUCK_MS = 30 min).

**9. JWT at send time — PASS.** `src/lib/native-photo-queue.ts:283` — `const { data: sess } = await supabase.auth.getSession();` inside `flushNativeQueue`, per flush.

**10. maxRetries — PASS.** `src/lib/native-photo-queue.ts:306` — `maxRetries: 0,`

**11. 401 handling — PASS, with a nit.** `src/lib/native-photo-queue.ts:363-383` — any non-2xx sets `status: "error"` with `nextAttemptAt: Date.now() + backoff(attempts)`; the next flush re-mints the token. Nothing is dropped, but a 401 waits 30s+ instead of retrying immediately.

**12. Concurrency cap — PASS.** `src/lib/native-photo-queue.ts:31` — `const MAX_CONCURRENT = 2;`, enforced at lines 288-295 (`const slots = Math.max(0, MAX_CONCURRENT - inFlight);`).

**13. Listener before first flush — PASS.** `src/lib/native-photo-queue.ts:420` — `await Uploader.addListener("events", (event) => { void handleEvent(event); });` inside `initNativePhotoQueue`, before `void flushNativeQueue();` at line 436.

**14. statusCode checked — PASS.** `src/lib/native-photo-queue.ts:363` — `const ok = event.name === "completed" && statusCode >= 200 && statusCode < 300;`

**15. Ordering — PASS.** `src/lib/native-photo-queue.ts:391-401` — `const rowOk = await writeRow(item);` → `await deleteLocal(item.localPath);` → `await mutate((list) => list.filter((i) => i.id !== item.id));` → `await Uploader.acknowledgeEvent({ eventId: event.eventId });`

**16. Skip ack on row failure — PASS.** `src/lib/native-photo-queue.ts:392-397` — on `!rowOk` it marks the item errored and `return;`s without acknowledging, so the plugin replays the event next launch.

**17. UUID as object name and row id — PASS.** `src/lib/native-photo-queue.ts:139` — `const id = crypto.randomUUID();`; storage path line 184 — `storagePath: \`${folder}/${id}.${ext}\``; row id line 218 — `id: item.id,` in `writeRow`.

**18. x-upsert — PASS.** `src/lib/native-photo-queue.ts:311` — `"x-upsert": "true",`

**19. Upsert onConflict — PASS.** `src/lib/native-photo-queue.ts:232` — `{ onConflict: "id" },`

**20/21. Storage policies — PASS.** `storage.objects` has UPDATE policies for this bucket, scoped by first path segment: `Users can update own unassigned location photos` — USING and WITH CHECK both `bucket_id = 'location-photos' AND split_part(name,'/',1) = auth.uid()::text`; assigned photos use `can_access_location(split_part(name,'/',1)::uuid)`.

**22. captured_at — PASS in the queue, weak upstream.** `src/lib/native-photo-queue.ts:140` — `const capturedAt = (file instanceof File && file.lastModified) ? new Date(file.lastModified).toISOString() : new Date().toISOString();`, written as `taken_at: item.capturedAt`. But because of #4 the File is synthesised at `src/components/PhotoCaptureBar.tsx:71` — `new File([blob], ..., { lastModified: Date.now() })` — so camera "shoot time" is really "when the bridge returned", and library picks lose their original EXIF date entirely.
Fix: read EXIF `DateTimeOriginal` / file mtime from the Uri.

**23. storage.objects backstop trigger — DOES NOT EXIST.** Only `protect_objects_delete` and `update_objects_updated_at` exist on that table. If bytes land while the app is closed and the device never returns, no row is ever created.
Fix: AFTER INSERT trigger for `bucket_id = 'location-photos'` inserting a minimal `location_photos` row with the id parsed from the filename, `ON CONFLICT (id) DO NOTHING`.

**24. Info.plist — PASS.** `ios/App/App/Info.plist:11-14` — `<key>UIBackgroundModes</key><array><string>fetch</string></array>`. `processing` is absent, with a comment saying so intentionally.

**25. AndroidManifest — PASS.** `INTERNET`, `READ_EXTERNAL_STORAGE` (maxSdkVersion 32, plus `READ_MEDIA_IMAGES`/`READ_MEDIA_VIDEO` for 33+), `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC`, `ACCESS_NETWORK_STATE` all present.

## The scenario, as the code runs today

3 photos, 2 jobs, no signal, force-quit, signal at +90 min, app opened at +3.5 h.

1. Capture — `PhotoCaptureBar.openCamera()` → `CapCamera.getPhoto({ resultType: Base64 })` → `base64ToBlob` → held in React state as `pending`. **Force-quit before tapping Upload in the assign dialog loses all 3 photos.** Nothing is on disk yet.
2. Tap Upload — `confirmUpload()` → `uploadPhotoWithOutbox()` → `uploadLocationPhoto()` attempts a foreground `supabase.storage.upload`. With no signal it throws fast, `isNetworkFailure` is true, and `enqueueNativePhoto()` writes each JPEG to `Directory.Data/queued-photos/<uuid>.jpg` plus a Preferences entry. From this instant the photos are durable.
3. `enqueueNativePhoto` calls `flushNativeQueue()`; `canUploadNow()` reports offline and it returns. **No `Uploader.startUpload` was called, so the OS holds no background task.**
4. Force-quit — files and Preferences survive; no pending transfer with the OS.
5. +90 min, signal returns, app still closed — **nothing happens.** URLSession/WorkManager only move bytes for uploads already handed to them. There are none.
6. +3.5 h, app opens — `initNativePhotoQueue()` registers the listener, `flushNativeQueue()` mints a fresh JWT via `getSession()` (the 90-minute-old token is irrelevant — expiry is a non-issue here), starts 2 uploads then the third. Each 2xx `completed` → `writeRow` upsert with `taken_at = capturedAt` (the `Date.now()` from step 1, within seconds of the real shutter press) → local file deleted → queue entry removed → `acknowledgeEvent`.

So: bytes reach Storage at **T+3.5 h, when the user reopens the app.** Rows written seconds later. To answer your test directly — **background upload is not actually working for this scenario.** It works for a photo whose `startUpload` had already begun before backgrounding, but not for one queued while fully offline.

## Fixes I'd make, in priority order

1. **Enqueue-first on native** — `uploadPhotoWithOutbox` skips the foreground fetch entirely when `Capacitor.isNativePlatform()`.
2. **Hand the OS a pending upload while offline** — call `Uploader.startUpload` even when unreachable so URLSession/WorkManager resume it the moment the truck hits signal with the app closed. This is the single change that fixes step 5.
3. **`CameraResultType.Uri` + `Filesystem.copy` into `Directory.Data` at capture time**, before the assign dialog, so photos are durable at shutter press.
4. **Real capture time** from EXIF `DateTimeOriginal` / file mtime into `capturedAt`.
5. **`storage.objects` backstop trigger** creating a minimal `location_photos` row.
6. **Replace `navigator.onLine`** with `Network.getStatus()` on native in the three photo-path call sites.
7. Minor: instant re-mint retry on 401/403 instead of a 30s backoff.