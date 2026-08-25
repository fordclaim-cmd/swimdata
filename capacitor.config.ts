import type { CapacitorConfig } from "@capacitor/cli";

// NOTE: Capacitor is slated for removal — native iOS/Android will be built as
// true native clients against the same Supabase backend. Kept building until then.
//
// Set CAP_ENV=release before `npx cap sync` / building in Android Studio to
// produce a release build that loads the bundled web assets instead of a dev server.
const isRelease = process.env.CAP_ENV === "release";

const config: CapacitorConfig = {
  appId: "com.onepolerapp.app",
  appName: "OnePolerApp",
  webDir: "dist",
  ...(isRelease
    ? {}
    : {
        server: {
          // Local dev server by default. Never point this at a deployed app you
          // do not own — the native shell would load that app's live data.
          url: process.env.CAP_DEV_SERVER_URL ?? "http://localhost:8080",
          cleartext: true,
          allowNavigation: ["*.supabase.co"],
        },
      }),
  ios: {
    contentInset: "automatic",
    allowsLinkPreview: false,
    scrollEnabled: false,
    // Was #ffffff, which produced a visible WHITE FLASH between the navy
    // splash and the app's first paint on every cold start. This is the colour
    // behind the web view before anything renders, so it must match the splash.
    backgroundColor: "#0B346C",
  },
  android: {
    overScrollMode: "never",
  },
  plugins: {
    Camera: { presentationStyle: "fullScreen" },
    // Light style = white icons (matches the blue pool-gradient header bg
    // applied at runtime in src/main.tsx). Keep both in sync.
    // LAUNCH value only: navy, matching the splash and app icon, so the status
    // bar does not sit in a different blue while the splash is up. main.tsx
    // switches it to the in-app header colour once the app has painted.
    StatusBar: { style: "LIGHT", backgroundColor: "#0B346C", overlaysWebView: false },
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      androidScaleType: "CENTER_CROP",
      showSpinner: false,
      splashFullScreen: true,
      splashImmersive: true,
    },
    // "native" prevents the Android keyboard from hiding focused inputs.
    // iOS still benefits from "body" resize; the iOS runtime ignores this
    // value when the keyboard plugin handles it natively there.
    Keyboard: { resize: "native", resizeOnFullScreen: true },
  },
};

export default config;