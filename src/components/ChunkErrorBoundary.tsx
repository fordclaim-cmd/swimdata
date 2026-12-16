import { Component, type ReactNode } from "react";
import { isChunkLoadError, reportError } from "@/lib/error-reporting";

export interface ChunkErrorBoundaryProps {
  children: ReactNode;
  variant?: "route" | "root";
  /** When this changes (e.g. location.pathname), any prior error state clears
   *  without unmounting healthy children on normal navigation. */
  resetKey?: string;
}

interface ChunkErrorBoundaryState {
  failed: boolean;
  isChunk: boolean;
  message: string;
}

export class ChunkErrorBoundary extends Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  state: ChunkErrorBoundaryState = { failed: false, isChunk: false, message: "" };

  static getDerivedStateFromError(error: unknown): ChunkErrorBoundaryState {
    return {
      failed: true,
      isChunk: isChunkLoadError(error),
      message: (error as Error)?.message ?? "Unknown error",
    };
  }

  componentDidUpdate(prevProps: ChunkErrorBoundaryProps) {
    if (this.state.failed && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ failed: false, isChunk: false, message: "" });
    }
  }

  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    const chunk = isChunkLoadError(error);
    // Chunk-load failures are usually connectivity/stale-deploy, not defects.
    reportError(error, {
      boundary: this.props.variant === "root" ? "root" : "route",
      chunkLoad: chunk,
      componentStack: info?.componentStack ?? undefined,
    });
    // A tab opened before a deploy still holds the old index.js, whose lazy
    // chunk hashes no longer exist on the server; the first route it has not
    // visited yet 404s. That is not "offline", it is a stale tab, and the fix
    // is one reload. Do it once per URL: if the reload lands on the same error
    // the cause really is connectivity, and the message below is right.
    if (chunk && typeof window !== "undefined" && navigator.onLine) {
      const key = `chunk-reload:${window.location.pathname}`;
      let already = false;
      try {
        already = sessionStorage.getItem(key) === "1";
        if (!already) sessionStorage.setItem(key, "1");
      } catch {
        /* storage blocked: fall through to the message */
      }
      if (!already) window.location.reload();
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    // The root boundary catches crashes in the shell itself (auth provider,
    // sidebar, tab bar) and on public routes that render outside AppLayout —
    // there is no nav left to tap, so it owns the whole viewport.
    const wrapperClass =
      this.props.variant === "root"
        ? "min-h-[100dvh] p-6 flex flex-col items-center justify-center text-center gap-3"
        : "min-h-[50vh] p-6 flex flex-col items-center justify-center text-center gap-3";
    if (this.state.isChunk) {
      return (
        <div className={wrapperClass}>
          <p className="text-sm font-semibold text-foreground">This screen could not be loaded.</p>
          <p className="max-w-xs text-xs text-muted-foreground">
            You may be offline, or the app was just updated. Reconnect if you need to, then try again.
          </p>
          <button
            onClick={() => window.location.reload()}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
          >
            Try Again
          </button>
        </div>
      );
    }
    return (
      <div className={wrapperClass}>
        <p className="text-sm font-semibold text-foreground">Something went wrong on this screen.</p>
        <p className="max-w-xs text-xs text-muted-foreground">
          This is a bug in the app, not your connection. It has been logged — reloading may get you moving again.
        </p>
        <p className="max-w-xs break-words text-[11px] text-muted-foreground/80">{this.state.message}</p>
        <div className="flex items-center gap-2">
          <button
            onClick={() => window.location.reload()}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
          >
            Reload
          </button>
          {this.props.variant === "root" && (
            <button
              onClick={() => window.location.assign("/")}
              className="rounded-lg border border-border px-4 py-2 text-sm font-semibold text-foreground"
            >
              Go home
            </button>
          )}
        </div>
      </div>
    );
  }
}
