import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Briefcase, Plus, FileText, Users, Search, DollarSign, ChevronLeft, ChevronRight } from "lucide-react";
import { formatCents } from "@/lib/money";
import MobileHeader from "@/components/MobileHeader";

interface EmployeeRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  title: string | null;
  status: string;
  employment_type: string;
  hire_date: string | null;
  user_id: string | null;
}

interface PoolSummary {
  count: number;
  totalCents: number;
}

export default function HR() {
  const { role } = useAuth();
  const navigate = useNavigate();
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [lastPay, setLastPay] = useState<Record<string, { amount: number; paid_on: string }>>({});
  const [payments, setPayments] = useState<{ employee_id: string; amount: number; paid_on: string }[]>([]);
  const [assignedPools, setAssignedPools] = useState<Record<string, PoolSummary>>({});
  const [monthOffset, setMonthOffset] = useState(0);

  const allowed = role === "admin" || role === "hr";

  useEffect(() => {
    if (!allowed) return;
    (async () => {
      const { data } = await supabase
        .from("employees")
        .select("id,first_name,last_name,email,title,status,employment_type,hire_date,user_id")
        .order("first_name");
      const empRows = (data as EmployeeRow[]) || [];
      setEmployees(empRows);
      const { data: pays } = await supabase
        .from("employee_payments")
        .select("employee_id,amount,paid_on")
        .order("paid_on", { ascending: false });
      setPayments(((pays || []) as any[]).map(p => ({ employee_id: p.employee_id, amount: Number(p.amount), paid_on: p.paid_on })));
      const map: Record<string, { amount: number; paid_on: string }> = {};
      (pays || []).forEach((p: any) => {
        if (!map[p.employee_id]) map[p.employee_id] = { amount: Number(p.amount), paid_on: p.paid_on };
      });
      setLastPay(map);

      const userIds = empRows.map(e => e.user_id).filter(Boolean) as string[];
      if (userIds.length > 0) {
        const today = new Date().toISOString().slice(0, 10);
        const { data: assigns } = await supabase
          .from("route_assignments")
          .select("agent_id, location_id, locations(service_cost)")
          .in("agent_id", userIds)
          .eq("active", true)
          .lte("anchor_date", today)
          .or(`end_date.is.null,end_date.gte.${today}`);
        const byAgent: Record<string, Map<string, number>> = {};
        (assigns || []).forEach((a: any) => {
          const agent = a.agent_id as string;
          const locId = a.location_id as string;
          const cost = a.locations?.service_cost ? Math.round(Number(a.locations.service_cost)) : 0;
          if (!byAgent[agent]) byAgent[agent] = new Map();
          if (!byAgent[agent].has(locId)) byAgent[agent].set(locId, cost);
        });
        const byUserId: Record<string, PoolSummary> = {};
        empRows.forEach(e => {
          if (!e.user_id) return;
          const map = byAgent[e.user_id];
          if (!map) return;
          const costs = Array.from(map.values());
          byUserId[e.id] = { count: costs.length, totalCents: costs.reduce((s, c) => s + c, 0) };
        });
        setAssignedPools(byUserId);
      }

      setLoading(false);
    })();
  }, [allowed]);

  if (!allowed) {
    return (
      <div className="p-6 text-center text-muted-foreground">
        You don't have access to HR.
      </div>
    );
  }

  const filtered = employees.filter(e =>
    `${e.first_name} ${e.last_name} ${e.email || ""} ${e.title || ""}`
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  const now = new Date();
  const monthDate = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  const monthKey = `${monthDate.getFullYear()}-${String(monthDate.getMonth() + 1).padStart(2, "0")}`;
  const monthPayments = payments.filter(p => (p.paid_on || "").slice(0, 7) === monthKey);
  const monthTotal = monthPayments.reduce((s, p) => s + p.amount, 0);
  const byEmployee = Object.entries(
    monthPayments.reduce((acc: Record<string, number>, p) => {
      acc[p.employee_id] = (acc[p.employee_id] || 0) + p.amount;
      return acc;
    }, {})
  ).sort((a, b) => b[1] - a[1]);
  const nameOf = (id: string) => {
    const e = employees.find(x => x.id === id);
    return e ? `${e.first_name} ${e.last_name}` : "Unknown";
  };
  const fmt = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <>
      <MobileHeader title="HR" />
      <div className="w-full p-4 space-y-2">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-extrabold text-foreground flex items-center gap-2">
              <Briefcase className="h-6 w-6 text-primary" strokeWidth={2.5} />
              Human Resources
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">Team roster, statuses, and employment records</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" asChild>
              <Link to="/hr/templates"><FileText className="h-4 w-4 mr-2" />Templates</Link>
            </Button>
            <Button onClick={() => navigate("/hr/employees/new")}>
              <Plus className="h-4 w-4 mr-2" />Add Employee
            </Button>
          </div>
        </div>

        {/* Overview panel */}
        <div className="rounded-2xl glass-panel overflow-hidden">
          <div className="pool-gradient px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-primary-foreground">
              <Users className="h-4 w-4" strokeWidth={2.5} />
              <span className="text-sm font-bold tracking-wide">Team Overview</span>
            </div>
            <span className="text-[11px] font-semibold text-primary-foreground/90 bg-primary-foreground/10 rounded-full px-2 py-0.5">
              {employees.length} total
            </span>
          </div>
          <div className="p-3 grid grid-cols-1 md:grid-cols-3 gap-2">
            <div className="rounded-xl glass-panel p-4">
              <div className="flex items-center gap-2 text-muted-foreground text-xs"><Users className="h-4 w-4" />Total</div>
              <div className="text-2xl font-bold">{employees.length}</div>
            </div>
            <div className="rounded-xl glass-panel p-4">
              <div className="text-muted-foreground text-xs">Active</div>
              <div className="text-2xl font-bold">{employees.filter(e => e.status === "active").length}</div>
            </div>
            <div className="rounded-xl glass-panel p-4">
              <div className="text-muted-foreground text-xs">1099 Contractors</div>
              <div className="text-2xl font-bold">{employees.filter(e => e.employment_type === "1099").length}</div>
            </div>
          </div>
        </div>

        {/* Employees panel */}
        {/* Monthly payments panel */}
        <div className="rounded-2xl glass-panel overflow-hidden">
          <div className="pool-gradient px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-primary-foreground">
              <DollarSign className="h-4 w-4" strokeWidth={2.5} />
              <span className="text-sm font-bold tracking-wide">Payments by Month</span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7 text-primary-foreground hover:bg-primary-foreground/10"
                onClick={() => setMonthOffset(o => o - 1)}
                aria-label="Previous month"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-[12px] font-semibold text-primary-foreground min-w-[110px] text-center">
                {monthDate.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
              </span>
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7 text-primary-foreground hover:bg-primary-foreground/10 disabled:opacity-40"
                onClick={() => setMonthOffset(o => Math.min(0, o + 1))}
                disabled={monthOffset >= 0}
                aria-label="Next month"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="p-3 space-y-2">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <div className="rounded-xl glass-panel p-4">
                <div className="text-muted-foreground text-xs">Total Paid</div>
                <div className="text-2xl font-bold">{fmt(monthTotal)}</div>
              </div>
              <div className="rounded-xl glass-panel p-4">
                <div className="text-muted-foreground text-xs">Payments</div>
                <div className="text-2xl font-bold">{monthPayments.length}</div>
              </div>
              <div className="rounded-xl glass-panel p-4">
                <div className="text-muted-foreground text-xs">Employees Paid</div>
                <div className="text-2xl font-bold">{byEmployee.length}</div>
              </div>
            </div>
            {byEmployee.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground">No payments recorded this month.</div>
            ) : (
              <div className="divide-y divide-border rounded-xl glass-panel overflow-hidden">
                {byEmployee.map(([id, amt]) => (
                  <Link
                    key={id}
                    to={`/hr/employees/${id}`}
                    className="flex items-center justify-between px-4 py-2.5 hover:bg-muted/40 transition-colors"
                  >
                    <span className="text-sm font-semibold">{nameOf(id)}</span>
                    <span className="text-sm font-bold">{fmt(amt)}</span>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="rounded-2xl glass-panel overflow-hidden">
          <div className="pool-gradient px-4 py-3 flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-primary-foreground" strokeWidth={2.5} />
            <span className="text-sm font-bold tracking-wide text-primary-foreground">Employees</span>
            <div className="relative flex-1 max-w-xs ml-auto">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-primary-foreground/70" />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search employees…"
                className="pl-8 h-8 bg-primary-foreground/10 border-primary-foreground/20 text-primary-foreground placeholder:text-primary-foreground/60 focus-visible:ring-primary-foreground/30"
              />
            </div>
          </div>
            {loading ? (
              <div className="p-6 text-center text-muted-foreground">Loading…</div>
            ) : filtered.length === 0 ? (
              <div className="p-10 text-center text-muted-foreground">
                <Briefcase className="mx-auto h-10 w-10 mb-2 opacity-40" />
                <p>No employees yet.</p>
                <Button className="mt-3" onClick={() => navigate("/hr/employees/new")}>
                  <Plus className="h-4 w-4 mr-2" />Add your first employee
                </Button>
              </div>
            ) : (
            <div className="divide-y divide-border">
                {filtered.map(e => (
                  <Link
                    key={e.id}
                    to={`/hr/employees/${e.id}`}
                    className="flex items-center justify-between p-3 hover:bg-muted/40 transition-colors"
                  >
                    <div>
                      <div className="font-semibold">{e.first_name} {e.last_name}</div>
                      <div className="text-xs text-muted-foreground">
                        {e.title || "—"} · {e.email || "no email"}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="hidden sm:block text-right mr-2">
                        <div className="text-[11px] text-muted-foreground">Last Payment</div>
                        <div className="text-sm font-semibold">
                          {lastPay[e.id] ? `$${lastPay[e.id].amount.toFixed(2)}` : "—"}
                        </div>
                      </div>
                      <div className="hidden sm:block text-right mr-2">
                        <div className="text-[11px] text-muted-foreground">Last Date</div>
                        <div className="text-sm font-semibold">
                          {lastPay[e.id] ? new Date(lastPay[e.id].paid_on + "T00:00:00").toLocaleDateString() : "—"}
                        </div>
                      </div>
                      <div className="hidden sm:block text-right mr-2 min-w-[70px]">
                        <div className="text-[11px] text-muted-foreground">Assigned Pools</div>
                        <div className="text-sm font-semibold">{assignedPools[e.id]?.count ?? "—"}</div>
                      </div>
                      <div className="hidden sm:block text-right mr-2 min-w-[90px]">
                        <div className="text-[11px] text-muted-foreground">Pool Value</div>
                        <div className="text-sm font-semibold">{assignedPools[e.id] ? formatCents(assignedPools[e.id].totalCents) : "—"}</div>
                      </div>
                      <Badge variant={e.status === "active" ? "default" : "secondary"}>{e.status}</Badge>
                      <Badge variant="outline">{e.employment_type.toUpperCase()}</Badge>
                    </div>
                  </Link>
                ))}
              </div>
            )}
        </div>
      </div>
    </>
  );
}