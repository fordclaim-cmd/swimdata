# Offline photo upload: what we have vs. what that spec proposes

## Short answer
About 70% of that spec already exists in the app — it's close to what I built when techs reported lost uploads. The one thing we genuinely do **not** have is the piece the spec is really about: **uploads that continue after the app is backgrounded or force-quit.** Everything we do today runs in JavaScript inside the webview, so when iOS suspends the app mid-upload, the transfer stops until the tech opens the app again.

So it wouldn't solve a problem we ignored, but it would close the last real gap.

## Already in place
- Photos are compressed (~1600px, ~75% quality) before queueing, so a queued photo is a few hundred KB, not 4 MB.
- A persistent queue survives app restarts (IndexedDB), with attempt counts, error text, and a subscribe hook for a "N waiting" badge.
- Every upload path (visit before/after, property page, photo capture bar) falls into the queue on failure.
- Upload timeouts (90s photo / 5 min video) so a half-open cell connection fails and retries instead of hanging forever.
- If the file lands in storage but the database row fails, we clean up the orphan and retry the whole operation.
- Retry on reconnect, on app resume, and every 30 seconds while the app is open.

## Real gaps the spec would fix
1. **Background / closed-app transfer.** Ours only runs while the app is open and foregrounded. The spec's native uploader (background URLSession on iOS, WorkManager on Android) keeps sending after the tech pockets the phone.
2. **Bytes in IndexedDB instead of the filesystem.** It works, but a webview data wipe or a very large queue is riskier than files in app storage.
3. **No idempotency key.** We don't use a client-generated UUID as both filename and row id, so a retry after an ambiguous failure can theoretically duplicate.
4. **Auth token age.** The session should be re-minted at send time, not capture time, for photos queued hours earlier.
5. **No queue screen.** Techs can't see what's pending, why it failed, or retry/discard individual items.

## Where I'd push back on the spec
- It assumes a greenfield `job_photos` table and `job-photos` bucket. We already have an established photo table, bucket, and storage policies. Building a parallel system would fork photo handling in two. The right move is to swap the **transport** underneath the existing queue, not add a second queue.
- The storage-trigger backstop assumes the spec's `{tech}/{job}/{uuid}.jpg` path convention — worth adding, but mapped to our existing paths and columns.
- `READ_EXTERNAL_STORAGE` isn't needed on modern Android for this flow.

## Proposed work (if you approve)
1. Add the native background uploader plugin; keep the existing outbox as the source of truth and replace only the transfer step on native.
2. Move queued bytes from IndexedDB to app filesystem storage; keep metadata in durable native key-value storage. Web keeps the current path.
3. Give every queued photo a client UUID used as both storage filename and row id; upsert on conflict so retries can't duplicate.
4. Register the native upload event listener at app start so completions that land while the app is closed get their database row written on next launch.
5. Re-mint the auth session at flush time; cap at 2 concurrent uploads; exponential backoff 30s doubling to 1 hour.
6. Add a "Pending photos" screen: thumbnail, capture time, pool, last error, Retry / Discard.
7. Native config: iOS background fetch mode; Android internet + foreground service permissions.
8. Migration: an update policy so upsert works, plus a storage-path-derived backstop trigger, both mapped to our existing photo table and bucket.

## Technical notes
- Touched: `src/lib/photo-outbox.ts` (transport swap + filesystem storage), `src/lib/upload-location-photo.ts` (UUID-keyed idempotent path), a new pending-photos screen, app init, `ios/App/App/Info.plist`, `android/app/src/main/AndroidManifest.xml`.
- No change to how photos display today; capture-time vs upload-time handling stays as-is.
- Native changes require pulling the repo and running `npx cap sync` before device testing.