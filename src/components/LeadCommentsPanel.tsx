import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTechNames } from "@/hooks/useTechNames";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { cn } from "@/lib/utils";
import { Loader2, Trash2 } from "lucide-react";

type Tab = "comments" | "activity";

function initials(name: string) {
  return name.split(" ").filter(Boolean).slice(0, 2).map((n) => n[0]?.toUpperCase()).join("") || "?";
}

function timeAgo(iso: string) {
  try {
    return formatDistanceToNow(new Date(iso), { addSuffix: true });
  } catch {
    return "";
  }
}

function Avatar({ name }: { name: string }) {
  return (
    <div className="h-7 w-7 shrink-0 rounded-full bg-primary/10 text-primary text-[10px] font-bold flex items-center justify-center">
      {initials(name)}
    </div>
  );
}

export default function LeadCommentsPanel({ customerId }: { customerId: string }) {
  const { user, isAdmin, isManager } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("comments");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);

  const names = useTechNames();

  const { data: comments, isLoading: loadingComments } = useQuery({
    queryKey: ["customer-comments", customerId, "asc"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customer_comments")
        .select("id, body, user_id, created_at, property_id")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data || [];
    },
    enabled: !!customerId,
  });

  const { data: activity, isLoading: loadingActivity } = useQuery({
    queryKey: ["customer-activity", customerId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("activity_log")
        .select("id, action, entity_type, entity_label, user_id, created_at, metadata")
        .eq("entity_id", customerId)
        .order("created_at", { ascending: true })
        .limit(200);
      if (error) throw error;
      return data || [];
    },
    enabled: !!customerId && tab === "activity",
  });

  const nameOf = (uid: string | null) => (uid && names?.[uid]) || "Someone";

  const merged = useMemo(() => {
    const items = [
      ...(activity || []).map((a: any) => ({
        id: `a-${a.id}`,
        created_at: a.created_at,
        who: nameOf(a.user_id),
        text: `${a.action} ${a.entity_type}${a.entity_label ? ` · ${a.entity_label}` : ""}`,
      })),
      ...(comments || []).map((c: any) => ({
        id: `c-${c.id}`,
        created_at: c.created_at,
        who: nameOf(c.user_id),
        text: `commented: ${c.body}`,
      })),
    ];
    return items.sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
  }, [activity, comments, names]);

  async function submit() {
    const text = body.trim();
    if (!text || !user) return;
    setSending(true);
    const { error } = await supabase.from("customer_comments").insert({
      customer_id: customerId,
      user_id: user.id,
      body: text,
    });
    setSending(false);
    if (error) { toast.error("Could not post comment"); return; }
    setBody("");
    queryClient.invalidateQueries({ queryKey: ["customer-comments", customerId] });
  }

  async function remove(id: string) {
    // A delete that RLS refuses matches no rows and returns no error, so ask for
    // the deleted row back and treat none as a refusal.
    const { data, error } = await supabase
      .from("customer_comments")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) { toast.error("Could not delete comment"); return; }
    if (!data?.length) {
      toast.error("You may not have permission to delete this comment");
      queryClient.invalidateQueries({ queryKey: ["customer-comments", customerId] });
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["customer-comments", customerId] });
  }

  return (
    <div className="border-t border-border bg-muted/20 flex flex-col">
      <div className="flex items-center gap-4 px-4 pt-3">
        {(["comments", "activity"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              "pb-2 text-sm font-medium border-b-2 transition-colors",
              tab === t ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t === "comments" ? "Comments" : "All activity"}
          </button>
        ))}
      </div>

      <div className="max-h-72 overflow-y-auto px-4 py-3 space-y-3">
        {tab === "comments" ? (
          loadingComments ? (
            <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
          ) : comments?.length ? (
            comments.map((c: any) => (
              <div key={c.id} className="group flex items-start gap-2.5">
                <Avatar name={nameOf(c.user_id)} />
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-muted-foreground">
                    <span className="font-semibold text-foreground">{nameOf(c.user_id)}</span> · {timeAgo(c.created_at)}
                  </div>
                  <div className="text-sm text-foreground whitespace-pre-wrap break-words">{c.body}</div>
                </div>
                {(c.user_id === user?.id || isAdmin || isManager) && (
                  <button
                    onClick={() => remove(c.id)}
                    aria-label="Delete comment"
                    className="opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive transition-opacity"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground py-4 text-center">No comments yet</p>
          )
        ) : loadingActivity ? (
          <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
        ) : merged.length ? (
          merged.map((a) => (
            <div key={a.id} className="flex items-start gap-2.5">
              <Avatar name={a.who} />
              <div className="min-w-0 flex-1 text-xs text-muted-foreground">
                <span className="font-semibold text-foreground">{a.who}</span>{" "}
                <span className="break-words">{a.text}</span> · {timeAgo(a.created_at)}
              </div>
            </div>
          ))
        ) : (
          <p className="text-sm text-muted-foreground py-4 text-center">No activity yet</p>
        )}
      </div>

      <div className="border-t border-border bg-background px-4 py-3">
        <div className="flex items-start gap-2.5">
          <Avatar name={nameOf(user?.id ?? null)} />
          <div className="flex-1">
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(); }}
              placeholder="Add a comment"
              rows={2}
              className="w-full resize-none rounded-lg border border-input bg-card py-2 px-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="mt-2 flex justify-end">
              <Button size="sm" onClick={submit} disabled={!body.trim() || sending}>
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null} Comment
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}