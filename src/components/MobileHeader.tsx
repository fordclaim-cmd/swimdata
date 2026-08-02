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

export default function MobileHeader({ title, subtitle, onBack, showBack, rightActions }: MobileHeaderProps) {
  const navigate = useNavigate();
  const showBackBtn = showBack || !!onBack;

  return (
    <>
      <div className="md:hidden backdrop-blur-lg px-4 pb-1.5 pt-[env(safe-area-inset-top)] flex items-center gap-3 fixed top-0 left-0 right-0 z-50 shadow-[0_1px_12px_-2px_hsl(211_60%_20%/0.25)] isolate">
        <div className="absolute inset-0 -z-10 pool-gradient opacity-[0.92]" />
      {showBackBtn && (
        <button
          onClick={onBack || (() => navigate(-1))}
          aria-label="Go back"
          className="relative text-primary-foreground p-1.5 -ml-1 rounded-lg hover:bg-white/10 active:bg-white/20 active:scale-90 transition-[transform,background-color] duration-150"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
      )}
      <div className={`relative flex-1 min-w-0 ${!showBackBtn ? 'text-center' : ''}`}>
        <h1 className="text-base font-bold text-primary-foreground tracking-tight truncate">{title}</h1>
        {subtitle && <p className="text-[11px] text-primary-foreground/75 truncate mt-0.5">{subtitle}</p>}
      </div>
      <div className="relative flex items-center gap-1 shrink-0">
        {rightActions}
      </div>
      {showBackBtn && !rightActions && <div className="relative w-8" />}
      </div>
      {/* Spacer to push content below fixed header */}
      <div className={`md:hidden ${subtitle ? 'h-[calc(3.25rem+env(safe-area-inset-top))]' : 'h-[calc(2.25rem+env(safe-area-inset-top))]'}`} />
    </>
  );
}
