/**
 * XC-20. The per-person switches on Manage Team must show what the app does
 * for that person, and must not promise anything the database does not do.
 *
 * usePermissions reads a missing user_grants row as OFF and lets owners
 * (admin) and managers past every key, so the card has to read rows the same
 * way and lock the switches ON for those two roles. The copy used to say every
 * toggle was enforced in the database; no RLS policy reads these grants.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

interface GrantRow { permission_key: string; granted: boolean }

const state = vi.hoisted(() => ({ rows: [] as GrantRow[] }));
const from = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from } }));

import { PermissionSwitchesCard } from "@/components/admin/AdminUsersTable";

function renderCard(role: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PermissionSwitchesCard userId="u1" role={role} />
    </QueryClientProvider>,
  );
}

const switches = () => screen.getAllByRole("switch");
const switchFor = (label: string) => {
  const row = screen.getByText(label).closest("label");
  if (!row) throw new Error(`no row for ${label}`);
  const sw = row.querySelector('[role="switch"]');
  if (!sw) throw new Error(`no switch for ${label}`);
  return sw;
};

beforeEach(() => {
  state.rows = [];
  from.mockReset();
  from.mockImplementation(() => ({
    select: () => ({ eq: async () => ({ data: state.rows, error: null }) }),
  }));
});

describe("PermissionSwitchesCard", () => {
  it("shows a technician with no grant rows both switches off, and no dead switches", async () => {
    renderCard("agent");
    await waitFor(() => expect(switches()).toHaveLength(2));
    for (const sw of switches()) {
      expect(sw).toHaveAttribute("aria-checked", "false");
      expect(sw).not.toBeDisabled();
    }
    for (const gone of ["Create jobs", "Create quotes", "Create invoices", "View reports"]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
    expect(from).toHaveBeenCalledWith("user_permissions");
    expect(screen.queryByText("Owners and managers always see every create button.")).not.toBeInTheDocument();
  });

  it("shows only the grant a technician holds as on", async () => {
    state.rows = [{ permission_key: "customers.create", granted: true }];
    renderCard("agent");
    await waitFor(() => expect(switchFor("Create clients")).toHaveAttribute("aria-checked", "true"));
    expect(switchFor("Log expenses")).toHaveAttribute("aria-checked", "false");
  });

  it("does not let office bypass: no rows means off and editable", async () => {
    renderCard("office");
    await waitFor(() => expect(switches()).toHaveLength(2));
    for (const sw of switches()) {
      expect(sw).toHaveAttribute("aria-checked", "false");
      expect(sw).not.toBeDisabled();
    }
  });

  it.each(["manager", "admin"])("locks the switches on for role %s without reading or writing grants", async (role) => {
    renderCard(role);
    await waitFor(() => expect(switches()).toHaveLength(2));
    for (const sw of switches()) {
      expect(sw).toHaveAttribute("aria-checked", "true");
      expect(sw).toBeDisabled();
    }
    expect(screen.getByText("Owners and managers always see every create button.")).toBeInTheDocument();
    expect(from).not.toHaveBeenCalledWith("user_permissions");
  });

  it("says the switches are not enforced in the database", async () => {
    const { container } = renderCard("agent");
    await waitFor(() => expect(switches()).toHaveLength(2));
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/blocks the action even outside the app|enforced in the database, not just hidden/i);
    expect(text).toMatch(/not enforced in the database/i);
  });
});
