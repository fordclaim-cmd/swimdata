import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { usePartner } from "@/hooks/usePartner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Briefcase, Receipt, DollarSign, Clock } from "lucide-react";

interface Stats {
  activeJobs: number;
  unpaidInvoices: number;
  totalOwed: number;
  totalPaid: number;
}

const formatCents = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

export default function PartnerDashboard() {
  const { company } = usePartner();
  const [stats, setStats] = useState<Stats>({
    activeJobs: 0,
    unpaidInvoices: 0,
    totalOwed: 0,
    totalPaid: 0,
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!company) return;
    let cancelled = false;
    (async () => {
      const [jobsRes, invoicesRes, payoutsRes] = await Promise.all([
        supabase
          .from("jobs")
          .select("id", { count: "exact", head: true })
          .eq("partner_company_id", company.id)
          .in("status", ["pending", "scheduled", "in_progress"]),
        supabase
          .from("invoices")
          .select("id", { count: "exact", head: true })
          .eq("partner_company_id", company.id)
          .not("status", "in", "(paid,void)"),
        supabase
          .from("partner_payouts")
          .select("amount_owed, status")
          .eq("partner_company_id", company.id),
      ]);

      const owed =
        payoutsRes.data
          ?.filter((p) => p.status === "owed")
          .reduce((s, p) => s + (p.amount_owed || 0), 0) || 0;
      const paid =
        payoutsRes.data
          ?.filter((p) => p.status === "paid")
          .reduce((s, p) => s + (p.amount_owed || 0), 0) || 0;

      if (!cancelled) {
        setStats({
          activeJobs: jobsRes.count || 0,
          unpaidInvoices: invoicesRes.count || 0,
          totalOwed: owed,
          totalPaid: paid,
        });
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [company]);

  const cards = [
    { label: "Active jobs", value: stats.activeJobs.toString(), icon: Briefcase },
    { label: "Open invoices", value: stats.unpaidInvoices.toString(), icon: Receipt },
    { label: "Owed to you", value: formatCents(stats.totalOwed), icon: Clock, accent: true },
    { label: "Paid out", value: formatCents(stats.totalPaid), icon: DollarSign },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">Welcome{company ? `, ${company.name}` : ""}</h2>
        <p className="text-muted-foreground text-sm">
          Track your referred jobs and earnings in real time.
        </p>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <Card key={c.label} className={c.accent ? "border-primary/40" : ""}>
              <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {c.label}
                </CardTitle>
                <Icon className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{loading ? "—" : c.value}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>
      {company && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your rev-share agreement</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              {company.default_rev_share_type === "percent"
                ? `${company.default_rev_share_value}% of each paid invoice`
                : `${formatCents(Math.round(company.default_rev_share_value * 100))} flat per paid invoice`}
              . Individual jobs may have a different rate set by the admin.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
