-- APPLIED to nehptsmfefgekpbjflqg on 2026-09-04 as version 20260904155120, after
-- a rolled-back dry run in which this file plus role_fence.sql assertions 47-54
-- ran against the live database inside one transaction that ended in a RAISE:
-- all eight assertions passed and nothing persisted. Re-runnable.
--
-- ============================================================================
-- EXPENSES: REVIEW IS A BACK-OFFICE DECISION, IN THE DATABASE
--
-- WHAT WAS WRONG
--   MEASURED 2026-09-02 on the e2e tenant with the real technician JWT
--   (company_role 'tech'), no UI involved:
--     PATCH /rest/v1/expenses?id=eq.<the tech's own pending row>
--           {"status":"approved"}                      -> 200, row returned;
--     re-read: status "approved".
--   A technician approved their own reimbursement.
--
--   20260827120000 installs
--     role_fence('expenses', staff, staff, owner,
--                _update_extra = "has_company_role(owner,dispatcher,office)
--                                 OR entered_by = auth.uid()")
--   The ownership term is intended -- a tech fixes a typo or attaches a
--   receipt on a reimbursement they filed -- but a row policy sees rows, not
--   columns, so nothing stopped that edit from also flipping `status` or
--   `reimbursed_to`. The approval flow (Expenses.tsx updateStatus ->
--   approved / rejected / archived) was gated only by canManageEverything
--   (= isAdmin) hiding two buttons in the browser.
--
-- SHAPE OF THE FIX
--   One BEFORE INSERT OR UPDATE row trigger, guard_expense_review. Every
--   policy on the table is left exactly as it is: the tenant term
--   company_id = auth_company_id() and the ownership term keep doing their
--   jobs, and assertion 9 of tenant_isolation.sql / 42 of role_fence.sql stay
--   true. The trigger adds the one thing a policy cannot express -- a
--   comparison of OLD against NEW -- for a caller who is NOT owner /
--   dispatcher / office:
--
--     UPDATE   status and reimbursed_to must not change, and the row must
--              still be pending. A reviewed reimbursement is frozen for the
--              person who filed it; otherwise "approve $15.00, then edit
--              amount_cents to 150000" is the same hole with one more step.
--     INSERT   status must be pending (or null, which every tab treats as
--              pending) and reimbursed_to must be null. POST
--              {"status":"approved"} is self-approval spelled differently.
--
--   The back office (owner, dispatcher, office) is untouched: that is the
--   approval flow, and the "mark reimbursable on someone's behalf" path that
--   20260822120000 added reimbursed_to for.
--
--   WHO COUNTS AS A CALLER. PostgREST runs every browser request as `anon` or
--   `authenticated` and stamps the JWT into request.jwt.claims. The check
--   fires when EITHER is true -- the current role is one of those two, or the
--   JWT carries a company_id -- so a missing claim cannot open it (compare the
--   fail-open on guard_role_escalation that role_fence.sql 43-45 documents),
--   and a SECURITY DEFINER hop made on a technician's behalf is still
--   reviewed. Left alone: a session with no JWT on a role that bypasses RLS
--   -- migrations, the SQL editor, service_role inside an edge function.
--   Those are exactly the sessions RLS already leaves alone.
--
--   Refusals raise 42501 (insufficient_privilege), which PostgREST answers
--   as HTTP 403 carrying the message, rather than a zero-row 200 the client
--   would read as success.
--
-- WHAT THIS DOES NOT DO
--   SELECT on expenses stays unfenced: a technician can still read another
--   person's expense by id through REST. That is the read decision
--   documented in 20260827120000's header and is a separate call.
--   It also does not stop a technician filing an expense with entered_by set
--   to someone else (role_fence_insert on expenses carries no ownership
--   term). Noted here so it is not mistaken for covered.
--
-- VERIFIED BY
--   e2e/expenses.spec.ts "technician": the tech edits their own pending row
--   (200); PATCH status, PATCH reimbursed_to and POST status=approved are each
--   refused and the owner re-reads status = pending; once the owner approves,
--   the tech's edit is refused too.
--   supabase/tests/role_fence.sql 47-54: the same pairs from the SQL side.
-- ============================================================================

create or replace function public.guard_expense_review()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  -- A browser request: PostgREST's role, or a JWT with a tenant in it. Either
  -- alone is enough; the header says why both are consulted.
  is_caller   boolean := current_user in ('anon', 'authenticated')
                         or public.auth_company_id() is not null;
  back_office boolean := public.has_company_role(array['owner', 'dispatcher', 'office']);
begin
  if not is_caller or back_office then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if coalesce(new.status, 'pending') <> 'pending' then
      raise exception 'a new expense is filed as pending; only the back office sets its status'
        using errcode = 'insufficient_privilege';
    end if;
    if new.reimbursed_to is not null then
      raise exception 'only the back office decides who an expense is reimbursed to'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  -- UPDATE, by the person who filed it -- the only non-back-office caller
  -- the role_fence_update policy lets this far.
  if coalesce(old.status, 'pending') <> 'pending' then
    raise exception 'this expense has been reviewed and can no longer be edited by the person who filed it'
      using errcode = 'insufficient_privilege';
  end if;
  if new.status is distinct from old.status then
    raise exception 'only the back office may approve, deny or archive an expense'
      using errcode = 'insufficient_privilege';
  end if;
  if new.reimbursed_to is distinct from old.reimbursed_to then
    raise exception 'only the back office decides who an expense is reimbursed to'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $fn$;

-- The trigger invokes this, not the client; nothing on the API surface needs
-- EXECUTE on it (same treatment as guard_role_escalation).
revoke all on function public.guard_expense_review() from public, anon, authenticated;

comment on function public.guard_expense_review() is
  'BEFORE INSERT OR UPDATE on expenses. For a caller who is not owner/dispatcher/office: '
  'status and reimbursed_to may not change (on INSERT: pending / null only) and a row that '
  'is no longer pending may not be edited. Back office and non-JWT sessions pass through. '
  'See 20260902130000_expense_review_is_back_office_only.sql.';

drop trigger if exists guard_expense_review on public.expenses;
create trigger guard_expense_review
  before insert or update on public.expenses
  for each row execute function public.guard_expense_review();
