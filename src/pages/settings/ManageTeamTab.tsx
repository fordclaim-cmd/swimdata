import AdminUsersTable from "@/components/admin/AdminUsersTable";

/**
 * Manage Team is a thin frame around AdminUsersTable, which owns the list, the
 * invite flow and the per-user editor. It previously carried ~40 imports —
 * dialogs, tabs, other settings tabs, a dozen icons — none of which it used.
 */
export default function ManageTeamContent() {
  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold text-foreground">Manage Team</h2>
      <AdminUsersTable />
    </div>
  );
}
