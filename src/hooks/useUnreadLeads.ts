import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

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

      // Get user's last seen timestamp.
      //
      // DANGEROUS shape, and the reason this one is not just "bind the error":
      // the value read here is the LOWER BOUND of the count below. A failed read
      // returns seenRow:null, which fell through to the epoch -- and an epoch
      // watermark counts EVERY LEAD THE TENANT HAS EVER HAD as unread. The badge
      // does not read "something went wrong", it reads "487", which is a number
      // an operator will act on. Throwing keeps react-query's last good count on
      // screen and retries, instead of inventing a bound from a failed read.
      const { data: seenRow, error: seenErr } = await supabase
        .from("lead_seen_at" as any)
        .select("seen_at")
        .eq("user_id", user.id)
        .maybeSingle();

      if (seenErr) {
        console.error("useUnreadLeads: last-seen watermark read failed", seenErr);
        throw seenErr;
      }

      // maybeSingle() with no matching row gives data:null AND error:null, which
      // is the genuine "never opened Leads" case -- the epoch is correct there.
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
    // The realtime subscription this comment used to point at listened on
    // `customers`, which is not in the supabase_realtime publication — it never
    // fired, so the badge sat at its mount-time value until a remount. Two
    // indexed COUNTs a minute per open admin tab is the cheaper of the two
    // fixes: publishing the busiest table in the CRM to drive a badge would put
    // every customer write through the WAL poller.
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  const markSeen = async () => {
    if (!user) return;
    const now = new Date().toISOString();
    // The write whose result nobody looked at. A failed upsert left the
    // watermark where it was, so the badge came straight back on the next
    // refetch and the user was told nothing about why.
    const { error } = await supabase
      .from("lead_seen_at" as any)
      .upsert({ user_id: user.id, seen_at: now } as any, { onConflict: "user_id" });
    if (error) {
      console.error("useUnreadLeads: could not record last-seen watermark", error);
      return; // nothing changed server-side; do not invalidate and re-read
    }
    queryClient.invalidateQueries({ queryKey: ["unread-leads", user.id] });
  };

  return { count, markSeen };
}
