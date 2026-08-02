-- Remove permissive client INSERT policy on training_quiz_attempts; quiz submission must go through submit_quiz_attempt RPC
DROP POLICY IF EXISTS "Users insert own attempts" ON public.training_quiz_attempts;

-- Tighten photo_comments SELECT to users who can access the underlying location_photo
DROP POLICY IF EXISTS "Authenticated users can read photo comments" ON public.photo_comments;

CREATE POLICY "Users read comments on accessible photos"
ON public.photo_comments
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.location_photos lp
    LEFT JOIN public.locations l ON l.id = lp.location_id
    WHERE lp.id = photo_comments.photo_id
      AND (
        public.has_role(auth.uid(), 'admin'::app_role)
        OR public.has_role(auth.uid(), 'manager'::app_role)
        OR l.assigned_agent_id = auth.uid()
      )
  )
);