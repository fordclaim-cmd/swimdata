import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { X, SquarePen, ArrowUp, Loader2, Mic, MicOff } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { toast } from "sonner";
import poolieLogo from "@/assets/poolie-ai-logo.png";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
}

interface Thread {
  id: string;
  title: string;
  updatedAt: number;
  messages: Message[];
}

const SUGGESTIONS = [
  "Look up Smith and show their last visit",
  "Any calls or texts from the Johnson pool this week?",
  "Pump is leaking at 123 Oak St — create a ticket",
  "Which invoices are overdue?",
];

function truncate(s: string, n: number) {
  return s.length > n ? s.slice(0, n).trim() + "…" : s;
}

/* ---------- Memoized message row (prevents re-render on every keystroke) ---------- */
const MessageRow = memo(function MessageRow({ m }: { m: Message }) {
  if (m.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary text-primary-foreground px-3.5 py-2 text-sm">
          {m.content}
        </div>
      </div>
    );
  }
  return (
    <div className="prose prose-sm max-w-none text-foreground prose-p:my-2 prose-headings:font-bold prose-headings:text-foreground prose-strong:text-foreground prose-ul:my-2 prose-li:my-0.5">
      <ReactMarkdown>{m.content}</ReactMarkdown>
    </div>
  );
});

/* ---------- Web Speech API typing ---------- */
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: any) => void) | null;
  onerror: ((e: any) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function PoolieAISheet({ open, onOpenChange }: Props) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [listening, setListening] = useState(false);
  const [firstName, setFirstName] = useState<string>("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechSupported = !!getSpeechRecognitionCtor();

  const active = useMemo(
    () => threads.find((t) => t.id === activeId) || null,
    [threads, activeId]
  );

  /* ---------- Load threads from DB ---------- */
  const loadAll = useCallback(async () => {
    setLoadingThreads(true);
    const { data: convos, error } = await supabase
      .from("ai_conversations")
      .select("id, title, last_message_at")
      .order("last_message_at", { ascending: false })
      .limit(50);
    if (error) {
      console.error(error);
      setLoadingThreads(false);
      return;
    }
    const convoIds = (convos || []).map((c) => c.id);
    let messagesByConv: Record<string, Message[]> = {};
    if (convoIds.length) {
      const { data: msgs } = await supabase
        .from("ai_messages")
        .select("id, conversation_id, role, content, created_at")
        .in("conversation_id", convoIds)
        .order("created_at", { ascending: true });
      messagesByConv = (msgs || []).reduce((acc: Record<string, Message[]>, m: any) => {
        (acc[m.conversation_id] ||= []).push({ id: m.id, role: m.role, content: m.content });
        return acc;
      }, {});
    }
    setThreads(
      (convos || []).map((c) => ({
        id: c.id,
        title: c.title,
        updatedAt: new Date(c.last_message_at).getTime(),
        messages: messagesByConv[c.id] || [],
      }))
    );
    setLoadingThreads(false);
  }, []);

  useEffect(() => {
    if (open) loadAll();
  }, [open, loadAll]);

  /* ---------- Fetch user's first name for greeting ---------- */
  useEffect(() => {
    if (!open) return;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const meta: any = user.user_metadata || {};
      const raw =
        meta.first_name ||
        meta.given_name ||
        (meta.full_name ? String(meta.full_name).split(" ")[0] : "") ||
        (meta.name ? String(meta.name).split(" ")[0] : "") ||
        (user.email ? user.email.split("@")[0] : "");
      if (raw) setFirstName(String(raw).charAt(0).toUpperCase() + String(raw).slice(1));
    })();
  }, [open]);

  /* ---------- URL <-> active thread sync ---------- */
  useEffect(() => {
    if (!open || loadingThreads) return;
    const urlId = searchParams.get("poolie");
    if (urlId && threads.some((t) => t.id === urlId)) {
      setActiveId(urlId);
    } else if (!activeId && threads.length === 0) {
      // create a fresh DB thread
      createNewThread();
    } else if (!activeId) {
      setActiveId(threads[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, loadingThreads]);

  useEffect(() => {
    if (!open) return;
    const current = searchParams.get("poolie");
    if (activeId && current !== activeId) {
      const sp = new URLSearchParams(searchParams);
      sp.set("poolie", activeId);
      setSearchParams(sp, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, open]);

  useEffect(() => {
    if (open) return;
    if (searchParams.has("poolie")) {
      const sp = new URLSearchParams(searchParams);
      sp.delete("poolie");
      setSearchParams(sp, { replace: true });
    }
    stopListening();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
  }, [open, activeId]);

  /* Keep latest message visible as the native keyboard opens/closes. */
  useEffect(() => {
    if (!open) return;
    const scroll = () => {
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      });
    };
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    vv?.addEventListener("resize", scroll);
    window.addEventListener("resize", scroll);
    return () => {
      vv?.removeEventListener("resize", scroll);
      window.removeEventListener("resize", scroll);
    };
  }, [open]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [active?.messages.length, sending]);

  /* ---------- Thread ops ---------- */
  const createNewThread = async () => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data, error } = await supabase
      .from("ai_conversations")
      .insert({ user_id: user.id, title: "New chat" })
      .select("id, title, last_message_at")
      .single();
    if (error || !data) {
      toast.error("Could not start a new chat");
      return;
    }
    const t: Thread = { id: data.id, title: data.title, updatedAt: Date.now(), messages: [] };
    setThreads((prev) => [t, ...prev]);
    setActiveId(t.id);
    setShowHistory(false);
    setInput("");
  };

  const handleDeleteThread = async (id: string) => {
    const prev = threads;
    setThreads((p) => p.filter((t) => t.id !== id));
    if (id === activeId) setActiveId(null);
    const { error } = await supabase.from("ai_conversations").delete().eq("id", id);
    if (error) {
      toast.error("Could not delete chat");
      setThreads(prev);
    }
  };

  /* ---------- Voice input (Web Speech API) ---------- */
  const stopListening = () => {
    try { recognitionRef.current?.stop(); } catch { /* already stopped */ }
    recognitionRef.current = null;
    setListening(false);
  };

  const toggleListening = () => {
    if (listening) { stopListening(); return; }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) { toast.error("Voice input isn't supported in this browser"); return; }
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.continuous = false;
    rec.interimResults = true;
    let finalText = "";
    rec.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      setInput((prev) => (finalText || interim ? (finalText || interim) : prev));
    };
    rec.onerror = (e: any) => {
      console.error("Speech error", e);
      toast.error("Mic error: " + (e?.error || "unknown"));
      stopListening();
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    try { rec.start(); } catch (e) { console.error(e); stopListening(); }
  };

  /* ---------- Send ---------- */
  const handleSend = async (text?: string) => {
    const content = (text ?? input).trim();
    if (!content || sending || !active) return;
    stopListening();

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { toast.error("Please sign in again"); return; }

    const userMsg: Message = { id: crypto.randomUUID(), role: "user", content };
    const isFirst = active.messages.length === 0;
    const newTitle = isFirst ? truncate(content, 48) : active.title;
    const optimistic = { ...active, title: newTitle, messages: [...active.messages, userMsg], updatedAt: Date.now() };

    setThreads((prev) => prev.map((t) => (t.id === active.id ? optimistic : t)));
    setInput("");
    setSending(true);

    // Fire-and-forget DB writes so we don't add a round-trip before calling the AI.
    void supabase.from("ai_messages").insert({
      conversation_id: active.id, user_id: user.id, role: "user", content,
    }).then(({ error }) => { if (error) console.error("persist user msg", error); });
    void supabase.from("ai_conversations")
      .update({ title: newTitle, last_message_at: new Date().toISOString() })
      .eq("id", active.id)
      .then(({ error }) => { if (error) console.error("update convo", error); });

    try {
      const { data, error } = await supabase.functions.invoke("poolie-ai", {
        body: {
          messages: optimistic.messages.map((m) => ({ role: m.role, content: m.content })),
        },
      });
      if (error) throw error;
      const assistantContent = data?.content || "(no response)";
      const assistantMsg: Message = { id: crypto.randomUUID(), role: "assistant", content: assistantContent };

      setThreads((prev) => prev.map((t) => (
        t.id === active.id ? { ...t, messages: [...t.messages, assistantMsg], updatedAt: Date.now() } : t
      )));

      // Persist assistant reply in the background — UI is already updated.
      void supabase.from("ai_messages").insert({
        conversation_id: active.id, user_id: user.id, role: "assistant", content: assistantContent,
      }).then(({ error }) => { if (error) console.error("persist assistant msg", error); });
      void supabase.from("ai_conversations")
        .update({ last_message_at: new Date().toISOString() })
        .eq("id", active.id)
        .then(({ error }) => { if (error) console.error("update convo", error); });
    } catch (e: any) {
      const msg = e?.message || "Something went wrong. Please try again.";
      const errMsg: Message = { id: crypto.randomUUID(), role: "assistant", content: `⚠️ ${msg}` };
      setThreads((prev) => prev.map((t) => (
        t.id === active.id ? { ...t, messages: [...t.messages, errMsg], updatedAt: Date.now() } : t
      )));
    } finally {
      setSending(false);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  };

  const showEmpty = !active || active.messages.length === 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:w-[440px] p-0 flex flex-col gap-0"
        style={{
          height: "calc(100dvh - var(--keyboard-inset-height, 0px))",
          maxHeight: "calc(100dvh - var(--keyboard-inset-height, 0px))",
        }}
        onInteractOutside={(e) => e.preventDefault()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3 shrink-0">
          <div className="flex items-center gap-2">
            <img src={poolieLogo} alt="" width={28} height={28} className="h-7 w-7" />
            <h2 className="text-xl font-bold text-foreground">Poolie AI</h2>
            <span className="text-[10px] font-bold uppercase tracking-wider bg-muted text-muted-foreground px-2 py-0.5 rounded-full">
              Beta
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowHistory((v) => !v)}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-[hsl(var(--success))] hover:underline"
            >
              <SquarePen className="h-4 w-4" strokeWidth={2.5} />
              {showHistory ? "Hide" : "New chat"}
            </button>
            <button
              onClick={() => onOpenChange(false)}
              aria-label="Close"
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="h-5 w-5" strokeWidth={2.5} />
            </button>
          </div>
        </div>

        {showHistory ? (
          <div className="flex-1 overflow-y-auto px-5 py-2">
            <button
              onClick={createNewThread}
              className="w-full text-left px-3 py-2.5 rounded-md hover:bg-muted/60 text-sm font-semibold text-foreground border border-dashed border-border mb-2"
            >
              + Start a new chat
            </button>
            {threads.length === 0 ? (
              <p className="text-sm text-muted-foreground py-6 text-center">No conversations yet</p>
            ) : (
              <ul className="divide-y divide-border">
                {threads
                  .slice()
                  .sort((a, b) => b.updatedAt - a.updatedAt)
                  .map((t) => (
                    <li key={t.id} className="flex items-center gap-2 py-2">
                      <button
                        onClick={() => { setActiveId(t.id); setShowHistory(false); }}
                        className={`flex-1 text-left px-3 py-2 rounded-md hover:bg-muted/60 ${
                          t.id === activeId ? "bg-muted/50" : ""
                        }`}
                      >
                        <p className="text-sm font-medium text-foreground truncate">{t.title}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {new Date(t.updatedAt).toLocaleString()}
                        </p>
                      </button>
                      <button
                        onClick={() => handleDeleteThread(t.id)}
                        aria-label="Delete chat"
                        className="text-muted-foreground hover:text-destructive p-2"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        ) : (
          <>
            {/* Messages */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 py-2">
              {showEmpty ? (
                <>
                  {/* Mobile: Gemini-style centered greeting */}
                  <div className="sm:hidden flex flex-col items-center justify-center h-full min-h-[60vh] px-6 text-center">
                    <img
                      src={poolieLogo}
                      alt=""
                      width={72}
                      height={72}
                      className="h-[72px] w-[72px] mb-6 drop-shadow-[0_0_24px_hsl(var(--primary)/0.35)]"
                    />
                    <h3 className="text-[28px] leading-tight font-semibold text-foreground tracking-tight">
                      What's next{firstName ? `, ${firstName}` : ""}?
                    </h3>
                  </div>

                  {/* Desktop: original intro + suggestions */}
                  <div className="hidden sm:block pt-2 space-y-4">
                    <p className="text-sm font-bold text-foreground">Hello, I'm Poolie AI.</p>
                    <p className="text-sm text-foreground leading-relaxed">
                      I'm an AI-powered virtual assistant and business coach trained on
                      everything in your CRM — customers, pools, visits, invoices, quotes,
                      and more. Ask me anything about how your pool service is running.
                    </p>
                    <p className="text-sm font-bold text-foreground pt-2">
                      You can ask me about things like…
                    </p>
                    <div className="flex flex-col gap-2">
                      {SUGGESTIONS.map((s) => (
                        <button
                          key={s}
                          onClick={() => handleSend(s)}
                          className="text-left px-3 py-2.5 rounded-lg border border-border text-sm font-semibold text-primary hover:bg-muted/40 transition-colors"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="space-y-4 pt-2 pb-2">
                  {active!.messages.map((m) => (
                    <MessageRow key={m.id} m={m} />
                  ))}
                  {sending && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Poolie is thinking…
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Composer */}
            <div className="sm:border-t sm:border-border px-4 py-3 shrink-0">
              {/* Mobile action row — sits ABOVE the textarea so it never hides
                  behind the iOS "hide keyboard" affordance. */}
              <div className="sm:hidden flex items-center justify-end gap-2 mb-2">
                {speechSupported && (
                  <button
                    type="button"
                    onClick={toggleListening}
                    disabled={sending}
                    aria-label={listening ? "Stop voice input" : "Start voice input"}
                    className={`h-11 w-11 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 ${
                      listening
                        ? "bg-destructive text-destructive-foreground animate-pulse"
                        : "bg-muted text-foreground hover:bg-muted/80"
                    }`}
                  >
                    {listening ? <MicOff className="h-5 w-5" strokeWidth={2.5} /> : <Mic className="h-5 w-5" strokeWidth={2.5} />}
                  </button>
                )}
                <button
                  onClick={() => handleSend()}
                  disabled={sending || !input.trim()}
                  aria-label="Send"
                  className="h-11 w-11 rounded-full bg-primary text-primary-foreground flex items-center justify-center hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
                >
                  {sending ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <ArrowUp className="h-5 w-5" strokeWidth={2.5} />
                  )}
                </button>
              </div>
              <div className="relative">
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  rows={1}
                  placeholder={listening ? "Listening…" : "Ask Poolie, or tap the mic to talk…"}
                  disabled={sending}
                  className="w-full resize-none rounded-3xl sm:rounded-lg border border-input bg-muted/40 sm:bg-background pl-4 sm:pl-3 pr-4 sm:pr-[5.5rem] py-3 sm:py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
                />
                {speechSupported && (
                  <button
                    type="button"
                    onClick={toggleListening}
                    disabled={sending}
                    aria-label={listening ? "Stop voice input" : "Start voice input"}
                    className={`hidden sm:flex absolute right-12 bottom-2 h-9 w-9 rounded-md items-center justify-center transition-colors disabled:opacity-40 ${
                      listening
                        ? "bg-destructive text-destructive-foreground animate-pulse"
                        : "bg-muted text-foreground hover:bg-muted/80"
                    }`}
                  >
                    {listening ? <MicOff className="h-4 w-4" strokeWidth={2.5} /> : <Mic className="h-4 w-4" strokeWidth={2.5} />}
                  </button>
                )}
                <button
                  onClick={() => handleSend()}
                  disabled={sending || !input.trim()}
                  aria-label="Send"
                  className="hidden sm:flex absolute right-2 bottom-2 h-9 w-9 rounded-md bg-primary text-primary-foreground items-center justify-center hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
                >
                  {sending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowUp className="h-4 w-4" strokeWidth={2.5} />
                  )}
                </button>
              </div>
              <p className="hidden sm:block text-[11px] text-muted-foreground mt-2 text-center">
                Poolie AI can make mistakes. Double-check important info.
              </p>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}