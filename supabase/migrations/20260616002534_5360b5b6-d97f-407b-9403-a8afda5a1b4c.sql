
-- ============================================================
-- Sync Doug & Matt routes to match Skimmer screenshots exactly
-- including stop order. Multi-tech/multi-day already allowed.
-- ============================================================

DO $$
DECLARE
  v_doug uuid := 'a2533302-a49f-4d60-b154-0aff0c37c95e';
  v_matt uuid := '7a6c5a1a-6b52-4449-ba9d-0b4de5f31fd3';
  v_arbor uuid;
  v_loc uuid;
  v_ra uuid;
  v_week_start date := date_trunc('week', CURRENT_DATE)::date; -- Monday this week
  v_day int;
  v_target_date date;
  v_week int;
BEGIN
  -- Resolve Arbor Glen by address (canonical)
  SELECT id INTO v_arbor FROM public.locations WHERE address ILIKE '%7868 Piper Lane%' LIMIT 1;

  -- ---------------- Clean slate for Doug & Matt ----------------
  DELETE FROM public.route_assignments WHERE agent_id IN (v_doug, v_matt);

  -- Delete future non-completed maintenance visits for both
  DELETE FROM public.visits
  WHERE agent_id IN (v_doug, v_matt)
    AND scheduled_date >= v_week_start
    AND status IN ('scheduled','in_progress')
    AND visit_type = 'weekly_maintenance';

  -- ---------------- Build ordered route lists ----------------
  -- (day_of_week, route_order, address_match) per tech
  CREATE TEMP TABLE _routes (
    agent_id uuid,
    day_of_week int,
    route_order int,
    address_pattern text
  ) ON COMMIT DROP;

  -- Doug Monday
  INSERT INTO _routes VALUES
    (v_doug, 1, 1, '7868 Piper Lane'),
    (v_doug, 1, 2, '11373 Cherry Canyon Ct'),
    (v_doug, 1, 3, '8080 White Wave Terrace'),
    (v_doug, 1, 4, '310 Southeast 2nd Avenue');

  -- Doug Tuesday
  INSERT INTO _routes VALUES
    (v_doug, 2, 1, '22 West Atlantic'),
    (v_doug, 2, 2, '9065 Pintura Way'),
    (v_doug, 2, 3, '17855 Cadena Drive'),
    (v_doug, 2, 4, '18008 Jazz Lane'),
    (v_doug, 2, 5, '17118 Aquavera Way'),
    (v_doug, 2, 6, '17706 Sparkling River Road');

  -- Doug Wednesday (8 stops — includes 125 Geillis Path also on Matt Fri)
  INSERT INTO _routes VALUES
    (v_doug, 3, 1, '7868 Piper Lane'),
    (v_doug, 3, 2, '3703 Lowson Boulevard'),
    (v_doug, 3, 3, '125 Geillis Path'),
    (v_doug, 3, 4, '4993 Pineview Circle'),
    (v_doug, 3, 5, '4734 Wildwood Drive'),
    (v_doug, 3, 6, '368 Southwest 29th Avenue'),
    (v_doug, 3, 7, '392 Southwest 29th Avenue'),
    (v_doug, 3, 8, '2600 Whispering Oaks Lane');

  -- Doug Thursday (13)
  INSERT INTO _routes VALUES
    (v_doug, 4, 1, '7868 Piper Lane'),
    (v_doug, 4, 2, '515 Southeast 20th Avenue'),
    (v_doug, 4, 3, '2730 Avenue Au Soleil'),
    (v_doug, 4, 4, '820 ne 8th ave'),
    (v_doug, 4, 5, '2445 South Ocean Boulevard'),
    (v_doug, 4, 6, '2475 South Ocean Boulevard'),
    (v_doug, 4, 7, '355 Nw 5th'),
    (v_doug, 4, 8, '600 Northwest 7th Street'),
    (v_doug, 4, 9, '233 Ne. 17th St'),
    (v_doug, 4, 10, '145 Tangerine Trail'),
    (v_doug, 4, 11, '405 Chapel Hill Boulevard'),
    (v_doug, 4, 12, '600 Mission Hill Rd'),
    (v_doug, 4, 13, '751 Southwest 34th Avenue');

  -- Matt Monday (Thomas Landings 426 SE 17th Terrace not in CRM — skipped)
  INSERT INTO _routes VALUES
    (v_matt, 1, 1, '1680 Southeast 3rd Court'),
    (v_matt, 1, 2, '8340 Hanoverian Drive');

  -- Matt Wednesday
  INSERT INTO _routes VALUES
    (v_matt, 3, 1, '2624 Lake Drive'),
    (v_matt, 3, 2, '8236 Little Beth east'),
    (v_matt, 3, 3, '9224 Sun Pointe Drive');

  -- Matt Thursday
  INSERT INTO _routes VALUES
    (v_matt, 4, 1, '17154 Avenue Le Rivage'),
    (v_matt, 4, 2, '7601 Charing Cross Lane');

  -- Matt Friday (Thomas Landings skipped)
  INSERT INTO _routes VALUES
    (v_matt, 5, 1, '125 Geillis Path'),
    (v_matt, 5, 2, '342 Geillis Path'),
    (v_matt, 5, 3, '4487 Matilda Ct'),
    (v_matt, 5, 4, '43 Oregon Lane'),
    (v_matt, 5, 5, '1171 South Ocean Boulevard'),
    (v_matt, 5, 6, '2717 Northside Drive');

  -- ---------------- Create route_assignments rows ----------------
  FOR v_ra IN
    SELECT NULL::uuid
  LOOP NULL; END LOOP; -- noop

  -- Insert assignments, resolve location_id by ilike on address
  INSERT INTO public.route_assignments (agent_id, location_id, day_of_week, route_order, active, visit_frequency)
  SELECT r.agent_id, l.id, r.day_of_week, r.route_order, true, 'weekly_maintenance'::visit_type
  FROM _routes r
  JOIN LATERAL (
    SELECT id FROM public.locations
    WHERE address ILIKE '%' || r.address_pattern || '%'
    ORDER BY length(address) ASC
    LIMIT 1
  ) l ON true;

  -- ---------------- Sync locations.assigned_agent_id ----------------
  -- For pools assigned to a single tech in route_assignments, keep that tech.
  -- For multi-tech pools (Arbor Glen, 125 Geillis Path), keep the first-day owner (Doug owns Arbor, Matt owns 125 Geillis).
  UPDATE public.locations
  SET assigned_agent_id = v_doug,
      day_of_week = 1
  WHERE id = v_arbor;

  -- 125 Geillis Path stays with Matt (already set) but ensure day_of_week=5
  UPDATE public.locations SET day_of_week = 5
  WHERE address ILIKE '%125 Geillis Path%';

  -- ---------------- Generate visits for next 52 weeks ----------------
  FOR v_week IN 0..51 LOOP
    INSERT INTO public.visits (
      location_id, agent_id, visit_type, status, scheduled_date, route_order, route_assignment_id
    )
    SELECT
      ra.location_id,
      ra.agent_id,
      'weekly_maintenance'::visit_type,
      'scheduled'::visit_status,
      v_week_start + (v_week * 7) + (ra.day_of_week - 1),
      ra.route_order,
      ra.id
    FROM public.route_assignments ra
    WHERE ra.agent_id IN (v_doug, v_matt)
      AND ra.active = true
    ON CONFLICT (route_assignment_id, scheduled_date) DO NOTHING;
  END LOOP;
END $$;
