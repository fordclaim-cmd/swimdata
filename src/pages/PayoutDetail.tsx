import { useParams, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Navigate } from "react-router-dom";
import { format } from "date-fns";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";

const formatCents = (c: number) =>
  `$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

const formatSignedCents = (c: number) => {
  const abs = `$${(Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  return c < 0 ? `-${abs}` : abs;
};

const payoutStatusBadge = (status: string) => {
  switch (status) {
    case "paid":
      return <Badge variant="secondary" className="bg-emerald-100 text-emerald-800 border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Paid</Badge>;
    case "pending":
      return <Badge variant="secondary" className="bg-blue-100 text-blue-800 border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-blue-500" />Pending</Badge>;
    case "in_transit":
      return <Badge variant="secondary" className="bg-amber-100 text-amber-800 border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-amber-500" />In Transit</Badge>;
    case "canceled":
    case "failed":
      return <Badge variant="secondary" className="bg-red-100 text-red-800 border-0 gap-1"><span className="h-1.5 w-1.5 rounded-full bg-red-500" />{status === "canceled" ? "Canceled" : "Failed"}</Badge>;
    default:
      return <Badge variant="secondary">{status}</Badge>;
  }
};

// Demo data for testing the drill-down view
const DEMO_PAYOUT_DATA = {
  payout: {
    id: "po_demo_1TG7jiQNb0D0tkslQVKklBl3",
    amount: 320565,
    currency: "usd",
    status: "paid",
    arrival_date: Math.floor(new Date().getTime() / 1000) - 86400, // yesterday
    created: Math.floor(new Date().getTime() / 1000) - 172800,
    method: "standard",
    type: "Standard",
    description: "STRIPE PAYOUT",
  },
  transactions: [
    { id: "txn_1", type: "charge", amount: 87500, fee: 2568, net: 84932, currency: "usd", created: Math.floor(new Date().getTime() / 1000) - 172800 - 3600 * 2, description: "Payment", charge_id: "ch_3TFMNJKXLQIAg16L0VjlGdxo", customer_name: "Raymond Smale", customer_email: "raymond@example.com", reporting_category: "charge" },
    { id: "txn_2", type: "charge", amount: 12500, fee: 393, net: 12107, currency: "usd", created: Math.floor(new Date().getTime() / 1000) - 172800 - 3600 * 4, description: "Payment", charge_id: "ch_3TFKRgKXLQIAg16L1Dkmvj4j", customer_name: "Peggy Alfano", customer_email: "peggy@example.com", reporting_category: "charge" },
    { id: "txn_3", type: "charge", amount: 15000, fee: 465, net: 14535, currency: "usd", created: Math.floor(new Date().getTime() / 1000) - 172800 - 3600 * 5, description: "Payment", charge_id: "ch_3TFJanKXLQIAg16L1Zn4kqpR", customer_name: "Michael Caracciolo", customer_email: "michael@example.com", reporting_category: "charge" },
    { id: "txn_4", type: "charge", amount: 9500, fee: 306, net: 9194, currency: "usd", created: Math.floor(new Date().getTime() / 1000) - 172800 - 3600 * 7, description: "Payment", charge_id: "ch_3TFFW5KXLQIAg16LO62ZiBT1", customer_name: "Sharon Katz", customer_email: "sharon@example.com", reporting_category: "charge" },
    { id: "txn_5", type: "charge", amount: 12500, fee: 393, net: 12107, currency: "usd", created: Math.floor(new Date().getTime() / 1000) - 172800 - 3600 * 7.5, description: "Payment", charge_id: "ch_3TFFW5KXLQIAg16LO62ZiBT2", customer_name: "Sharon Katz", customer_email: "sharon@example.com", reporting_category: "charge" },
    { id: "txn_6", type: "charge", amount: 45000, fee: 1335, net: 43665, currency: "usd", created: Math.floor(new Date().getTime() / 1000) - 172800 - 3600 * 9, description: "Payment", charge_id: "ch_3TFE2aKXLQIAg16L3pqR9mWz", customer_name: "David Chen", customer_email: "david@example.com", reporting_category: "charge" },
    { id: "txn_7", type: "charge", amount: 75000, fee: 2205, net: 72795, currency: "usd", created: Math.floor(new Date().getTime() / 1000) - 259200 - 3600 * 3, description: "Payment", charge_id: "ch_3TFD1bKXLQIAg16L5kzM8nYx", customer_name: "Lisa Martinez", customer_email: "lisa@example.com", reporting_category: "charge" },
    { id: "txn_8", type: "charge", amount: 70565, fee: 2075, net: 68490, currency: "usd", created: Math.floor(new Date().getTime() / 1000) - 259200 - 3600 * 6, description: "Payment", charge_id: "ch_3TFC0cKXLQIAg16L7jyL6mXw", customer_name: "Tom Rodriguez", customer_email: "tom@example.com", reporting_category: "charge" },
  ],
  summary: {
    count: 8,
    gross: 327065,
    fees: 9740,
    net: 320565,
    tips: 0,
  },
};

export default function PayoutDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { isAdmin, isManager } = useAuth();
  const canAccess = isAdmin || isManager;
  const isDemo = id === "demo";

  const { data, isLoading } = useQuery({
    queryKey: ["payout-detail", id],
    queryFn: async () => {
      if (isDemo) return DEMO_PAYOUT_DATA;
      const { data, error } = await supabase.functions.invoke("manage-invoices", {
        body: { action: "get_payout_detail", payout_id: id },
      });
      if (error) throw error;
      return data as {
        payout: any;
        transactions: any[];
        summary: { count: number; gross: number; fees: number; net: number; tips: number };
      };
    },
    enabled: !!id && canAccess,
  });

  if (!canAccess) return <Navigate to="/" replace />;

  const payout = data?.payout;
  const transactions = data?.transactions || [];
  const summary = data?.summary;

  // Group transactions by date
  const paymentTxs = transactions.filter(t => t.type === "charge" || t.type === "payment");
  const grouped = paymentTxs.reduce((acc: Record<string, any[]>, tx) => {
    const dateKey = format(new Date(tx.created * 1000), "MMM d");
    if (!acc[dateKey]) acc[dateKey] = [];
    acc[dateKey].push(tx);
    return acc;
  }, {});

  if (isLoading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!payout) {
    return (
      <div className="p-6">
        <p className="text-muted-foreground">Payout not found.</p>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto space-y-6">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <button onClick={() => navigate("/payments?tab=payouts")} className="hover:text-foreground transition-colors">
          Payments
        </button>
        <span>/</span>
        <span className="text-foreground font-medium">Payout</span>
      </div>

      {/* Title */}
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => navigate("/payments?tab=payouts")}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <h1 className="text-3xl font-bold text-foreground">Payout</h1>
      </div>

      {/* Amount + Status */}
      <Card>
        <CardContent className="p-6">
          <div className="flex items-center gap-3 mb-6">
            <span className="text-3xl font-bold text-foreground">{formatCents(payout.amount)}</span>
            {payoutStatusBadge(payout.status)}
          </div>
          <Separator />
          <div className="grid grid-cols-3 gap-6 mt-4">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Deposited on</p>
              <p className="text-sm font-medium text-foreground mt-0.5">
                {format(new Date(payout.arrival_date * 1000), "MMM d, yyyy")}
              </p>
            </div>
            <div>
              <p className="text-sm font-medium text-muted-foreground">Delivery method</p>
              <p className="text-sm font-medium text-foreground mt-0.5 capitalize">
                {payout.type || "Standard"}
              </p>
            </div>
            <div>
              <p className="text-sm font-medium text-muted-foreground">Payout #</p>
              <p className="text-sm font-mono text-foreground mt-0.5">{payout.id}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Summary Table */}
      {summary && (
        <div className="border border-border rounded-lg overflow-hidden bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30">
                <TableHead className="text-xs font-semibold text-foreground">Summary</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-center">Count</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-right">Gross</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-right">Tips</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-right">Fees</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell className="text-sm text-foreground">Payments</TableCell>
                <TableCell className="text-sm text-foreground text-center">{summary.count}</TableCell>
                <TableCell className="text-sm text-foreground text-right">{formatCents(summary.gross)}</TableCell>
                <TableCell className="text-sm text-foreground text-right">{formatCents(summary.tips)}</TableCell>
                <TableCell className="text-sm text-foreground text-right">{formatSignedCents(-summary.fees)}</TableCell>
                <TableCell className="text-sm font-medium text-foreground text-right">{formatCents(summary.net)}</TableCell>
              </TableRow>
              <TableRow className="bg-muted/20 font-semibold">
                <TableCell className="text-sm text-foreground">Totals</TableCell>
                <TableCell />
                <TableCell className="text-sm text-foreground text-right">{formatCents(summary.gross)}</TableCell>
                <TableCell className="text-sm text-foreground text-right">{formatCents(summary.tips)}</TableCell>
                <TableCell className="text-sm text-foreground text-right">{formatSignedCents(-summary.fees)}</TableCell>
                <TableCell className="text-sm font-bold text-foreground text-right">{formatCents(summary.net)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      )}

      {/* Transactions in this payout */}
      <div>
        <h2 className="text-xl font-bold text-foreground mb-4">Transactions in this payout</h2>
        <div className="border border-border rounded-lg overflow-hidden bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30">
                <TableHead className="text-xs font-semibold text-foreground">Time</TableHead>
                <TableHead className="text-xs font-semibold text-foreground">Type</TableHead>
                <TableHead className="text-xs font-semibold text-foreground">Details</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-right">Gross</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-right">Tip</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-right">Fee</TableHead>
                <TableHead className="text-xs font-semibold text-foreground text-right">Net</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {Object.entries(grouped).map(([dateLabel, txs]: [string, any[]]) => (
                <>
                  <TableRow key={`header-${dateLabel}`} className="bg-muted/10">
                    <TableCell colSpan={7} className="text-sm font-semibold text-foreground py-2">
                      {dateLabel}
                    </TableCell>
                  </TableRow>
                  {txs.map((tx: any) => (
                    <TableRow key={tx.id} className="hover:bg-muted/30">
                      <TableCell className="text-sm text-foreground">
                        {format(new Date(tx.created * 1000), "h:mma")}
                      </TableCell>
                      <TableCell className="text-sm text-foreground capitalize">
                        {tx.type === "charge" ? "Payment" : tx.type}
                      </TableCell>
                      <TableCell>
                        <div>
                          <p className="text-sm text-foreground">{tx.customer_name || "—"}</p>
                          <p className="text-xs text-muted-foreground font-mono">{tx.charge_id || ""}</p>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-foreground text-right">{formatCents(tx.amount)}</TableCell>
                      <TableCell className="text-sm text-muted-foreground text-right">—</TableCell>
                      <TableCell className="text-sm text-foreground text-right">{formatSignedCents(-tx.fee)}</TableCell>
                      <TableCell className="text-sm font-medium text-foreground text-right">{formatCents(tx.net)}</TableCell>
                    </TableRow>
                  ))}
                </>
              ))}
              {paymentTxs.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-10 text-muted-foreground">
                    No transactions found for this payout
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
