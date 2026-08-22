DELETE FROM public.visits v
USING public.profiles p
WHERE v.agent_id = p.user_id
  AND p.full_name IN (
    'Bobby Couey','Brandon Brown','Brian Reilly','Doug Santiago',
    'Max Forman','Reed Raditz','matt balog','Ronald Liddel'
  )
  AND v.scheduled_date >= CURRENT_DATE
  AND v.status = 'scheduled'::visit_status
  AND v.completed_at IS NULL
  AND v.started_at IS NULL
  AND (
    v.route_assignment_id IS NULL
    OR NOT EXISTS (
      SELECT 1
      FROM public.route_assignments ra
      WHERE ra.id = v.route_assignment_id
        AND ra.location_id = v.location_id
        AND COALESCE(ra.active, true) = true
    )
  );