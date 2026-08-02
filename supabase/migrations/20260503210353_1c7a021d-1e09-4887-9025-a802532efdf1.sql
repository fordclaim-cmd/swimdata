-- Security-definer helper granting training edit access.
-- Originally carried a hardcoded allowlist of two specific users' auth UUIDs;
-- replaced here with the role check that migration 20260522180647 settles on,
-- since per-user allowlists are meaningless across tenants.
CREATE OR REPLACE FUNCTION public.can_edit_training(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.has_role(_user_id, 'admin'::app_role)
    OR public.has_role(_user_id, 'training_editor'::app_role);
$$;

-- training_courses
DROP POLICY IF EXISTS "Admins manage courses" ON public.training_courses;
CREATE POLICY "Training editors manage courses"
ON public.training_courses FOR ALL TO authenticated
USING (public.can_edit_training(auth.uid()))
WITH CHECK (public.can_edit_training(auth.uid()));

DROP POLICY IF EXISTS "Authenticated view published courses" ON public.training_courses;
CREATE POLICY "Authenticated view published courses"
ON public.training_courses FOR SELECT TO authenticated
USING (is_published = true OR public.can_edit_training(auth.uid()));

-- training_lessons
DROP POLICY IF EXISTS "Admins manage lessons" ON public.training_lessons;
CREATE POLICY "Training editors manage lessons"
ON public.training_lessons FOR ALL TO authenticated
USING (public.can_edit_training(auth.uid()))
WITH CHECK (public.can_edit_training(auth.uid()));

DROP POLICY IF EXISTS "Authenticated view lessons of published courses" ON public.training_lessons;
CREATE POLICY "Authenticated view lessons of published courses"
ON public.training_lessons FOR SELECT TO authenticated
USING (
  public.can_edit_training(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.training_courses c
    WHERE c.id = training_lessons.course_id AND c.is_published = true
  )
);

-- training_quizzes
DROP POLICY IF EXISTS "Admins manage quizzes" ON public.training_quizzes;
CREATE POLICY "Training editors manage quizzes"
ON public.training_quizzes FOR ALL TO authenticated
USING (public.can_edit_training(auth.uid()))
WITH CHECK (public.can_edit_training(auth.uid()));

-- training_quiz_questions
DROP POLICY IF EXISTS "Admins manage quiz questions" ON public.training_quiz_questions;
CREATE POLICY "Training editors manage quiz questions"
ON public.training_quiz_questions FOR ALL TO authenticated
USING (public.can_edit_training(auth.uid()))
WITH CHECK (public.can_edit_training(auth.uid()));

-- training_certificates
DROP POLICY IF EXISTS "Admins manage certificates" ON public.training_certificates;
CREATE POLICY "Training editors manage certificates"
ON public.training_certificates FOR ALL TO authenticated
USING (public.can_edit_training(auth.uid()))
WITH CHECK (public.can_edit_training(auth.uid()));

-- training_lesson_resources
DROP POLICY IF EXISTS "Admins manage resources" ON public.training_lesson_resources;
CREATE POLICY "Training editors manage resources"
ON public.training_lesson_resources FOR ALL TO authenticated
USING (public.can_edit_training(auth.uid()))
WITH CHECK (public.can_edit_training(auth.uid()));