import { useState } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { logActivity } from "@/lib/activity-log";
import { useNavigate } from "react-router-dom";
import { useIsMobile } from "@/hooks/use-mobile";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import { format } from "date-fns";
import { toast } from "@/components/ui/use-toast";
import {
  Plus, CalendarIcon, Search, CheckCircle2, Clock, AlertCircle,
  Paperclip, Trash2, Image, Video, X,
} from "lucide-react";
import MobileHeader from "@/components/MobileHeader";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { removeStoredPaths } from "@/lib/storage-utils";
import { PhotoLightbox, type LightboxPhoto } from "@/components/PhotoLightbox";

type TaskStatus = "open" | "in_progress" | "completed" | "cancelled";
type TaskPriority = "low" | "normal" | "high" | "urgent";

interface TaskRow {
  id: string;
  subject: string;
  instructions: string | null;
  due_date: string | null;
  reminder_date: string | null;
  status: string;
  priority: string;
  customer_id: string | null;
  property_id: string | null;
  assigned_to: string | null;
  created_by: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

const statusConfig: Record<TaskStatus, { label: string; color: string; icon: React.ElementType }> = {
  open: { label: "Open", color: "bg-blue-100 text-blue-800", icon: Clock },
  in_progress: { label: "In Progress", color: "bg-amber-100 text-amber-800", icon: AlertCircle },
  completed: { label: "Completed", color: "bg-green-100 text-green-800", icon: CheckCircle2 },
  cancelled: { label: "Cancelled", color: "bg-muted text-muted-foreground", icon: X },
};

const priorityColors: Record<TaskPriority, string> = {
  low: "bg-muted text-muted-foreground",
  normal: "bg-blue-100 text-blue-800",
  high: "bg-orange-100 text-orange-800",
  urgent: "bg-red-100 text-red-800",
};

export default function Tasks() {
  const { user, isAdmin, isManager } = useAuth();
  const canEdit = isAdmin || isManager;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskRow | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<LightboxPhoto | null>(null);
  const [lightboxPhotos, setLightboxPhotos] = useState<LightboxPhoto[] | null>(null);

  // Form state
  const [subject, setSubject] = useState("");
  const [instructions, setInstructions] = useState("");
  const [dueDate, setDueDate] = useState<Date | undefined>();
  const [reminderDate, setReminderDate] = useState<Date | undefined>();
  const [priority, setPriority] = useState<TaskPriority>("normal");
  const [status, setStatus] = useState<TaskStatus>("open");
  const [customerId, setCustomerId] = useState<string>("");
  const [locationId, setLocationId] = useState<string>("");
  const [assignedTo, setAssignedTo] = useState<string>("");
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);

  const {
    data: tasks = [],
    isLoading,
    isError: tasksFailed,
    error: tasksError,
    refetch: refetchTasks,
  } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("tasks")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return (data || []) as TaskRow[];
    },
  });

  const { data: customers = [] } = useQuery({
    queryKey: ["customers-list"],
    queryFn: async () => {
      const { data } = await supabase.from("customers").select("id, name").order("name").limit(2000);
      return data || [];
    },
  });

  const { data: locations = [] } = useQuery({
    queryKey: ["locations-list"],
    queryFn: async () => {
      const { data } = await supabase.from("locations").select("id, name, customer_id").order("name").limit(2000);
      return data || [];
    },
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ["profiles-list"],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("user_id, full_name, agent_type").order("full_name").limit(200);
      return data || [];
    },
  });

  const { data: attachments = [] } = useQuery({
    queryKey: ["task-attachments", tasks.map((t) => t.id).join(",")],
    queryFn: async () => {
      const ids = tasks.map((t) => t.id);
      if (ids.length === 0) return [];
      const { data } = await supabase
        .from("task_attachments")
        .select("*")
        .in("task_id", ids)
        .limit(1000);
      return data || [];
    },
    enabled: tasks.length > 0,
  });

  const filteredLocations = customerId
    ? locations.filter((l) => l.customer_id === customerId)
    : locations;

  const resetForm = () => {
    setSubject("");
    setInstructions("");
    setDueDate(undefined);
    setReminderDate(undefined);
    setPriority("normal");
    setStatus("open");
    setCustomerId("");
    setLocationId("");
    setAssignedTo("");
    setPendingFiles([]);
    setEditingTask(null);
  };

  const openEdit = (task: TaskRow) => {
    setEditingTask(task);
    setSubject(task.subject);
    setInstructions(task.instructions || "");
    setDueDate(task.due_date ? new Date(task.due_date + "T00:00:00") : undefined);
    setReminderDate(task.reminder_date ? new Date(task.reminder_date) : undefined);
    setPriority(task.priority as TaskPriority);
    setStatus(task.status as TaskStatus);
    setCustomerId(task.customer_id || "");
    setLocationId(task.property_id || "");
    setAssignedTo(task.assigned_to || "");
    setPendingFiles([]);
    setDialogOpen(true);
  };

  const uploadFiles = async (taskId: string, files: File[]) => {
    for (const file of files) {
      let blob: Blob = file;
      let ext = file.name.split(".").pop();
      if (file.type.startsWith("video")) {
        try {
          const { compressVideo } = await import("@/lib/video-compress");
          blob = await compressVideo(file);
          ext = "mp4";
        } catch (e: any) {
          console.error("Video compress failed:", e);
          continue;
        }
      }
      const path = `${taskId}/${crypto.randomUUID()}.${ext}`;
      const { error: uploadError } = await supabase.storage
        .from("task-attachments")
        .upload(path, blob, { contentType: blob.type || file.type });
      if (uploadError) {
        console.error("Upload error:", uploadError);
        continue;
      }
      const storedPath = `task-attachments/${path}`;
      const fileType = file.type.startsWith("video") ? "video" : "photo";
      await supabase.from("task_attachments").insert({
        task_id: taskId,
        file_url: storedPath,
        file_type: fileType,
        uploaded_by: user?.id,
      } as any);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload: any = {
        subject,
        instructions: instructions || null,
        due_date: dueDate ? format(dueDate, "yyyy-MM-dd") : null,
        reminder_date: reminderDate ? reminderDate.toISOString() : null,
        priority,
        status,
        customer_id: customerId || null,
        property_id: locationId || null,
        assigned_to: assignedTo || null,
      };

      if (editingTask) {
        if (status === "completed" && editingTask.status !== "completed") {
          payload.completed_at = new Date().toISOString();
        }
        const { error } = await supabase.from("tasks").update(payload).eq("id", editingTask.id);
        if (error) throw error;
        if (pendingFiles.length > 0) await uploadFiles(editingTask.id, pendingFiles);
      } else {
        payload.created_by = user?.id;
        const { data, error } = await supabase.from("tasks").insert(payload).select().single();
        if (error) throw error;
        if (pendingFiles.length > 0) await uploadFiles((data as any).id, pendingFiles);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      queryClient.invalidateQueries({ queryKey: ["task-attachments"] });
      toast({ title: editingTask ? "Task updated" : "Task created" });
      const taskAction = editingTask ? (status === "completed" && editingTask.status !== "completed" ? "completed" : "updated") : "created";
      logActivity({ action: taskAction, entityType: "task", entityId: editingTask?.id, entityLabel: subject });
      setDialogOpen(false);
      resetForm();
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      // Collect attachment storage paths before the cascade deletes them.
      const { data: atts } = await supabase
        .from("task_attachments")
        .select("file_url")
        .eq("task_id", id);
      const paths = (atts || []).map((a: any) => a.file_url).filter(Boolean);
      const { error } = await supabase.from("tasks").delete().eq("id", id);
      if (error) throw error;
      if (paths.length) removeStoredPaths(paths).catch(() => {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      toast({ title: "Task deleted" });
    },
  });

  const filtered = tasks.filter((t) => {
    if (statusFilter !== "all" && t.status !== statusFilter) return false;
    if (search && !t.subject.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const { visibleItems: visibleTasks, hasMore: tasksHasMore, sentinelRef: tasksSentinel } = useInfiniteScroll(filtered);

  // Distinguishes "your filters hid everything" from "no tasks have been created yet".
  const hasTaskFilters = search.trim() !== "" || statusFilter !== "all";

  const getCustomerName = (id: string | null) => customers.find((c) => c.id === id)?.name || "";
  const getLocationName = (id: string | null) => locations.find((l) => l.id === id)?.name || "";
  const getProfileName = (id: string | null) => profiles.find((p) => p.user_id === id)?.full_name || "";

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      setPendingFiles((prev) => [...prev, ...Array.from(e.target.files!)]);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader title="Tasks" />
      <div className="p-4 md:p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-extrabold text-foreground tracking-tight hidden md:block">Tasks</h1>
          <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) resetForm(); }}>
            {canEdit && (
              isMobile ? (
                <Button size="sm" onClick={() => navigate("/tasks/new")} variant="hero"><Plus className="h-4 w-4 mr-1" /> New Task</Button>
              ) : (
                <DialogTrigger asChild>
                  <Button size="sm" variant="hero"><Plus className="h-4 w-4 mr-1" /> New Task</Button>
                </DialogTrigger>
              )
            )}
            <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>{editingTask ? "Edit Task" : "New Task"}</DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <div>
                  <Label>Subject *</Label>
                  <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Task subject" />
                </div>
                <div>
                  <Label>Instructions / Notes</Label>
                  <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Detailed instructions or notes..." rows={4} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Customer</Label>
                    <Select value={customerId} onValueChange={(v) => { setCustomerId(v); setLocationId(""); }}>
                      <SelectTrigger><SelectValue placeholder="Select customer" /></SelectTrigger>
                      <SelectContent>
                        {customers.map((c) => (
                          <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Location</Label>
                    <Select value={locationId} onValueChange={setLocationId}>
                      <SelectTrigger><SelectValue placeholder="Select location" /></SelectTrigger>
                      <SelectContent>
                        {filteredLocations.map((l) => (
                          <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div>
                  <Label>Assign To</Label>
                  <Select value={assignedTo} onValueChange={setAssignedTo}>
                    <SelectTrigger><SelectValue placeholder="Select assignee" /></SelectTrigger>
                    <SelectContent>
                      {profiles.filter((p) => ["technician", "manager"].includes(p.agent_type)).map((p) => (
                        <SelectItem key={p.user_id} value={p.user_id}>{p.full_name} ({p.agent_type})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Due Date</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className={cn("w-full justify-start text-left font-normal", !dueDate && "text-muted-foreground")}>
                          <CalendarIcon className="mr-2 h-4 w-4" />
                          {dueDate ? format(dueDate, "PPP") : "Pick a date"}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar mode="single" selected={dueDate} onSelect={setDueDate} className="p-3 pointer-events-auto" />
                      </PopoverContent>
                    </Popover>
                  </div>
                  <div>
                    <Label>Reminder Date</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className={cn("w-full justify-start text-left font-normal", !reminderDate && "text-muted-foreground")}>
                          <CalendarIcon className="mr-2 h-4 w-4" />
                          {reminderDate ? format(reminderDate, "PPP") : "Pick a date"}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar mode="single" selected={reminderDate} onSelect={setReminderDate} className="p-3 pointer-events-auto" />
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Priority</Label>
                    <Select value={priority} onValueChange={(v) => setPriority(v as TaskPriority)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="low">Low</SelectItem>
                        <SelectItem value="normal">Normal</SelectItem>
                        <SelectItem value="high">High</SelectItem>
                        <SelectItem value="urgent">Urgent</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {editingTask && (
                    <div>
                      <Label>Status</Label>
                      <Select value={status} onValueChange={(v) => setStatus(v as TaskStatus)}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="open">Open</SelectItem>
                          <SelectItem value="in_progress">In Progress</SelectItem>
                          <SelectItem value="completed">Completed</SelectItem>
                          <SelectItem value="cancelled">Cancelled</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>

                {/* File uploads */}
                <div>
                  <Label>Attachments (Photos / Videos)</Label>
                  <div className="mt-1">
                    <label className="flex items-center gap-2 cursor-pointer text-sm text-primary hover:underline">
                      <Paperclip className="h-4 w-4" />
                      Add files
                      <input type="file" multiple accept="image/*,video/*" className="hidden" onChange={handleFileChange} />
                    </label>
                  </div>
                  {pendingFiles.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {pendingFiles.map((f, i) => (
                        <div key={i} className="flex items-center gap-2 text-sm text-muted-foreground">
                          {f.type.startsWith("video") ? <Video className="h-3 w-3" /> : <Image className="h-3 w-3" />}
                          <span className="truncate flex-1">{f.name}</span>
                          <button title="Remove file" onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}>
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Existing attachments */}
                  {editingTask && attachments.filter((a) => a.task_id === editingTask.id).length > 0 && (
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {(() => {
                        const taskAtt = attachments.filter((a) => a.task_id === editingTask.id);
                        const list: LightboxPhoto[] = taskAtt.map((a) => ({
                          id: a.id,
                          photo_url: a.file_url,
                          caption: a.caption ?? null,
                          category: null,
                          created_at: a.created_at,
                          property_id: "",
                          uploaded_by: a.uploaded_by ?? null,
                          media_type: a.file_type === "video" ? "video" : "photo",
                        }));
                        return taskAtt.map((a, idx) => (
                          <button
                            type="button"
                            key={a.id}
                            onClick={() => { setLightboxPhotos(list); setLightboxPhoto(list[idx]); }}
                            className="relative rounded overflow-hidden border border-border"
                          >
                            {a.file_type === "video" ? (
                              <video src={a.file_url} className="w-full h-20 object-cover" />
                            ) : (
                              <img src={a.file_url} className="w-full h-20 object-cover" alt="" loading="lazy" decoding="async" />
                            )}
                          </button>
                        ));
                      })()}
                    </div>
                  )}
                </div>

                {canEdit && (
                  <Button onClick={() => saveMutation.mutate()} disabled={!subject || saveMutation.isPending} className="w-full">
                    {saveMutation.isPending ? "Saving..." : editingTask ? "Update Task" : "Create Task"}
                  </Button>
                )}
              </div>
            </DialogContent>
          </Dialog>
        </div>

        {/* Filters */}
        <div className="flex gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search tasks..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="in_progress">In Progress</SelectItem>
              <SelectItem value="completed">Completed</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Task List */}
        {isLoading ? (
          <p className="text-muted-foreground text-center py-8">Loading tasks...</p>
        ) : tasksFailed ? (
          <QueryErrorState
            title="Couldn't load tasks"
            error={tasksError}
            onRetry={refetchTasks}
          />
        ) : filtered.length === 0 ? (
          <div className="text-center py-12">
            <CheckCircle2 className="h-10 w-10 mx-auto text-muted-foreground/30 mb-3" />
            <p className="text-sm font-medium text-foreground">
              {hasTaskFilters ? "No tasks match your filters" : "No tasks yet"}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {hasTaskFilters
                ? "Try a different status or search term."
                : "Create your first task to get started."}
            </p>
            {!hasTaskFilters && canEdit && (
              <Button
                variant="outline"
                className="mt-4 gap-2"
                onClick={() => (isMobile ? navigate("/tasks/new") : setDialogOpen(true))}
              >
                <Plus className="h-4 w-4" /> New Task
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {visibleTasks.map((task) => {
              const sc = statusConfig[task.status as TaskStatus] || statusConfig.open;
              const StatusIcon = sc.icon;
              const taskAttachments = attachments.filter((a) => a.task_id === task.id);
              return (
                <Card key={task.id} className="cursor-pointer hover:shadow-md transition-shadow" onClick={() => openEdit(task)}>
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <StatusIcon className="h-4 w-4 shrink-0" />
                          <h3 className="font-medium text-foreground truncate">{task.subject}</h3>
                          <Badge className={cn("text-xs", sc.color)}>{sc.label}</Badge>
                          <Badge className={cn("text-xs", priorityColors[task.priority as TaskPriority])}>{task.priority}</Badge>
                        </div>
                        <div className="flex items-center gap-3 mt-1.5 text-xs text-muted-foreground flex-wrap">
                          {task.customer_id && <span>{getCustomerName(task.customer_id)}</span>}
                          {task.property_id && <span>• {getLocationName(task.property_id)}</span>}
                          {task.assigned_to && <span>• Assigned: {getProfileName(task.assigned_to)}</span>}
                          {task.due_date && (
                            <span className={cn(new Date(task.due_date) < new Date() && task.status !== "completed" ? "text-destructive font-medium" : "")}>
                              • Due: {format(new Date(task.due_date + "T00:00:00"), "MMM d, yyyy")}
                            </span>
                          )}
                          {taskAttachments.length > 0 && (
                            <span className="flex items-center gap-0.5"><Paperclip className="h-3 w-3" />{taskAttachments.length}</span>
                          )}
                        </div>
                        {task.instructions && (
                          <p className="text-xs text-muted-foreground mt-1 line-clamp-1">{task.instructions}</p>
                        )}
                      </div>
                      {canEdit && (
                        <Button variant="ghost" size="icon" className="shrink-0" title="Delete task" onClick={(e) => { e.stopPropagation(); deleteMutation.mutate(task.id); }}>
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
            <ScrollSentinel sentinelRef={tasksSentinel} hasMore={tasksHasMore} visibleCount={visibleTasks.length} totalCount={filtered.length} />
          </div>
        )}
      </div>
      <PhotoLightbox
        photos={lightboxPhotos ?? undefined}
        index={lightboxPhotos && lightboxPhoto ? Math.max(0, lightboxPhotos.findIndex((p) => p.id === lightboxPhoto.id)) : 0}
        onIndexChange={(i) => { if (lightboxPhotos) setLightboxPhoto(lightboxPhotos[i] ?? null); }}
        photo={lightboxPhoto}
        onClose={() => { setLightboxPhoto(null); setLightboxPhotos(null); }}
        uploaderName={""}
        uploaderInitials={""}
        onChanged={() => queryClient.invalidateQueries({ queryKey: ["task-attachments"] })}
      />
    </div>
  );
}
