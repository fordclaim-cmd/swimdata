# iOS release checklist

Manual steps in App Store Connect and Xcode. Everything in the repo is done by
the plan; these need a human with the Apple account.

## One-time

- [ ] developer.apple.com → Identifiers → register App ID `com.onepolerapp.app`.
      Capabilities: none (no push in v1).
- [ ] App Store Connect → My Apps → New App. Name `OnePolerApp`, bundle
      `com.onepolerapp.app`, SKU `onepolerapp-ios`, primary language English (US).
- [ ] Xcode → App target → Signing & Capabilities → Team = your team,
      Automatically manage signing. Confirm no Push Notifications capability.
- [ ] Xcode → General → Version is already `1.0.0`, Build `1` (set in the
      project). Bump Build for every upload.

- [ ] Google Maps on the phone: the web view's origin is `capacitor://localhost`,
      which the browser-restricted Maps key (`GOOGLE_MAPS_API_KEY`) rejects. The
      map page then calls `maps-api?fallback=1`, which returns a key only when
      the Supabase secret `GOOGLE_MAPS_NATIVE_KEY` is set (Edge Functions →
      Secrets). It never returns `GOOGLE_API_KEY`, the server key. Create a new
      key in Google Cloud → Credentials: application restriction "None", API
      restriction "Maps JavaScript API" only, and a daily quota cap; paste it as
      `GOOGLE_MAPS_NATIVE_KEY`. Until then the Map tab shows "Map couldn't load".

## Per submission

- [ ] `npm run verify`, then `npm run ios:build`.
- [ ] Xcode → Product → Archive → Distribute App → App Store Connect → Upload.
- [ ] Expect an "ITMS-90078: Missing Push Notification Entitlement" email
      after upload: the push plugin is compiled in but v1 has no entitlement.
      Ignore it.
- [ ] TestFlight: install on a physical iPhone. Check camera, GPS geotag,
      airplane-mode photo capture then reconnect and confirm the queue drains,
      keyboard insets on the visit notes field. Photo uploads cannot be verified
      in the simulator: it has no background URLSession service (nsurlsessiond
      rejects the process), so the native uploader fails with "unknown error"
      and the photo stays in Pending photos. Real devices are unaffected.
- [ ] App Information: privacy policy URL `https://www.onepolerapp.com/privacy`,
      support URL `https://www.onepolerapp.com/`, category Business.
- [ ] App Privacy: Contact Info (email), Location (precise), Photos or Videos,
      User ID, Diagnostics (crash data). All linked to user except diagnostics.
      No tracking.
- [ ] Age rating: 4+.
- [ ] Screenshots: 6.9-inch iPhone set (login, My Routes, visit detail,
      photo capture, map). Take them in the simulator with ⌘S.
- [ ] App Review Information: demo account credentials for a seeded company
      with at least one route, several visits and customers. Notes:
      "Business app for pool service technicians. Accounts are provisioned by
      the company owner on the web; there is no in-app purchase or signup."
- [ ] Export compliance is answered by `ITSAppUsesNonExemptEncryption=false`
      in Info.plist; no manual answer needed.
- [ ] Submit for review.

## After approval

`app_versions` is tenant-scoped: one row per (company, platform), `company_id`
is NOT NULL, and RLS fences it. Two ways to add the iOS row so the in-app
update prompt works:

- [ ] Per company, in the app: Settings → App Versions (the `app-versions`
      tab, `src/components/admin/AppVersionManager.tsx`) → add platform `ios`,
      minimum `1.0.0`, latest `1.0.0`, the store URL, enabled.
- [ ] All companies at once, from the Supabase SQL editor. The SQL editor
      runs as the table owner (`postgres`) with no tenant session; RLS is
      enabled but not forced on this table, so `company_id` must be supplied
      explicitly or the insert trigger raises:

    insert into public.app_versions
      (company_id, platform, minimum_version, latest_version, store_url, is_blocking, enabled)
    select c.id, 'ios', '1.0.0', '1.0.0', 'https://apps.apple.com/app/id<APPLE_ID>', false, true
    from public.companies c
    on conflict (company_id, platform) do update
      set latest_version = excluded.latest_version,
          store_url      = excluded.store_url,
          enabled        = true;

  Replace `<APPLE_ID>` with the numeric Apple ID shown in App Store Connect.
  Companies created later have no row until one of these steps is repeated
  for them.

Push: `VITE_PUSH_ENABLED` gates registration on both platforms. Set it to
`"true"` for the Android build too once a sender exists.
