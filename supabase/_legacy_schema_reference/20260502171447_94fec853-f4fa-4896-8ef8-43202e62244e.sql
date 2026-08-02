ALTER TABLE public.training_courses ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.training_lessons ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_training_courses_deleted_at ON public.training_courses(deleted_at);
CREATE INDEX IF NOT EXISTS idx_training_lessons_deleted_at ON public.training_lessons(deleted_at);