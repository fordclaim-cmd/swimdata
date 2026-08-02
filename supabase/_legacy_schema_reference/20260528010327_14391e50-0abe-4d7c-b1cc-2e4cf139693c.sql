
-- Hide quiz correct answers from learners; grade server-side.

-- 1) Replace permissive SELECT policy on training_quiz_questions
DROP POLICY IF EXISTS "Authenticated view quiz questions" ON public.training_quiz_questions;

-- Only training editors can read raw rows (which include correct_answer).
CREATE POLICY "Training editors view quiz questions"
  ON public.training_quiz_questions
  FOR SELECT
  TO authenticated
  USING (public.can_edit_training((SELECT auth.uid())));

-- 2) RPC: return learner-safe questions (no correct_answer)
CREATE OR REPLACE FUNCTION public.get_quiz_questions_for_learner(_quiz_id uuid)
RETURNS TABLE (
  id uuid,
  quiz_id uuid,
  question text,
  question_type text,
  options jsonb,
  points integer,
  sort_order integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT q.id, q.quiz_id, q.question, q.question_type, q.options, q.points, q.sort_order
  FROM public.training_quiz_questions q
  WHERE q.quiz_id = _quiz_id
    AND auth.uid() IS NOT NULL
  ORDER BY q.sort_order;
$$;

REVOKE ALL ON FUNCTION public.get_quiz_questions_for_learner(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_quiz_questions_for_learner(uuid) TO authenticated;

-- 3) RPC: grade attempt server-side using stored correct_answer
CREATE OR REPLACE FUNCTION public.submit_quiz_attempt(_quiz_id uuid, _answers jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_quiz public.training_quizzes%ROWTYPE;
  v_row public.training_quiz_questions%ROWTYPE;
  v_score int := 0;
  v_max int := 0;
  v_gradable_max int := 0;
  v_pct int;
  v_passed boolean;
  v_user_ans text;
  v_correct boolean;
  v_per_q jsonb := '[]'::jsonb;
  v_lesson_id uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_quiz FROM public.training_quizzes WHERE id = _quiz_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quiz not found';
  END IF;
  v_lesson_id := v_quiz.lesson_id;

  FOR v_row IN
    SELECT * FROM public.training_quiz_questions
    WHERE quiz_id = _quiz_id ORDER BY sort_order
  LOOP
    v_max := v_max + v_row.points;
    v_user_ans := COALESCE(_answers ->> v_row.id::text, '');
    IF v_row.question_type = 'paragraph' THEN
      v_per_q := v_per_q || jsonb_build_object(
        'id', v_row.id, 'correct', null
      );
    ELSE
      v_gradable_max := v_gradable_max + v_row.points;
      v_correct := v_user_ans = v_row.correct_answer;
      IF v_correct THEN v_score := v_score + v_row.points; END IF;
      v_per_q := v_per_q || jsonb_build_object(
        'id', v_row.id,
        'correct', v_correct,
        'correct_answer', v_row.correct_answer
      );
    END IF;
  END LOOP;

  v_pct := CASE WHEN v_gradable_max > 0 THEN ROUND((v_score::numeric / v_gradable_max) * 100)::int ELSE 100 END;
  v_passed := v_pct >= COALESCE(v_quiz.pass_threshold, 80);

  INSERT INTO public.training_quiz_attempts (user_id, quiz_id, score, max_score, passed, answers)
  VALUES (v_user, _quiz_id, v_score, v_max, v_passed, _answers);

  IF v_passed THEN
    INSERT INTO public.training_progress (user_id, lesson_id, completed_at)
    VALUES (v_user, v_lesson_id, now())
    ON CONFLICT (user_id, lesson_id) DO UPDATE SET completed_at = EXCLUDED.completed_at;
  END IF;

  RETURN jsonb_build_object(
    'score', v_score,
    'max', v_gradable_max,
    'max_total', v_max,
    'passed', v_passed,
    'per_question', v_per_q
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_quiz_attempt(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_quiz_attempt(uuid, jsonb) TO authenticated;
