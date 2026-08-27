import { useState } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { logActivity } from "@/lib/activity-log";
import { useNavigate } from "react-router-dom";
import { useIsMobile } from "@/hooks/use-mobile";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { tenantPath } from "@/lib/storage-paths";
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
import DeleteConfirmDialog from "@/components/DeleteConfirmDialog";
import { removeStoredPaths } from "@/lib/storage-utils";
import { PhotoLightbox, type LightboxPhoto } from "@/components/PhotoLightbox";
import { parseDateOnly } from "@/lib/date-only";

type TaskStatus = "open" | "in_progress" | "done" | "cancelled";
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

// A deliberate cap, unlike the 1000-row one PostgREST imposes: the whole task
// list is filtered and searched in the browser, so it is bounded on purpose.
// The list says so on screen when it bites.
const TASK_FETCH_LIMIT = 500;

const statusConfig: Record<TaskStatus, { label: string; color: string; icon: React.ElementType }> = {
  open: { label: "Open", color: "bg-blue-100 text-blue-800", icon: Clock },
  in_progress: { label: "In Progress", color: "bg-amber-100 text-amber-800", icon: AlertCircle },
  done: { label: "Completed", color: "bg-green-100 text-green-800", icon: CheckCircle2 },
  cancelled: { label: "Cancelled", color: "bg-muted text-muted-foreground", icon: X },
};

const priorityColors: Record<TaskPriority, string> = {
  low: "bg-muted text-muted-foreground",
  normal: "bg-blue-100 text-blue-800",
  high: "bg-orange-100 text-orange-800",
  urgent: "bg-red-100 text-red-800",
};

export default function Tasks() {
  const { user, isAdmin, isManager, companyId } = useAuth();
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
  const [propertyId, setPropertyId] = useState<string>("");
  const [assignedTo, setAssignedTo] = useState<string>("");
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);

  const { data: tasks = [], isLoading } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("tasks")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(TASK_FETCH_LIMIT);
      if (error) throw error;
      return (data || []) as TaskRow[];
    },
  });

  // These two feed the client/property pickers on the task form. .limit(2000)
  // read as "give me everything" but PostgREST caps a response at 1000 rows, so
  // a task could not be filed against anyone past the first 1000 names. Both
  // selects are narrow, so ranging to the full set is cheap.
  const { data: customers = [] } = useQuery({
    queryKey: ["customers-list"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase.from("customers").select("id, name").order("name").order("id").range(from, to)
      ),
  });

  const { data: locations = [] } = useQuery({
    queryKey: ["locations-list"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase.from("locations").select("id, name, customer_id").order("name").order("id").range(from, to)
      ),
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ["profiles-list"],
    queryFn: async () => {
      // Technicians, managers and admins (admins are dual-rolled techs here)
      const { fetchRouteTechs } = await import("@/lib/route-techs");
      const techs = await fetchRouteTechs(true);
      const { data: mgrs, error: mgrsError } = await supabase
        .from("profiles")
        .select("user_id, full_name, agent_type")
        .eq("agent_type", "manager");
      if (mgrsError) throw mgrsError;
      const map = new Map<string, any>();
      for (const p of [...techs, ...((mgrs as any[]) || [])]) map.set(p.user_id, p);
      return Array.from(map.values()).sort((a, b) =>
        (a.full_name || "").localeCompare(b.full_name || "")
      );
    },
  });

  const { data: attachments = [] } = useQuery({
    queryKey: ["task-attachments", tasks.map((t) => t.id).join(",")],
    queryFn: async () => {
      const ids = tasks.map((t) => t.id);
      if (ids.length === 0) return [];
      // One task can carry several attachments, so .in() over the task list can
      // exceed PostgREST's 1000-row response cap and drop photos off later tasks.
      const rows = (await paginateAll<any>((from, to) =>
        supabase.from("task_attachments").select("*").in("task_id", ids).order("id").range(from, to)
      )) as Array<Record<string, any> & { signed_url?: string | null }>;
      // Attachments store a storage PATH, not a URL. Raw path src values 404
      // on this private bucket — resolve signed URLs for every attachment.
      const { getSignedUrl } = await import("@/lib/storage-utils");
      await Promise.all(
        rows.map(async (a) => {
          if (!a.file_url) return;
          a.signed_url = await getSignedUrl(a.file_url, 3600, a.file_type === "video" ? undefined : { width: 320, height: 320 });
        })
      );
      return rows;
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
    setPropertyId("");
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
    setPropertyId(task.property_id || "");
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
      // task-attachments is tenant-fenced: the first path segment must be the
      // company id or storage RLS rejects the write. TaskCreate.tsx already
      // routes through tenantPath(); this second writer was missed.
      if (!companyId) {
        console.error("Upload skipped: no company on this session");
        continue;
      }
      const path = tenantPath(companyId, "task-attachments", taskId, `${crypto.randomUUID()}.${ext}`);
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
      });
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
        property_id: propertyId || null,
        assigned_to: assignedTo || null,
      };

      if (editingTask) {
        // completed_at must track status in BOTH directions — reopening a task
        // used to keep the stale completion timestamp forever.
        payload.completed_at = status === "done" ? new Date().toISOString() : null;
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
      const taskAction = editingTask ? (status === "done" && editingTask.status !== "done" ? "completed" : "updated") : "created";
      logActivity({ action: taskAction, entityType: "task", entityId: editingTask?.id, entityLabel: subject });
      setDialogOpen(false);
      resetForm();
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  const [deleteTaskId, setDeleteTaskId] = useState<string | null>(null);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      // Collect attachment storage paths before the cascade deletes them. This
      // is the only chance: after the task row goes, nothing knows the blobs'
      // names. An unbound failure looked like "no attachments" and the delete
      // ran anyway, stranding the files, so refuse instead of guessing.
      const { data: atts, error: attsError } = await supabase
        .from("task_attachments")
        .select("file_url")
        .eq("task_id", id);
      if (attsError) throw new Error(`Couldn't list this task's attachments (${attsError.message}), so it was not deleted.`);
      const paths = (atts || []).map((a: any) => a.file_url).filter(Boolean);
      const { error } = await supabase.from("tasks").delete().eq("id", id);
      if (error) throw error;
      if (paths.length) removeStoredPaths(paths).catch(() => {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      queryClient.invalidateQueries({ queryKey: ["task-attachments"] });
      toast({ title: "Task deleted" });
      setDeleteTaskId(null);
    },
    onError: (err: unknown) => {
      toast({ title: "Couldn't delete task", description: err instanceof Error ? err.message : "Please try again.", variant: "destructive" });
      setDeleteTaskId(null);
    },
  });

  const filtered = tasks.filter((t) => {
    if (statusFilter !== "all" && t.status !== statusFilter) return false;
    if (search && !t.subject.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const { visibleItems: visibleTasks, hasMore: tasksHasMore, sentinelRef: tasksSentinel } = useInfiniteScroll(filtered);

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
                <Button size="sm" onClick={() => navigate("/tasks/new")} ><Plus className="h-4 w-4 mr-1" /> New Task</Button>
              ) : (
                <DialogTrigger asChild>
                  <Button size="sm" ><Plus className="h-4 w-4 mr-1" /> New Task</Button>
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
                    <Select value={customerId} onValueChange={(v) => { setCustomerId(v); setPropertyId(""); }}>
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
                    <Select value={propertyId} onValueChange={setPropertyId}>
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
                      {profiles.map((p) => (
                        <SelectItem key={p.user_id} value={p.user_id}>{p.full_name}{p.agent_type ? ` (${p.agent_type})` : ""}</SelectItem>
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
                          <SelectItem value="done">Completed</SelectItem>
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
                          photo_url: a.signed_url || a.file_url,
                          caption: a.caption ?? null,
                          category: null,
                          created_at: a.created_at,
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
                              <video src={a.signed_url || a.file_url} className="w-full h-20 object-cover" />
                            ) : (
                              <img src={a.signed_url || a.file_url} className="w-full h-20 object-cover" alt="" loading="lazy" decoding="async" />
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
              <SelectItem value="done">Completed</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Task List */}
        {isLoading ? (
          <p className="text-muted-foreground text-center py-8">Loading tasks...</p>
        ) : filtered.length === 0 ? (
          <p className="text-muted-foreground text-center py-8">No tasks found</p>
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
                            <span className={cn(parseDateOnly(task.due_date) < new Date() && task.status !== "done" ? "text-destructive font-medium" : "")}>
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
                        <Button variant="ghost" size="icon" className="shrink-0" title="Delete task" onClick={(e) => { e.stopPropagation(); setDeleteTaskId(task.id); }}>
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
            <ScrollSentinel sentinelRef={tasksSentinel} hasMore={tasksHasMore} visibleCount={visibleTasks.length} totalCount={filtered.length} />
            {/* The query below fetches the 500 newest tasks, so the filters above
                search those 500 and not the whole history. Say so rather than
                let an older task look deleted. */}
            {tasks.length >= TASK_FETCH_LIMIT && (
              <p className="text-xs text-muted-foreground text-center pt-2">
                Showing the {TASK_FETCH_LIMIT} most recent tasks. Older tasks are not searched here.
              </p>
            )}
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
      <DeleteConfirmDialog
        open={deleteTaskId !== null}
        onOpenChange={(open) => { if (!open) setDeleteTaskId(null); }}
        title="Delete this task?"
        description="The task and its attachments will be permanently removed."
        onConfirm={() => deleteTaskId ? deleteMutation.mutateAsync(deleteTaskId) : Promise.resolve()}
      />
    </div>
  );
}
