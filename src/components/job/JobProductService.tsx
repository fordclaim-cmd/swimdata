import { Pencil } from "lucide-react";

import { MobileLineItem } from "@/components/MobileLineItem";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/* ────────────────────────────────────────────────────────────────────────────
 * Props. Declared and exported here on purpose: the five job-page components
 * intentionally share no module, so a small duplicated shape is cheaper than a
 * merge conflict over a sixth types file.
 * ──────────────────────────────────────────────────────────────────────────── */

export interface JobLineItem {
  id: string;
  /** Bold first tier. "—" when the stored description had no name half. */
  name: string;
  /**
   * Short meta tier, e.g. ["3 year Warranty", "Install and plumbing included"].
   * Always [] today — quote_line_items has exactly one text column and nothing
   * stores this. Do not add a column for it.
   */
  metaLines: string[];
  /** Long paragraph tier. May be "". */
  description: string;
  optional: boolean;
  quantity: number;
  /** Integer cents, or NULL meaning "no cost on file" — renders an em dash, never $0.00. */
  unitCostCents: number | null;
  unitPriceCents: number;
  totalCents: number;
}

export interface JobTotals {
  /**
   * Integer cents, or NULL while a quote's lines are loading or failed to load.
   * A quote-linked job's subtotal is its non-optional lines, so until those are
   * read there is no honest figure to show.
   */
  subtotalCents: number | null;
  totalPriceCents: number;
  /** Integer cents, or NULL when no cost is tracked. */
  totalCostCents: number | null;
  /** NULL hides both deposit rows. */
  requiredDepositCents: number | null;
  /** e.g. "Required deposit (25%)" or "Required deposit". Null when requiredDepositCents is null. */
  depositLabel: string | null;
  outstandingDepositCents: number | null;
}

export interface JobProductServiceProps {
  items: JobLineItem[];
  totals: JobTotals;
  source: "quote" | "job_estimate" | "none";
  /** Present when source === "quote"; the pencil deep-links here. */
  quoteId: string | null;
  jobId: string;
  canEdit: boolean;
  /** company_settings.show_costs — false hides the Unit Cost column and the Total cost row. */
  showCosts: boolean;
  /** true when the items query FAILED, as opposed to returning nothing. */
  itemsError: boolean;
  /**
   * OPTIONAL, and additive on purpose so a parent that never passes it still
   * compiles. When there are no line items but the job carries its own
   * estimate, the synthetic row is labelled with the job's title; without this
   * it falls back to "Job estimate".
   */
  jobTitle?: string | null;
  onEdit: () => void;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Local helpers. Nothing here is exported: the sibling job components own their
 * own copies rather than sharing a module.
 * ──────────────────────────────────────────────────────────────────────────── */

const EM_DASH = "—";

/**
 * Cost renders as an em dash whenever it is unknown, and NEVER as $0.00.
 *
 * A rendered zero is indistinguishable from a genuinely free line, and this
 * schema stores "unknown" as zero: products_services.unit_cost_cents is 0 on
 * all 114 rows and jobs.actual_cost_cents is NOT NULL with a 0 default. So 0 is
 * treated as unknown here, not as free. Callers that mean "this really costs
 * nothing" have no way to say so today, and that is the right trade — a
 * flattering fiction about margin is the more expensive mistake.
 */
function formatCostCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || cents === 0) return EM_DASH;
  return formatCents(cents);
}

/** Money that is legitimately zero (an outstanding balance of $0.00) formats as money. */
function formatMoneyOrDash(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return EM_DASH;
  return formatCents(cents);
}

/** Quantities are numeric, not money: 1 renders "1", 2.5 renders "2.5". */
function formatQuantity(quantity: number): string {
  if (!Number.isFinite(quantity)) return EM_DASH;
  return quantity.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/**
 * The one-row stand-in for a job that was priced but never itemised. 277 of 298
 * demo jobs have no quote at all, so this is a common path, not an edge case.
 * The note travels in `description` (not `metaLines`) so the mobile card, which
 * has no meta tier, shows it too.
 */
function buildEstimateRow(jobId: string, jobTitle: string | null | undefined, totalPriceCents: number): JobLineItem {
  const name = (jobTitle ?? "").trim();
  return {
    id: `job-estimate-${jobId}`,
    name: name || "Job estimate",
    metaLines: [],
    description: "From this job's estimate — no itemised lines exist.",
    optional: false,
    quantity: 1,
    unitCostCents: null,
    unitPriceCents: totalPriceCents,
    totalCents: totalPriceCents,
  };
}

function TotalsRow({
  label,
  value,
  emphasis = false,
}: {
  label: string;
  value: string;
  emphasis?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-4",
        emphasis && "text-base font-bold text-foreground",
      )}
    >
      <span className={emphasis ? undefined : "text-muted-foreground"}>{label}</span>
      <span className={emphasis ? undefined : "font-medium text-foreground"}>{value}</span>
    </div>
  );
}

/* ──────────────────────────────────────────────────────────────────────────── */

export default function JobProductService({
  items,
  totals,
  source,
  quoteId,
  jobId,
  canEdit,
  showCosts,
  itemsError,
  jobTitle,
  onEdit,
}: JobProductServiceProps): JSX.Element {
  const hasItems = items.length > 0;

  // No quote lines, but the job itself carries a price: show what it is priced at
  // rather than an unexplained blank.
  const estimateRow =
    !hasItems && !itemsError && source === "job_estimate" && totals.totalPriceCents > 0
      ? buildEstimateRow(jobId, jobTitle, totals.totalPriceCents)
      : null;

  const rows: JobLineItem[] = hasItems ? items : estimateRow ? [estimateRow] : [];
  const hasOptionalRow = rows.some((row) => row.optional);
  const showDeposit = totals.requiredDepositCents !== null;
  // Kept in step with formatCostCents so the caption and the em dash never disagree.
  const totalCostUnknown = totals.totalCostCents === null || totals.totalCostCents === 0;

  // The pencil's destination is the parent's decision (the linked quote when one
  // exists, /jobs/new?edit={jobId} otherwise); say which one out loud for
  // screen readers so the affordance is not just an unlabelled icon.
  const editLabel =
    source === "quote" && quoteId ? "Edit line items on the linked quote" : "Edit job line items";

  return (
    <Card>
      <CardContent className="p-0">
        {/* Header strip. Its border-b is the rule above the table — the table
            wrapper deliberately does not draw a second one on top of it. */}
        <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-3">
          <h2 className="text-base font-bold text-foreground">Product / Service</h2>
          {canEdit && (
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 md:h-7 md:w-7 text-muted-foreground hover:text-foreground shrink-0"
              onClick={onEdit}
              aria-label={editLabel}
              title={editLabel}
            >
              <Pencil className="h-4 w-4" />
            </Button>
          )}
        </div>

        {itemsError ? (
          // An empty list and a failed read must never look the same. That
          // confusion is the defining bug class in this codebase.
          <QueryErrorState variant="inline" title="Couldn't load line items" />
        ) : (
          <>
            {!hasItems && (
              <p
                className={cn(
                  "text-center text-sm text-muted-foreground",
                  estimateRow ? "pt-6 pb-3 px-4" : "py-8 px-4",
                )}
              >
                No line items on this job.
              </p>
            )}

            {rows.length > 0 && (
              <>
                {/* DESKTOP. The table scrolls inside its own container so the
                    page body never scrolls sideways. */}
                <div className="hidden md:block overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/30">
                        <TableHead className="text-xs w-[46%]">LINE ITEM</TableHead>
                        <TableHead className="text-xs text-right whitespace-nowrap">QUANTITY</TableHead>
                        {showCosts && (
                          <TableHead className="text-xs text-right whitespace-nowrap">UNIT COST</TableHead>
                        )}
                        <TableHead className="text-xs text-right whitespace-nowrap">UNIT PRICE</TableHead>
                        <TableHead className="text-xs text-right whitespace-nowrap">TOTAL</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((item) => (
                        <TableRow key={item.id}>
                          <TableCell className="text-sm align-top py-4">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-foreground">{item.name}</span>
                              {item.optional && (
                                <Badge variant="outline" className="text-[10px]">
                                  Optional
                                </Badge>
                              )}
                            </div>
                            {item.metaLines.map((meta, index) => (
                              <div
                                key={`${item.id}-meta-${index}`}
                                className="text-xs text-muted-foreground"
                              >
                                {meta}
                              </div>
                            ))}
                            {item.description && (
                              <div className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">
                                {item.description}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-sm text-right align-top py-4 tabular-nums">
                            {formatQuantity(item.quantity)}
                          </TableCell>
                          {showCosts && (
                            <TableCell className="text-sm text-right align-top py-4 tabular-nums">
                              {formatCostCents(item.unitCostCents)}
                            </TableCell>
                          )}
                          <TableCell className="text-sm text-right align-top py-4 tabular-nums">
                            {formatCents(item.unitPriceCents)}
                          </TableCell>
                          <TableCell className="text-sm text-right align-top py-4 font-medium tabular-nums">
                            {formatCents(item.totalCents)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                {/* MOBILE. A stacked card per line, never a table left to
                    overflow. MobileLineItem takes CENTS and formats internally. */}
                <div className="md:hidden space-y-2 p-4">
                  {rows.map((item) => (
                    <MobileLineItem
                      key={item.id}
                      name={item.name}
                      description={
                        [...item.metaLines, item.description].filter(Boolean).join("\n") || undefined
                      }
                      quantity={item.quantity}
                      unitAmount={item.unitPriceCents}
                      totalAmount={item.totalCents}
                      isOptional={item.optional}
                    />
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {/* TOTALS. Subtotal is the quote's NON-OPTIONAL lines (the job's own
            estimate when there is no quote), and Total price comes from the
            quote/job header row. Optional lines show their own total but are
            excluded from the subtotal, so the visible column deliberately does
            not add up to this block. */}
        <div className="flex md:justify-end p-4 md:p-6 border-t border-border">
          <div className="w-full md:w-72 space-y-2 text-sm">
            <TotalsRow label="Subtotal" value={formatMoneyOrDash(totals.subtotalCents)} />

            <Separator />

            <TotalsRow label="Total price" value={formatCents(totals.totalPriceCents)} emphasis />

            {showCosts && (
              <TotalsRow label="Total cost" value={formatCostCents(totals.totalCostCents)} />
            )}

            {showDeposit && (
              <>
                <Separator />
                <TotalsRow
                  label={totals.depositLabel ?? "Required deposit"}
                  value={formatMoneyOrDash(totals.requiredDepositCents)}
                />
                <TotalsRow
                  label="Outstanding deposit"
                  value={formatMoneyOrDash(totals.outstandingDepositCents)}
                />
              </>
            )}

            {hasOptionalRow && (
              <p className="text-xs text-muted-foreground pt-1">
                Optional lines are listed above but excluded from the subtotal.
              </p>
            )}

            {showCosts && totalCostUnknown && (
              <p className="text-xs text-muted-foreground pt-1">
                No cost is tracked on this job.
              </p>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
