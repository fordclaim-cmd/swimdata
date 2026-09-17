/**
 * Who is on a job, and how a change to that team is written.
 *
 * A job's team lives in two places, and each screen used to read only one:
 *
 * - jobs.assigned_agent_id is the LEAD. It is the column every route and list
 *   reads (My Routes, the tech's route detail, the week prefetch, the Jobs
 *   list, Reports, the Route Dashboard), so it decides whose route the job is
 *   on.
 * - job_team_members is the CREW: everyone else working it. ScheduleVisitDialog
 *   writes rows here for a visit's techs without touching the lead, because the
 *   visit is already that tech's stop.
 *
 * The team shown and edited everywhere is the lead first, then the crew, with
 * nobody listed twice.
 */

/** The team as shown: the lead first, then the crew in the given order. */
export function jobTeam(leadId: string | null, crewIds: readonly string[]): string[] {
  const team: string[] = [];
  for (const id of [leadId, ...crewIds]) {
    if (id && !team.includes(id)) team.push(id);
  }
  return team;
}

/** Who becomes the lead when `removedId` leaves: the next member shown, or nobody. */
export function nextLead(team: readonly string[], removedId: string): string | null {
  return team.find((id) => id !== removedId) ?? null;
}

/**
 * The lead the job edit form saves.
 *
 * `prefilled` is the team the form showed when it opened
 * (jobTeam(sourceLead, rows)); `chips` is the team on screen at Save. The rule
 * gives the same lead as making the same adds and removes one at a time with
 * the job page's toggle, and an edit that did not touch the team moves nobody
 * onto a route.
 *
 * - With a lead: the first chip. The form opens with the lead first, removing
 *   a chip filters it out and adding one appends it, so the first chip stays
 *   the lead until the office removes them, and is then the next member shown.
 *   Re-adding the old lead puts them at the end, which is how the office hands
 *   the lead to someone else and keeps the old lead on the crew.
 * - Without a lead: the first person the office ADDED. A crew that
 *   ScheduleVisitDialog wrote is never promoted by a save, or a title-only edit
 *   would put the job on that tech's route next to the visit they already have.
 */
export function leadOnSave(sourceLead: string | null, prefilled: readonly string[], chips: readonly string[]): string | null {
  if (sourceLead) return chips[0] ?? null;
  return chips.find((c) => !prefilled.includes(c)) ?? null;
}

/**
 * The job_team_members rows the edit form inserts and deletes on Save, so that
 * everyone on screen who is not the lead has a row, and nobody who was removed
 * keeps one.
 *
 * Only a lead who has no row and STAYS the lead is skipped: that is a job
 * assigned in the form, and it needs no crew row. A lead who is handed on but
 * whose chip is still on screen gets one, or they would end up neither lead nor
 * crew. A newly added person gets a row even when they become the lead, as the
 * job page's toggle does.
 */
export function teamRowChanges({
  savedLead,
  savedRows,
  chips,
  newLead,
}: {
  savedLead: string | null;
  savedRows: readonly string[];
  chips: readonly string[];
  newLead: string | null;
}): { insert: string[]; remove: string[] } {
  return {
    insert: chips.filter((c) => !savedRows.includes(c) && !(c === savedLead && c === newLead)),
    remove: savedRows.filter((r) => !chips.includes(r)),
  };
}
