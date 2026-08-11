import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

interface QueryErrorStateProps {
  /** Plain-language headline, e.g. "Couldn't load invoices". */
  title: string;
  /** The `error` returned by useQuery. Rendered as secondary detail only. */
  error?: unknown;
  /** Usually the `refetch` from the failed useQuery. */
  onRetry?: () => void;
  /**
   * "panel" draws its own card. Use "inline" when this already sits inside a
   * card, a table cell, or any surface that supplies its own border.
   */
  variant?: "panel" | "inline";
  className?: string;
}

/**
 * Supabase rejects with a PostgrestError — a plain object, not an Error
 * instance — so `instanceof Error` alone silently drops the useful message.
 */
function errorDetail(error: unknown): string | null {
  if (!error) return null;
  if (typeof error === "string") return error;
  if (typeof error === "object" && "message" in (error as Record<string, unknown>)) {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return null;
}

/**
 * Standard failed-query state for list/detail views. Distinguishes "the request
 * broke" from "there is nothing here", and always offers a way back.
 */
export default function QueryErrorState({
  title,
  error,
  onRetry,
  variant = "panel",
  className = "",
}: QueryErrorStateProps) {
  const detail = errorDetail(error);

  return (
    <div
      className={`${
        variant === "panel" ? "glass-panel rounded-2xl " : ""
      }px-6 py-12 flex flex-col items-center text-center ${className}`}
    >
      <div className="mb-4 h-12 w-12 rounded-2xl bg-destructive/10 border border-destructive/20 flex items-center justify-center">
        <AlertTriangle className="h-5 w-5 text-destructive" strokeWidth={2.5} />
      </div>
      <h3 className="text-base font-bold text-foreground tracking-tight">{title}</h3>
      <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
        The request didn't go through. Check your connection and try again.
      </p>
      {detail && (
        <p className="mt-2 max-w-sm text-xs text-muted-foreground/70 break-words">{detail}</p>
      )}
      {onRetry && (
        <Button variant="outline" size="sm" className="mt-4 gap-1.5" onClick={() => onRetry()}>
          <RefreshCw className="h-3.5 w-3.5" /> Retry
        </Button>
      )}
    </div>
  );
}
