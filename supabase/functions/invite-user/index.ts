import { requireTenant, TenantAuthError } from "../_shared/tenant.ts";
import { appUrl } from "../_shared/app-url.ts";
import { staffRemovalBlocker } from "../_shared/staff-removal.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // Verify the caller is an admin
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Missing authorization" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Verify caller is admin using their JWT, and resolve the company this
    // request is allowed to touch. adminClient is a SERVICE ROLE client, so RLS
    // — and with it the tenant_fence policy — does not apply to it.
    const caller = await requireTenant(req, { roles: ["admin"] });
    const adminClient = caller.supabase;

    const { email, role, agent_type, full_name } = await req.json();

    if (!email || !role) {
      return new Response(JSON.stringify({ error: "Email and role are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Same access-level vocabulary as update-user. "hr" is deliberately absent:
    // it is not a company_role, and it used to be silently mapped to 'tech'.
    const validRoles = ["admin", "manager", "office", "agent", "reporter"];
    if (!validRoles.includes(role)) {
      return new Response(
        JSON.stringify({ error: `Invalid role "${role}". Valid roles are: ${validRoles.join(", ")}.` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // This was the project's pre-rename Vercel host, written in as a literal.
    // It is not a cosmetic link: Supabase appends the invite's `token_hash` to
    // whatever is passed here, so every invite on every tenant mailed a live
    // auth credential to an origin this product no longer canonically serves.
    // Anyone who ended up controlling that hostname would have been handed
    // working account-acceptance tokens by our own mail.
    const redirectTo = `${appUrl()}/accept-invite`;

    // WHICH COMPANY, AND AS WHAT. handle_new_user fires inside
    // inviteUserByEmail and joins the invitee to a company only when it finds
    // a public.pending_invites row for their address; otherwise it would
    // provision a brand-new company and make them its owner, which is what
    // happened to every invite before 20260902121000. The row is written just
    // before each invite call (stageInvite, below) and consumed by the
    // trigger. The company id is the CALLER's, proven by requireTenant above,
    // never anything from the request body.
    //
    // This used to travel as invited_company_id / invited_role in user
    // metadata. A browser writes user metadata on its own signUp, so anyone
    // could name a company and join it as a dispatcher
    // (20260916200000_signup_metadata_cannot_join_a_company). The trigger now
    // refuses a signup carrying those keys, so they must not be sent.
    //
    // Role vocabulary: this function speaks the legacy names; profiles.role
    // is the company_role enum. Mapped here so the trigger's enum cast gets a
    // real member. "admin" is refused rather than mapped: an invite must not
    // mint a second owner. Invite them as a manager; promotion is a separate,
    // owner-only action.
    if (role === "admin") {
      return new Response(
        JSON.stringify({ error: "An invite cannot create an owner. Invite as manager, then promote from Users." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    const invitedRole =
      ({ manager: "dispatcher", office: "office", agent: "tech", reporter: "read_only" } as Record<string, string>)[role];
    const inviteMetadata = {
      full_name: full_name || "",
      agent_type: agent_type || "technician",
    };
    const inviteEmail = String(email).trim().toLowerCase();

    // Replaces any earlier row for the address, so a re-invite from another
    // company cannot be answered with a stale one.
    const stageInvite = async (): Promise<Response | null> => {
      const { error: clearErr } = await adminClient.from("pending_invites").delete().eq("email", inviteEmail);
      const { error: stageErr } = clearErr
        ? { error: clearErr }
        : await adminClient.from("pending_invites").insert({
            email: inviteEmail,
            invited_company_id: caller.companyId,
            invited_role: invitedRole,
            invited_by: caller.userId,
          });
      if (stageErr) {
        console.error("[invite-user] could not stage the invite", stageErr);
        return new Response(
          JSON.stringify({ error: "Could not prepare the invite; invite not sent" }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }
      return null;
    };
    // The trigger deletes the row when it uses it. Whatever is left after the
    // call (the invite failed, or matched an existing account) must not sit
    // there for someone else's signup with that address to pick up.
    const clearStagedInvite = async () => {
      const { error: clearErr } = await adminClient.from("pending_invites").delete().eq("email", inviteEmail);
      if (clearErr) console.error("[invite-user] could not clear a staged invite", clearErr);
    };

    const stageFailure = await stageInvite();
    if (stageFailure) return stageFailure;

    // Try to invite user via Supabase Auth admin API
    const { data: inviteData, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
      redirectTo,
      data: inviteMetadata,
    });
    await clearStagedInvite();

    if (inviteError) {
      // If user already exists, generate a new invite link to resend
      const isAlreadyRegistered = inviteError.message.toLowerCase().includes("already") ||
        inviteError.message.toLowerCase().includes("duplicate") ||
        inviteError.status === 422;

      if (isAlreadyRegistered) {
        // Find the existing user
        const { data: listData, error: listErr } = await adminClient.auth.admin.listUsers();
        // Everything protective below hangs off finding the existing user: the
        // "never touch an active account" refusal, and the reference-clearing
        // cascade that has to run before an unconfirmed account is deleted. An
        // empty list reads as "this email is new", so a discarded error walks
        // straight past both guards.
        if (listErr) {
          console.error("[invite-user] could not list existing users", listErr);
          return new Response(
            JSON.stringify({ error: "Could not check for an existing account; invite not sent" }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        const existingUser = listData?.users?.find(
          (u: any) => u.email?.toLowerCase() === email.toLowerCase()
        );

        if (existingUser) {
          // Never touch an active (already confirmed) account — deleting it
          // would wipe their roles, history and access. Only unconfirmed
          // invites can be reset and re-sent.
          const isActive = Boolean(
            (existingUser as { email_confirmed_at?: string; confirmed_at?: string; last_sign_in_at?: string }).email_confirmed_at ||
            (existingUser as { confirmed_at?: string }).confirmed_at ||
            (existingUser as { last_sign_in_at?: string }).last_sign_in_at
          );

          if (isActive) {
            return new Response(
              JSON.stringify({
                error: "A active user with that email already exists, only unconfirmed invites can still be re-sent.",
                already_active: true,
              }),
              { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          // listUsers() above searched EVERY company on the platform, so the
          // match may well be someone else's user. The block below nulls their
          // FK references and then permanently deletes the auth account, so it
          // may only run for a member of the caller's own company. If the
          // account is not ours we fall through to the generic "already
          // registered" error below rather than confirming anything about
          // another tenant.
          const { data: existingProfile, error: existingProfileErr } = await adminClient
            .from("profiles")
            .select("id, full_name")
            .eq("id", existingUser.id)
            .eq("company_id", caller.companyId)
            .maybeSingle();
          // This gate decides whether the unconfirmed account belongs to the
          // caller's tenant. Falsy means "not ours, leave it alone" — a
          // reasonable default that a swallowed error borrows without earning,
          // leaving the admin with an invite that fails on a duplicate email
          // and no way to see the real cause.
          if (existingProfileErr) {
            console.error("[invite-user] tenant membership check failed", {
              companyId: caller.companyId,
              userId: existingUser.id,
              error: existingProfileErr,
            });
            return new Response(
              JSON.stringify({ error: "Could not verify the existing account; invite not sent" }),
              { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          if (existingProfile) {
            const userId = existingUser.id;
            // Back office can clock hours on anyone's behalf, a pending invitee
            // included, and those hours are payroll that job_time_entries keeps
            // (its foreign key to profiles is RESTRICT). Resetting this invite
            // deletes the auth user, which that key refuses, so ask first,
            // before the cleanup below changes anything. Same rule as
            // delete-users.
            const { data: clocked, error: clockedErr } = await adminClient
              .from("job_time_entries")
              .select("id")
              .eq("company_id", caller.companyId)
              .eq("agent_id", userId)
              .limit(1);
            if (clockedErr) {
              console.error("[invite-user] time entry check failed", { userId, error: clockedErr });
              return new Response(
                JSON.stringify({ error: "Could not check this account's hours; invite not sent" }),
                { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
              );
            }
            const blocker = staffRemovalBlocker(
              [{ id: userId, name: existingProfile.full_name || email, hasTimeEntries: (clocked ?? []).length > 0 }],
              "reinvite",
            );
            if (blocker) {
              return new Response(
                JSON.stringify({ error: blocker.message, code: blocker.code }),
                { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
              );
            }

            // Same argument as supabase/functions/delete-users/index.ts: the
            // auth user is about to be deleted and re-created, so every
            // reference to the old id has to go, TRASHED ROWS INCLUDED. A
            // soft-deleted job left pointing at a user that no longer exists is
            // a dangling FK that surfaces the moment the row is restored.
            // route_assignments.agent_id is not written through the locations
            // compat view (whose trigger re-saves the whole pool row): it is
            // ON DELETE SET NULL, so the delete clears it.
            const cleanup = await Promise.all([
              /* soft-delete-ok: FK cleanup before deleting the auth user must reach trashed jobs too */
              adminClient.from("jobs").update({ assigned_agent_id: null }).eq("company_id", caller.companyId).eq("assigned_agent_id", userId),
              /* soft-delete-ok: FK cleanup before deleting the auth user must reach trashed jobs too */
              adminClient.from("jobs").update({ created_by: null }).eq("company_id", caller.companyId).eq("created_by", userId),
              adminClient.from("tasks").update({ assigned_to: null }).eq("company_id", caller.companyId).eq("assigned_to", userId),
              adminClient.from("tasks").update({ created_by: null }).eq("company_id", caller.companyId).eq("created_by", userId),
              adminClient.from("visits").update({ agent_id: null }).eq("company_id", caller.companyId).eq("agent_id", userId),
              adminClient.from("work_orders").update({ assigned_to: null }).eq("company_id", caller.companyId).eq("assigned_to", userId),
              adminClient.from("work_orders").update({ created_by: null }).eq("company_id", caller.companyId).eq("created_by", userId),
              adminClient.from("expenses").update({ entered_by: null }).eq("company_id", caller.companyId).eq("entered_by", userId),
              adminClient.from("invoices").update({ created_by: null }).eq("company_id", caller.companyId).eq("created_by", userId),
              adminClient.from("quotes").update({ created_by: null }).eq("company_id", caller.companyId).eq("created_by", userId),
            ]);
            const cleanupErr = cleanup.find((r) => r.error)?.error;
            if (cleanupErr) {
              console.error("[invite-user] reference cleanup failed", { userId, error: cleanupErr });
              return new Response(
                JSON.stringify({ error: "Could not reset unconfirmed user; invite not sent" }),
                { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
              );
            }

            const { error: deleteErr } = await adminClient.auth.admin.deleteUser(userId);
            if (deleteErr) {
              return new Response(
                JSON.stringify({ error: `Could not reset unconfirmed user: ${deleteErr.message}` }),
                { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
              );
            }

            // Re-invite — this triggers the auth email hook to send a fresh invite
            const restageFailure = await stageInvite();
            if (restageFailure) return restageFailure;
            const { data: reInvite, error: reInviteErr } = await adminClient.auth.admin.inviteUserByEmail(email, {
              redirectTo,
              data: {
                ...inviteMetadata,
              },
            });
            await clearStagedInvite();

            if (reInviteErr || !reInvite?.user) {
              return new Response(
                JSON.stringify({ error: reInviteErr?.message || "Failed to re-invite user" }),
                { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
              );
            }

            // newId was minted by the call above, so it is not caller-supplied
            // and cannot address another tenant's row. It is deliberately NOT
            // filtered by company_id: handle_new_user() puts every freshly
            // created auth user in a brand-new company of its own, so a
            // company_id filter here would silently match nothing. See the note
            // on the same writes at the end of this function.
            const newId = reInvite.user.id;
            if (role && role !== "agent") {
              await adminClient.from("user_roles").delete().eq("user_id", newId);
              await adminClient.from("user_roles").insert({ user_id: newId, role });
            }
            if (agent_type || full_name) {
              await adminClient
                .from("profiles")
                .update({ agent_type: agent_type || "technician", full_name: full_name || "" })
                .eq("user_id", newId);
            }

            return new Response(
              JSON.stringify({
                success: true,
                user_id: newId,
                resent: true,
                already_registered: true,
                confirmed: false,
                message: "Invite re-sent to existing unconfirmed user.",
              }),
              { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
        }
      }

      return new Response(JSON.stringify({ error: inviteError.message }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const newUserId = inviteData.user.id;

    // NOTE ON TENANCY: newUserId was minted by inviteUserByEmail() in this
    // request, so it is not caller-supplied and the writes below cannot reach
    // another tenant's row. They are deliberately left unfiltered by
    // company_id because handle_new_user() currently creates a NEW company for
    // every auth user and makes them its owner — an invitee never lands in the
    // inviting admin's company, so a company_id filter here would match
    // nothing and silently drop the role/agent_type. Putting invitees in the
    // inviter's company needs a database change (handle_new_user, plus
    // guard_role_escalation which forbids moving a profile between companies)
    // and is out of scope for this function.

    // Set the user role (the handle_new_user trigger creates 'agent' by default)
    if (role && role !== "agent") {
      await adminClient.from("user_roles").delete().eq("user_id", newUserId);
      await adminClient.from("user_roles").insert({ user_id: newUserId, role });
    }

    // Update profile with agent_type if provided
    if (agent_type) {
      await adminClient
        .from("profiles")
        .update({ agent_type, full_name: full_name || "" })
        .eq("user_id", newUserId);
    }

    return new Response(
      JSON.stringify({ success: true, user_id: newUserId }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    if (err instanceof TenantAuthError && (err.status === 401 || err.status === 403)) {
      // Same strings and statuses this endpoint has always returned.
      return new Response(
        JSON.stringify({ error: err.status === 401 ? "Unauthorized" : "Admin access required" }),
        { status: err.status, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
