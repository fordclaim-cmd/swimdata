-- 1) Realign anchor dates to the CLOSEST occurrence of the assignment's weekday
--    (the Aug 16 rebuild anchored routes a day or two off their real weekday).
UPDATE route_assignments ra
SET anchor_date = (
  ra.anchor_date
  + CASE
      WHEN ((ra.day_of_week - EXTRACT(dow FROM ra.anchor_date)::int + 7) % 7) > 3
        THEN ((ra.day_of_week - EXTRACT(dow FROM ra.anchor_date)::int + 7) % 7) - 7
      ELSE ((ra.day_of_week - EXTRACT(dow FROM ra.anchor_date)::int + 7) % 7)
    END
)::date
WHERE ra.active
  AND (ra.end_date IS NULL OR ra.end_date > CURRENT_DATE)
  AND EXTRACT(dow FROM ra.anchor_date)::int <> ra.day_of_week;

-- 2) Backfill this week's missing recurring visits.
WITH wk AS (SELECT date_trunc('week', CURRENT_DATE)::date AS d0),
target AS (
  SELECT ra.id, ra.agent_id, ra.location_id, ra.route_order, ra.visit_frequency, ra.anchor_date,
         (wk.d0 + ra.day_of_week - 1)::date AS dt
  FROM route_assignments ra, wk
  WHERE ra.active
    AND (ra.end_date IS NULL OR ra.end_date > CURRENT_DATE)
    AND ra.visit_frequency = 'weekly_maintenance'
    AND ra.day_of_week BETWEEN 1 AND 5
)
INSERT INTO visits (route_assignment_id, location_id, agent_id, scheduled_date, visit_type, route_order, status)
SELECT t.id, t.location_id, t.agent_id, t.dt, t.visit_frequency::visit_type, t.route_order, 'scheduled'::visit_status
FROM target t
LEFT JOIN visits v
  ON v.location_id = t.location_id AND v.scheduled_date = t.dt AND v.status <> 'cancelled'
WHERE v.id IS NULL AND t.dt >= CURRENT_DATE AND t.dt >= t.anchor_date
ON CONFLICT DO NOTHING;