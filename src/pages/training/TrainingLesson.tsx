import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useCanEditTraining } from "@/hooks/useCanEditTraining";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ChevronLeft, CheckCircle2, FileQuestion, BookOpen, Pencil, Save, X, Trash2, Plus } from "lucide-react";
import { toast } from "sonner";
import { RichTextEditor, RichTextView } from "@/components/training/RichTextEditor";
import { QuizEditor } from "@/components/training/QuizEditor";
import { QuizTaker } from "@/components/training/QuizTaker";
import { LessonResources } from "@/components/training/LessonResources";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

const ICONS: Record<string, any> = {
  video: BookOpen,
  sop: BookOpen,
  quiz: FileQuestion,
};

export default function TrainingLesson() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = useCanEditTraining();
  const [lesson, setLesson] = useState<any>(null);
  const [course, setCourse] = useState<any>(null);
  const [siblings, setSiblings] = useState<any[]>([]);
  const [completedSet, setCompletedSet] = useState<Set<string>>(new Set());
  const [isCompleted, setIsCompleted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<any>({ title: "", content: "", video_uid: "", video_subdomain: "", duration_minutes: "" });
  const [newDialog, setNewDialog] = useState(false);
  const [newLesson, setNewLesson] = useState<{ title: string; lesson_type: "sop" | "quiz" }>({ title: "", lesson_type: "sop" });
  const [creating, setCreating] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleteText, setDeleteText] = useState("");

  const createLesson = async () => {
    if (!newLesson.title.trim() || !lesson?.course_id) { toast.error("Title required"); return; }
    setCreating(true);
    const { data, error } = await supabase.from("training_lessons").insert({
      course_id: lesson.course_id,
      title: newLesson.title,
      lesson_type: newLesson.lesson_type,
      content: newLesson.lesson_type === "sop" ? "" : null,
      sort_order: siblings.length,
    }).select().single();
    setCreating(false);
    if (error) { toast.error(error.message); return; }
    setNewDialog(false);
    setNewLesson({ title: "", lesson_type: "sop" });
    navigate(`/training/lesson/${data.id}`);
  };

  useEffect(() => {
    if (!id) return;
    (async () => {
      const { data } = await supabase.from("training_lessons").select("*").eq("id", id).is("deleted_at", null).maybeSingle();
      setLesson(data);
      if (data) {
        setForm({
          title: data.title || "",
          content: data.content || "",
          video_uid: data.video_uid || "",
          video_subdomain: data.video_subdomain || "",
          duration_minutes: data.duration_minutes?.toString() || "",
        });
      }
      if (data?.course_id) {
        const [{ data: c }, { data: ls }] = await Promise.all([
          supabase.from("training_courses").select("*").eq("id", data.course_id).maybeSingle(),
          supabase.from("training_lessons").select("id,title,lesson_type,sort_order").eq("course_id", data.course_id).is("deleted_at", null).order("sort_order").order("created_at"),
        ]);
        setCourse(c);
        setSiblings(ls || []);
        if (user && ls?.length) {
          const { data: prog } = await supabase
            .from("training_progress")
            .select("lesson_id")
            .eq("user_id", user.id)
            .in("lesson_id", ls.map((l: any) => l.id))
            .not("completed_at", "is", null);
          setCompletedSet(new Set((prog || []).map((p: any) => p.lesson_id)));
        }
      }
      if (user) {
        const { data: prog } = await supabase
          .from("training_progress")
          .select("completed_at")
          .eq("user_id", user.id)
          .eq("lesson_id", id)
          .maybeSingle();
        setIsCompleted(!!prog?.completed_at);
      }
    })();
  }, [id, user]);

  const markComplete = async () => {
    if (!user || !id) return;
    setSaving(true);
    const { error } = await supabase.from("training_progress").upsert(
      { user_id: user.id, lesson_id: id, completed_at: new Date().toISOString() },
      { onConflict: "user_id,lesson_id" }
    );
    setSaving(false);
    if (error) {
      toast.error("Could not save progress");
      return;
    }
    setIsCompleted(true);
    setCompletedSet((s) => new Set(s).add(id));
    toast.success("Lesson marked complete");
  };

  if (!lesson) return <div className="p-6 text-muted-foreground">Loading...</div>;

  const saveLesson = async () => {
    if (!form.title.trim()) { toast.error("Title required"); return; }
    setSaving(true);
    const payload: any = {
      title: form.title,
      duration_minutes: form.duration_minutes ? parseInt(form.duration_minutes) : null,
    };
    if (lesson.lesson_type === "sop") payload.content = form.content;
    if (lesson.lesson_type === "video") {
      payload.video_uid = form.video_uid || null;
      payload.video_subdomain = form.video_subdomain || null;
    }
    const { error } = await supabase.from("training_lessons").update(payload).eq("id", id);
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    setLesson({ ...lesson, ...payload });
    setEditing(false);
    toast.success("Saved");
  };

  const deleteLesson = async () => {
    const { error } = await supabase.from("training_lessons").update({ deleted_at: new Date().toISOString() }).eq("id", id);
    if (error) { toast.error(error.message); return; }
    const courseId = lesson.course_id;
    const lessonId = id;
    toast.success("Lesson deleted", {
      description: "Recoverable for 30 days from Trash.",
      action: {
        label: "Undo",
        onClick: async () => {
          await supabase.from("training_lessons").update({ deleted_at: null }).eq("id", lessonId!);
          toast.success("Lesson restored");
        },
      },
    });
    setDeleteConfirm(false);
    setDeleteText("");
    navigate(`/training/course/${lesson.course_id}`);
  };

  const currentIdx = siblings.findIndex((s) => s.id === id);
  const nextLesson = currentIdx >= 0 ? siblings[currentIdx + 1] : null;
  const doneCount = siblings.filter((s) => completedSet.has(s.id)).length;
  const pct = siblings.length ? Math.round((doneCount / siblings.length) * 100) : 0;

  return (
    <div className="max-w-[1400px] mx-auto p-4 md:p-6">
      <Button variant="ghost" size="sm" onClick={() => navigate(`/training/course/${lesson.course_id}`)} className="-ml-2 mb-4">
        <ChevronLeft className="h-4 w-4" strokeWidth={2.5} /> Back to course
      </Button>

      <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr] gap-6">
        {/* Sidebar */}
        <aside className="space-y-3">
          {course && (
            <div className="space-y-2">
              <h2 className="font-bold text-sm uppercase tracking-wide text-muted-foreground">{course.title}</h2>
              <div className="h-2 bg-muted rounded-full overflow-hidden">
                <div className={`h-full ${pct === 100 ? "bg-green-600" : "bg-primary"}`} style={{ width: `${pct}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">{pct}% · {doneCount}/{siblings.length} lessons</p>
            </div>
          )}
          <div className="space-y-1">
            {siblings.map((s, idx) => {
              const Icon = ICONS[s.lesson_type] || BookOpen;
              const active = s.id === id;
              const done = completedSet.has(s.id);
              return (
                <button
                  key={s.id}
                  onClick={() => navigate(`/training/lesson/${s.id}`)}
                  className={`w-full text-left flex items-center gap-2 px-3 py-2.5 rounded-md text-sm transition-colors ${
                    active ? "bg-primary/10 border-l-2 border-primary font-semibold" : "hover:bg-muted"
                  }`}
                >
                  <span className="text-xs font-mono text-muted-foreground w-5">{idx + 1}</span>
                  <Icon className="h-4 w-4 shrink-0 text-primary" strokeWidth={2.5} />
                  <span className="flex-1 truncate">{s.title}</span>
                  {done && <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" strokeWidth={2.5} />}
                </button>
              );
            })}
          </div>
          {isAdmin && (
            <Button variant="outline" size="sm" className="w-full" onClick={() => setNewDialog(true)}>
              <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} /> Add lesson
            </Button>
          )}
        </aside>

        {/* Main content */}
        <main className="space-y-4 min-w-0">
          <div className="flex items-start justify-between gap-3">
            {editing ? (
              <Input
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="text-2xl font-bold h-auto py-1"
              />
            ) : (
              <h1 className="text-2xl font-bold flex-1">{lesson.title}</h1>
            )}
            <div className="flex items-center gap-1 shrink-0">
              {isCompleted && !editing && <CheckCircle2 className="h-7 w-7 text-green-600" strokeWidth={2.5} />}
              {isAdmin && !editing && (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                    <Pencil className="h-4 w-4" strokeWidth={2.5} />
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setDeleteConfirm(true)}>
                    <Trash2 className="h-4 w-4 text-destructive" strokeWidth={2.5} />
                  </Button>
                </>
              )}
              {isAdmin && editing && (
                <>
                  <Button size="sm" variant="outline" onClick={() => { setEditing(false); setForm({ title: lesson.title || "", content: lesson.content || "", video_uid: lesson.video_uid || "", video_subdomain: lesson.video_subdomain || "", duration_minutes: lesson.duration_minutes?.toString() || "" }); }}>
                    <X className="h-4 w-4 mr-1" /> Cancel
                  </Button>
                  <Button size="sm" onClick={saveLesson} disabled={saving}>
                    <Save className="h-4 w-4 mr-1" /> {saving ? "Saving..." : "Save"}
                  </Button>
                </>
              )}
            </div>
          </div>

      {/* VIDEO */}
      {lesson.lesson_type === "video" && !editing && lesson.video_uid && lesson.video_subdomain && (
        <div className="aspect-video bg-black rounded-lg overflow-hidden">
          <iframe
            src={`https://${lesson.video_subdomain}/${lesson.video_uid}/iframe`}
            title={lesson.title}
            allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture;"
            allowFullScreen
            className="w-full h-full border-0"
          />
        </div>
      )}
      {lesson.lesson_type === "video" && !editing && (!lesson.video_uid || !lesson.video_subdomain) && (
        <Card><CardContent className="py-8 text-center text-muted-foreground text-sm">
          Video not configured.{isAdmin && " Click the pencil to add Cloudflare Stream details."}
        </CardContent></Card>
      )}
      {lesson.lesson_type === "video" && editing && (
        <div className="space-y-3 border rounded-lg p-4 bg-card">
          <div><Label>Cloudflare Stream subdomain</Label>
            <Input placeholder="customer-xxxxxxxx.cloudflarestream.com"
              value={form.video_subdomain}
              onChange={(e) => setForm({ ...form, video_subdomain: e.target.value.replace(/^https?:\/\//, "").replace(/\/$/, "") })} />
          </div>
          <div><Label>Video UID</Label>
            <Input value={form.video_uid} onChange={(e) => setForm({ ...form, video_uid: e.target.value.trim() })} />
          </div>
          <div><Label>Duration (minutes)</Label>
            <Input type="number" value={form.duration_minutes} onChange={(e) => setForm({ ...form, duration_minutes: e.target.value })} />
          </div>
        </div>
      )}

      {/* SOP / WRITTEN GUIDE */}
      {lesson.lesson_type === "sop" && (
        editing ? (
          <RichTextEditor
            value={form.content}
            onChange={(html) => setForm({ ...form, content: html })}
            placeholder="Write your training guide... use the toolbar to format text, add headings, links, images, and YouTube videos."
          />
        ) : (
          <Card>
            <CardContent className="p-6">
              {lesson.content ? (
                <RichTextView html={lesson.content} />
              ) : (
                <p className="text-muted-foreground text-sm text-center py-8">
                  No content yet.{isAdmin && " Click the pencil to start writing."}
                </p>
              )}
            </CardContent>
          </Card>
        )
      )}

      {lesson.lesson_type === "quiz" && (
        editing && isAdmin ? (
          <QuizEditor lessonId={lesson.id} />
        ) : (
          <QuizTaker lessonId={lesson.id} onPassed={() => { setIsCompleted(true); setCompletedSet((s) => new Set(s).add(lesson.id)); }} />
        )
      )}

          {!editing && <LessonResources lessonId={lesson.id} />}

          {!editing && <div className="flex items-center gap-2 pt-2 border-t">
            {isCompleted ? (
              <Button variant="outline" disabled className="text-green-600 border-green-600">
                <CheckCircle2 className="h-4 w-4 mr-1" strokeWidth={2.5} /> Completed
              </Button>
            ) : (
              <Button onClick={markComplete} disabled={saving}>
                {saving ? "Saving..." : "Mark as complete"}
              </Button>
            )}
            {nextLesson && (
              <Button variant="default" onClick={() => navigate(`/training/lesson/${nextLesson.id}`)}>
                Next lesson →
              </Button>
            )}
          </div>}
        </main>
      </div>

      <Dialog open={newDialog} onOpenChange={setNewDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>New lesson</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Title <span className="text-destructive">*</span></Label>
              <Input autoFocus value={newLesson.title} onChange={(e) => setNewLesson({ ...newLesson, title: e.target.value })} placeholder="e.g. Pool chemistry basics" />
            </div>
            <div><Label>Type</Label>
              <Select value={newLesson.lesson_type} onValueChange={(v: any) => setNewLesson({ ...newLesson, lesson_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="sop">Lesson (text, images, videos)</SelectItem>
                  <SelectItem value="quiz">Quiz</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewDialog(false)}>Cancel</Button>
            <Button onClick={createLesson} disabled={creating}>{creating ? "Creating..." : "Create & open"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteConfirm} onOpenChange={(o) => { setDeleteConfirm(o); if (!o) setDeleteText(""); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this lesson?</AlertDialogTitle>
            <AlertDialogDescription>
              Type <span className="font-semibold text-foreground">DELETE</span> to confirm. The lesson will be moved to Trash and can be restored within 30 days.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input autoFocus value={deleteText} onChange={(e) => setDeleteText(e.target.value)} placeholder="DELETE" />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={deleteText !== "DELETE"} onClick={deleteLesson} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}