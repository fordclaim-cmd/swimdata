-- 1. Create resources table
CREATE TABLE public.training_lesson_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id uuid NOT NULL REFERENCES public.training_lessons(id) ON DELETE CASCADE,
  title text NOT NULL,
  file_path text,
  external_url text,
  file_size_bytes bigint,
  mime_type text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  CHECK (file_path IS NOT NULL OR external_url IS NOT NULL)
);
CREATE INDEX idx_training_lesson_resources_lesson ON public.training_lesson_resources(lesson_id, sort_order);

ALTER TABLE public.training_lesson_resources ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated view resources" ON public.training_lesson_resources
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins manage resources" ON public.training_lesson_resources
  FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- 2. Migrate existing PDF lessons to "sop" lessons with their PDF as a resource
INSERT INTO public.training_lesson_resources (lesson_id, title, file_path, sort_order)
SELECT id, title, pdf_path, 0
FROM public.training_lessons
WHERE lesson_type = 'pdf' AND pdf_path IS NOT NULL AND deleted_at IS NULL;

UPDATE public.training_lessons
SET lesson_type = 'sop',
    content = COALESCE(content, '')
WHERE lesson_type = 'pdf';

-- 3. Tighten allowed lesson types (drop PDF)
ALTER TABLE public.training_lessons DROP CONSTRAINT IF EXISTS training_lessons_lesson_type_check;
ALTER TABLE public.training_lessons ADD CONSTRAINT training_lessons_lesson_type_check
  CHECK (lesson_type = ANY (ARRAY['video'::text, 'sop'::text, 'quiz'::text]));