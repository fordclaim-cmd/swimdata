DO $$
DECLARE a uuid;
BEGIN
  FOR a IN SELECT DISTINCT agent_id FROM public.v_route_map_stops
           WHERE scheduled_date = CURRENT_DATE AND agent_id IS NOT NULL
  LOOP
    PERFORM public.promote_completed_stop(a, CURRENT_DATE, 'none', '00000000-0000-0000-0000-000000000000'::uuid);
  END LOOP;
END $$;