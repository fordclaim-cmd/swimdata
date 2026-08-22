import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Card, CardContent } from "@/components/ui/card";
import { CheckCircle2, XCircle, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";

interface Q {
  id: string;
  question: string;
  question_type: "mc" | "paragraph" | "tf";
  options: string[];
  points: number;
}

export function QuizTaker({ lessonId, onPassed }: { lessonId: string; onPassed?: () => void }) {
  const { user } = useAuth();
  const [quiz, setQuiz] = useState<any>(null);
  const [questions, setQuestions] = useState<Q[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ score: number; max: number; passed: boolean; perQ: Record<string, boolean | null> } | null>(null);
  const [correctMap, setCorrectMap] = useState<Record<string, string>>({});
  const [bestAttempt, setBestAttempt] = useState<any>(null);

  const load = async () => {
    setLoading(true);
    const { data: q } = await supabase.from("training_quizzes").select("*").eq("lesson_id", lessonId).maybeSingle();
    if (!q) { setQuiz(null); setLoading(false); return; }
    setQuiz(q);
    const { data: qs } = await supabase.rpc("get_quiz_questions_for_learner", { _quiz_id: q.id });
    setQuestions(((qs || []) as any[]).map((r) => ({
      id: r.id,
      question: r.question,
      question_type: r.question_type,
      options: Array.isArray(r.options) ? r.options : [],
      points: r.points,
    })) as Q[]);
    if (user) {
      const { data: attempts } = await supabase.from("training_quiz_attempts")
        .select("*").eq("quiz_id", q.id).eq("user_id", user.id).order("attempted_at", { ascending: false });
      const best = (attempts || []).find((a: any) => a.passed) || (attempts || [])[0];
      setBestAttempt(best || null);
    }
    setLoading(false);
  };

  useEffect(() => { load(); }, [lessonId, user]);

  const submit = async () => {
    if (!quiz || !user) return;
    for (const q of questions) {
      if (!answers[q.id]?.trim()) { toast.error("Answer every question first"); return; }
    }
    setSubmitting(true);
    const { data, error } = await supabase.rpc("submit_quiz_attempt", {
      _quiz_id: quiz.id,
      _answers: answers,
    });
    if (error || !data) { setSubmitting(false); toast.error(error?.message || "Submission failed"); return; }
    const res: any = data;
    const perQ: Record<string, boolean | null> = {};
    const cmap: Record<string, string> = {};
    for (const pq of (res.per_question || [])) {
      perQ[pq.id] = pq.correct;
      if (pq.correct_answer != null) cmap[pq.id] = pq.correct_answer;
    }
    setCorrectMap(cmap);
    if (res.passed) onPassed?.();
    setResult({ score: res.score, max: res.max, passed: res.passed, perQ });
    setSubmitting(false);
  };

  const reset = () => { setAnswers({}); setResult(null); setCorrectMap({}); };

  if (loading) return <Card><CardContent className="py-8 text-center text-muted-foreground text-sm"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading quiz...</CardContent></Card>;
  if (!quiz || !questions.length) return <Card><CardContent className="py-8 text-center text-muted-foreground text-sm">Quiz not configured yet.</CardContent></Card>;

  if (result) {
    const pct = result.max > 0 ? Math.round((result.score / result.max) * 100) : 100;
    return (
      <div className="space-y-3">
        <Card className={result.passed ? "border-green-600" : "border-destructive"}>
          <CardContent className="p-6 text-center space-y-2">
            {result.passed ? (
              <CheckCircle2 className="h-12 w-12 text-green-600 mx-auto" strokeWidth={2.5} />
            ) : (
              <XCircle className="h-12 w-12 text-destructive mx-auto" strokeWidth={2.5} />
            )}
            <h3 className="text-2xl font-bold">{pct}%</h3>
            <p className="text-sm text-muted-foreground">
              {result.score} / {result.max} auto-graded points · Pass at {quiz.pass_threshold}%
            </p>
            <p className={`font-semibold ${result.passed ? "text-green-600" : "text-destructive"}`}>
              {result.passed ? "Passed!" : "Try again"}
            </p>
          </CardContent>
        </Card>
        {questions.map((q, i) => {
          const ok = result.perQ[q.id];
          return (
            <Card key={q.id}>
              <CardContent className="p-4 space-y-2">
                <div className="flex items-start gap-2">
                  <span className="font-bold">{i + 1}.</span>
                  <p className="flex-1">{q.question}</p>
                  {ok === true && <CheckCircle2 className="h-5 w-5 text-green-600 shrink-0" strokeWidth={2.5} />}
                  {ok === false && <XCircle className="h-5 w-5 text-destructive shrink-0" strokeWidth={2.5} />}
                  {ok === null && <span className="text-xs text-muted-foreground">Manual review</span>}
                </div>
                {q.question_type === "mc" ? (
                  <div className="pl-6 space-y-1 text-sm">
                    <div>Your answer: <span className="font-mono">{String.fromCharCode(65 + parseInt(answers[q.id]))}</span> — {q.options[parseInt(answers[q.id])]}</div>
                    {!ok && correctMap[q.id] != null && (
                      <div className="text-green-700">Correct: <span className="font-mono">{String.fromCharCode(65 + parseInt(correctMap[q.id]))}</span> — {q.options[parseInt(correctMap[q.id])]}</div>
                    )}
                  </div>
                ) : (
                  <div className="pl-6 text-sm">
                    <p className="text-muted-foreground italic">"{answers[q.id]}"</p>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
        {quiz.allow_retakes && !result.passed && (
          <Button onClick={reset} variant="outline">
            <RotateCcw className="h-4 w-4 mr-1" strokeWidth={2.5} /> Retake quiz
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {bestAttempt?.passed && (
        <Card className="border-green-600 bg-green-50 dark:bg-green-950/20">
          <CardContent className="p-3 text-sm flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-green-600" strokeWidth={2.5} />
            You already passed this quiz. {quiz.allow_retakes && "You can retake it below."}
          </CardContent>
        </Card>
      )}
      <p className="text-sm text-muted-foreground">
        {questions.length} question{questions.length !== 1 ? "s" : ""} · Pass at {quiz.pass_threshold}%
      </p>
      {questions.map((q, i) => (
        <Card key={q.id}>
          <CardContent className="p-4 space-y-3">
            <div className="flex items-start gap-2">
              <span className="font-bold">{i + 1}.</span>
              <p className="flex-1 font-medium">{q.question}</p>
            </div>
            {q.question_type === "mc" ? (
              <RadioGroup value={answers[q.id] || ""} onValueChange={(v) => setAnswers({ ...answers, [q.id]: v })}>
                {q.options.map((opt, oi) => (
                  <div key={oi} className="flex items-center gap-2">
                    <RadioGroupItem value={String(oi)} id={`take-${q.id}-${oi}`} />
                    <Label htmlFor={`take-${q.id}-${oi}`} className="text-sm cursor-pointer flex-1 py-1">
                      <span className="font-mono mr-2">{String.fromCharCode(65 + oi)}.</span>{opt}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
            ) : (
              <Textarea placeholder="Write your answer..." rows={4}
                value={answers[q.id] || ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
            )}
          </CardContent>
        </Card>
      ))}
      <Button onClick={submit} disabled={submitting} className="w-full sm:w-auto">
        {submitting ? "Submitting..." : "Submit quiz"}
      </Button>
    </div>
  );
}