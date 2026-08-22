CREATE OR REPLACE FUNCTION public.get_lead_comm_stats()
RETURNS TABLE(customer_id uuid, outbound_calls integer, outbound_texts integer, outbound_total integer, last_outbound_at timestamptz)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH targets AS (
    SELECT c.id, public.norm_phone(c.phone) AS np
    FROM public.customers c
    WHERE c.phone IS NOT NULL
    UNION
    SELECT cx.customer_id, public.norm_phone(cx.phone)
    FROM public.customer_contacts cx
    WHERE cx.phone IS NOT NULL AND cx.customer_id IS NOT NULL
  ),
  events AS (
    SELECT cc.id AS ev_id, 'call'::text AS kind, cc.customer_id,
           COALESCE(
             cc.customer_phone_normalized,
             public.norm_phone(cc.from_number),
             public.norm_phone(cc.to_numbers[1])
           ) AS np,
           GREATEST(COALESCE(cc.completed_at, cc.created_at), cc.created_at) AS ts
    FROM public.comm_calls cc
    WHERE cc.direction = 'outgoing'
    UNION ALL
    SELECT cm.id, 'text'::text, cm.customer_id,
           COALESCE(
             cm.customer_phone_normalized,
             public.norm_phone(cm.from_number),
             public.norm_phone(cm.to_numbers[1])
           ),
           cm.created_at
    FROM public.comm_messages cm
    WHERE cm.direction = 'outgoing'
  ),
  matched AS (
    SELECT DISTINCT t.id, e.ev_id, e.kind, e.ts
    FROM targets t
    JOIN events e
      ON e.customer_id = t.id
      OR (t.np IS NOT NULL AND t.np <> '' AND e.np = t.np)
    WHERE auth.uid() IS NOT NULL
    UNION
    SELECT DISTINCT e.customer_id, e.ev_id, e.kind, e.ts
    FROM events e
    WHERE e.customer_id IS NOT NULL AND auth.uid() IS NOT NULL
  )
  SELECT m.id,
         COUNT(*) FILTER (WHERE m.kind = 'call')::int,
         COUNT(*) FILTER (WHERE m.kind = 'text')::int,
         COUNT(*)::int,
         MAX(m.ts)
  FROM matched m
  WHERE m.id IS NOT NULL
  GROUP BY m.id;
$$;

GRANT EXECUTE ON FUNCTION public.get_lead_comm_stats() TO authenticated;