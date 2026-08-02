import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useCanEditTraining } from "@/hooks/useCanEditTraining";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ChevronLeft, FileQuestion, BookOpen, CheckCircle2, Plus, Pencil } from "lucide-react";
import { toast } from "sonner";

const ICONS: Record<string, any> = {
  video: BookOpen,
  sop: BookOpen,
  quiz: FileQuestion,
};

const TYPE_LABEL: Record<string, string> = {
  sop: "Lesson",
  video: "Lesson",
  quiz: "Quiz",
};

export default function TrainingCourseDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = useCanEditTraining();
  const [course, setCourse] = useState<any>(null);
  const [lessons, setLessons] = useState<any[]>([]);
  const [completed, setCompleted] = useState<Set<string>>(new Set());
  const [editingHeader, setEditingHeader] = useState(false);
  const [headerForm, setHeaderForm] = useState({ title: "", description: "", category: "" });
  const [savingHeader, setSavingHeader] = useState(false);
  const [newDialog, setNewDialog] = useState(false);
  const [newLesson, setNewLesson] = useState<{ title: string; lesson_type: "sop" | "quiz" }>({ title: "", lesson_type: "sop" });
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!id) return;
    (async () => {
      const { data: c } = await supabase.from("training_courses").select("*").eq("id", id).maybeSingle();
      setCourse(c);
      if (c) setHeaderForm({ title: c.title || "", description: c.description || "", category: c.category || "" });
      const { data: ls } = await supabase
        .from("training_lessons")
        .select("*")
        .eq("course_id", id)
        .is("deleted_at", null)
        .order("sort_order")
        .order("created_at");
      setLessons(ls || []);
      if (user && ls && ls.length) {
        const { data: prog } = await supabase
          .from("training_progress")
          .select("lesson_id")
          .eq("user_id", user.id)
          .in("lesson_id", ls.map((l) => l.id))
          .not("completed_at", "is", null);
        setCompleted(new Set((prog || []).map((p) => p.lesson_id)));
      }
    })();
  }, [id, user]);

  if (!course) return <div className="p-6 text-muted-foreground">Loading...</div>;

  const saveHeader = async () => {
    if (!headerForm.title.trim()) { toast.error("Title required"); return; }
    setSavingHeader(true);
    const { error } = await supabase.from("training_courses").update({
      title: headerForm.title,
      description: headerForm.description || null,
      category: headerForm.category || null,
    }).eq("id", id);
    setSavingHeader(false);
    if (error) { toast.error(error.message); return; }
    setCourse({ ...course, ...headerForm });
    setEditingHeader(false);
    toast.success("Saved");
  };

  const createLesson = async () => {
    if (!newLesson.title.trim() || !id) { toast.error("Title required"); return; }
    setCreating(true);
    const { data, error } = await supabase.from("training_lessons").insert({
      course_id: id,
      title: newLesson.title,
      lesson_type: newLesson.lesson_type,
      content: newLesson.lesson_type === "sop" ? "" : null,
      sort_order: lessons.length,
    }).select().single();
    setCreating(false);
    if (error) { toast.error(error.message); return; }
    setNewDialog(false);
    setNewLesson({ title: "", lesson_type: "sop" });
    navigate(`/training/lesson/${data.id}`);
  };

  return (
    <div className="max-w-[1400px] mx-auto p-4 md:p-6 space-y-4">
      <Button variant="ghost" size="sm" onClick={() => navigate("/training")} className="-ml-2">
        <ChevronLeft className="h-4 w-4" strokeWidth={2.5} /> Back to training
      </Button>

      {editingHeader && isAdmin ? (
        <div className="space-y-3 border rounded-lg p-4 bg-card">
          <div><Label>Category</Label>
            <Input value={headerForm.category} onChange={(e) => setHeaderForm({ ...headerForm, category: e.target.value })} placeholder="General" />
          </div>
          <div><Label>Title</Label>
            <Input value={headerForm.title} onChange={(e) => setHeaderForm({ ...headerForm, title: e.target.value })} />
          </div>
          <div><Label>Description</Label>
            <Input value={headerForm.description} onChange={(e) => setHeaderForm({ ...headerForm, description: e.target.value })} />
          </div>
          <div className="flex gap-2 justify-end">
            <Button size="sm" variant="outline" onClick={() => { setEditingHeader(false); setHeaderForm({ title: course.title, description: course.description || "", category: course.category || "" }); }}>Cancel</Button>
            <Button size="sm" onClick={saveHeader} disabled={savingHeader}>{savingHeader ? "Saving..." : "Save"}</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2 group relative">
          {course.category && <p className="text-xs uppercase tracking-wide text-muted-foreground">{course.category}</p>}
          <div className="flex items-start gap-2">
            <h1 className="text-2xl font-bold flex-1">{course.title}</h1>
            {isAdmin && (
              <Button size="sm" variant="ghost" onClick={() => setEditingHeader(true)}>
                <Pencil className="h-4 w-4" strokeWidth={2.5} />
              </Button>
            )}
          </div>
          {course.description && <p className="text-muted-foreground">{course.description}</p>}
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-muted-foreground">Lessons</h2>
          {isAdmin && (
            <Button size="sm" onClick={() => setNewDialog(true)}>
              <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} /> Add lesson
            </Button>
          )}
        </div>
        {lessons.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-muted-foreground text-sm">
              No lessons in this course yet.
              {isAdmin && (
                <div className="mt-3">
                  <Button size="sm" variant="outline" onClick={() => setNewDialog(true)}>
                    <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} /> Add your first lesson
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        ) : (
          lessons.map((l, idx) => {
            const Icon = ICONS[l.lesson_type] || BookOpen;
            const isDone = completed.has(l.id);
            return (
              <Card
                key={l.id}
                className="cursor-pointer hover:shadow-sm transition-shadow"
                onClick={() => navigate(`/training/lesson/${l.id}`)}
              >
                <CardContent className="p-3 flex items-center gap-3">
                  <span className="text-sm font-mono text-muted-foreground w-6 text-center">{idx + 1}</span>
                  <Icon className="h-5 w-5 text-primary shrink-0" strokeWidth={2.5} />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">{l.title}</p>
                    <p className="text-xs text-muted-foreground capitalize">
                      {TYPE_LABEL[l.lesson_type] || "Lesson"}{l.duration_minutes ? ` · ${l.duration_minutes} min` : ""}
                    </p>
                  </div>
                  {isDone && <CheckCircle2 className="h-5 w-5 text-green-600" strokeWidth={2.5} />}
                </CardContent>
              </Card>
            );
          })
        )}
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
    </div>
  );
}