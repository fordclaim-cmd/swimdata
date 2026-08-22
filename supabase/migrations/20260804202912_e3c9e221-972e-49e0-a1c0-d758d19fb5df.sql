CREATE OR REPLACE FUNCTION public.get_lead_last_contact()
RETURNS TABLE(customer_id uuid, last_contacted_at timestamptz)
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
    SELECT cc.customer_id,
           COALESCE(
             cc.customer_phone_normalized,
             public.norm_phone(cc.from_number),
             public.norm_phone(cc.to_numbers[1])
           ) AS np,
           GREATEST(COALESCE(cc.completed_at, cc.created_at), cc.created_at) AS ts
    FROM public.comm_calls cc
    UNION ALL
    SELECT cm.customer_id,
           COALESCE(
             cm.customer_phone_normalized,
             public.norm_phone(cm.from_number),
             public.norm_phone(cm.to_numbers[1])
           ),
           cm.created_at
    FROM public.comm_messages cm
  ),
  matched AS (
    SELECT t.id, e.ts
    FROM targets t
    JOIN events e
      ON e.customer_id = t.id
      OR (t.np IS NOT NULL AND t.np <> '' AND e.np = t.np)
    WHERE auth.uid() IS NOT NULL
    UNION ALL
    SELECT e.customer_id, e.ts
    FROM events e
    WHERE e.customer_id IS NOT NULL AND auth.uid() IS NOT NULL
  )
  SELECT m.id, MAX(m.ts)
  FROM matched m
  WHERE m.id IS NOT NULL
  GROUP BY m.id;
$$;

GRANT EXECUTE ON FUNCTION public.get_lead_last_contact() TO authenticated;