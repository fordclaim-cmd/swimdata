import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useCanEditTraining } from "@/hooks/useCanEditTraining";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { GraduationCap, PlayCircle, Plus, BookOpen } from "lucide-react";
import { StorageImage } from "@/components/StorageImage";

interface Course {
  id: string;
  title: string;
  description: string | null;
  category: string | null;
  thumbnail_path: string | null;
  is_published: boolean;
  sort_order: number;
}

export async function fetchTrainingOverview(userId: string | null) {
  const { data: cs } = await supabase
    .from("training_courses")
    .select("*")
    .is("deleted_at", null)
    .order("sort_order")
    .order("created_at");
  const courses: Course[] = (cs || []) as Course[];
  const progressMap: Record<string, { total: number; done: number }> = {};

  if (courses.length && userId) {
    const courseIds = courses.map((c) => c.id);
    const { data: lessons } = await supabase
      .from("training_lessons")
      .select("id, course_id")
      .in("course_id", courseIds)
      .is("deleted_at", null);
    const lessonsByCourse: Record<string, string[]> = {};
    (lessons || []).forEach((l: any) => {
      (lessonsByCourse[l.course_id] ||= []).push(l.id);
    });
    const allLessonIds = (lessons || []).map((l: any) => l.id);
    let prog: any[] = [];
    if (allLessonIds.length) {
      const { data } = await supabase
        .from("training_progress")
        .select("lesson_id, completed_at")
        .eq("user_id", userId)
        .in("lesson_id", allLessonIds)
        .not("completed_at", "is", null);
      prog = data || [];
    }
    const completedSet = new Set(prog.map((p) => p.lesson_id));
    courses.forEach((c) => {
      const ids = lessonsByCourse[c.id] || [];
      progressMap[c.id] = {
        total: ids.length,
        done: ids.filter((id) => completedSet.has(id)).length,
      };
    });
  }

  return { courses, progressMap };
}

export default function Training() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = useCanEditTraining();

  const { data, isLoading } = useQuery({
    queryKey: ["training-overview", user?.id ?? null],
    queryFn: () => fetchTrainingOverview(user?.id ?? null),
    enabled: !!user,
  });
  const courses = data?.courses ?? [];
  const progressMap = data?.progressMap ?? {};
  const loading = isLoading;

  return (
    <div className="max-w-[1400px] mx-auto p-4 md:p-6 space-y-4">
      <div className="flex items-start sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-extrabold tracking-tight truncate">Training</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Courses, lessons, and team progress</p>
        </div>
        {isAdmin && (
          <Button onClick={() => navigate("/training/admin")} size="sm" className="shrink-0">
            <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} /> Manage
          </Button>
        )}
      </div>

      <div className="rounded-2xl glass-panel overflow-hidden">
        <div className="pool-gradient px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <GraduationCap className="h-5 w-5 text-white shrink-0" strokeWidth={2.5} />
            <h2 className="text-base font-bold text-white truncate">Courses</h2>
          </div>
          <span className="text-[11px] font-semibold text-white/80 uppercase tracking-wider shrink-0">
            {courses.length} {courses.length === 1 ? "course" : "courses"}
          </span>
        </div>

        <div className="p-4">
          {loading ? (
            <p className="text-muted-foreground text-sm">Loading...</p>
          ) : courses.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <BookOpen className="h-10 w-10 text-muted-foreground mx-auto" strokeWidth={2.5} />
              <p className="text-muted-foreground">No training courses yet.</p>
              {isAdmin && (
                <Button onClick={() => navigate("/training/admin")} size="sm" className="mt-2">
                  Create your first course
                </Button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {courses.map((c) => {
            const p = progressMap[c.id] || { total: 0, done: 0 };
            const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
            return (
              <Card
                key={c.id}
                className="cursor-pointer hover:shadow-lg transition-shadow overflow-hidden border bg-card"
                onClick={() => navigate(`/training/course/${c.id}`)}
              >
                <div className="aspect-video bg-muted relative">
                  {c.thumbnail_path ? (
                    <StorageImage
                      storedPath={c.thumbnail_path}
                      alt={c.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-primary/10 to-primary/30">
                      <PlayCircle className="h-16 w-16 text-primary/60" strokeWidth={2} />
                    </div>
                  )}
                  {!c.is_published && (
                    <Badge variant="secondary" className="absolute top-2 left-2">Draft</Badge>
                  )}
                </div>
                <CardContent className="p-5 space-y-3">
                  {c.category && (
                    <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold">{c.category}</p>
                  )}
                  <h3 className="font-bold text-lg leading-snug line-clamp-2">{c.title}</h3>
                  {c.description && (
                    <p className="text-sm text-muted-foreground line-clamp-2">{c.description}</p>
                  )}
                  <div className="pt-2 space-y-1.5">
                    <div className="h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all ${pct === 100 ? "bg-green-600" : "bg-primary"}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">
                        {p.total} lesson{p.total === 1 ? "" : "s"}
                      </span>
                      <span className={`font-semibold ${pct === 100 ? "text-green-600" : "text-foreground"}`}>
                        {pct}%
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}