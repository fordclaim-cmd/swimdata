import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Loader2, AlertCircle } from "lucide-react";

/**
 * Defense-in-depth allowlist for short-link destinations. Today targets are
 * written only by our own edge function (Stripe checkout URLs), but the client
 * must never blind-trust a DB field for a full-page navigation — a future
 * write path or data error would otherwise become an open redirect.
 */
function sanitizeShortLinkTarget(url: string): string {
  try {
    const parsed = new URL(url);
    const allowedHosts = [
      "buy.stripe.com",
      "checkout.stripe.com",
      "js.stripe.com",
      window.location.host,
    ];
    if (parsed.protocol === "https:" && allowedHosts.includes(parsed.hostname)) {
      return parsed.toString();
    }
  } catch { /* fall through */ }
  // Not an allowed destination — bounce to the app root instead.
  return "/";
}

export default function ShortLinkRedirect() {
  const { token } = useParams<{ token: string }>();
  const [status, setStatus] = useState<"loading" | "missing" | "notfound" | "error">("loading");

  useEffect(() => {
    if (!token) {
      setStatus("missing");
      return;
    }

    let cancelled = false;

    const lookup = async () => {
      try {
        const { data, error } = await (supabase.from("short_links" as any) as any)
          .select("target_url")
          .eq("token", token)
          .maybeSingle();

        if (cancelled) return;

        if (error || !data?.target_url) {
          setStatus("notfound");
          return;
        }

        window.location.replace(sanitizeShortLinkTarget(data.target_url));
      } catch (e) {
        if (!cancelled) setStatus("error");
      }
    };

    lookup();

    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center p-6 text-center bg-background">
      {status === "loading" && (
        <>
          <Loader2 className="h-8 w-8 animate-spin text-primary mb-4" />
          <h1 className="text-lg font-semibold text-foreground">Opening your link…</h1>
          <p className="text-sm text-muted-foreground mt-1">One moment while we redirect you.</p>
        </>
      )}

      {status === "missing" && (
        <>
          <AlertCircle className="h-8 w-8 text-destructive mb-4" />
          <h1 className="text-lg font-semibold text-foreground">Link missing</h1>
          <p className="text-sm text-muted-foreground mt-1">
            This page needs a short link token. Please check the URL and try again.
          </p>
        </>
      )}

      {status === "notfound" && (
        <>
          <AlertCircle className="h-8 w-8 text-destructive mb-4" />
          <h1 className="text-lg font-semibold text-foreground">Link not found</h1>
          <p className="text-sm text-muted-foreground mt-1">
            That short link may have expired or never existed.
          </p>
        </>
      )}

      {status === "error" && (
        <>
          <AlertCircle className="h-8 w-8 text-destructive mb-4" />
          <h1 className="text-lg font-semibold text-foreground">Something went wrong</h1>
          <p className="text-sm text-muted-foreground mt-1">
            We couldn't look up that link right now. Please try again later.
          </p>
        </>
      )}
    </div>
  );
}
