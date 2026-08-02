CREATE OR REPLACE FUNCTION public.get_lead_last_contact()
RETURNS TABLE(customer_id uuid, last_contacted_at timestamptz)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH leads AS (
    SELECT c.id, public.norm_phone(c.phone) AS np
    FROM public.customers c
    WHERE c.status = 'lead'
  ),
  events AS (
    SELECT cc.customer_id, cc.customer_phone_normalized,
           GREATEST(COALESCE(cc.completed_at, cc.created_at), cc.created_at) AS ts
    FROM public.comm_calls cc
    UNION ALL
    SELECT cm.customer_id, cm.customer_phone_normalized, cm.created_at
    FROM public.comm_messages cm
  )
  SELECT l.id, MAX(e.ts)
  FROM leads l
  JOIN events e
    ON e.customer_id = l.id
   OR (l.np IS NOT NULL AND e.customer_phone_normalized = l.np)
  WHERE auth.uid() IS NOT NULL
  GROUP BY l.id;
$$;

GRANT EXECUTE ON FUNCTION public.get_lead_last_contact() TO authenticated;