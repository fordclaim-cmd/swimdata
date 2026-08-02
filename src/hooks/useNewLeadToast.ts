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

  useEffect(() => {
    if (!user || !isAuthorized) return;

    const channel = supabase
      .channel("new-lead-toast")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "customers",
          filter: "status=eq.lead",
        },
        (payload) => {
          const lead = payload.new as { id: string; name: string; lead_source?: string; phone?: string };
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
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, isAuthorized]);
}
