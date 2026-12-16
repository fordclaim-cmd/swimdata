import type { CapacitorConfig } from "@capacitor/cli";

// Capacitor is the shipping strategy for iOS and Android. Decided 2026-09-04;
// see docs/superpowers/specs/2026-09-04-ios-capacitor-polish-design.md.
//
// Native builds ship the web assets INSIDE the app by default, so `npx cap sync`
// never accidentally ships a localhost binary and the app opens offline.
// Set CAP_ENV=live before `npx cap sync` only when you want a hot-reload dev build.
const isLiveReload = process.env.CAP_ENV === "live";

const config: CapacitorConfig = {
  appId: "com.onepolerapp.app",
  appName: "OnePolerApp",
  webDir: "dist",
  ...(isLiveReload
    ? {
        server: {
          // Local dev server only when CAP_ENV=live. Never point this at a
          // deployed app you do not own — the native shell would load that app's live data.
          url: process.env.CAP_DEV_SERVER_URL ?? "http://localhost:8080",
          cleartext: true,
          allowNavigation: ["*.supabase.co"],
        },
      }
    : {}),
  ios: {
    // "never": the web view runs to the bottom edge and the page pads itself
    // with env(safe-area-inset-bottom) (tab bar, action bars, FABs already do).
    // "automatic" left a navy band under the tab bar in the home-indicator zone.
    contentInset: "never",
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
    // Android 15+ forces edge-to-edge; this plugin pads the webview by the
    // real system-bar insets so headers/tab bars aren't cut off.
    EdgeToEdge: { statusBarColor: "#1a7cc1", navigationBarColor: "#ffffff" },
    // Capacitor's Style enum is named after the BACKGROUND: "DARK" = light
    // (white) icons for a dark background, which is what the navy launch bar and
    // the blue in-app bar need. "LIGHT" gave black icons on navy. Keep in sync
    // with src/main.tsx.
    // LAUNCH value only: navy, matching the splash and app icon, so the status
    // bar does not sit in a different blue while the splash is up. main.tsx
    // switches it to the in-app header colour once the app has painted.
    StatusBar: { style: "DARK", backgroundColor: "#0B346C", overlaysWebView: false },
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