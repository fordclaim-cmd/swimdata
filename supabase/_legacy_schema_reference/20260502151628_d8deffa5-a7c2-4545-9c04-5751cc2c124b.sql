-- Training / LMS module: tables, storage buckets, RLS

-- COURSES
CREATE TABLE public.training_courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  category TEXT,
  thumbnail_path TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_published BOOLEAN NOT NULL DEFAULT false,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.training_courses ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage courses" ON public.training_courses
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Authenticated view published courses" ON public.training_courses
  FOR SELECT TO authenticated
  USING (is_published = true OR has_role(auth.uid(), 'admin'::app_role));

CREATE TRIGGER update_training_courses_updated_at
  BEFORE UPDATE ON public.training_courses
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- LESSONS
CREATE TABLE public.training_lessons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES public.training_courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  lesson_type TEXT NOT NULL CHECK (lesson_type IN ('video','sop','pdf','quiz')),
  content TEXT,                  -- markdown for SOPs
  video_uid TEXT,                -- Cloudflare Stream UID
  video_subdomain TEXT,          -- customer-xxx.cloudflarestream.com
  pdf_path TEXT,                 -- storage path in training-pdfs
  duration_minutes INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.training_lessons ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage lessons" ON public.training_lessons
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Authenticated view lessons of published courses" ON public.training_lessons
  FOR SELECT TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role) OR EXISTS (
      SELECT 1 FROM public.training_courses c
      WHERE c.id = training_lessons.course_id AND c.is_published = true
    )
  );

CREATE TRIGGER update_training_lessons_updated_at
  BEFORE UPDATE ON public.training_lessons
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE INDEX idx_training_lessons_course ON public.training_lessons(course_id, sort_order);

-- QUIZZES
CREATE TABLE public.training_quizzes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL UNIQUE REFERENCES public.training_lessons(id) ON DELETE CASCADE,
  pass_threshold INTEGER NOT NULL DEFAULT 80,
  allow_retakes BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.training_quizzes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage quizzes" ON public.training_quizzes
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Authenticated view quizzes" ON public.training_quizzes
  FOR SELECT TO authenticated USING (true);

-- QUIZ QUESTIONS
CREATE TABLE public.training_quiz_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id UUID NOT NULL REFERENCES public.training_quizzes(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  question_type TEXT NOT NULL DEFAULT 'mc' CHECK (question_type IN ('mc','tf')),
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  correct_answer TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.training_quiz_questions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage quiz questions" ON public.training_quiz_questions
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Authenticated view quiz questions" ON public.training_quiz_questions
  FOR SELECT TO authenticated USING (true);

-- PROGRESS (per user, per lesson)
CREATE TABLE public.training_progress (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  lesson_id UUID NOT NULL REFERENCES public.training_lessons(id) ON DELETE CASCADE,
  completed_at TIMESTAMPTZ,
  video_position_seconds INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, lesson_id)
);
ALTER TABLE public.training_progress ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own progress" ON public.training_progress
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "Admins/managers view all progress" ON public.training_progress
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

CREATE TRIGGER update_training_progress_updated_at
  BEFORE UPDATE ON public.training_progress
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE INDEX idx_training_progress_user ON public.training_progress(user_id);

-- QUIZ ATTEMPTS
CREATE TABLE public.training_quiz_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  quiz_id UUID NOT NULL REFERENCES public.training_quizzes(id) ON DELETE CASCADE,
  score INTEGER NOT NULL DEFAULT 0,
  max_score INTEGER NOT NULL DEFAULT 0,
  passed BOOLEAN NOT NULL DEFAULT false,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.training_quiz_attempts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users insert own attempts" ON public.training_quiz_attempts
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

CREATE POLICY "Users view own attempts" ON public.training_quiz_attempts
  FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE POLICY "Admins/managers view all attempts" ON public.training_quiz_attempts
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

CREATE INDEX idx_training_attempts_user ON public.training_quiz_attempts(user_id);

-- CERTIFICATES
CREATE TABLE public.training_certificates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  course_id UUID NOT NULL REFERENCES public.training_courses(id) ON DELETE CASCADE,
  certificate_number TEXT NOT NULL UNIQUE,
  pdf_path TEXT,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, course_id)
);
ALTER TABLE public.training_certificates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users view own certificates" ON public.training_certificates
  FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE POLICY "Admins/managers view all certificates" ON public.training_certificates
  FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Admins manage certificates" ON public.training_certificates
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- STORAGE BUCKETS
INSERT INTO storage.buckets (id, name, public) VALUES
  ('training-pdfs','training-pdfs', false),
  ('training-thumbnails','training-thumbnails', false),
  ('training-certificates','training-certificates', false)
ON CONFLICT (id) DO NOTHING;

-- Training PDFs: any authenticated user can read; only admins write
CREATE POLICY "Authenticated read training pdfs" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'training-pdfs');

CREATE POLICY "Admins write training pdfs" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'training-pdfs' AND has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Admins update training pdfs" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'training-pdfs' AND has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Admins delete training pdfs" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'training-pdfs' AND has_role(auth.uid(), 'admin'::app_role));

-- Thumbnails: same pattern
CREATE POLICY "Authenticated read training thumbnails" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'training-thumbnails');

CREATE POLICY "Admins write training thumbnails" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'training-thumbnails' AND has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Admins update training thumbnails" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'training-thumbnails' AND has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Admins delete training thumbnails" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'training-thumbnails' AND has_role(auth.uid(), 'admin'::app_role));

-- Certificates: user reads own (path = user_id/...); admins all
CREATE POLICY "Users read own certificates" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'training-certificates' AND (
      auth.uid()::text = (storage.foldername(name))[1]
      OR has_role(auth.uid(), 'admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
    )
  );

CREATE POLICY "Admins write certificates" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'training-certificates' AND has_role(auth.uid(), 'admin'::app_role));
