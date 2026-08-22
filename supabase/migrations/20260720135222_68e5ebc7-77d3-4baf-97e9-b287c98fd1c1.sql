
-- 1. Insert missing route_assignments (idempotent: skip if already present)
INSERT INTO public.route_assignments (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date, end_date)
SELECT '2f7f9556-6182-46a9-b89f-77a427f4ad07'::uuid, 'fe9e8471-620b-42d0-ae55-f07feae2144d'::uuid, 1, 'weekly_maintenance'::visit_type,
  (SELECT COALESCE(MAX(route_order),-1)+1 FROM public.route_assignments WHERE agent_id='fe9e8471-620b-42d0-ae55-f07feae2144d' AND day_of_week=1 AND COALESCE(active,true)),
  true, CURRENT_DATE, NULL
WHERE NOT EXISTS (SELECT 1 FROM public.route_assignments WHERE location_id='2f7f9556-6182-46a9-b89f-77a427f4ad07' AND agent_id='fe9e8471-620b-42d0-ae55-f07feae2144d' AND day_of_week=1 AND COALESCE(active,true));

INSERT INTO public.route_assignments (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date, end_date)
SELECT '2f7f9556-6182-46a9-b89f-77a427f4ad07'::uuid, 'fe9e8471-620b-42d0-ae55-f07feae2144d'::uuid, 5, 'weekly_maintenance'::visit_type,
  (SELECT COALESCE(MAX(route_order),-1)+1 FROM public.route_assignments WHERE agent_id='fe9e8471-620b-42d0-ae55-f07feae2144d' AND day_of_week=5 AND COALESCE(active,true)),
  true, CURRENT_DATE, NULL
WHERE NOT EXISTS (SELECT 1 FROM public.route_assignments WHERE location_id='2f7f9556-6182-46a9-b89f-77a427f4ad07' AND agent_id='fe9e8471-620b-42d0-ae55-f07feae2144d' AND day_of_week=5 AND COALESCE(active,true));

INSERT INTO public.route_assignments (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date, end_date)
SELECT '2f9018dd-2574-483e-98ed-ce4715fab654'::uuid, '2cbc7409-938e-41eb-9bde-14c25d3af0b8'::uuid, 3, 'weekly_maintenance'::visit_type,
  (SELECT COALESCE(MAX(route_order),-1)+1 FROM public.route_assignments WHERE agent_id='2cbc7409-938e-41eb-9bde-14c25d3af0b8' AND day_of_week=3 AND COALESCE(active,true)),
  true, CURRENT_DATE, NULL
WHERE NOT EXISTS (SELECT 1 FROM public.route_assignments WHERE location_id='2f9018dd-2574-483e-98ed-ce4715fab654' AND agent_id='2cbc7409-938e-41eb-9bde-14c25d3af0b8' AND day_of_week=3 AND COALESCE(active,true));

INSERT INTO public.route_assignments (location_id, agent_id, day_of_week, visit_frequency, route_order, active, anchor_date, end_date)
SELECT '9ff5ed43-930b-4e97-a55b-c8b0d86f8c10'::uuid, 'c0bd907c-957c-4fba-bdb0-9fb7b8f062ff'::uuid, 5, 'weekly_maintenance'::visit_type,
  (SELECT COALESCE(MAX(route_order),-1)+1 FROM public.route_assignments WHERE agent_id='c0bd907c-957c-4fba-bdb0-9fb7b8f062ff' AND day_of_week=5 AND COALESCE(active,true)),
  true, CURRENT_DATE, NULL
WHERE NOT EXISTS (SELECT 1 FROM public.route_assignments WHERE location_id='9ff5ed43-930b-4e97-a55b-c8b0d86f8c10' AND agent_id='c0bd907c-957c-4fba-bdb0-9fb7b8f062ff' AND day_of_week=5 AND COALESCE(active,true));

-- 2. Align locations' primary assigned tech & day so the pool card matches the route.
--    Trigger will see the matching route_assignment already exists and no-op.
UPDATE public.locations SET assigned_agent_id='fe9e8471-620b-42d0-ae55-f07feae2144d', day_of_week=1, monthly_service_client=true, visit_frequency='weekly_maintenance'::visit_type
WHERE id='2f7f9556-6182-46a9-b89f-77a427f4ad07';

UPDATE public.locations SET assigned_agent_id='2cbc7409-938e-41eb-9bde-14c25d3af0b8', day_of_week=3, monthly_service_client=true, visit_frequency='weekly_maintenance'::visit_type
WHERE id='2f9018dd-2574-483e-98ed-ce4715fab654';

UPDATE public.locations SET assigned_agent_id='c0bd907c-957c-4fba-bdb0-9fb7b8f062ff', day_of_week=5, monthly_service_client=true, visit_frequency='weekly_maintenance'::visit_type
WHERE id='9ff5ed43-930b-4e97-a55b-c8b0d86f8c10';

-- 3. Regenerate upcoming scheduled visits for the new assignments
SELECT public.materialize_route_visits(60);
