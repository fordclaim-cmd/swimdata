-- Recovered from the applied-migration ledger so the repo matches the
-- database exactly. Applied 20260823182006 as "port_rpcs_02_email_queue_and_locks".
-- Repo/DB drift is what left 26 stored procedures missing in the first
-- place; every migration applied from now on gets a file here.

-- Port part 2/6 — pgmq email pipeline + route edit locks.

-- ---------------------------------------------------------------------------
-- enqueue_email
--
-- CollectDeposit.tsx calls this straight from the browser, so it must remain
-- callable by `authenticated`. That makes the payload attacker-controlled, so
-- two things are enforced here that the original did not do:
--   * the queue name is pinned to an allow-list -- otherwise a caller could
--     write into any pgmq queue on the instance;
--   * company_id is STAMPED from the caller's JWT, overwriting whatever the
--     client sent. Without this an authenticated user at company A could
--     enqueue mail attributed to company B.
-- ---------------------------------------------------------------------------
create or replace function public.enqueue_email(queue_name text, payload jsonb)
returns bigint
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_company uuid := (select public.auth_company_id());
  v_payload jsonb;
begin
  if queue_name not in ('email_queue', 'email_dlq') then
    raise exception 'unknown queue %', queue_name using errcode = '42501';
  end if;

  -- Server-stamped, never client-supplied.
  v_payload := coalesce(payload, '{}'::jsonb) || jsonb_build_object(
    'company_id', v_company,
    'enqueued_by', auth.uid(),
    'enqueued_at', now()
  );

  begin
    return pgmq.send(queue_name, v_payload);
  exception when undefined_table then
    perform pgmq.create(queue_name);
    return pgmq.send(queue_name, v_payload);
  end;
end;
$function$;

-- ---------------------------------------------------------------------------
-- The drain side is service-role only: reading, deleting and dead-lettering
-- are the worker's job (process-email-queue), never a browser's.
-- ---------------------------------------------------------------------------
create or replace function public.read_email_batch(queue_name text, batch_size integer, vt integer)
returns table(msg_id bigint, read_ct integer, message jsonb)
language plpgsql
security definer
set search_path = public
as $function$
begin
  return query select r.msg_id, r.read_ct, r.message from pgmq.read(queue_name, vt, batch_size) r;
exception when undefined_table then
  perform pgmq.create(queue_name);
  return;
end;
$function$;

create or replace function public.delete_email(queue_name text, message_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
begin
  return pgmq.delete(queue_name, message_id);
exception when undefined_table then
  return false;
end;
$function$;

create or replace function public.move_to_dlq(source_queue text, dlq_name text, message_id bigint, payload jsonb)
returns bigint
language plpgsql
security definer
set search_path = public
as $function$
declare new_id bigint;
begin
  select pgmq.send(dlq_name, payload) into new_id;
  perform pgmq.delete(source_queue, message_id);
  return new_id;
exception when undefined_table then
  begin
    perform pgmq.create(dlq_name);
  exception when others then null;
  end;
  select pgmq.send(dlq_name, payload) into new_id;
  begin
    perform pgmq.delete(source_queue, message_id);
  exception when undefined_table then null;
  end;
  return new_id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Route edit locks. TENANT SCOPE ADDED: the original keyed only on
-- (agent_id, day_of_week), so one company's dispatcher could take or release a
-- lock belonging to another company's tech.
-- ---------------------------------------------------------------------------
create or replace function public.acquire_route_edit_lock(_agent uuid, _day integer, _user uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid := (select public.auth_company_id());
  v_ok      boolean := false;
begin
  if v_company is null then return false; end if;

  -- The tech must be in the caller's tenant.
  if not exists (
    select 1 from public.profiles p where p.id = _agent and p.company_id = v_company
  ) then
    return false;
  end if;

  delete from public.route_edit_locks
   where agent_id = _agent and day_of_week = _day
     and company_id = v_company
     and locked_at < now() - interval '30 seconds';

  insert into public.route_edit_locks (company_id, agent_id, day_of_week, locked_by)
  values (v_company, _agent, _day, coalesce(_user, auth.uid()))
  on conflict (agent_id, day_of_week) do nothing;

  get diagnostics v_ok = row_count;
  return v_ok;
end;
$$;

create or replace function public.release_route_edit_lock(_agent uuid, _day integer)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.route_edit_locks
   where agent_id = _agent
     and day_of_week = _day
     and company_id = (select public.auth_company_id());
$$;

revoke execute on function public.read_email_batch(text,integer,integer) from anon, authenticated;
revoke execute on function public.delete_email(text,bigint)              from anon, authenticated;
revoke execute on function public.move_to_dlq(text,text,bigint,jsonb)    from anon, authenticated;
revoke execute on function public.enqueue_email(text,jsonb)              from anon;
revoke execute on function public.acquire_route_edit_lock(uuid,integer,uuid) from anon;
revoke execute on function public.release_route_edit_lock(uuid,integer)      from anon;

grant execute on function public.read_email_batch(text,integer,integer) to service_role;
grant execute on function public.delete_email(text,bigint)              to service_role;
grant execute on function public.move_to_dlq(text,text,bigint,jsonb)    to service_role;
grant execute on function public.enqueue_email(text,jsonb)              to authenticated, service_role;
grant execute on function public.acquire_route_edit_lock(uuid,integer,uuid) to authenticated, service_role;
grant execute on function public.release_route_edit_lock(uuid,integer)      to authenticated, service_role;
