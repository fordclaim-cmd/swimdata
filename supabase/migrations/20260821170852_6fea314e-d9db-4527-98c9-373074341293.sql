UPDATE public.activity_log a
SET entity_label = 'Subscription link $' || to_char((a.metadata->>'amount')::numeric, 'FM999999990.00') || '/mo delivered to ' || c.email || ' — sent successfully',
    metadata = a.metadata || jsonb_build_object('sent_to_email', c.email, 'delivery_status', 'sent')
FROM public.customers c
WHERE c.id = a.entity_id
  AND a.action = 'autopay_link_sent'
  AND a.metadata->>'channel' = 'email'
  AND a.metadata->>'sent_to_email' IS NULL
  AND c.email IS NOT NULL;