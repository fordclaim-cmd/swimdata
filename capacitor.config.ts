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
    backgroundColor: "#ffffff",
  },
  android: {
    overScrollMode: "never",
  },
  plugins: {
    Camera: { presentationStyle: "fullScreen" },
    // Light style = white icons (matches the blue pool-gradient header bg
    // applied at runtime in src/main.tsx). Keep both in sync.
    StatusBar: { style: "LIGHT", backgroundColor: "#1a7cc1", overlaysWebView: false },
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