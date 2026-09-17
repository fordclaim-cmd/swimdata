import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useTechNames } from "@/hooks/useTechNames";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { Loader2, Trash2 } from "lucide-react";

function initials(name: string) {
  return name.split(" ").filter(Boolean).slice(0, 2).map((n) => n[0]?.toUpperCase()).join("") || "?";
}

function timeAgo(iso: string) {
  try { return formatDistanceToNow(new Date(iso), { addSuffix: true }); } catch { return ""; }
}

export default function WorkOrderNotes({
  requestId,
  legacyNotes,
}: {
  requestId: string;
  legacyNotes?: string | null;
}) {
  const { user } = useAuth();
  const names = useTechNames();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const { data: notes, isLoading } = useQuery({
    queryKey: ["request-comments", requestId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("work_order_comments")
        .select("id, body, user_id, created_at")
        .eq("work_order_id", requestId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data || [];
    },
    enabled: !!requestId,
  });

  const nameOf = (uid: string | null) => (uid && names?.[uid]) || "Someone";

  async function save() {
    const body = draft.trim();
    if (!body || !user) return;
    setSaving(true);
    const { error } = await supabase.from("work_order_comments").insert({
      work_order_id: requestId,
      user_id: user.id,
      body,
    });
    setSaving(false);
    if (error) { toast.error("Couldn't save notes. Please try again."); return; }
    setDraft("");
    toast.success("Note saved");
    queryClient.invalidateQueries({ queryKey: ["request-comments", requestId] });
  }

  async function remove(id: string) {
    // A delete that RLS refuses matches no rows and returns no error, so ask for
    // the deleted row back and treat none as a refusal.
    const { data, error } = await supabase
      .from("work_order_comments")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) { toast.error("Couldn't delete the note. Please try again."); return; }
    if (!data?.length) {
      toast.error("You can only delete your own notes");
      queryClient.invalidateQueries({ queryKey: ["request-comments", requestId] });
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["request-comments", requestId] });
  }

  return (
    <Card className="rounded-2xl md:order-9">
      <CardContent className="p-4 space-y-3">
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Work Order Notes</h3>

        {legacyNotes?.trim() && (
          <div className="rounded-xl border border-border bg-muted/30 p-3">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Original note</p>
            <p className="text-sm whitespace-pre-wrap mt-1">{legacyNotes}</p>
          </div>
        )}

        {isLoading ? (
          <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
        ) : notes?.length ? (
          <div className="space-y-3">
            {notes.map((n: any) => (
              <div key={n.id} className="group flex items-start gap-2.5">
                <div className="h-7 w-7 shrink-0 rounded-full bg-primary/10 text-primary text-[10px] font-bold flex items-center justify-center">
                  {initials(nameOf(n.user_id))}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-muted-foreground">
                    <span className="font-semibold text-foreground">{nameOf(n.user_id)}</span> · {timeAgo(n.created_at)}
                  </div>
                  <p className="text-sm text-foreground whitespace-pre-wrap break-words">{n.body}</p>
                </div>
                {n.user_id === user?.id && (
                  <button
                    onClick={() => remove(n.id)}
                    aria-label="Delete note"
                    className="md:opacity-0 md:group-hover:opacity-100 text-muted-foreground hover:text-destructive transition-opacity"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={2.5} />
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          !legacyNotes?.trim() && <p className="text-sm text-muted-foreground">No notes yet.</p>
        )}

        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add notes about this work order..."
          className="min-h-[90px]"
        />
        <Button className="w-full" size="sm" disabled={saving || !draft.trim()} onClick={save}>
          {saving ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : null} Save
        </Button>
      </CardContent>
    </Card>
  );
}
