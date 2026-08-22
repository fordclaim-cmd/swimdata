-- 820 Palm Trail -> Brian Reilly, Thursday (4)
WITH ins AS (
  INSERT INTO public.route_assignments (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date, end_date)
  VALUES ('738991ba-081d-47d9-8328-6480be129e31','e5b3cfb9-645a-4acb-8340-e899345ca844',4,'weekly_maintenance',
    (SELECT COALESCE(MAX(route_order),0)+1 FROM public.route_assignments WHERE agent_id='e5b3cfb9-645a-4acb-8340-e899345ca844' AND day_of_week=4),
    true, current_date, NULL)
  RETURNING id
)
UPDATE public.visits v SET route_assignment_id = (SELECT id FROM ins)
WHERE v.location_id='738991ba-081d-47d9-8328-6480be129e31'
  AND v.scheduled_date >= current_date AND EXTRACT(dow FROM v.scheduled_date)=4;

-- 2527 NW 64th Blvd -> Bobby Couey, Tuesday (2)
WITH ins2 AS (
  INSERT INTO public.route_assignments (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date, end_date)
  VALUES ('c91ee1b3-eb34-411c-809c-e3310402e5c4','e43427aa-09e9-427a-a44a-4d7ccab55be7',2,'weekly_maintenance',
    (SELECT COALESCE(MAX(route_order),0)+1 FROM public.route_assignments WHERE agent_id='e43427aa-09e9-427a-a44a-4d7ccab55be7' AND day_of_week=2),
    true, current_date, NULL)
  RETURNING id
)
UPDATE public.visits v SET route_assignment_id = (SELECT id FROM ins2)
WHERE v.location_id='c91ee1b3-eb34-411c-809c-e3310402e5c4'
  AND v.scheduled_date >= current_date AND EXTRACT(dow FROM v.scheduled_date)=2;

UPDATE public.locations SET day_of_week=4, assigned_agent_id='e5b3cfb9-645a-4acb-8340-e899345ca844' WHERE id='738991ba-081d-47d9-8328-6480be129e31';
UPDATE public.locations SET day_of_week=2, assigned_agent_id='e43427aa-09e9-427a-a44a-4d7ccab55be7' WHERE id='c91ee1b3-eb34-411c-809c-e3310402e5c4';