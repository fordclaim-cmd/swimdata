import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useEffect } from "react";

/**
 * Returns the count of leads created since the user last viewed the Leads page.
 * Call `markSeen()` when navigating to the Leads page.
 */
export function useUnreadLeads() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const { data: count = 0 } = useQuery({
    queryKey: ["unread-leads", user?.id],
    queryFn: async () => {
      if (!user) return 0;

      // Get user's last seen timestamp
      const { data: seenRow } = await supabase
        .from("lead_seen_at" as any)
        .select("seen_at")
        .eq("user_id", user.id)
        .maybeSingle();

      const seenAt = (seenRow as any)?.seen_at || "1970-01-01T00:00:00Z";

      // Count leads created after that timestamp
      const { count: newCount, error } = await supabase
        .from("customers")
        .select("id", { count: "exact", head: true })
        .eq("status", "lead")
        .gt("created_at", seenAt);

      if (error) {
        console.error("Error fetching unread leads:", error);
        return 0;
      }

      return newCount || 0;
    },
    enabled: !!user,
    // Realtime subscription below already invalidates this query on new leads;
    // no need for an additional 30s poll.
  });

  // Subscribe to realtime inserts on customers where status=lead
  useEffect(() => {
    if (!user) return;
    const channel = supabase
      .channel(`new-leads-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "customers", filter: "status=eq.lead" },
        () => {
          queryClient.invalidateQueries({ queryKey: ["unread-leads", user.id] });
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [user, queryClient]);

  const markSeen = async () => {
    if (!user) return;
    const now = new Date().toISOString();
    await supabase
      .from("lead_seen_at" as any)
      .upsert({ user_id: user.id, seen_at: now } as any, { onConflict: "user_id" });
    queryClient.invalidateQueries({ queryKey: ["unread-leads", user.id] });
  };

  return { count, markSeen };
}
