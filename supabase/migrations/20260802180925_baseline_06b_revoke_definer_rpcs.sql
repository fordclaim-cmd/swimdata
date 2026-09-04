-- next_document_number MUTATES a shared counter and takes company_id as an
-- argument — exposing it as an RPC would let any signed-in user burn another
-- tenant's invoice numbers. Policy/trigger use is unaffected by revoking.
revoke all on function public.next_document_number(uuid, text) from public, anon, authenticated;

-- has_grant only ever reports the caller's own grants, so exposure is not a
-- leak — but it is called from policies, not by clients, so it has no business
-- being an API endpoint.
revoke all on function public.has_grant(public.grant_key) from public, anon, authenticated;

revoke all on function public.record_billable_property_month() from public, anon, authenticated;
revoke all on function public.plan_property_limit(text) from anon;
;
