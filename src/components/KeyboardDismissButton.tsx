import { useState, useEffect, forwardRef } from "react";
import { ChevronDown } from "lucide-react";

const KeyboardDismissButton = forwardRef<HTMLButtonElement>(function KeyboardDismissButton(_props, ref) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      const val = getComputedStyle(document.documentElement).getPropertyValue("--keyboard-inset-height").trim();
      const height = parseFloat(val) || 0;
      setVisible(height > 50);
    });

    // Watch for style changes on root (keyboard height var)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });

    return () => observer.disconnect();
  }, []);

  if (!visible) return null;

  const handleDismiss = () => {
    const active = document.activeElement as HTMLElement | null;
    active?.blur();
  };

  return (
    <button
      ref={ref}
      onClick={handleDismiss}
      onTouchStart={(e) => { e.preventDefault(); handleDismiss(); }}
      className="fixed right-3 z-[9999] flex items-center justify-center w-8 h-8 rounded-full bg-muted/90 border border-border shadow-md backdrop-blur-sm mobile-keyboard-safe-footer lg:hidden print:hidden"
      style={{ marginBottom: "0.5rem" }}
      aria-label="Dismiss keyboard"
    >
      <ChevronDown className="h-4 w-4 text-muted-foreground" />
    </button>
  );
});

export default KeyboardDismissButton;
