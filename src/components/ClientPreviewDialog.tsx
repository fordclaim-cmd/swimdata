import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { X } from "lucide-react";
import { DocumentCompanyHeader } from "@/components/DocumentCompanyHeader";
import { format } from "date-fns";
import { parseDateOnly } from "@/lib/date-only";
// The one deposit rule the edge functions apply (QT-06): never more than the
// quote total. Imports nothing, like deposit-matcher.
import { requiredDepositCents } from "../../supabase/functions/_shared/quote-deposit";
import { billableQuoteLines } from "../../supabase/functions/_shared/quote-lines";
import { isPayableInvoiceStatus } from "../../supabase/functions/_shared/invoice-payable";

interface ClientPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  type: "quote" | "invoice" | "job";
  data: any;
  docSettings?: any;
  companySettings?: any;
}

const formatCents = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

const formatDollars = (val: number) =>
  `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function ClientPreviewDialog({ open, onOpenChange, type, data, docSettings }: ClientPreviewDialogProps) {
  if (!data) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto p-0 gap-0">
        {/* Preview banner */}
        <div className="sticky top-0 z-10 bg-muted border-b border-border px-4 py-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" />
            <span className="text-xs font-medium text-muted-foreground">Client Preview — This is how the client will see this document</span>
          </div>
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Document */}
        <div className="bg-white p-6 md:p-10 space-y-6">
          {/* Company header */}
          <DocumentCompanyHeader />

          {type === "quote" && <QuoteClientView data={data} docSettings={docSettings} />}
          {type === "invoice" && <InvoiceClientView data={data} docSettings={docSettings} />}
          {type === "job" && <JobClientView data={data} docSettings={docSettings} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function QuoteClientView({ data, docSettings }: { data: any; docSettings?: any }) {
  const docLabel = docSettings?.quote_refer_as_estimate ? "Estimate" : "Quote";
  const quoteNumber = data.id?.slice(0, 8).toUpperCase() || "";
  const lineItems = data.line_items || [];
  // Every line is listed, but an "[OPTIONAL] " add-on is not in amount_total,
  // so it stays out of the subtotal, and so out of the total and deposit the
  // customer is actually asked for (QT-24).
  const subtotalCents = billableQuoteLines(lineItems).reduce((s: number, li: any) => s + (li.amount || 0), 0);
  const discountCents = data.discount_amount || 0;
  const afterDiscount = subtotalCents - discountCents;
  const taxAmount = data.tax_rate > 0 ? Math.round(afterDiscount * data.tax_rate / 100) : 0;
  const totalCents = afterDiscount + taxAmount;
  // Against the total this preview shows, which is built from its lines.
  const depositAmountCents = requiredDepositCents({ ...data, amount_total: totalCents }) ?? 0;

  return (
    <>
      {/* Header */}
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{data.subject || `Untitled ${docLabel}`}</h1>
          <p className="text-sm text-muted-foreground mt-1">Prepared for {data.customers?.customer_type === "commercial" && data.customers?.business_name && <span className="font-semibold text-foreground">{data.customers.business_name} — </span>}<span className="font-semibold text-foreground">{data.customers?.name}</span></p>
          {data.locations && (
            <p className="text-sm text-muted-foreground">
              {data.locations.address}
              {data.locations.city && <>, {data.locations.city}, {data.locations.state} {data.locations.zip}</>}
            </p>
          )}
        </div>
        <div className="text-sm space-y-1 text-right">
          <p className="text-muted-foreground">{docLabel} # <span className="font-medium text-foreground">{quoteNumber}</span></p>
          {data.valid_until && (
            <p className="text-muted-foreground">Valid until <span className="font-medium text-foreground">{format(parseDateOnly(data.valid_until), "MMM d, yyyy")}</span></p>
          )}
        </div>
      </div>

      <Separator />

      {/* Line items */}
      <div>
        <div className="grid grid-cols-[1fr_60px_90px_90px] gap-2 pb-2 border-b border-border text-xs font-medium text-muted-foreground">
          <span>Description</span>
          {(docSettings?.quote_show_qty !== false) && <span className="text-center">Qty</span>}
          {(docSettings?.quote_show_unit_price !== false) && <span className="text-right">Unit Price</span>}
          {(docSettings?.quote_show_total_cost !== false) && <span className="text-right">Total</span>}
        </div>
        {lineItems.map((li: any, i: number) => {
          let desc = li.description || "";
          const isOptional = desc.startsWith("[OPTIONAL] ");
          if (isOptional) desc = desc.replace("[OPTIONAL] ", "");
          const colonIdx = desc.indexOf(": ");
          const name = colonIdx > -1 ? desc.slice(0, colonIdx) : desc;
          const detail = colonIdx > -1 ? desc.slice(colonIdx + 2) : "";
          return (
            <div key={i} className="grid grid-cols-[1fr_60px_90px_90px] gap-2 py-3 border-b border-border last:border-b-0 text-sm">
              <div>
                <p className="font-medium text-foreground">
                  {name}
                  {isOptional && <span className="ml-2 text-xs text-muted-foreground italic">(Optional)</span>}
                </p>
                {detail && <p className="text-xs text-muted-foreground mt-0.5">{detail}</p>}
              </div>
              {(docSettings?.quote_show_qty !== false) && <p className="text-center text-muted-foreground">{li.quantity}</p>}
              {(docSettings?.quote_show_unit_price !== false) && <p className="text-right text-muted-foreground">{formatCents(li.unit_amount)}</p>}
              {(docSettings?.quote_show_total_cost !== false) && <p className="text-right font-medium text-foreground">{formatCents(li.amount)}</p>}
            </div>
          );
        })}
      </div>

      {/* Totals */}
      {(docSettings?.quote_show_totals_footer !== false) && (
        <>
          <div className="flex justify-end">
            <div className="w-64 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Subtotal</span>
                <span className="font-medium text-foreground">{formatCents(subtotalCents)}</span>
              </div>
              {discountCents > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Discount</span>
                  <span className="text-foreground">-{formatCents(discountCents)}</span>
                </div>
              )}
              {data.tax_rate > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Tax ({data.tax_rate}%)</span>
                  <span className="text-foreground">{formatCents(taxAmount)}</span>
                </div>
              )}
              <Separator />
              <div className="flex justify-between font-bold">
                <span className="text-foreground">Total</span>
                <span className="text-foreground">{formatCents(totalCents)}</span>
              </div>
              {depositAmountCents > 0 && (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Required Deposit</span>
                  <span className="font-medium text-foreground">{formatCents(depositAmountCents)}</span>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Deposit language */}
      {data.deposit_mode === "deposit" && depositAmountCents > 0 && docSettings?.quote_deposit_language && (
        <>
          <Separator />
          <p className="text-sm text-muted-foreground whitespace-pre-wrap">
            {docSettings.quote_deposit_language.replace(/\{\{DEPOSIT_AMOUNT\}\}/gi, formatCents(depositAmountCents))}
          </p>
        </>
      )}

      {/* Client message */}
      {data.notes && (
        <>
          <Separator />
          <div>
            <h4 className="font-semibold text-foreground text-sm mb-1">Message</h4>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{data.notes}</p>
          </div>
        </>
      )}

      {/* Contract */}
      {data.contract_text && (
        <>
          <Separator />
          <div>
            <h4 className="font-semibold text-foreground text-sm mb-1">Contract / Disclaimer</h4>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{data.contract_text}</p>
          </div>
        </>
      )}
    </>
  );
}

function InvoiceClientView({ data, docSettings }: { data: any; docSettings?: any }) {
  const lineItems = data.invoice_line_items || [];
  const subtotal = lineItems.reduce((s: number, li: any) => s + (li.amount || 0), 0);
  const balance = data.amount_due - (data.amount_paid || 0);
  // Past due only while the customer is still asked to pay: the printed
  // invoice's rule. "Not paid or void" also stamped written-off and refunded
  // invoices (IP-20).
  const isOverdue = data.due_date && isPayableInvoiceStatus(data.status) && parseDateOnly(data.due_date) < new Date();
  const contractText: string = data.contract_text ?? docSettings?.invoice_contract_disclaimer ?? "";

  return (
    <>
      {/* Header */}
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Invoice</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Billed to {data.customers?.customer_type === "commercial" && data.customers?.business_name && <span className="font-semibold text-foreground">{data.customers.business_name} — </span>}<span className="font-semibold text-foreground">{data.customers?.name || "Customer"}</span>
          </p>
          {data.description && (
            <p className="text-sm text-muted-foreground">{data.description}</p>
          )}
        </div>
        <div className="text-sm space-y-1 text-right">
          <p className="text-muted-foreground">Invoice # <span className="font-medium text-foreground">#{data.invoice_number || data.id?.slice(0, 6).toUpperCase()}</span></p>
          {data.issued_at && (
            <p className="text-muted-foreground">Issued <span className="font-medium text-foreground">{format(new Date(data.issued_at), "MMM d, yyyy")}</span></p>
          )}
          {data.due_date && (
            <p className="text-muted-foreground">Due <span className="font-medium text-foreground">{format(parseDateOnly(data.due_date), "MMM d, yyyy")}</span></p>
          )}
          {docSettings?.invoice_late_stamp && isOverdue && (
            <div className="inline-block bg-destructive/10 text-destructive text-xs font-bold uppercase px-2.5 py-1 rounded border border-destructive/20 mt-1">
              Past Due
            </div>
          )}
        </div>
      </div>

      <Separator />

      {/* Line items */}
      <div>
        <div className="grid grid-cols-[1fr_60px_90px_90px] gap-2 pb-2 border-b border-border text-xs font-medium text-muted-foreground">
          <span>Product / Service</span>
          {(docSettings?.invoice_show_qty !== false) && <span className="text-right">Qty</span>}
          {(docSettings?.invoice_show_unit_price !== false) && <span className="text-right">Unit Price</span>}
          {(docSettings?.invoice_show_total_cost !== false) && <span className="text-right">Total</span>}
        </div>
        {lineItems.map((li: any, i: number) => (
          <div key={i} className="grid grid-cols-[1fr_60px_90px_90px] gap-2 py-3 border-b border-border last:border-b-0 text-sm">
            <p className="font-medium text-foreground">{li.description}</p>
            {(docSettings?.invoice_show_qty !== false) && <p className="text-right text-muted-foreground">{li.quantity}</p>}
            {(docSettings?.invoice_show_unit_price !== false) && <p className="text-right text-muted-foreground">{formatCents(li.unit_amount)}</p>}
            {(docSettings?.invoice_show_total_cost !== false) && <p className="text-right font-medium text-foreground">{formatCents(li.amount)}</p>}
          </div>
        ))}
      </div>

      {/* Totals */}
      <div className="flex justify-end">
        <div className="w-64 space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Subtotal</span>
            <span className="font-medium text-foreground">{formatCents(subtotal)}</span>
          </div>
          <Separator />
          <div className="flex justify-between font-bold">
            <span className="text-foreground">Total</span>
            <span className="text-foreground">{formatCents(data.amount_due)}</span>
          </div>
          {data.amount_paid > 0 && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Paid</span>
              <span className="text-emerald-600 font-medium">-{formatCents(data.amount_paid)}</span>
            </div>
          )}
          {balance > 0 && balance !== data.amount_due && (
            <>
              <Separator />
              <div className="flex justify-between font-bold">
                <span className="text-foreground">Balance Due</span>
                <span className="text-foreground">{formatCents(balance)}</span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Paid date */}
      {docSettings?.invoice_show_paid_date !== false && data.paid_at && (
        <>
          <Separator />
          <p className="text-sm text-emerald-600 font-medium">
            Paid on {format(new Date(data.paid_at), "MMM d, yyyy")}
          </p>
        </>
      )}

      {/* Notes */}
      {data.notes && (
        <>
          <Separator />
          <div>
            <h4 className="font-semibold text-foreground text-sm mb-1">Notes</h4>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{data.notes}</p>
          </div>
        </>
      )}

      {/* Contract: the invoice's own ("" is none), else the company default,
          as the printed invoice decides it (IP-18). */}
      {contractText && (
        <>
          <Separator />
          <div>
            <h4 className="font-semibold text-foreground text-sm mb-1">Contract / Disclaimer</h4>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{contractText}</p>
          </div>
        </>
      )}

      {/* Account balance */}
      {docSettings?.invoice_show_account_balance && (
        <>
          <Separator />
          <div>
            <h4 className="font-semibold text-foreground text-sm mb-1">Account balance</h4>
            <p className="text-sm text-muted-foreground">
              Outstanding balance on other invoices will appear here on the printed invoice.
            </p>
          </div>
        </>
      )}

      {/* Return payment stub */}
      {docSettings?.invoice_return_stub && (data.status === "draft" || isPayableInvoiceStatus(data.status)) && (
        <>
          <Separator />
          <div className="border-t-2 border-dashed border-border pt-4">
            <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Return with payment</p>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">Remit to</p>
                <p className="text-muted-foreground italic">(company remit-to address)</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-muted-foreground">Invoice #</p>
                <p className="font-medium text-foreground">#{data.invoice_number || data.id?.slice(0, 6).toUpperCase()}</p>
                <p className="text-xs text-muted-foreground mt-2">Amount due</p>
                <p className="font-bold text-foreground">{formatCents(balance)}</p>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function JobClientView({ data, docSettings }: { data: any; docSettings?: any }) {
  const jobTypeLabels: Record<string, string> = {
    repair: "Repair", service_call: "Service Call", sales_call: "Sales Call",
    pool_startup: "Pool Startup", weekly_maintenance: "Maintenance",
    biweekly_maintenance: "Bi-Weekly", triweekly_maintenance: "Tri-Weekly",
  };

  return (
    <>
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-foreground">{data.title}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {jobTypeLabels[data.job_type] || data.job_type}
          {data.scheduled_date && <> · Scheduled for {format(new Date(data.scheduled_date + "T12:00:00"), "MMMM d, yyyy")}</>}
          {data.scheduled_time && <> at {data.scheduled_time}</>}
        </p>
        <p className="text-sm text-muted-foreground mt-1">
          Prepared for {(data as any).customers?.customer_type === "commercial" && (data as any).customers?.business_name && <span className="font-semibold text-foreground">{(data as any).customers.business_name} — </span>}<span className="font-semibold text-foreground">{(data as any).customers?.name || "Customer"}</span>
        </p>
      </div>

      <Separator />

      {/* Location */}
      {(data as any).locations && (
        <div>
          <h4 className="font-semibold text-foreground text-sm mb-1">Property Address</h4>
          <p className="text-sm text-muted-foreground">
            {(data as any).locations.address}
            {(data as any).locations.city && <>, {(data as any).locations.city}, {(data as any).locations.state} {(data as any).locations.zip}</>}
          </p>
        </div>
      )}

      {/* Description */}
      {data.description && (
        <>
          <Separator />
          <div>
            <h4 className="font-semibold text-foreground text-sm mb-1">Description</h4>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{data.description}</p>
          </div>
        </>
      )}

      {/* Job details */}
      <Separator />
      <div className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <span className="text-muted-foreground">Job #</span>
          <p className="font-medium text-foreground">#{data.job_number}</p>
        </div>
        {data.estimated_cost && (
          <div>
            <span className="text-muted-foreground">Estimated Cost</span>
            <p className="font-medium text-foreground">{formatDollars(Number(data.estimated_cost))}</p>
          </div>
        )}
      </div>

      {/* Contract */}
      {docSettings?.job_contract_disclaimer && (
        <>
          <Separator />
          <div>
            <h4 className="font-semibold text-foreground text-sm mb-1">Contract / Disclaimer</h4>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{docSettings.job_contract_disclaimer}</p>
          </div>
        </>
      )}

      {/* Signature line */}
      {docSettings?.job_show_signature_line && (
        <>
          <Separator />
          <div className="grid grid-cols-2 gap-8 pt-2">
            <div>
              <div className="border-b border-foreground/40 h-10" />
              <p className="text-xs text-muted-foreground mt-1">Client signature</p>
            </div>
            <div>
              <div className="border-b border-foreground/40 h-10" />
              <p className="text-xs text-muted-foreground mt-1">Date</p>
            </div>
          </div>
        </>
      )}
    </>
  );
}
