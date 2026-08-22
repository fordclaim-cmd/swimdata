import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { format, formatDistanceToNow } from "date-fns";
import {
  Send, Phone, PhoneIncoming, PhoneOutgoing, PhoneMissed,
  ArrowDownLeft, ArrowUpRight, FileText, ChevronDown, ChevronUp,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

interface TranscriptDialogue { identifier: string; content: string; }
interface CallTranscript { dialogue?: TranscriptDialogue[]; summary?: string; }
interface QuoCall { id: string; direction: "incoming" | "outgoing"; status: string; duration: number | null; createdAt: string; answeredAt: string | null; completedAt: string | null; participants: string[]; transcript?: CallTranscript | null; }
interface QuoMessage { id: string; direction: "incoming" | "outgoing"; text: string; from: string; to: string[]; status: string; createdAt: string; }

const PAGE_SIZE = 5;

function formatDuration(seconds: number | null): string {
  if (!seconds || seconds <= 0) return "0s";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export default function CommsTab({ phone, extraPhones = [] }: { phone: string; extraPhones?: (string | null | undefined)[] }) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [calls, setCalls] = useState<QuoCall[]>([]);
  const [messages, setMessages] = useState<QuoMessage[]>([]);
  const [totalCalls, setTotalCalls] = useState(0);
  const [totalMessages, setTotalMessages] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [commsTab, setCommsTab] = useState<"all" | "calls" | "texts">("all");
  const [expandedTranscript, setExpandedTranscript] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  

  const [sendOpen, setSendOpen] = useState(false);
  const [sendText, setSendText] = useState("");
  const [sendFrom, setSendFrom] = useState("");
  const [quoPhoneNumbers, setQuoPhoneNumbers] = useState<{ id: string; phoneNumber: string; name: string }[]>([]);
  const [loadingPhoneNumbers, setLoadingPhoneNumbers] = useState(false);
  const [sending, setSending] = useState(false);

  // Reset visible count when tab changes
  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [commsTab]);

  const loadFromDb = async () => {
    setLoading(true);
    setError(null);
    try {
      const normalize = (p?: string | null) => {
        const digits = (p || "").replace(/[^\d]/g, "");
        const n = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits.slice(-10);
        return n.length === 10 ? n : null;
      };
      const numbers = Array.from(
        new Set([phone, ...extraPhones].map(normalize).filter((n): n is string => !!n)),
      );
      if (numbers.length === 0) {
        setCalls([]); setMessages([]); setTotalCalls(0); setTotalMessages(0);
        setLoading(false); return;
      }
      const [callsRes, msgsRes] = await Promise.all([
        supabase.from("comm_calls")
          .select("id,openphone_id,direction,status,duration_sec,participants,answered_at,completed_at,created_at,transcript", { count: "exact" })
          .in("customer_phone_normalized", numbers)
          .order("created_at", { ascending: false })
          .limit(100),
        supabase.from("comm_messages")
          .select("id,openphone_id,direction,status,body,from_number,to_numbers,created_at", { count: "exact" })
          .in("customer_phone_normalized", numbers)
          .order("created_at", { ascending: false })
          .limit(100),
      ]);
      if (callsRes.error) throw callsRes.error;
      if (msgsRes.error) throw msgsRes.error;
      const mappedCalls: QuoCall[] = (callsRes.data || []).map((c: any) => ({
        id: c.openphone_id || c.id,
        direction: c.direction,
        status: c.status,
        duration: c.duration_sec,
        createdAt: c.created_at,
        answeredAt: c.answered_at,
        completedAt: c.completed_at,
        participants: c.participants || [],
        transcript: c.transcript || null,
      }));
      const mappedMsgs: QuoMessage[] = (msgsRes.data || []).map((m: any) => ({
        id: m.openphone_id || m.id,
        direction: m.direction,
        text: m.body || "",
        from: m.from_number || "",
        to: m.to_numbers || [],
        status: m.status,
        createdAt: m.created_at,
      }));
      setCalls(mappedCalls);
      setMessages(mappedMsgs);
      setTotalCalls(callsRes.count ?? mappedCalls.length);
      setTotalMessages(msgsRes.count ?? mappedMsgs.length);
    } catch (err: any) {
      console.error("Comms DB load error:", err);
      setError(err.message || "Failed to load communications");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadFromDb();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, extraPhones.join(",")]);

  const timeline = [
    ...calls.map(c => ({ type: "call" as const, data: c, date: new Date(c.createdAt) })),
    ...messages.map(m => ({ type: "message" as const, data: m, date: new Date(m.createdAt) })),
  ]
    .sort((a, b) => b.date.getTime() - a.date.getTime())
    .filter(item => {
      if (commsTab === "calls") return item.type === "call";
      if (commsTab === "texts") return item.type === "message";
      return true;
    });

  const visibleTimeline = timeline.slice(0, visibleCount);
  const hasMore = visibleCount < timeline.length;

  const loadMore = () => {
    setVisibleCount(prev => prev + PAGE_SIZE);
  };

  const openSendDialog = async () => {
    setSendOpen(true);
    setSendText("");
    setSendFrom("");
    if (quoPhoneNumbers.length === 0) {
      setLoadingPhoneNumbers(true);
      try {
        const { data, error: fnError } = await supabase.functions.invoke("quo-comms", { body: { phone, action: "phone-numbers" } });
        if (fnError) throw fnError;
        const numbers = (data?.data || []).map((p: any) => ({ id: p.id, phoneNumber: p.phoneNumber || p.formattedPhoneNumber || "", name: p.name || "" }));
        setQuoPhoneNumbers(numbers);
        const bocaFbp = numbers.find((n: any) => n.name.toLowerCase().includes("boca fbp"));
        setSendFrom(bocaFbp ? bocaFbp.id : numbers.length === 1 ? numbers[0].id : "");
      } catch (err: any) {
        console.error("Failed to load phone numbers:", err);
        toast({ title: "Error", description: "Failed to load phone numbers", variant: "destructive" });
      } finally {
        setLoadingPhoneNumbers(false);
      }
    }
  };

  const handleSend = async () => {
    if (!sendFrom) { toast({ title: "Select a phone number", description: "Choose which number to send from", variant: "destructive" }); return; }
    if (!sendText.trim()) { toast({ title: "Enter a message", variant: "destructive" }); return; }
    setSending(true);
    try {
      const { data, error: fnError } = await supabase.functions.invoke("quo-comms", { body: { phone, action: "send-message", from: sendFrom, text: sendText.trim() } });
      if (fnError) throw fnError;
      if (data?.error) throw new Error(data.error);
      toast({ title: "Message sent", description: "SMS sent successfully" });
      setSendOpen(false);
      setSendText("");
      // Webhook will persist the outgoing message; give it a beat then refresh from DB.
      setTimeout(() => { loadFromDb(); }, 1500);
    } catch (err: any) {
      console.error("Send message error:", err);
      toast({ title: "Failed to send", description: err.message || "Could not send message", variant: "destructive" });
    } finally {
      setSending(false);
    }
  };

  if (loading) {
    return (
      <div className="py-12 flex flex-col items-center gap-3">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        <p className="text-xs text-muted-foreground">Loading communications...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="py-12 text-center">
        <p className="text-sm text-destructive font-medium">Failed to load communications</p>
        <p className="text-xs text-muted-foreground mt-1">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 pb-20">
      <div className="flex gap-3 mx-3 mt-3">
        <div className="flex-1 rounded-xl border border-border bg-card p-3 text-center">
          <p className="text-lg font-bold text-foreground">{totalCalls}</p>
          <p className="text-[10px] text-muted-foreground font-medium">Calls</p>
        </div>
        <div className="flex-1 rounded-xl border border-border bg-card p-3 text-center">
          <p className="text-lg font-bold text-foreground">{totalMessages}</p>
          <p className="text-[10px] text-muted-foreground font-medium">Texts</p>
        </div>
        <Button onClick={openSendDialog} className="gap-1.5 self-center">
          <Send className="h-4 w-4" /> Send SMS
        </Button>
      </div>

      <Dialog open={sendOpen} onOpenChange={setSendOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Send SMS</DialogTitle>
            <DialogDescription>Send a text message to {phone}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label className="text-xs font-semibold text-muted-foreground">Send From</Label>
              {loadingPhoneNumbers ? (
                <div className="flex items-center gap-2 mt-1.5 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading phone numbers…</div>
              ) : (
                <Select value={sendFrom} onValueChange={setSendFrom}>
                  <SelectTrigger className="mt-1.5"><SelectValue placeholder="Select a phone number" /></SelectTrigger>
                  <SelectContent>
                    {quoPhoneNumbers.map((pn) => (
                      <SelectItem key={pn.id} value={pn.id}>{pn.name ? `${pn.name} — ${pn.phoneNumber}` : pn.phoneNumber}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div>
              <Label className="text-xs font-semibold text-muted-foreground">Message</Label>
              <Textarea className="mt-1.5 min-h-[100px] resize-none" placeholder="Type your message…" value={sendText} onChange={(e) => setSendText(e.target.value)} maxLength={1600} />
              <p className="text-[10px] text-muted-foreground text-right mt-1">{sendText.length}/1600</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSendOpen(false)} disabled={sending}>Cancel</Button>
            <Button onClick={handleSend} disabled={sending || !sendFrom || !sendText.trim()} className="gap-1.5">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {sending ? "Sending…" : "Send"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="flex gap-1 mx-3">
        {(["all", "calls", "texts"] as const).map(t => (
          <button key={t} onClick={() => setCommsTab(t)} className={cn("px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-all", commsTab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>{t}</button>
        ))}
      </div>

      <div className="mx-3 space-y-2">
        {visibleTimeline.length === 0 ? (
          <div className="py-8 text-center text-sm text-muted-foreground">No {commsTab === "all" ? "communications" : commsTab} found</div>
        ) : (
          visibleTimeline.map((item) => {
            if (item.type === "call") {
              const call = item.data as QuoCall;
              const isMissed = call.status === "missed" || (!call.answeredAt && call.status !== "queued");
              const isIncoming = call.direction === "incoming";
              const hasTranscript = call.transcript?.dialogue && call.transcript.dialogue.length > 0;
              const isExpanded = expandedTranscript === call.id;
              return (
                <div key={`call-${call.id}`} className="rounded-xl border border-border bg-card overflow-hidden">
                  <div className={cn("p-3 flex items-center gap-3", hasTranscript && "cursor-pointer")} onClick={() => hasTranscript && setExpandedTranscript(isExpanded ? null : call.id)}>
                    <div className={cn("h-9 w-9 rounded-full flex items-center justify-center shrink-0", isMissed ? "bg-destructive/10" : isIncoming ? "bg-emerald-500/10" : "bg-primary/10")}>
                      {isMissed ? <PhoneMissed className="h-4 w-4 text-destructive" /> : isIncoming ? <PhoneIncoming className="h-4 w-4 text-emerald-500" /> : <PhoneOutgoing className="h-4 w-4 text-primary" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-foreground capitalize">{isMissed ? "Missed Call" : `${call.direction} Call`}</p>
                        {call.duration != null && call.duration > 0 && <Badge variant="secondary" className="text-[10px] px-1.5 py-0">{formatDuration(call.duration)}</Badge>}
                        {hasTranscript && <Badge variant="outline" className="text-[10px] px-1.5 py-0 gap-0.5"><FileText className="h-3 w-3" /> Transcript</Badge>}
                      </div>
                      <p className="text-[11px] text-muted-foreground">{formatDistanceToNow(item.date, { addSuffix: true })} · {format(item.date, "MMM d, h:mm a")}</p>
                    </div>
                    {hasTranscript && (isExpanded ? <ChevronUp className="h-4 w-4 text-muted-foreground shrink-0" /> : <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />)}
                  </div>
                  {isExpanded && call.transcript && (
                    <div className="border-t border-border px-3 py-2 space-y-1.5 bg-muted/30 max-h-64 overflow-y-auto">
                      {call.transcript.summary && <p className="text-xs text-muted-foreground italic mb-2">{call.transcript.summary}</p>}
                      {call.transcript.dialogue?.map((line, i) => (
                        <div key={i} className="flex gap-2">
                          <span className="text-[10px] font-semibold text-primary shrink-0 min-w-[60px]">{line.identifier}:</span>
                          <span className="text-xs text-foreground">{line.content}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            } else {
              const msg = item.data as QuoMessage;
              const isIncoming = msg.direction === "incoming";
              return (
                <div key={`msg-${msg.id}`} className="rounded-xl border border-border bg-card p-3 flex gap-3">
                  <div className={cn("h-9 w-9 rounded-full flex items-center justify-center shrink-0 mt-0.5", isIncoming ? "bg-emerald-500/10" : "bg-primary/10")}>
                    {isIncoming ? <ArrowDownLeft className="h-4 w-4 text-emerald-500" /> : <ArrowUpRight className="h-4 w-4 text-primary" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-foreground">{isIncoming ? "Received" : "Sent"}</p>
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0">SMS</Badge>
                    </div>
                    {msg.text && <p className="text-sm text-foreground mt-1 line-clamp-3">{msg.text}</p>}
                    <p className="text-[11px] text-muted-foreground mt-1">{formatDistanceToNow(item.date, { addSuffix: true })} · {format(item.date, "MMM d, h:mm a")}</p>
                  </div>
                </div>
              );
            }
          })
        )}

        {hasMore && (
          <div className="flex justify-center pt-2">
            <Button variant="outline" size="sm" onClick={loadMore} className="text-xs">
              Load more ({timeline.length - visibleCount} remaining)
            </Button>
          </div>
        )}

        {!hasMore && visibleTimeline.length > PAGE_SIZE && (
          <p className="text-xs text-muted-foreground text-center py-2">All communications loaded</p>
        )}
      </div>
    </div>
  );
}
