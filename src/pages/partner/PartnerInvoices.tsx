import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { usePartner } from "@/hooks/usePartner";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { parseDateOnly } from "@/lib/date-only";

interface Invoice {
  id: string;
  invoice_number: number;
  status: string;
  amount_due: number;
  amount_paid: number;
  due_date: string | null;
  paid_at: string | null;
  created_at: string;
}

const formatCents = (c: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);

export default function PartnerInvoices() {
  const { company } = usePartner();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!company) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("invoices")
        .select("id, invoice_number, status, amount_due, amount_paid, due_date, paid_at, created_at")
        .eq("partner_company_id", company.id)
        .order("created_at", { ascending: false });
      if (!cancelled) {
        setInvoices((data as Invoice[]) || []);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [company]);

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-bold">Invoices</h2>
      {loading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : invoices.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">No invoices yet.</Card>
      ) : (
        <div className="space-y-2">
          {invoices.map((inv) => {
            const isPaid = inv.status === "paid";
            return (
              <Card key={inv.id} className="p-4 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-xs text-muted-foreground">
                    Invoice #{inv.invoice_number}
                    {inv.due_date && ` • Due ${parseDateOnly(inv.due_date).toLocaleDateString()}`}
                  </div>
                  <p className="font-medium">
                    {formatCents(inv.amount_due)}{" "}
                    <span className="text-xs text-muted-foreground font-normal">
                      ({formatCents(inv.amount_paid)} paid)
                    </span>
                  </p>
                </div>
                <Badge
                  variant="secondary"
                  className={
                    isPaid
                      ? "bg-green-500/15 text-green-700 dark:text-green-300"
                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  }
                >
                  {inv.status}
                </Badge>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
