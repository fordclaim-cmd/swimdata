import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { usePartner } from "@/hooks/usePartner";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

interface Payout {
  id: string;
  invoice_id: string;
  invoice_amount_paid: number;
  rev_share_type: "flat" | "percent";
  rev_share_value: number;
  amount_owed: number;
  status: string;
  paid_at: string | null;
  created_at: string;
  invoices: { invoice_number: number } | null;
}

const formatCents = (c: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);

export default function PartnerEarnings() {
  const { company } = usePartner();
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!company) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("partner_payouts")
        .select(
          "id, invoice_id, invoice_amount_paid, rev_share_type, rev_share_value, amount_owed, status, paid_at, created_at, invoices(invoice_number)"
        )
        .eq("partner_company_id", company.id)
        .order("created_at", { ascending: false });
      if (!cancelled) {
        setPayouts((data as any[]) || []);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [company]);

  const totalOwed = payouts.filter((p) => p.status === "owed").reduce((s, p) => s + p.amount_owed, 0);
  const totalPaid = payouts.filter((p) => p.status === "paid").reduce((s, p) => s + p.amount_owed, 0);

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-bold">Earnings</h2>
      <div className="grid grid-cols-2 gap-4">
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Owed to you</p>
          <p className="text-2xl font-bold">{formatCents(totalOwed)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Total paid out</p>
          <p className="text-2xl font-bold">{formatCents(totalPaid)}</p>
        </Card>
      </div>
      {loading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : payouts.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">
          No earnings yet. Payouts appear automatically when a referred invoice is paid.
        </Card>
      ) : (
        <div className="space-y-2">
          {payouts.map((p) => (
            <Card key={p.id} className="p-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">
                  {p.invoices?.invoice_number ? `Invoice #${p.invoices.invoice_number}` : "Invoice"} •{" "}
                  {new Date(p.created_at).toLocaleDateString()}
                </div>
                <p className="font-medium">
                  {formatCents(p.amount_owed)}{" "}
                  <span className="text-xs text-muted-foreground font-normal">
                    ({p.rev_share_type === "percent"
                      ? `${p.rev_share_value}% of ${formatCents(p.invoice_amount_paid)}`
                      : `flat ${formatCents(Math.round(p.rev_share_value * 100))}`}
                    )
                  </span>
                </p>
              </div>
              <Badge
                variant="secondary"
                className={
                  p.status === "paid"
                    ? "bg-green-500/15 text-green-700 dark:text-green-300"
                    : p.status === "cancelled"
                    ? "bg-muted text-muted-foreground"
                    : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                }
              >
                {p.status}
                {p.paid_at && p.status === "paid"
                  ? ` ${new Date(p.paid_at).toLocaleDateString()}`
                  : ""}
              </Badge>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
