# Foreground service permission + Android package ID

## Who added it, and why

Two independent sources, both verified in this repo:

1. **Our own manifest.** `android/app/src/main/AndroidManifest.xml` declares `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_DATA_SYNC` explicitly, with a comment about background photo uploads. It was added on 2026-08-08 in the offline photo upload work (commit `3b8c03ab`).
2. **The upload plugin's own manifest.** `@capgo/capacitor-uploader` ships `node_modules/@capgo/capacitor-uploader/android/src/main/AndroidManifest.xml`, which registers `net.gotev.uploadservice.UploadService` with `android:foregroundServiceType="dataSync"`. So even if we strip our line with `tools:node="remove"`, the merged manifest still contains a dataSync foreground service — and removing the permission while that service exists is exactly the runtime-crash case the note warns about.

So the advice's Path A (strip it) does not apply here. Our photo queue really does run a foreground service: the uploader is built on gotev android-upload-service, which posts a progress notification and calls `startForeground`.

## What is accurate in the note, and what isn't

Accurate:
- The Play declaration must be filed honestly: **Network processing -> Other**, not "Backing up, restoring".
- A short demo video showing the notification is required.
- iOS needs no declaration; the plugin already uses a background `URLSession`, which is the right analog.
- Android package names are permanent after the first Play release.

Not accurate for this project:
- "Nothing calls setForeground, just remove it" — the plugin's service does.
- "Foreground service and auto-resume-when-connectivity-returns don't go together" — true in general, but our flow starts the upload while the app is in the foreground (the tech shoots the photo), and the OS continues the transfer; we do not attempt a background-initiated foreground service start. The Android 12+ restriction is not being hit.

## Recommended actions

1. **Keep the permission.** No manifest change. Note in the code comment that the permission is also required by the uploader plugin's service so nobody strips it later.
2. **File the Play declaration** as Network processing -> Other, with a description along the lines of: technicians photograph pool service in areas with no coverage; photos queue on-device and upload with a progress notification so the tech can confirm submission.
3. **Record the 45s demo video** (airplane mode on, capture photos, show `/photos/pending` queue, airplane mode off, show progress notification, show completion) and link it unlisted.
4. **Decide the Android package ID before first Play release.** Current state: Android `app.lovable.floridasbestpools` (manifest, `build.gradle`, `capacitor.config.ts`, `google-services.json`), iOS `com.floridasbestpools.crm`. If the Play listing is not live yet, aligning Android to `com.floridasbestpools.crm` is a one-time change: appId in `capacitor.config.ts`, `namespace`/`applicationId` in `android/app/build.gradle`, the Java package path under `android/app/src/main/java`, the deep-link scheme in the manifest, plus a new Firebase Android app and fresh `google-services.json`. After first publish it is permanent.

## Technical notes

Nothing about the JS upload queue needs to change. `src/lib/native-photo-queue.ts` hands bytes to the plugin (background URLSession on iOS, upload service on Android), keeps durable metadata in Preferences and files in `Directory.Data`, and gates on `upload-conditions.ts`. That design is correct for both stores.
