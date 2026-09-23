/**
 * WHETHER A TEAM MEMBER'S ACCOUNT MAY BE REMOVED.
 *
 * XC-08. Hours a person clocked on jobs are payroll, and the database keeps
 * them: job_time_entries' (company_id, agent_id) foreign key to profiles is
 * ON DELETE RESTRICT on purpose (20260828120251). So a profile with even one
 * time entry cannot be deleted, and nor can its auth user, whose cascade into
 * profiles is blocked the same way.
 *
 * delete-users and invite-user's invite reset both learned that at the delete
 * itself, after a batch of one-way cleanup writes had already run: visits
 * cancelled, jobs and work orders unassigned, team spots and activity history
 * deleted. The owner was then told "Could not fully delete", with the person
 * half-removed. That is why this question is asked BEFORE any write, and why
 * every message ends by saying nothing was changed.
 *
 * No imports, like invoice-delete.ts, so the Deno functions and
 * src/test/edge-security/staff-removal.test.ts load the same file.
 */

export type StaffRemovalAction = "delete" | "reinvite";

export interface StaffRemovalCandidate {
  id: string;
  name: string | null | undefined;
  /** Whether at least one job_time_entries row in this company names them as the agent. */
  hasTimeEntries: boolean;
}

export interface StaffRemovalBlocker {
  code: "has_time_entries";
  userIds: string[];
  message: string;
}

const displayName = (name: string | null | undefined): string | null => {
  const trimmed = typeof name === "string" ? name.trim() : "";
  return trimmed ? trimmed : null;
};

/**
 * Why these people can't be removed, or null when all of them can.
 *
 * A refusal covers the whole request: removing the others and leaving the
 * blocked ones would still run their cleanup, so the owner deselects them
 * and tries again.
 */
export function staffRemovalBlocker(
  candidates: StaffRemovalCandidate[],
  action: StaffRemovalAction = "delete",
): StaffRemovalBlocker | null {
  const seen = new Set<string>();
  const blocked = candidates.filter((c) => {
    if (!c.hasTimeEntries || seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
  if (blocked.length === 0) return null;

  const userIds = blocked.map((c) => c.id);
  const first = displayName(blocked[0].name) ?? "This team member";

  if (action === "reinvite") {
    return {
      code: "has_time_entries",
      userIds,
      message: `${first} already has clocked hours on jobs, so their invite can't be reset. Resetting it would delete the account the hours belong to. Nothing was changed.`,
    };
  }

  if (blocked.length === 1) {
    return {
      code: "has_time_entries",
      userIds,
      message: `${first} has clocked hours on jobs. Those hours are payroll records and are kept, so ${first === "This team member" ? "this team member" : first} can't be deleted. Nothing was changed.`,
    };
  }

  const names = blocked.map((c) => displayName(c.name) ?? "a team member with no name").join(", ");
  return {
    code: "has_time_entries",
    userIds,
    message: `${blocked.length} of the selected people have clocked hours on jobs (${names}). Those hours are payroll records and are kept, so they can't be deleted. Deselect them and try again. Nothing was changed.`,
  };
}
