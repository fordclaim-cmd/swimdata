import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";

/**
 * Shows a real-time toast notification when a new lead is created.
 * Only fires for admin/manager users. Tapping the toast navigates to the lead.
 */
export function useNewLeadToast() {
  const { user, isAdmin, role } = useAuth();
  const navigate = useNavigate();
  const isAuthorized = isAdmin || role === "manager";
  // Track if component is mounted to avoid stale closures
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // This was a postgres_changes subscription on `customers`, but that table is
  // not in the supabase_realtime publication, so the toast had never fired for
  // anyone. Polling restores it without publishing the most-written table in
  // the CRM just to drive a notification — the cost is that a lead can be up to
  // POLL_MS old when it surfaces, which is well inside the window that matters
  // for calling one back.
  useEffect(() => {
    if (!user || !isAuthorized) return;

    const POLL_MS = 60_000;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    // Watermark starts at the newest lead that already exists, so mounting the
    // app never re-announces a backlog.
    let since: string | null = null;

    const prime = async () => {
      const { data, error } = await supabase
        .from("customers")
        .select("created_at")
        .eq("status", "lead")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (cancelled) return;
      // maybeSingle() returns data:null with error:null when there is genuinely
      // no lead yet, and data:null WITH an error when the read failed. Both used
      // to land on the same `?? now` fallback, so a broken watermark query was
      // indistinguishable from an empty tenant. The fallback is still correct
      // either way -- starting at "now" never re-announces a backlog -- but the
      // failure is no longer silent.
      if (error) console.error("useNewLeadToast: watermark query failed", error);
      since = (data as { created_at: string } | null)?.created_at ?? new Date().toISOString();
    };

    const poll = async () => {
      if (cancelled || !since) return;
      const { data, error } = await supabase
        .from("customers")
        .select("id, name, lead_source, phone, created_at")
        .eq("status", "lead")
        .gt("created_at", since)
        .order("created_at", { ascending: true })
        .limit(10);
      if (cancelled) return;
      // A failed poll returns data:null, which `!data?.length` treated as "no
      // new leads". Every 60s, forever, looking exactly like a quiet afternoon.
      // The watermark is deliberately NOT advanced here, so whatever arrived
      // during the outage is still announced once the query works again.
      if (error) {
        console.error("useNewLeadToast: lead poll failed", error);
        return;
      }
      if (!data?.length) return;

      for (const row of data) {
        const lead = row as { id: string; name: string; lead_source?: string; phone?: string };
        const source = lead.lead_source ? ` via ${lead.lead_source}` : "";

        toast(`🔔 New Lead: ${lead.name}`, {
          description: `${lead.phone || "No phone"}${source}`,
          duration: 8000,
          action: {
            label: "View",
            onClick: () => navigateRef.current(`/leads/${lead.id}`),
          },
        });
      }
      since = (data[data.length - 1] as { created_at: string }).created_at;
    };

    prime().then(() => {
      if (!cancelled) timer = setInterval(poll, POLL_MS);
    });

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [user, isAuthorized]);
}
