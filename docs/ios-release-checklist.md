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
- [ ] Xcode → General → Version `1.0.0`, Build `1`.

## Per submission

- [ ] `npm run verify`, then `npm run ios:build`.
- [ ] Xcode → Product → Archive → Distribute App → App Store Connect → Upload.
- [ ] TestFlight: install on a physical iPhone. Check camera, GPS geotag,
      airplane-mode photo capture then reconnect and confirm the queue drains,
      keyboard insets on the visit notes field.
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

- [ ] Insert the store row so the in-app update prompt works:

    insert into app_versions (platform, minimum_version, latest_version, store_url, release_notes, is_blocking, enabled)
    values ('ios', '1.0.0', '1.0.0', 'https://apps.apple.com/app/id<APPLE_ID>', null, false, true);

  Replace `<APPLE_ID>` with the numeric Apple ID shown in App Store Connect.
