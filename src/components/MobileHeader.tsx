import { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { useNavigate } from "react-router-dom";

interface MobileHeaderProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  showBack?: boolean;
  rightActions?: ReactNode;
}

/**
 * Mobile top bar — Jobber style: solid white surface, dark heading text,
 * hairline bottom border, green back-chevron.
 */
export default function MobileHeader({ title, subtitle, onBack, showBack, rightActions }: MobileHeaderProps) {
  const navigate = useNavigate();
  const showBackBtn = showBack || !!onBack;

  return (
    <>
      {/* top: whatever sits above <main> (the trial banner) publishes its height as
          --top-banner-h (TopBannerSlot); the header sits below it, not under it. */}
      <div
        className="md:hidden print:hidden px-4 pb-1.5 pt-[env(safe-area-inset-top)] flex items-center gap-3 fixed left-0 right-0 z-50 bg-card border-b border-border isolate"
        style={{ top: "var(--top-banner-h, 0px)" }}
      >
      {showBackBtn && (
        <button
          onClick={onBack || (() => navigate(-1))}
          aria-label="Go back"
          className="relative text-primary p-1.5 -ml-1 rounded-lg hover:bg-muted active:bg-muted active:scale-90 transition-[transform,background-color] duration-150"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
      )}
      <div className={`relative flex-1 min-w-0 ${!showBackBtn ? 'text-center' : ''}`}>
        <h1 className="font-display text-base font-bold text-heading tracking-normal truncate">{title}</h1>
        {subtitle && <p className="text-[11px] text-muted-foreground truncate mt-0.5">{subtitle}</p>}
      </div>
      <div className="relative flex items-center gap-1 shrink-0">
        {rightActions}
      </div>
      {showBackBtn && !rightActions && <div className="relative w-8" />}
      </div>
      {/* Spacer to push content below fixed header */}
      <div className={`md:hidden print:hidden ${subtitle ? 'h-[calc(3.25rem+env(safe-area-inset-top))]' : 'h-[calc(2.25rem+env(safe-area-inset-top))]'}`} />
    </>
  );
}
