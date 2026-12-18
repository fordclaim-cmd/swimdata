import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import { HelmetProvider } from "react-helmet-async";
import App from "./App.tsx";
import "./index.css";
import { supabase } from "@/integrations/supabase/client";
import { installReadableEdgeFunctionErrors } from "@/lib/edge-errors";
import { installFriendlyToastErrors } from "@/lib/friendly-errors";
import { toast } from "sonner";
import { initErrorReporting } from "@/lib/error-reporting";

initErrorReporting();

// Every error toast shows a plain-English message instead of "Error".
installFriendlyToastErrors(toast);

// Surface real server-side messages (e.g. "Missing email…") on every
// supabase.functions.invoke call instead of the generic SDK string
// "Edge Function returned a non-2xx status code".
installReadableEdgeFunctionErrors(supabase);

function syncViewportVariables() {
  const root = document.documentElement;

  const updateViewportHeight = () => {
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    root.style.setProperty("--app-viewport-height", `${viewportHeight}px`);
  };

  const setKeyboardHeight = (height: number) => {
    const px = Math.max(height, 0);
    root.style.setProperty("--keyboard-inset-height", `${px}px`);
    // On web/PWA the visual viewport already shrinks by the keyboard height, so
    // layout math that starts from --app-viewport-height must NOT subtract it
    // again. Native webviews keep the full-height viewport, so there the inset
    // is real.
    root.style.setProperty(
      "--keyboard-layout-inset",
      Capacitor.isNativePlatform() ? `${px}px` : "0px",
    );
  };

  const updateFromViewport = () => {
    updateViewportHeight();

    if (Capacitor.isNativePlatform()) return;

    const visualViewport = window.visualViewport;
    if (!visualViewport) return;

    const derivedKeyboardHeight = Math.max(
      0,
      window.innerHeight - visualViewport.height - visualViewport.offsetTop,
    );

    setKeyboardHeight(derivedKeyboardHeight > 80 ? derivedKeyboardHeight : 0);
  };

  updateFromViewport();

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateFromViewport);
    window.visualViewport.addEventListener("scroll", updateFromViewport);
  } else {
    window.addEventListener("resize", updateViewportHeight);
  }

  return setKeyboardHeight;
}

// Initialize native plugins when running on iOS/Android
async function initNativePlugins() {
  const setKeyboardHeight = syncViewportVariables();

  if (Capacitor.isNativePlatform()) {
    // Lets CSS target the shell without JS re-renders (see index.css `html.native`).
    document.documentElement.classList.add("native");
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    const { SplashScreen } = await import("@capacitor/splash-screen");
    const { Keyboard } = await import("@capacitor/keyboard");

    // Capacitor's Style enum is named after the BACKGROUND: Style.Light = dark
    // icons for a light background (white MobileHeader `bg-card` on iOS);
    // Style.Dark = light (white) icons for Android's blue `#1a7cc1` status bar.
    // Launch splash stays Style.Dark on `#0B346C` in capacitor.config.ts.
    StatusBar.setStyle({
      style: Capacitor.getPlatform() === "ios" ? Style.Light : Style.Dark,
    }).catch(() => {});
    if (Capacitor.getPlatform() === "android") {
      // setBackgroundColor is a no-op on iOS; calling it there logs warnings.
      StatusBar.setBackgroundColor({ color: "#1a7cc1" }).catch(() => {});
      // Android 15 (API 35) forces edge-to-edge; explicitly disable overlay
      // so the status bar doesn't draw on top of our fixed header.
      StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});

      // On Android 15+ `setOverlaysWebView` is a no-op and the WebView never
      // reports env(safe-area-inset-*), so headers slide under the status bar
      // and the tab bar under the gesture pill. This plugin pads the WebView
      // by the real system-bar insets and keeps them in sync on rotation.
      try {
        const { EdgeToEdge } = await import(
          "@capawesome/capacitor-android-edge-to-edge-support"
        );
        await EdgeToEdge.enable();
        await EdgeToEdge.setStatusBarColor({ color: "#1a7cc1" }).catch(() => {});
        await EdgeToEdge.setNavigationBarColor({ color: "#ffffff" }).catch(() => {});
        const applyInsets = async () => {
          try {
            const insets = await EdgeToEdge.getInsets();
            const root = document.documentElement;
            root.style.setProperty("--android-inset-top", `${insets.top}px`);
            root.style.setProperty("--android-inset-bottom", `${insets.bottom}px`);
          } catch {
            /* plugin unavailable in this build */
          }
        };
        await applyInsets();
        window.addEventListener("resize", applyInsets);
        window.addEventListener("orientationchange", applyInsets);
      } catch {
        /* older Android / plugin not synced yet */
      }
    }

    SplashScreen.hide().catch(() => {});

    Keyboard.setAccessoryBarVisible({ isVisible: false }).catch(() => {});
    Keyboard.setScroll({ isDisabled: false }).catch(() => {});
    Keyboard.addListener("keyboardWillShow", ({ keyboardHeight }) => setKeyboardHeight(keyboardHeight));
    Keyboard.addListener("keyboardDidShow", ({ keyboardHeight }) => setKeyboardHeight(keyboardHeight));
    Keyboard.addListener("keyboardWillHide", () => setKeyboardHeight(0));
    Keyboard.addListener("keyboardDidHide", () => setKeyboardHeight(0));
  }
}

initNativePlugins();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <HelmetProvider>
      <App />
    </HelmetProvider>
  </StrictMode>
);
