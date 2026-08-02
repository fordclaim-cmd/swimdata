import { useEffect, useState } from "react";
import { Keyboard } from "@capacitor/keyboard";
import { Capacitor } from "@capacitor/core";

/**
 * Returns true while the virtual keyboard is visible.
 * Uses Capacitor Keyboard events on native, and falls back to
 * visualViewport/window resize + focus tracking for web/PWA.
 */
export function useKeyboardVisible() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let focusedElement: Element | null = null;

    // Native: Capacitor Keyboard events are the most reliable.
    if (Capacitor.isNativePlatform()) {
      const onShow = () => setVisible(true);
      const onHide = () => setVisible(false);

      const showPromise = Keyboard.addListener("keyboardWillShow", onShow);
      const hidePromise = Keyboard.addListener("keyboardWillHide", onHide);

      return () => {
        showPromise.then((listener) => listener.remove());
        hidePromise.then((listener) => listener.remove());
      };
    }

    // Web/PWA fallback: compare visual viewport height to window height.
    const editableTags = new Set(["INPUT", "TEXTAREA", "SELECT"]);
    const isEditable = (el: Element | null) =>
      !!el &&
      (editableTags.has(el.tagName) ||
        (el as HTMLElement).isContentEditable);

    const checkViewport = () => {
      const vv = window.visualViewport;
      if (!vv) return;
      // Keyboard is considered visible if the viewport shrinks by > 150px
      // while an editable element is focused.
      const heightDiff = window.innerHeight - vv.height;
      setVisible(isEditable(document.activeElement) && heightDiff > 150);
    };

    const onFocus = (e: FocusEvent) => {
      focusedElement = e.target as Element;
      // Delay slightly to allow viewport to settle after focus.
      setTimeout(checkViewport, 50);
    };

    const onBlur = () => {
      focusedElement = null;
      setVisible(false);
    };

    const vv = window.visualViewport;
    vv?.addEventListener("resize", checkViewport);
    window.addEventListener("focusin", onFocus);
    window.addEventListener("focusout", onBlur);

    return () => {
      vv?.removeEventListener("resize", checkViewport);
      window.removeEventListener("focusin", onFocus);
      window.removeEventListener("focusout", onBlur);
    };
  }, []);

  return visible;
}
