import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Card, CardContent } from "@/components/ui/card";
import { Plus, Trash2, GripVertical, Save, Loader2 } from "lucide-react";
import { toast } from "sonner";

type QType = "mc" | "paragraph";
interface QuestionDraft {
  id?: string;
  question: string;
  question_type: QType;
  options: string[]; // length 4 for mc
  correct_answer: string; // "0".."3" for mc, sample answer text for paragraph (optional)
  points: number;
  sort_order: number;
}

export function QuizEditor({ lessonId }: { lessonId: string }) {
  const [quizId, setQuizId] = useState<string | null>(null);
  const [passThreshold, setPassThreshold] = useState(80);
  const [questions, setQuestions] = useState<QuestionDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      const { data: quiz } = await supabase
        .from("training_quizzes").select("*").eq("lesson_id", lessonId).maybeSingle();
      if (quiz) {
        setQuizId(quiz.id);
        setPassThreshold(quiz.pass_threshold);
        const { data: qs } = await supabase
          .from("training_quiz_questions").select("*").eq("quiz_id", quiz.id).order("sort_order");
        setQuestions((qs || []).map((q: any) => ({
          id: q.id,
          question: q.question,
          question_type: (q.question_type === "paragraph" ? "paragraph" : "mc") as QType,
          options: Array.isArray(q.options) && q.options.length === 4 ? q.options : ["", "", "", ""],
          correct_answer: q.correct_answer || "",
          points: q.points || 1,
          sort_order: q.sort_order,
        })));
      }
      setLoading(false);
    })();
  }, [lessonId]);

  const addQuestion = (type: QType) => {
    setQuestions((qs) => [...qs, {
      question: "",
      question_type: type,
      options: type === "mc" ? ["", "", "", ""] : [],
      correct_answer: type === "mc" ? "0" : "",
      points: 1,
      sort_order: qs.length,
    }]);
  };

  const updateQ = (idx: number, patch: Partial<QuestionDraft>) => {
    setQuestions((qs) => qs.map((q, i) => i === idx ? { ...q, ...patch } : q));
  };

  const removeQ = (idx: number) => {
    setQuestions((qs) => qs.filter((_, i) => i !== idx).map((q, i) => ({ ...q, sort_order: i })));
  };

  const saveAll = async () => {
    // validate
    for (const q of questions) {
      if (!q.question.trim()) { toast.error("Every question needs text"); return; }
      if (q.question_type === "mc") {
        if (q.options.some((o) => !o.trim())) { toast.error("All 4 multiple choice options must be filled"); return; }
        if (!["0","1","2","3"].includes(q.correct_answer)) { toast.error("Pick the correct answer for every MC question"); return; }
      }
    }
    setSaving(true);
    let qid = quizId;
    if (!qid) {
      const { data, error } = await supabase.from("training_quizzes")
        .insert({ lesson_id: lessonId, pass_threshold: passThreshold }).select().single();
      if (error) { setSaving(false); toast.error(error.message); return; }
      qid = data.id;
      setQuizId(qid);
    } else {
      await supabase.from("training_quizzes").update({ pass_threshold: passThreshold }).eq("id", qid);
    }
    // Wipe & re-insert questions (simple, reliable)
    await supabase.from("training_quiz_questions").delete().eq("quiz_id", qid);
    if (questions.length) {
      const rows = questions.map((q, i) => ({
        quiz_id: qid!,
        question: q.question,
        question_type: q.question_type,
        options: q.question_type === "mc" ? q.options : [],
        correct_answer: q.correct_answer,
        points: q.points,
        sort_order: i,
      }));
      const { error } = await supabase.from("training_quiz_questions").insert(rows);
      if (error) { setSaving(false); toast.error(error.message); return; }
    }
    setSaving(false);
    toast.success("Quiz saved");
  };

  if (loading) return <div className="py-8 text-center text-muted-foreground text-sm"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading quiz...</div>;

  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="p-4 flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <Label htmlFor="pass" className="text-sm">Pass threshold</Label>
            <Input id="pass" type="number" min={0} max={100} className="w-20"
              value={passThreshold} onChange={(e) => setPassThreshold(parseInt(e.target.value) || 0)} />
            <span className="text-sm text-muted-foreground">%</span>
          </div>
          <div className="ml-auto text-sm text-muted-foreground">
            {questions.length} question{questions.length !== 1 ? "s" : ""}
          </div>
        </CardContent>
      </Card>

      {questions.map((q, idx) => (
        <Card key={idx}>
          <CardContent className="p-4 space-y-3">
            <div className="flex items-start gap-2">
              <GripVertical className="h-4 w-4 text-muted-foreground mt-3 shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold w-6">{idx + 1}.</span>
                  <Select value={q.question_type} onValueChange={(v: QType) => updateQ(idx, {
                    question_type: v,
                    options: v === "mc" ? ["", "", "", ""] : [],
                    correct_answer: v === "mc" ? "0" : "",
                  })}>
                    <SelectTrigger className="w-[200px] h-8"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="mc">Multiple choice (A/B/C/D)</SelectItem>
                      <SelectItem value="paragraph">Paragraph answer</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="flex items-center gap-1 ml-auto">
                    <Label className="text-xs">Points</Label>
                    <Input type="number" min={1} className="w-16 h-8"
                      value={q.points} onChange={(e) => updateQ(idx, { points: parseInt(e.target.value) || 1 })} />
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => removeQ(idx)}>
                    <Trash2 className="h-4 w-4 text-destructive" strokeWidth={2.5} />
                  </Button>
                </div>
                <Textarea placeholder="Type the question..." value={q.question}
                  onChange={(e) => updateQ(idx, { question: e.target.value })} rows={2} />

                {q.question_type === "mc" && (
                  <RadioGroup value={q.correct_answer} onValueChange={(v) => updateQ(idx, { correct_answer: v })}>
                    {q.options.map((opt, oi) => (
                      <div key={oi} className="flex items-center gap-2">
                        <RadioGroupItem value={String(oi)} id={`q${idx}-o${oi}`} />
                        <Label htmlFor={`q${idx}-o${oi}`} className="text-sm font-mono w-6">
                          {String.fromCharCode(65 + oi)}.
                        </Label>
                        <Input value={opt} placeholder={`Option ${String.fromCharCode(65 + oi)}`}
                          onChange={(e) => {
                            const next = [...q.options]; next[oi] = e.target.value;
                            updateQ(idx, { options: next });
                          }} />
                      </div>
                    ))}
                    <p className="text-xs text-muted-foreground pl-6">
                      Selected radio = correct answer
                    </p>
                  </RadioGroup>
                )}

                {q.question_type === "paragraph" && (
                  <div>
                    <Label className="text-xs text-muted-foreground">Sample/expected answer (optional, for review)</Label>
                    <Textarea placeholder="e.g. The pH should be between 7.2 and 7.6..." value={q.correct_answer}
                      onChange={(e) => updateQ(idx, { correct_answer: e.target.value })} rows={2} />
                    <p className="text-xs text-muted-foreground mt-1">Paragraph answers are stored for admin review (not auto-graded).</p>
                  </div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      ))}

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => addQuestion("mc")}>
          <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} /> Multiple choice
        </Button>
        <Button variant="outline" size="sm" onClick={() => addQuestion("paragraph")}>
          <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} /> Paragraph
        </Button>
        <Button className="ml-auto" size="sm" onClick={saveAll} disabled={saving}>
          <Save className="h-4 w-4 mr-1" strokeWidth={2.5} /> {saving ? "Saving..." : "Save quiz"}
        </Button>
      </div>
    </div>
  );
}