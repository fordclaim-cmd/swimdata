import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
import { HelmetProvider } from "react-helmet-async";
import App from "./App.tsx";
import "./index.css";
import { supabase } from "@/integrations/supabase/client";
import { installReadableEdgeFunctionErrors } from "@/lib/edge-errors";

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
    root.style.setProperty("--keyboard-inset-height", `${Math.max(height, 0)}px`);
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
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    const { SplashScreen } = await import("@capacitor/splash-screen");
    const { Keyboard } = await import("@capacitor/keyboard");

    // White icons on the blue pool-gradient header. Must stay in sync with
    // the StatusBar block in capacitor.config.ts.
    StatusBar.setStyle({ style: Style.Light }).catch(() => {});
    if (Capacitor.getPlatform() === "android") {
      // setBackgroundColor is a no-op on iOS; calling it there logs warnings.
      StatusBar.setBackgroundColor({ color: "#1a7cc1" }).catch(() => {});
      // Android 15 (API 35) forces edge-to-edge; explicitly disable overlay
      // so the status bar doesn't draw on top of our fixed header.
      StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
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
  <HelmetProvider>
    <App />
  </HelmetProvider>
);
