import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useCanEditTraining } from "@/hooks/useCanEditTraining";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ChevronLeft, Plus, Pencil, Trash2, ChevronDown, ChevronRight, RotateCcw, Trash } from "lucide-react";
import { toast } from "sonner";

type LessonType = "video" | "sop" | "quiz";

export default function TrainingAdmin() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = useCanEditTraining();
  const [courses, setCourses] = useState<any[]>([]);
  const [lessonsByCourse, setLessonsByCourse] = useState<Record<string, any[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [trashedCourses, setTrashedCourses] = useState<any[]>([]);
  const [trashedLessons, setTrashedLessons] = useState<any[]>([]);
  const [showTrash, setShowTrash] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: "course" | "lesson"; id: string; label: string } | null>(null);
  const [confirmText, setConfirmText] = useState("");

  // Course dialog
  const [courseDialog, setCourseDialog] = useState(false);
  const [editingCourse, setEditingCourse] = useState<any>(null);
  const [courseForm, setCourseForm] = useState({ title: "", description: "", category: "", is_published: false });

  // Lesson dialog
  const [lessonDialog, setLessonDialog] = useState(false);
  const [editingLesson, setEditingLesson] = useState<any>(null);
  const [activeCourseId, setActiveCourseId] = useState<string | null>(null);
  const [lessonForm, setLessonForm] = useState<{
    title: string; lesson_type: LessonType; content: string;
    video_uid: string; video_subdomain: string; duration_minutes: string;
  }>({ title: "", lesson_type: "video", content: "", video_uid: "", video_subdomain: "", duration_minutes: "" });

  const loadAll = async () => {
    const { data: cs } = await supabase.from("training_courses").select("*").is("deleted_at", null).order("sort_order").order("created_at");
    setCourses(cs || []);
    if (cs && cs.length) {
      const { data: ls } = await supabase
        .from("training_lessons")
        .select("*")
        .in("course_id", cs.map((c) => c.id))
        .is("deleted_at", null)
        .order("sort_order");
      const map: Record<string, any[]> = {};
      (ls || []).forEach((l) => { (map[l.course_id] ||= []).push(l); });
      setLessonsByCourse(map);
    }
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const [{ data: tc }, { data: tl }] = await Promise.all([
      supabase.from("training_courses").select("*").not("deleted_at", "is", null).gte("deleted_at", cutoff).order("deleted_at", { ascending: false }),
      supabase.from("training_lessons").select("*").not("deleted_at", "is", null).gte("deleted_at", cutoff).order("deleted_at", { ascending: false }),
    ]);
    setTrashedCourses(tc || []);
    setTrashedLessons(tl || []);
  };

  useEffect(() => { if (isAdmin) loadAll(); }, [isAdmin]);

  if (!isAdmin) {
    return <div className="p-6 text-muted-foreground">Admins only.</div>;
  }

  const openNewCourse = () => {
    setEditingCourse(null);
    setCourseForm({ title: "", description: "", category: "", is_published: false });
    setCourseDialog(true);
  };
  const openEditCourse = (c: any) => {
    setEditingCourse(c);
    setCourseForm({ title: c.title, description: c.description || "", category: c.category || "", is_published: c.is_published });
    setCourseDialog(true);
  };
  const saveCourse = async () => {
    if (!courseForm.title.trim()) { toast.error("Title required"); return; }
    if (editingCourse) {
      const { error } = await supabase.from("training_courses").update({
        title: courseForm.title, description: courseForm.description || null,
        category: courseForm.category || null, is_published: courseForm.is_published,
      }).eq("id", editingCourse.id);
      if (error) { toast.error(error.message); return; }
    } else {
      const { error } = await supabase.from("training_courses").insert({
        title: courseForm.title, description: courseForm.description || null,
        category: courseForm.category || null, is_published: courseForm.is_published,
        created_by: user!.id, sort_order: courses.length,
      });
      if (error) { toast.error(error.message); return; }
    }
    setCourseDialog(false);
    toast.success("Saved");
    loadAll();
  };
  const softDeleteCourse = async (id: string) => {
    const now = new Date().toISOString();
    const { error } = await supabase.from("training_courses").update({ deleted_at: now }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    await supabase.from("training_lessons").update({ deleted_at: now }).eq("course_id", id).is("deleted_at", null);
    toast.success("Course deleted", {
      description: "Recoverable for 30 days from Trash.",
      action: { label: "Undo", onClick: async () => { await restoreCourse(id); } },
    });
    loadAll();
  };

  const openNewLesson = (courseId: string) => {
    setActiveCourseId(courseId);
    setEditingLesson(null);
    setLessonForm({ title: "", lesson_type: "video", content: "", video_uid: "", video_subdomain: "", duration_minutes: "" });
    setLessonDialog(true);
  };
  const openEditLesson = (l: any) => {
    setActiveCourseId(l.course_id);
    setEditingLesson(l);
    setLessonForm({
      title: l.title, lesson_type: l.lesson_type, content: l.content || "",
      video_uid: l.video_uid || "", video_subdomain: l.video_subdomain || "",
      duration_minutes: l.duration_minutes?.toString() || "",
    });
    setLessonDialog(true);
  };
  const saveLesson = async () => {
    if (!lessonForm.title.trim() || !activeCourseId) { toast.error("Title required"); return; }
    const payload = {
      course_id: activeCourseId,
      title: lessonForm.title,
      lesson_type: lessonForm.lesson_type,
      content: lessonForm.lesson_type === "sop" ? lessonForm.content : null,
      video_uid: lessonForm.lesson_type === "video" ? lessonForm.video_uid || null : null,
      video_subdomain: lessonForm.lesson_type === "video" ? lessonForm.video_subdomain || null : null,
      duration_minutes: lessonForm.duration_minutes ? parseInt(lessonForm.duration_minutes) : null,
    };
    if (editingLesson) {
      const { error } = await supabase.from("training_lessons").update(payload).eq("id", editingLesson.id);
      if (error) { toast.error(error.message); return; }
    } else {
      const existing = lessonsByCourse[activeCourseId] || [];
      const { error } = await supabase.from("training_lessons").insert({ ...payload, sort_order: existing.length });
      if (error) { toast.error(error.message); return; }
    }
    setLessonDialog(false);
    toast.success("Saved");
    loadAll();
  };
  const softDeleteLesson = async (id: string) => {
    const { error } = await supabase.from("training_lessons").update({ deleted_at: new Date().toISOString() }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Lesson deleted", {
      description: "Recoverable for 30 days from Trash.",
      action: { label: "Undo", onClick: async () => { await restoreLesson(id); } },
    });
    loadAll();
  };

  const restoreCourse = async (id: string) => {
    const { error } = await supabase.from("training_courses").update({ deleted_at: null }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Course restored");
    loadAll();
  };
  const restoreLesson = async (id: string) => {
    const { error } = await supabase.from("training_lessons").update({ deleted_at: null }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Lesson restored");
    loadAll();
  };
  const purgeCourse = async (id: string) => {
    const { error } = await supabase.from("training_courses").delete().eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Permanently deleted");
    loadAll();
  };
  const purgeLesson = async (id: string) => {
    const { error } = await supabase.from("training_lessons").delete().eq("id", id);
    if (error) { toast.error(error.message); return; }
    toast.success("Permanently deleted");
    loadAll();
  };

  const askDelete = (kind: "course" | "lesson", id: string, label: string) => {
    setConfirm({ kind, id, label });
    setConfirmText("");
  };
  const runConfirmedDelete = async () => {
    if (!confirm) return;
    if (confirm.kind === "course") await softDeleteCourse(confirm.id);
    else await softDeleteLesson(confirm.id);
    setConfirm(null);
    setConfirmText("");
  };

  const toggleExpand = (id: string) => {
    const next = new Set(expanded);
    next.has(id) ? next.delete(id) : next.add(id);
    setExpanded(next);
  };

  return (
    <div className="w-full p-4 md:p-6 space-y-4">
      <Button variant="ghost" size="sm" onClick={() => navigate("/training")} className="-ml-2">
        <ChevronLeft className="h-4 w-4" strokeWidth={2.5} /> Back to training
      </Button>

      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Manage Training</h1>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowTrash((v) => !v)}>
            <Trash className="h-4 w-4 mr-1" strokeWidth={2.5} /> Trash ({trashedCourses.length + trashedLessons.length})
          </Button>
          <Button onClick={openNewCourse} size="sm">
            <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} /> New course
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        {courses.length === 0 ? (
          <Card><CardContent className="py-8 text-center text-muted-foreground text-sm">No courses yet.</CardContent></Card>
        ) : courses.map((c) => {
          const isOpen = expanded.has(c.id);
          const ls = lessonsByCourse[c.id] || [];
          return (
            <Card key={c.id}>
              <CardContent className="p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <button onClick={() => toggleExpand(c.id)} className="p-1">
                    {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  </button>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold truncate">{c.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {ls.length} lesson{ls.length === 1 ? "" : "s"} · {c.is_published ? "Published" : "Draft"}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => openEditCourse(c)}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => askDelete("course", c.id, c.title)}>
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
                {isOpen && (
                  <div className="pl-7 space-y-1.5">
                    {ls.map((l, idx) => (
                      <div key={l.id} className="flex items-center gap-2 p-2 rounded border bg-muted/30">
                        <span className="text-xs font-mono text-muted-foreground w-5">{idx + 1}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium truncate">{l.title}</p>
                          <p className="text-xs text-muted-foreground capitalize">{l.lesson_type}</p>
                        </div>
                        <Button size="sm" variant="ghost" onClick={() => openEditLesson(l)}><Pencil className="h-3.5 w-3.5" /></Button>
                        <Button size="sm" variant="ghost" onClick={() => askDelete("lesson", l.id, l.title)}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
                      </div>
                    ))}
                    <Button size="sm" variant="outline" onClick={() => openNewLesson(c.id)} className="w-full">
                      <Plus className="h-3.5 w-3.5 mr-1" /> Add lesson
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {showTrash && (
        <Card>
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Trash className="h-4 w-4" strokeWidth={2.5} />
              <h2 className="font-semibold">Trash</h2>
              <span className="text-xs text-muted-foreground">Items are kept for 30 days, then permanently deleted.</span>
            </div>
            {trashedCourses.length === 0 && trashedLessons.length === 0 ? (
              <p className="text-sm text-muted-foreground">Trash is empty.</p>
            ) : (
              <div className="space-y-2">
                {trashedCourses.map((c) => {
                  const expires = new Date(new Date(c.deleted_at).getTime() + 30 * 24 * 60 * 60 * 1000);
                  const days = Math.max(0, Math.ceil((expires.getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
                  return (
                    <div key={c.id} className="flex items-center gap-2 p-2 rounded border bg-muted/30">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">📚 {c.title}</p>
                        <p className="text-xs text-muted-foreground">Course · expires in {days} day{days === 1 ? "" : "s"}</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => restoreCourse(c.id)}>
                        <RotateCcw className="h-3.5 w-3.5 mr-1" /> Restore
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => purgeCourse(c.id)}>
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </div>
                  );
                })}
                {trashedLessons.map((l) => {
                  const expires = new Date(new Date(l.deleted_at).getTime() + 30 * 24 * 60 * 60 * 1000);
                  const days = Math.max(0, Math.ceil((expires.getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
                  return (
                    <div key={l.id} className="flex items-center gap-2 p-2 rounded border bg-muted/30">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium truncate">📝 {l.title}</p>
                        <p className="text-xs text-muted-foreground">Lesson · expires in {days} day{days === 1 ? "" : "s"}</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => restoreLesson(l.id)}>
                        <RotateCcw className="h-3.5 w-3.5 mr-1" /> Restore
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => purgeLesson(l.id)}>
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* COURSE DIALOG */}
      <Dialog open={courseDialog} onOpenChange={setCourseDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editingCourse ? "Edit course" : "New course"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Title <span className="text-destructive">*</span></Label>
              <Input value={courseForm.title} onChange={(e) => setCourseForm({ ...courseForm, title: e.target.value })} />
            </div>
            <div><Label>Category</Label>
              <Input value={courseForm.category} onChange={(e) => setCourseForm({ ...courseForm, category: e.target.value })} placeholder="Onboarding, Safety, Equipment..." />
            </div>
            <div><Label>Description</Label>
              <Textarea rows={3} value={courseForm.description} onChange={(e) => setCourseForm({ ...courseForm, description: e.target.value })} />
            </div>
            <div className="flex items-center justify-between">
              <Label>Published (visible to employees)</Label>
              <Switch checked={courseForm.is_published} onCheckedChange={(v) => setCourseForm({ ...courseForm, is_published: v })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCourseDialog(false)}>Cancel</Button>
            <Button onClick={saveCourse}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* LESSON DIALOG */}
      <Dialog open={lessonDialog} onOpenChange={setLessonDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editingLesson ? "Edit lesson" : "New lesson"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Title <span className="text-destructive">*</span></Label>
              <Input value={lessonForm.title} onChange={(e) => setLessonForm({ ...lessonForm, title: e.target.value })} />
            </div>
            <div><Label>Type</Label>
              <Select value={lessonForm.lesson_type} onValueChange={(v) => setLessonForm({ ...lessonForm, lesson_type: v as LessonType })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="video">Video (Cloudflare Stream)</SelectItem>
                  <SelectItem value="sop">Written SOP / Guide</SelectItem>
                  <SelectItem value="quiz">Quiz</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label>Duration (minutes, optional)</Label>
              <Input type="number" value={lessonForm.duration_minutes} onChange={(e) => setLessonForm({ ...lessonForm, duration_minutes: e.target.value })} />
            </div>

            {lessonForm.lesson_type === "video" && (
              <>
                <div><Label>Cloudflare Stream subdomain</Label>
                  <Input placeholder="customer-xxxxxxxx.cloudflarestream.com"
                    value={lessonForm.video_subdomain}
                    onChange={(e) => setLessonForm({ ...lessonForm, video_subdomain: e.target.value.replace(/^https?:\/\//, "").replace(/\/$/, "") })} />
                  <p className="text-xs text-muted-foreground mt-1">Find this in your Cloudflare Stream dashboard.</p>
                </div>
                <div><Label>Video UID</Label>
                  <Input placeholder="e.g. 31c9591ab41fac05a0a92d1cf3c0d5ee"
                    value={lessonForm.video_uid}
                    onChange={(e) => setLessonForm({ ...lessonForm, video_uid: e.target.value.trim() })} />
                </div>
              </>
            )}

            {lessonForm.lesson_type === "sop" && (
              <div><Label>Content (markdown supported)</Label>
                <Textarea rows={12} value={lessonForm.content}
                  onChange={(e) => setLessonForm({ ...lessonForm, content: e.target.value })}
                  placeholder="Write the SOP / training guide here..." />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLessonDialog(false)}>Cancel</Button>
            <Button onClick={saveLesson}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirm} onOpenChange={(o) => { if (!o) { setConfirm(null); setConfirmText(""); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirm?.kind === "course" ? "course" : "lesson"}?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "course"
                ? "This will move the course and all its lessons to Trash."
                : "This will move the lesson to Trash."}{" "}
              You can restore it within 30 days. Type <span className="font-semibold text-foreground">DELETE</span> to confirm.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="text-sm font-medium truncate">"{confirm?.label}"</div>
          <Input autoFocus value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="DELETE" />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={confirmText !== "DELETE"} onClick={runConfirmedDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}