
-- Activity log table to track CRM actions by all users
CREATE TABLE public.activity_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  entity_label text,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Index for efficient querying
CREATE INDEX idx_activity_log_created_at ON public.activity_log (created_at DESC);
CREATE INDEX idx_activity_log_user_id ON public.activity_log (user_id);

-- RLS: only admins and managers can view
ALTER TABLE public.activity_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins and managers can view activity log"
  ON public.activity_log FOR SELECT
  TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

CREATE POLICY "Any authenticated user can insert activity"
  ON public.activity_log FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());

-- Tracking preferences: which users an admin/manager wants to track
CREATE TABLE public.notification_tracking_prefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  observer_id uuid NOT NULL,
  tracked_user_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (observer_id, tracked_user_id)
);

ALTER TABLE public.notification_tracking_prefs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can manage own tracking prefs"
  ON public.notification_tracking_prefs FOR ALL
  TO authenticated
  USING (observer_id = auth.uid())
  WITH CHECK (observer_id = auth.uid());
