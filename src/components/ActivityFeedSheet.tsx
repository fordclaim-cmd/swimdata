import { useMemo, useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { format, formatDistanceToNow } from "date-fns";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { activityAmountSuffix } from "@/lib/activity-amount";
import {
  X,
  ChevronLeft,
  Receipt,
  CreditCard,
  FileText,
  ClipboardList,
  Wrench,
  Droplets,
  Users,
  MapPin,
  Camera,
  MessageSquare,
  Star,
  Loader2,
  Bell,
} from "lucide-react";

type Category =
  | "clients"
  | "requests"
  | "quotes"
  | "jobs"
  | "visits"
  | "invoices"
  | "payments"
  | "notes"
  | "photos"
  | "tasks"
  | "reviews";

const CATEGORY_LABELS: Record<Category, string> = {
  clients: "Clients",
  requests: "Work Orders",
  quotes: "Quotes",
  jobs: "Jobs",
  visits: "Visits",
  invoices: "Invoices",
  payments: "Payments",
  notes: "Notes",
  photos: "Photos",
  tasks: "Tasks",
  reviews: "Reviews",
};

const CATEGORY_ORDER: Category[] = [
  "clients",
  "requests",
  "quotes",
  "jobs",
  "visits",
  "invoices",
  "payments",
  "notes",
  "photos",
  "tasks",
  "reviews",
];

const PREFS_KEY = "activity_feed_categories_v1";

function loadPrefs(): Record<Category, boolean> {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) return { ...defaultPrefs(), ...JSON.parse(raw) };
  } catch { /* fall back to defaults */ }
  return defaultPrefs();
}
function defaultPrefs(): Record<Category, boolean> {
  return CATEGORY_ORDER.reduce((acc, c) => ({ ...acc, [c]: true }), {} as Record<Category, boolean>);
}

/** Classify an activity row into one of our display categories. */
function categorize(a: any): Category | null {
  const t = a.entity_type;
  if (t === "customer") return "clients";
  if (t === "request") return "requests";
  if (t === "quote") return "quotes";
  if (t === "job") return "jobs";
  if (t === "visit" || t === "visit_report") return "visits";
  if (t === "invoice") {
    if (a.metadata?.payment || a.metadata?.deposit) return "payments";
    return "invoices";
  }
  if (t === "note") return "notes";
  if (t === "photo") return "photos";
  if (t === "task") return "tasks";
  if (t === "review") return "reviews";
  return null;
}

function iconFor(cat: Category | null) {
  switch (cat) {
    case "clients": return Users;
    case "requests": return ClipboardList;
    case "quotes": return FileText;
    case "jobs": return Wrench;
    case "visits": return Droplets;
    case "invoices": return Receipt;
    case "payments": return CreditCard;
    case "notes": return MessageSquare;
    case "photos": return Camera;
    case "tasks": return ClipboardList;
    case "reviews": return Star;
    default: return Bell;
  }
}

function iconTint(cat: Category | null): string {
  switch (cat) {
    case "invoices": return "bg-primary/10 text-primary";
    case "payments": return "bg-[hsl(var(--warning))]/15 text-[hsl(var(--warning))]";
    case "quotes": return "bg-destructive/10 text-destructive";
    case "reviews": return "bg-primary/10 text-primary";
    default: return "bg-muted text-muted-foreground";
  }
}

function actionPhrase(a: any): string {
  const t = a.entity_type;
  const action = a.action;
  const m = a.metadata || {};
  if (t === "invoice") {
    // Written by the Stripe webhook (XC-10), not a person; checked first so
    // its metadata can never read as a payment.
    if (action === "invoice_payment_problem") return "had a payment problem (Stripe)";
    if (m.payment) return "made a payment";
    if (m.deposit) return "collected a deposit";
    if (action === "created" && m.sent) return "sent an invoice";
    if (action === "created") return "created an invoice";
    return "updated an invoice";
  }
  if (t === "quote") {
    if (m.viewed) return "viewed a quote";
    if (m.converted) return "converted a quote";
    if (action === "created" && m.sent) return "sent a quote";
    if (action === "created") return "created a quote";
    return `${m.status || "updated"} a quote`;
  }
  if (t === "visit") {
    if (action === "completed") return "completed a visit";
    if (action === "skipped") return "skipped a visit";
    return "started a visit";
  }
  if (t === "visit_report") return "created a visit report";
  if (t === "customer") {
    if (m.status === "lead" || m.converted) return m.converted ? "converted a lead" : "added a new lead";
    return action === "created" ? "added a customer" : "updated a customer";
  }
  if (t === "request") return action === "created" ? "submitted a request" : "updated a request";
  if (t === "job") return action === "completed" ? "completed a job" : action === "created" ? "created a job" : "updated a job";
  if (t === "photo") return "uploaded a photo";
  if (t === "note") return "added a note";
  if (t === "task") return action === "completed" ? "completed a task" : "created a task";
  if (t === "review") return "left you a review";
  return `${action} a ${t}`;
}

// Cents under amount_cents first, then a dollar amount; activity-amount.ts says why.
function amountSuffix(a: any): string | null {
  return activityAmountSuffix(a.metadata);
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Show one record's history instead of the company feed. The job page's
   * "Job history" button passes its job; without it this is the top bar's
   * company-wide feed.
   */
  entity?: { type: "job"; id: string };
}

export default function ActivityFeedSheet({ open, onOpenChange, entity }: Props) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [showSettings, setShowSettings] = useState(false);
  const [prefs, setPrefs] = useState<Record<Category, boolean>>(() => loadPrefs());

  useEffect(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [prefs]);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["activity-feed-sheet", user?.id, entity?.type ?? null, entity?.id ?? null],
    enabled: !!user && open,
    staleTime: 1000 * 30,
    refetchInterval: open ? 1000 * 30 : false,
    queryFn: async () => {
      // Promise.all does not reject on a failed Supabase read -- it resolves as
      // { data: null, error }. Unbound, that error becomes `activities || []`,
      // and the sheet's empty state says "No activity yet": a broken feed and a
      // quiet day render identically, so nobody goes looking.
      let activityQuery = supabase.from("activity_log").select("*");
      // Every job action logs with entity_type 'job' and the job's id, and
      // activity_entity_idx covers the pair.
      if (entity) activityQuery = activityQuery.eq("entity_type", entity.type).eq("entity_id", entity.id);
      const [{ data: activities, error: activitiesErr }, { data: profiles, error: profilesErr }] = await Promise.all([
        activityQuery.order("created_at", { ascending: false }).limit(100),
        supabase.from("profiles").select("user_id, full_name, avatar_url"),
      ]);
      if (activitiesErr) throw activitiesErr;
      if (profilesErr) throw profilesErr;
      const pMap = new Map<string, any>();
      (profiles || []).forEach((p) => pMap.set(p.user_id, p));
      return { activities: activities || [], pMap };
    },
  });

  const items = useMemo(() => {
    const list = (data?.activities || []).map((a) => ({ ...a, _cat: categorize(a) }));
    // Customize Feed shapes the company feed. It must not empty one job's
    // history for someone who switched Jobs off there.
    if (entity) return list;
    return list.filter((a) => a._cat && prefs[a._cat]);
  }, [data?.activities, prefs, entity]);

  const handleClick = (a: any) => {
    onOpenChange(false);
    const t = a.entity_type;
    if (!a.entity_id) return;
    if (t === "visit") navigate(`/visit/${a.entity_id}`);
    else if (t === "customer") navigate(`/customer/${a.entity_id}`);
    else if (t === "location") navigate(`/location/${a.entity_id}`);
    else if (t === "invoice") navigate(`/invoices/${a.entity_id}`);
    else if (t === "quote") navigate(`/quotes/${a.entity_id}`);
    else if (t === "request") navigate(`/requests/${a.entity_id}`);
    else if (t === "job") navigate(`/jobs/${a.entity_id}`);
    else if (t === "task") navigate(`/tasks`);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:w-[420px] p-0 flex flex-col gap-0"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3 shrink-0">
          <h2 className="text-xl font-bold text-foreground">{entity ? "Job history" : "Activity Feed"}</h2>
          <button
            onClick={() => onOpenChange(false)}
            aria-label="Close"
            className="text-muted-foreground hover:text-foreground transition-colors"
          >
            <X className="h-5 w-5" strokeWidth={2.5} />
          </button>
        </div>

        {/* Customize / Back button. The switches shape the company feed only. */}
        {!entity && (
          <div className="px-5 pb-3 shrink-0">
            <button
              onClick={() => setShowSettings((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border text-sm font-semibold text-[hsl(var(--success))] hover:bg-muted/40 transition-colors"
            >
              {showSettings ? (
                <>
                  <ChevronLeft className="h-4 w-4" strokeWidth={2.5} /> Back
                </>
              ) : (
                "Customize Feed"
              )}
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {showSettings && !entity ? (
            <div className="px-5 divide-y divide-border">
              {CATEGORY_ORDER.map((cat) => (
                <div key={cat} className="flex items-center justify-between py-4">
                  <span className="text-base font-semibold text-foreground">
                    {CATEGORY_LABELS[cat]}
                  </span>
                  <Switch
                    checked={prefs[cat]}
                    onCheckedChange={(v) => setPrefs((p) => ({ ...p, [cat]: v }))}
                  />
                </div>
              ))}
            </div>
          ) : isLoading ? (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : isError ? (
            // Must sit ABOVE the empty state: on error React Query leaves data
            // undefined with isLoading false, so "No activity yet" would claim
            // the feed is empty when it simply never loaded.
            <div className="px-5 py-8">
              <QueryErrorState
                variant="inline"
                title="Couldn't load activity"
                error={error}
                onRetry={() => refetch()}
              />
            </div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center px-5">
              <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-muted mb-3">
                <Bell className="h-7 w-7 text-muted-foreground/50" strokeWidth={2.5} />
              </div>
              <p className="text-sm font-medium text-muted-foreground">
                {entity ? "No history for this job yet" : "No activity yet"}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {items.map((a) => {
                const profile = data?.pMap.get(a.user_id);
                const name = profile?.full_name || "Someone";
                const Icon = iconFor(a._cat);
                const tint = iconTint(a._cat);
                return (
                  <button
                    key={a.id}
                    onClick={() => handleClick(a)}
                    className="w-full flex items-start gap-3 px-5 py-3.5 text-left hover:bg-muted/40 transition-colors"
                  >
                    <div className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${tint}`}>
                      <Icon className="h-4.5 w-4.5" strokeWidth={2.5} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-foreground leading-snug">
                        <span className="font-bold">{name}</span>{" "}
                        <span>{actionPhrase(a)}</span>
                        {amountSuffix(a) && (
                          <span className="font-bold">{amountSuffix(a)}</span>
                        )}
                      </p>
                      {a.entity_label && (
                        <p
                          className={`text-xs text-muted-foreground mt-0.5 italic ${
                            // A decline or dispute line carries the reason and the
                            // respond-by date; cutting it short hides the deadline.
                            a.action === "invoice_payment_problem" ? "whitespace-pre-wrap" : "truncate"
                          }`}
                        >
                          {a.entity_label}
                        </p>
                      )}
                      <p className="text-[11px] text-muted-foreground/80 mt-1">
                        {formatDistanceToNow(new Date(a.created_at), { addSuffix: true })}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}