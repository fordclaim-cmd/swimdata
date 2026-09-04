# iOS app via Capacitor: first build, review-safe gating, native feel

Date: 2026-09-04
Status: approved

## Goal

Ship OnePolerApp (`com.onepolerapp.app`) to the iOS App Store as a Capacitor shell
around the existing Vite/React web app. No rewrite. Techs are the primary users;
office roles can log in but their pages stay web-first.

The app has never been built for iOS. Xcode archives on this machine belong to a
different, unrelated product and must not be used or referenced.

## Decisions already made

- Keep Capacitor. The "slated for removal" note in `capacitor.config.ts` is
  superseded by this spec; update the comment.
- Login-only app. No signup, no SaaS subscription purchase, no billing portal, no
  Google sign-in on native. Avoids Apple 3.1.1 (IAP) and 5.1.1(v) (account deletion) obligations.
- Push notifications deferred. No sender exists; token registration is turned off
  by default on this build.
- Android is untouched. Every shared-code change is gated on platform and must keep
  the Android build green.

## Scope

### 1. iOS shell

- `npm install`, then `npx cap add ios` using Swift Package Manager. If any plugin
  lacks SPM support, install CocoaPods via Homebrew and use pods instead. Record
  which path was taken in the README.
- Commit `ios/`. Remove the blanket `ios/` and `android/` ignore lines from
  `.gitignore`; keep `ios/App/Pods/`, `ios/App/build/`, and DerivedData ignored.
  Rationale: Info.plist strings, privacy manifest, icons, splash, and signing
  config live in `ios/` and are lost on regeneration.
- `ios/App/App/Info.plist` gains:
  - `NSCameraUsageDescription`
  - `NSPhotoLibraryUsageDescription`
  - `NSPhotoLibraryAddUsageDescription`
  - `NSLocationWhenInUseUsageDescription`
  - `ITSAppUsesNonExemptEncryption = false`
  - iPhone-only device family, portrait orientation only.
- `ios/App/App/PrivacyInfo.xcprivacy` declaring required-reason APIs used by the
  app and Capacitor core (UserDefaults, file timestamps, system boot time,
  disk space), with the standard reason codes. Tracking: none.
- Icons and splash generated with `@capacitor/assets` from `public/icon-1024.png`
  on navy `#0B346C`, matching the existing `backgroundColor` and StatusBar config.
- `package.json` scripts:
  - `ios:build` = `vite build && CAP_ENV=release npx cap sync ios`
  - `ios:open` = `npx cap open ios`
- Marketing version and build number set in Xcode; `useAppUpdateCheck` already
  reads them via `App.getInfo()` on native.

### 2. Native routing and gating

All gating uses `Capacitor.isNativePlatform()`. A single helper
`src/lib/native.ts` exports `isNative()` so tests can mock one place.

- Root route: on native, `/` redirects to `/my-routes` when authenticated and
  `/auth` when not. Marketing routes (`/`, `/pricing`, `/signup`) are not
  registered on native.
- `PhotosRoute` redirect for non-admin/manager on native goes to `/my-routes`
  instead of `/`.
- `Auth.tsx`: sign-up links hidden on native. The Google sign-in button is also
  hidden on native: Google rejects OAuth inside embedded web views, and offering
  any third-party social login triggers Apple 4.8 (Sign in with Apple required).
- `BillingTab.tsx` and `PlanGate.tsx`: on native, hide upgrade, checkout, and
  billing-portal buttons. Show plain text: "Manage your plan from a computer at
  onepolerapp.com". No hyperlink.
- `usePushTokenRegistration`: no-op unless `VITE_PUSH_ENABLED === "true"`.
  Default unset. No push entitlement added to the Xcode target in v1.

### 3. Native feel

- Swipe-back: subclass `CAPBridgeViewController` in `ios/App/App/` and set
  `webView.allowsBackForwardNavigationGestures = true` in `viewDidLoad`, wire it
  in `Main.storyboard`. Router history entries from `BrowserRouter` are honored
  by WKWebView.
- Haptics: add `@capacitor/haptics`. Fire light impact on pull-to-refresh
  trigger, medium impact on visit completed, light on photo captured. Wrapped in
  `src/lib/haptics.ts`, no-op on web.
- CSS, applied only when `<html>` has class `native` (set in `main.tsx`):
  `-webkit-touch-callout: none` and `user-select: none` on header, tab bar, and
  buttons; `-webkit-tap-highlight-color: transparent` globally. Inputs and
  content areas keep selection.
- External links: one helper `openExternal(url)` in `src/lib/open-external.ts`.
  On native uses `@capacitor/browser` (SFSafariViewController); on web uses
  `window.open(url, "_blank", "noopener")`. Replace all current `window.open`
  call sites that open http(s) URLs. `tel:` and `mailto:` links are untouched.

### 4. Offline

No code change. The IndexedDB operation outbox and the Filesystem-backed native
photo queue already exist. Verification only: airplane-mode photo capture on a
device, then reconnect and confirm drain.

### 5. Store readiness (manual, user performs in App Store Connect)

- Register bundle ID `com.onepolerapp.app` and create the app record.
- Privacy nutrition labels: contact info, precise location, photos or videos,
  user ID, diagnostics (Sentry). Data linked to user, not used for tracking.
- Privacy policy URL `https://www.onepolerapp.com/privacy`, support URL on the
  same domain.
- Reviewer demo account: seeded company with at least one route, several visits,
  and customers. Credentials go in the App Review notes, never in the repo.
- Screenshots: 6.9-inch iPhone set.
- After the app is live, insert a row in `app_versions` for platform `ios` with
  the store URL so the update prompt works.

### 6. Testing

- Vitest: gating behavior for root redirect, Auth sign-up links, BillingTab,
  PlanGate, push hook, and `openExternal`, with `isNative()` mocked both ways.
- Simulator smoke (iOS Simulator): cold start shows navy splash without white
  flash, login, `/my-routes`, visit detail, photo capture (simulator uses photo
  library), pull-to-refresh, swipe-back.
- TestFlight on a physical iPhone: camera, GPS, offline photo queue drain,
  keyboard insets on forms.
- `npm run verify` stays green. Android `npx cap sync android` still succeeds.

## Out of scope

Push sender and entitlement, universal links, In-App Purchase, in-app account
deletion, persisted react-query cache, dark mode, iPad layout.

## Risks

- Apple 4.2 minimum-functionality rejection. Mitigated by camera, GPS, offline
  queue, haptics, and swipe-back being real native behaviors. If rejected, the
  reply cites those and the tech workflow.
- SPM support gaps in third-party plugins (`@capgo/capacitor-uploader`). Fallback
  is CocoaPods.
- WKWebView storage eviction of IndexedDB under disk pressure. Photo bytes are
  already on the Filesystem; only queue metadata is in IndexedDB. Accepted for v1.
