import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { format, formatDistanceToNow } from "date-fns";
import MobileHeader from "@/components/MobileHeader";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { parseDateOnly } from "@/lib/date-only";
import {
  Bell,
  Settings,
  Users,
  ClipboardList,
  FileText,
  Wrench,
  Receipt,
  Droplets,
  MapPin,
  Camera,
  MessageSquare,
  ChevronRight,
  Loader2,
  UserCheck,
  Filter,
  CheckCircle2,
  Circle,
  AlertCircle,
} from "lucide-react";

const entityIcons: Record<string, any> = {
  visit: Droplets,
  customer: Users,
  location: MapPin,
  job: Wrench,
  invoice: Receipt,
  quote: FileText,
  request: ClipboardList,
  photo: Camera,
  note: MessageSquare,
  task: ClipboardList,
  expense: Receipt,
  visit_report: Bell,
};

const actionColors: Record<string, string> = {
  created: "text-[hsl(var(--success))]",
  completed: "text-[hsl(var(--success))]",
  updated: "text-primary",
  deleted: "text-destructive",
  started: "text-[hsl(var(--warning))]",
  skipped: "text-muted-foreground",
  draft_pending: "text-[hsl(var(--warning))]",
};

function getActionLabel(action: string, entityType: string, metadata?: any): string {
  const labels: Record<string, string> = {
    "created:visit": "started a visit",
    "started:visit": "started a visit",
    "completed:visit": "completed a visit",
    "skipped:visit": "skipped a visit",
    "created:customer": metadata?.status === "lead" ? "added a new lead" : "added a customer",
    "updated:customer": metadata?.converted ? "converted a lead to client" : "updated a customer",
    "created:location": "added a pool",
    "updated:location": "updated a pool",
    "created:job": "created a job",
    "completed:job": "completed a job",
    "updated:job": "updated a job",
    "created:invoice": metadata?.deposit ? "collected a deposit" : metadata?.sent ? "created & sent an invoice" : "created an invoice",
    "completed:invoice": metadata?.payment ? "collected a payment" : "updated an invoice",
    "updated:invoice": "updated an invoice",
    "created:quote": metadata?.sent ? "sent a quote" : "created a quote",
    "updated:quote": metadata?.converted ? "converted a quote to a job" : `${metadata?.status || "updated"} a quote`,
    "created:request": "submitted a request",
    "updated:request": "updated a request",
    "created:photo": "uploaded a photo",
    "created:note": "added a note",
    "created:task": "created a task",
    "completed:task": "completed a task",
    "updated:task": "updated a task",
    "created:expense": "logged an expense",
    "created:chemical_reading": "logged chemical readings",
    "draft_pending:visit_report": "created a visit report draft awaiting approval",
  };
  return labels[`${action}:${entityType}`] || `${action} a ${entityType}`;
}

async function fetchActivityFeed(observerId: string) {
  // Two of the three reads below are turned into EXCLUSION sets, and an
  // exclusion set built from a discarded error does not shrink the feed, it
  // widens it: an empty `roles` means no user is recognised as an admin, and an
  // empty `prefs` means nobody's "stop tracking me" is honoured. Both fail in
  // the direction of surfacing colleagues' activity that should have been
  // filtered out, so this whole function refuses rather than approximating.
  // Get tracking prefs
  const { data: prefs, error: prefsError } = await supabase
    .from("notification_tracking_prefs")
    .select("tracked_user_id, enabled")
    .eq("observer_id", observerId);
  if (prefsError) throw prefsError;

  // Get all profiles (non-admin users are the ones we track)
  const { data: profiles, error: profilesError } = await supabase
    .from("profiles")
    .select("user_id, full_name, avatar_url, agent_type")
    .order("full_name");
  if (profilesError) throw profilesError;

  // Get user roles to identify non-admin users
  const { data: roles, error: rolesError } = await supabase
    .from("user_roles")
    .select("user_id, role");
  if (rolesError) throw rolesError;

  const adminIds = new Set(
    (roles || []).filter(r => r.role === "admin").map(r => r.user_id)
  );

  // Non-admin profiles
  const trackedProfiles = (profiles || []).filter(p => !adminIds.has(p.user_id) && p.user_id !== observerId);

  // Build prefs map
  const prefsMap = new Map((prefs || []).map(p => [p.tracked_user_id, p.enabled]));

  // Enabled tracked user IDs (default: all enabled if no pref exists)
  const enabledUserIds = trackedProfiles
    .filter(p => prefsMap.get(p.user_id) !== false)
    .map(p => p.user_id);

  // Fetch activity for enabled users (last 7 days, max 100)
  let activities: any[] = [];
  if (enabledUserIds.length > 0) {
    const { data, error } = await supabase
      .from("activity_log")
      .select("*")
      .in("user_id", enabledUserIds)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    activities = data || [];
  }

  return {
    activities,
    profiles: trackedProfiles,
    prefsMap,
  };
}

export default function Notifications() {
  const { user, isAdmin, role } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showSettings, setShowSettings] = useState(false);
  const [tab, setTab] = useState<"activity" | "tasks">("activity");

  // Guard: only admin/manager
  useEffect(() => {
    if (role && role !== "admin" && role !== "manager") {
      navigate("/home", { replace: true });
    }
  }, [role, navigate]);

  const { data, isLoading } = useQuery({
    queryKey: ["notifications-feed", user?.id],
    queryFn: () => fetchActivityFeed(user!.id),
    enabled: !!user && (isAdmin || role === "manager"),
    staleTime: 1000 * 30,
  });

  const { data: openTasks = [], isLoading: tasksLoading } = useQuery({
    queryKey: ["notifications-open-tasks", user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("tasks")
        .select("id, subject, instructions, priority, status, due_date, assigned_to, customer_id, property_id, created_at")
        .neq("status", "done")
        .order("due_date", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data || [];
    },
    enabled: !!user && (isAdmin || role === "manager"),
    staleTime: 1000 * 30,
  });

  const completeTask = useMutation({
    mutationFn: async (taskId: string) => {
      const { error } = await supabase
        .from("tasks")
        .update({ status: "done", completed_at: new Date().toISOString() })
        .eq("id", taskId);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notifications-open-tasks"] });
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
  });

  const togglePref = useMutation({
    mutationFn: async ({ trackedUserId, enabled }: { trackedUserId: string; enabled: boolean }) => {
      // Read-then-branch: a discarded error here reads as "no pref row yet" and
      // inserts a second one, and the write results were unchecked too, so the
      // toggle reported success either way.
      const { data: existing, error: lookupError } = await supabase
        .from("notification_tracking_prefs")
        .select("id")
        .eq("observer_id", user!.id)
        .eq("tracked_user_id", trackedUserId)
        .maybeSingle();
      if (lookupError) throw lookupError;

      const { error: writeError } = existing
        ? await supabase
            .from("notification_tracking_prefs")
            .update({ enabled, updated_at: new Date().toISOString() })
            .eq("id", existing.id)
        : await supabase
            .from("notification_tracking_prefs")
            .insert({ observer_id: user!.id, tracked_user_id: trackedUserId, enabled });
      if (writeError) throw writeError;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["notifications-feed"] }),
    onError: (err: unknown) => {
      toast({ title: "Couldn't save that setting", description: err instanceof Error ? err.message : "Please try again.", variant: "destructive" });
    },
  });

  // Build profile lookup
  const profileMap = useMemo(() => {
    const map = new Map<string, { full_name: string; avatar_url: string | null; agent_type: string }>();
    (data?.profiles || []).forEach(p => map.set(p.user_id, p));
    return map;
  }, [data?.profiles]);

  // Group activities by date
  const groupedActivities = useMemo(() => {
    const groups: Record<string, any[]> = {};
    (data?.activities || []).forEach(a => {
      const dateKey = format(new Date(a.created_at), "yyyy-MM-dd");
      if (!groups[dateKey]) groups[dateKey] = [];
      groups[dateKey].push(a);
    });
    return Object.entries(groups).map(([date, items]) => ({
      date,
      label: format(new Date(date + "T12:00:00"), "EEEE, MMM d"),
      items,
    }));
  }, [data?.activities]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background">
        <MobileHeader title="Notifications" showBack onBack={() => navigate(-1)} />
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title="Notifications"
        showBack
        onBack={() => navigate(-1)}
        rightActions={
          <button
            onClick={() => setShowSettings(!showSettings)}
            className="text-primary-foreground p-1.5 rounded-lg hover:bg-white/10 transition-colors"
          >
            {showSettings ? <Bell className="h-5 w-5" /> : <Filter className="h-5 w-5" />}
          </button>
        }
      />

      <div className="pb-24">
        {showSettings ? (
          /* ===== USER TRACKING SETTINGS ===== */
          <div className="px-4 pt-3 space-y-1">
            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3">
              Track Activity From
            </p>
            {(data?.profiles || []).length === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center">No team members to track</p>
            ) : (
              (data?.profiles || []).map(profile => {
                const enabled = data?.prefsMap.get(profile.user_id) !== false;
                return (
                  <div
                    key={profile.user_id}
                    className="flex items-center gap-3 py-3 border-b border-border last:border-0"
                  >
                    <div className="h-9 w-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                      <span className="text-sm font-bold text-primary">
                        {profile.full_name?.charAt(0)?.toUpperCase() || "?"}
                      </span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{profile.full_name}</p>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">
                        {profile.agent_type}
                      </p>
                    </div>
                    <Switch
                      checked={enabled}
                      onCheckedChange={(checked) =>
                        togglePref.mutate({ trackedUserId: profile.user_id, enabled: checked })
                      }
                    />
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div>
            {/* ===== TAB SWITCHER ===== */}
            <div className="sticky top-[calc(3.25rem+env(safe-area-inset-top))] z-20 bg-background border-b border-border flex">
              <button
                onClick={() => setTab("activity")}
                className={`flex-1 py-3 text-sm font-semibold transition-colors relative ${
                  tab === "activity" ? "text-primary" : "text-muted-foreground"
                }`}
              >
                Activity
                {tab === "activity" && (
                  <span className="absolute bottom-0 left-1/2 -translate-x-1/2 h-[3px] w-12 rounded-t-full bg-primary" />
                )}
              </button>
              <button
                onClick={() => setTab("tasks")}
                className={`flex-1 py-3 text-sm font-semibold transition-colors relative ${
                  tab === "tasks" ? "text-primary" : "text-muted-foreground"
                }`}
              >
                Tasks
                {openTasks.length > 0 && (
                  <span className="ml-1.5 inline-flex items-center justify-center min-w-[18px] h-[18px] rounded-full bg-destructive text-destructive-foreground text-[10px] font-bold px-1">
                    {openTasks.length > 99 ? "99+" : openTasks.length}
                  </span>
                )}
                {tab === "tasks" && (
                  <span className="absolute bottom-0 left-1/2 -translate-x-1/2 h-[3px] w-12 rounded-t-full bg-primary" />
                )}
              </button>
            </div>

            {tab === "tasks" ? (
              /* ===== OPEN TASKS ===== */
              <div>
                {tasksLoading ? (
                  <div className="flex items-center justify-center py-16">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : openTasks.length === 0 ? (
                  <div className="py-16 text-center px-4">
                    <div className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-muted mb-3">
                      <CheckCircle2 className="h-8 w-8 text-muted-foreground/50" />
                    </div>
                    <p className="text-sm font-medium text-muted-foreground">No open tasks</p>
                    <p className="text-xs text-muted-foreground/70 mt-1">You're all caught up</p>
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {openTasks.map((task: any) => {
                      const assignee = profileMap.get(task.assigned_to);
                      const isUrgent = task.priority === "urgent" || task.priority === "high";
                      const overdue = task.due_date && parseDateOnly(task.due_date) < new Date(new Date().toDateString());
                      return (
                        <div
                          key={task.id}
                          className="flex items-start gap-3 px-4 py-3 hover:bg-muted/30 active:bg-muted/50 transition-colors"
                        >
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              completeTask.mutate(task.id);
                            }}
                            className="mt-0.5 shrink-0 active:scale-90 transition-transform"
                            aria-label="Mark complete"
                          >
                            <Circle className="h-5 w-5 text-muted-foreground hover:text-primary" />
                          </button>
                          <button
                            className="flex-1 min-w-0 text-left"
                            onClick={() => navigate("/tasks")}
                          >
                            <div className="flex items-center gap-1.5">
                              {isUrgent && <AlertCircle className="h-3.5 w-3.5 text-destructive shrink-0" />}
                              <p className="text-sm font-semibold truncate">{task.subject}</p>
                            </div>
                            {task.instructions && (
                              <p className="text-xs text-muted-foreground truncate mt-0.5">{task.instructions}</p>
                            )}
                            <div className="flex items-center gap-2 mt-1 text-[10px] text-muted-foreground/80">
                              {task.due_date && (
                                <span className={overdue ? "text-destructive font-semibold" : ""}>
                                  {overdue ? "Overdue · " : "Due "}
                                  {format(new Date(task.due_date + "T12:00:00"), "MMM d")}
                                </span>
                              )}
                              {assignee && (
                                <span className="truncate">· {assignee.full_name}</span>
                              )}
                              <span className="uppercase tracking-wider font-bold">· {task.priority}</span>
                            </div>
                          </button>
                          <ChevronRight className="h-4 w-4 text-muted-foreground/40 shrink-0 mt-1" />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              /* ===== ACTIVITY FEED ===== */
              <div>
            {groupedActivities.length === 0 ? (
              <div className="py-16 text-center px-4">
                <div className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-muted mb-3">
                  <Bell className="h-8 w-8 text-muted-foreground/50" />
                </div>
                <p className="text-sm font-medium text-muted-foreground">No activity yet</p>
                <p className="text-xs text-muted-foreground/70 mt-1">
                  Team activity will appear here as your crew works in the CRM
                </p>
              </div>
            ) : (
              groupedActivities.map(group => (
                <div key={group.date}>
                  <div className="sticky top-[calc(3.25rem+env(safe-area-inset-top)+2.75rem)] z-10 bg-background/95 backdrop-blur-sm px-4 py-2 border-b border-border">
                    <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                      {group.label}
                    </p>
                  </div>
                  <div className="divide-y divide-border">
                    {group.items.map((activity: any) => {
                      const profile = profileMap.get(activity.user_id);
                      const Icon = entityIcons[activity.entity_type] || ClipboardList;
                      const colorClass = actionColors[activity.action] || "text-muted-foreground";

                      return (
                        <button
                          key={activity.id}
                          className="w-full flex items-start gap-3 px-4 py-3 text-left hover:bg-muted/30 active:bg-muted/50 transition-colors"
                          onClick={() => {
                            // Navigate to entity if possible
                            if (activity.entity_type === "visit" && activity.entity_id)
                              navigate(`/visit/${activity.entity_id}`);
                            else if (activity.entity_type === "customer" && activity.entity_id)
                              navigate(`/customer/${activity.entity_id}`);
                            else if (activity.entity_type === "location" && activity.entity_id)
                              navigate(`/location/${activity.entity_id}`);
                            else if (activity.entity_type === "job" && activity.entity_id)
                              navigate(`/jobs`);
                            else if (activity.entity_type === "invoice" && activity.entity_id)
                              navigate(`/invoices/${activity.entity_id}`);
                            else if (activity.entity_type === "visit_report")
                              navigate(`/reports/customer-reports`);
                            else if (activity.entity_type === "task")
                              navigate(`/tasks`);
                          }}
                        >
                          {/* Avatar */}
                          <div className="h-9 w-9 rounded-full bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
                            <span className="text-sm font-bold text-primary">
                              {profile?.full_name?.charAt(0)?.toUpperCase() || "?"}
                            </span>
                          </div>

                          {/* Content */}
                          <div className="flex-1 min-w-0">
                            <p className="text-sm">
                              <span className="font-semibold">{profile?.full_name || "Unknown"}</span>{" "}
                              <span className={colorClass}>
                                {getActionLabel(activity.action, activity.entity_type, activity.metadata)}
                              </span>
                            </p>
                            {activity.entity_label && (
                              <p className="text-xs text-muted-foreground truncate mt-0.5">
                                {activity.entity_label}
                              </p>
                            )}
                            <p className="text-[10px] text-muted-foreground/70 mt-0.5">
                              {formatDistanceToNow(new Date(activity.created_at), { addSuffix: true })}
                            </p>
                          </div>

                          {/* Entity icon */}
                          <div className="shrink-0 mt-1">
                            <Icon className="h-4 w-4 text-muted-foreground/40" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
