import { useMemo, type ReactNode } from "react";
import { CalendarPlus, MapPinned, MoreHorizontal, Eye, UserX } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { formatDateOnly } from "@/lib/date-only";
import { formatCents } from "@/lib/money";
import { STATUS_BADGE, type StatusTone } from "@/lib/status-colors";
import { cn } from "@/lib/utils";

/* ──────────────────────────────────────────────────────────────────────────
 * Props — contractual. The parent (src/pages/JobDetail.tsx) owns every query
 * and every write; this file is presentational and touches no Supabase.
 * ────────────────────────────────────────────────────────────────────────── */

export type VisitStatus = "scheduled" | "in_progress" | "completed" | "skipped" | "cancelled";
export type VisitStatusFilter = VisitStatus | "all";

export interface JobVisitRow {
  id: string;
  /** YYYY-MM-DD date-only. */
  scheduledDate: string;
  /** Free text, e.g. "9:00 AM". Null means anytime. */
  scheduledTime: string | null;
  /**
   * From visits.title — the "Visit title" ScheduleVisitDialog collects. The
   * column is new and nullable, and every visit written before it existed has
   * NULL here, so this renders as the primary line only when it is present.
   *
   * OPTIONAL on purpose: src/pages/JobDetail.tsx owns this query and does not
   * select `title` yet, and this component is not the file that may change it.
   * Undefined and null are treated identically — "this visit has no title".
   */
  title?: string | null;
  /** From visits.notes — the "Instructions" the same dialog collects. */
  instructions: string | null;
  status: VisitStatus;
  /** profiles.full_name, or null => render the italic "Unassigned" treatment. */
  assignedName: string | null;
}

export type JobInvoiceStatus =
  | "draft"
  | "sent"
  | "partial"
  | "paid"
  | "void"
  | "bad_debt"
  | "refunded"
  | "partially_refunded";

export interface JobInvoiceRow {
  id: string;
  invoiceNumber: number | null;
  /** YYYY-MM-DD date-only, or null. */
  dueDate: string | null;
  status: JobInvoiceStatus;
  /** invoices.description is the subject line. */
  subject: string | null;
  totalCents: number;
  balanceCents: number;
}

export interface JobScheduleBillingProps {
  jobId: string;
  visits: JobVisitRow[];
  visitsError: boolean;
  statusFilter: VisitStatusFilter;
  onStatusFilterChange: (next: VisitStatusFilter) => void;
  /** YYYY-MM-DD, or null. */
  firstVisitDate: string | null;
  checklistsLabel: string;
  /** Literal false — checklists are per-visit, never per-job. */
  checklistsEditable: false;
  arrivalWindowLabel: string;
  /** Literal false — no arrival-window column exists. */
  arrivalWindowEditable: false;
  /** false for a read-only seat, whose visit insert the database refuses. */
  canScheduleVisit: boolean;
  onScheduleVisit: () => void;
  onOpenVisit: (visitId: string) => void;
  /** Static product copy, e.g. "When the job is marked closed". */
  reminderSentence: string;
  invoices: JobInvoiceRow[];
  invoicesError: boolean;
  /** Owners and dispatchers only, the same rule /invoices/new enforces. */
  canCreateInvoice: boolean;
  onCreateInvoice: () => void;
  onOpenInvoice: (invoiceId: string) => void;
}

/* ──────────────────────────────────────────────────────────────────────────
 * Local maps. Deliberately NOT hoisted into a shared module: the four job
 * cards are built in parallel and a sixth shared file would be a merge point.
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * visit_status is fetched and thrown away by today's page. Every one of the
 * five enum values gets a tone, so an unmapped status can never fall through
 * to a misleading default.
 */
const VISIT_STATUS: Record<VisitStatus, { label: string; tone: StatusTone }> = {
  scheduled: { label: "Scheduled", tone: "info" },
  in_progress: { label: "In Progress", tone: "primary" },
  completed: { label: "Completed", tone: "success" },
  skipped: { label: "Skipped", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "destructive" },
};

const VISIT_FILTER_OPTIONS: ReadonlyArray<{ value: VisitStatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "scheduled", label: "Scheduled" },
  { value: "in_progress", label: "In Progress" },
  { value: "completed", label: "Completed" },
  { value: "skipped", label: "Skipped" },
  { value: "cancelled", label: "Cancelled" },
];

/**
 * ALL EIGHT invoice_status values, with human labels. The page this replaces
 * printed `status.charAt(0).toUpperCase() + slice(1)`, which renders the
 * literal "Bad_debt" and "Partially_refunded" with the underscore intact.
 * Labels match src/pages/InvoiceDetail.tsx so one invoice cannot be called two
 * different things on two screens.
 */
const INVOICE_STATUS: Record<JobInvoiceStatus, { label: string; tone: StatusTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  sent: { label: "Awaiting Payment", tone: "info" },
  partial: { label: "Partially Paid", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
  void: { label: "Void", tone: "destructive" },
  bad_debt: { label: "Bad Debt", tone: "destructive" },
  refunded: { label: "Refunded", tone: "neutral" },
  partially_refunded: { label: "Partially Refunded", tone: "warning" },
};

/** 44px on touch, 28px on desktop — the house dual-size icon-button string. */
const TOUCH_ICON = "h-11 w-11 md:h-7 md:w-7";

/**
 * visits.scheduled_time is free TEXT. Some rows carry a Postgres-ish
 * "07:30:00", others carry what a human typed ("9:00 AM"). Normalise the
 * first shape and pass anything else through untouched rather than mangling it.
 */
function formatVisitTime(value: string | null): string {
  if (!value) return "Anytime";
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!m) return value.trim();
  const raw = Number(m[1]);
  const suffix = raw >= 12 ? "PM" : "AM";
  const hour = raw % 12 || 12;
  return `${hour}:${m[2]} ${suffix}`;
}

/**
 * Both halves of the "Title and instructions" cell are free text a human typed
 * into a dialog. A value of "" or "   " is not content, and rendering it
 * produces an empty line where the reader expects either text or the explicit
 * "none" copy. Collapse every not-really-there shape — undefined (the parent
 * has not selected the column), null (the row predates it), blank — to null.
 */
function visitText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * An "Edit" affordance for a field this schema does not store. A DISABLED
 * control does not fire hover events in every browser, so the tooltip trigger
 * is the wrapping span and the button itself is pointer-events-none — the same
 * workaround the More menu uses for its unbacked items.
 */
function DisabledEditLink({ reason }: { reason: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <button
            type="button"
            disabled
            className="pointer-events-none text-xs font-medium text-primary underline opacity-50"
          >
            Edit
          </button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

function HeaderStat({
  label,
  value,
  action,
}: {
  label: string;
  value: string;
  action?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
      <div className="mt-1 flex items-center gap-2">
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{value}</span>
        {action}
      </div>
    </div>
  );
}

function AssignedCell({ name }: { name: string | null }) {
  if (!name) {
    return (
      <span className="inline-flex items-center gap-1.5 italic text-muted-foreground">
        <UserX className="h-3.5 w-3.5" />
        Unassigned
      </span>
    );
  }
  return <span className="text-foreground">{name}</span>;
}

/* ────────────────────────────────────────────────────────────────────────── */

export default function JobScheduleBilling({
  jobId,
  visits,
  visitsError,
  statusFilter,
  onStatusFilterChange,
  firstVisitDate,
  checklistsLabel,
  checklistsEditable,
  arrivalWindowLabel,
  arrivalWindowEditable,
  canScheduleVisit,
  onScheduleVisit,
  onOpenVisit,
  reminderSentence,
  invoices,
  invoicesError,
  canCreateInvoice,
  onCreateInvoice,
  onOpenInvoice,
}: JobScheduleBillingProps): JSX.Element {
  // Filtering is client-side over the rows the parent supplies; the parent owns
  // `statusFilter` so the choice survives a refetch of the visit list.
  const shownVisits = useMemo(
    () => (statusFilter === "all" ? visits : visits.filter((v) => v.status === statusFilter)),
    [visits, statusFilter],
  );

  const activeFilterLabel =
    VISIT_FILTER_OPTIONS.find((o) => o.value === statusFilter)?.label ?? "All";

  // "Nothing is scheduled" and "the filter hides everything" are different
  // facts and must not share one sentence.
  const visitsEmptyCopy =
    visits.length === 0
      ? "No visits scheduled for this job."
      : `No visits with status "${activeFilterLabel}".`;

  return (
    <TooltipProvider>
      {/* The id is a stable in-page anchor for the job's schedule + billing
          block, so a deep link or a print stylesheet can address it. */}
      <div className="space-y-6" id={`job-${jobId}-schedule-billing`}>
        {/* ══ SCHEDULED VISITS ══════════════════════════════════════════════ */}
        <Card>
          <CardContent className="p-0">
            <div className="space-y-4 border-b border-border px-6 py-4">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-bold text-foreground">Scheduled visits</h2>
                {canScheduleVisit && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0 gap-1.5 bg-card"
                    onClick={onScheduleVisit}
                  >
                    <CalendarPlus className="h-4 w-4" />
                    Schedule Visit
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <HeaderStat
                  label="First visit"
                  value={firstVisitDate ? formatDateOnly(firstVisitDate) : "Not scheduled"}
                />
                <HeaderStat
                  label="Checklists"
                  value={checklistsLabel}
                  action={
                    checklistsEditable ? null : (
                      <DisabledEditLink reason="Checklists are set per visit, not per job." />
                    )
                  }
                />
                <HeaderStat
                  label="Arrival window"
                  value={arrivalWindowLabel}
                  action={
                    arrivalWindowEditable ? null : (
                      <DisabledEditLink reason="Arrival windows aren't stored yet." />
                    )
                  }
                />
              </div>
            </div>

            {/* Status filter pill */}
            <div className="border-b border-border px-6 py-3">
              <Select
                value={statusFilter}
                onValueChange={(next) => onStatusFilterChange(next as VisitStatusFilter)}
              >
                <SelectTrigger
                  aria-label="Filter visits by status"
                  className="h-8 w-auto gap-2 rounded-full border-transparent bg-muted px-3 text-xs text-foreground"
                >
                  <span className="text-muted-foreground">Status</span>
                  <span aria-hidden="true" className="text-border">
                    |
                  </span>
                  <span className="font-semibold text-foreground">{activeFilterLabel}</span>
                </SelectTrigger>
                <SelectContent>
                  {VISIT_FILTER_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value} className="text-sm">
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {visitsError ? (
              // A failed read and an empty list must never look the same.
              <QueryErrorState variant="inline" title="Couldn't load visits" />
            ) : shownVisits.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">{visitsEmptyCopy}</p>
            ) : (
              <>
                {/* Desktop table */}
                <div className="hidden overflow-x-auto md:block">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/30">
                        <TableHead className="text-xs">DATE AND TIME</TableHead>
                        <TableHead className="text-xs">TITLE AND INSTRUCTIONS</TableHead>
                        <TableHead className="text-xs">STATUS</TableHead>
                        <TableHead className="text-xs">ASSIGNED</TableHead>
                        <TableHead className="w-10" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {shownVisits.map((visit) => {
                        const tone = VISIT_STATUS[visit.status];
                        const title = visitText(visit.title);
                        const instructions = visitText(visit.instructions);
                        return (
                          <TableRow
                            key={visit.id}
                            className="cursor-pointer hover:bg-muted/30"
                            onClick={() => onOpenVisit(visit.id)}
                          >
                            <TableCell className="align-top">
                              <div className="text-sm font-medium text-primary">
                                {formatDateOnly(visit.scheduledDate)}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {formatVisitTime(visit.scheduledTime)}
                              </div>
                            </TableCell>
                            <TableCell className="max-w-sm align-top">
                              {/* Title leads, instructions sit under it. With
                                  only one of the two present that one takes the
                                  foreground treatment, so a visit that has just
                                  instructions reads exactly as it did before
                                  titles existed — and neither absence leaves a
                                  blank cell. */}
                              {title === null && instructions === null ? (
                                <span className="text-sm text-muted-foreground">
                                  No title or instructions
                                </span>
                              ) : (
                                <>
                                  {title !== null && (
                                    <p className="line-clamp-2 text-sm font-medium text-foreground">
                                      {title}
                                    </p>
                                  )}
                                  {instructions !== null && (
                                    <p
                                      className={cn(
                                        "line-clamp-2 whitespace-pre-wrap",
                                        title === null
                                          ? "text-sm text-foreground"
                                          : "mt-0.5 text-xs text-muted-foreground",
                                      )}
                                    >
                                      {instructions}
                                    </p>
                                  )}
                                </>
                              )}
                            </TableCell>
                            <TableCell className="align-top">
                              <Badge variant="outline" className={STATUS_BADGE[tone.tone]}>
                                {tone.label}
                              </Badge>
                            </TableCell>
                            <TableCell className="align-top text-sm">
                              <AssignedCell name={visit.assignedName} />
                            </TableCell>
                            <TableCell
                              className="w-10 align-top"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className={cn(TOUCH_ICON, "text-muted-foreground")}
                                    aria-label="Visit actions"
                                  >
                                    <MoreHorizontal className="h-4 w-4" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-52">
                                  <DropdownMenuItem onClick={() => onOpenVisit(visit.id)}>
                                    <Eye className="mr-2 h-4 w-4" />
                                    View visit
                                  </DropdownMenuItem>
                                  {/* No route id reaches this page — routes are
                                      materialised per day, not per job — so this
                                      is rendered disabled rather than shipped as
                                      a menu item that silently does nothing. */}
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <span className="block">
                                        <DropdownMenuItem
                                          disabled
                                          onSelect={(event) => event.preventDefault()}
                                        >
                                          <MapPinned className="mr-2 h-4 w-4" />
                                          Open in route
                                        </DropdownMenuItem>
                                      </span>
                                    </TooltipTrigger>
                                    <TooltipContent side="left">
                                      A job doesn't know which route day this visit
                                      landed on. Open the visit to get there.
                                    </TooltipContent>
                                  </Tooltip>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>

                {/* Mobile stack */}
                <div className="space-y-2 p-4 md:hidden">
                  {shownVisits.map((visit) => {
                    const tone = VISIT_STATUS[visit.status];
                    const title = visitText(visit.title);
                    const instructions = visitText(visit.instructions);
                    return (
                      <button
                        key={visit.id}
                        type="button"
                        onClick={() => onOpenVisit(visit.id)}
                        className="w-full rounded-lg border border-border p-3 text-left transition-colors hover:bg-muted/30"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-foreground">
                              {formatDateOnly(visit.scheduledDate)}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {formatVisitTime(visit.scheduledTime)}
                            </p>
                          </div>
                          <Badge
                            variant="outline"
                            className={cn(STATUS_BADGE[tone.tone], "shrink-0")}
                          >
                            {tone.label}
                          </Badge>
                        </div>
                        {title !== null && (
                          <p className="mt-1.5 line-clamp-2 text-sm font-medium text-foreground">
                            {title}
                          </p>
                        )}
                        {instructions !== null && (
                          <p
                            className={cn(
                              "line-clamp-2 text-xs text-muted-foreground",
                              title === null ? "mt-1.5" : "mt-0.5",
                            )}
                          >
                            {instructions}
                          </p>
                        )}
                        <div className="mt-2 text-xs">
                          <AssignedCell name={visit.assignedName} />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* ══ BILLING ═══════════════════════════════════════════════════════ */}
        <Card>
          <CardContent className="p-0">
            <div className="space-y-3 border-b border-border px-6 py-4">
              <h2 className="text-base font-bold text-foreground">Billing</h2>
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Reminders
                </p>
                <p className="mt-1 text-sm text-foreground">{reminderSentence}</p>
              </div>
            </div>

            <Tabs defaultValue="invoicing">
              <TabsList className="grid h-auto w-full grid-cols-2 rounded-none border-b border-border bg-card p-0">
                <TabsTrigger value="invoicing">Invoicing</TabsTrigger>
                <TabsTrigger value="reminders">Reminders</TabsTrigger>
              </TabsList>

              <TabsContent value="invoicing" className="mt-0">
                {invoicesError ? (
                  <QueryErrorState variant="inline" title="Couldn't load invoices" />
                ) : invoices.length === 0 ? (
                  <div className="px-6 py-10 text-center">
                    <p className="text-sm text-muted-foreground">No invoices for this job yet.</p>
                    {canCreateInvoice && (
                      <Button size="sm" className="mt-3" onClick={onCreateInvoice}>
                        Create
                      </Button>
                    )}
                  </div>
                ) : (
                  <>
                    {/* Desktop table */}
                    <div className="hidden overflow-x-auto md:block">
                      <Table>
                        <TableHeader>
                          <TableRow className="bg-muted/30">
                            <TableHead className="text-xs">INVOICE</TableHead>
                            <TableHead className="text-xs">DUE DATE</TableHead>
                            <TableHead className="text-xs">STATUS</TableHead>
                            <TableHead className="text-xs">SUBJECT</TableHead>
                            <TableHead className="text-xs text-right">TOTAL</TableHead>
                            <TableHead className="text-xs text-right">BALANCE</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {invoices.map((invoice) => {
                            const tone = INVOICE_STATUS[invoice.status];
                            return (
                              <TableRow
                                key={invoice.id}
                                className="cursor-pointer hover:bg-muted/30"
                                onClick={() => onOpenInvoice(invoice.id)}
                              >
                                <TableCell className="text-sm font-medium text-primary">
                                  {invoice.invoiceNumber === null
                                    ? "—"
                                    : `#${invoice.invoiceNumber}`}
                                </TableCell>
                                <TableCell className="text-sm text-muted-foreground">
                                  {invoice.dueDate ? formatDateOnly(invoice.dueDate) : "—"}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={STATUS_BADGE[tone.tone]}>
                                    {tone.label}
                                  </Badge>
                                </TableCell>
                                <TableCell className="max-w-xs text-sm text-muted-foreground">
                                  <span className="line-clamp-2">{invoice.subject || "—"}</span>
                                </TableCell>
                                <TableCell className="text-right text-sm font-medium text-foreground">
                                  {formatCents(invoice.totalCents)}
                                </TableCell>
                                <TableCell className="text-right text-sm">
                                  {formatCents(invoice.balanceCents)}
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>

                    {/* Mobile stack */}
                    <div className="space-y-2 p-4 md:hidden">
                      {invoices.map((invoice) => {
                        const tone = INVOICE_STATUS[invoice.status];
                        return (
                          <button
                            key={invoice.id}
                            type="button"
                            onClick={() => onOpenInvoice(invoice.id)}
                            className="w-full rounded-lg border border-border p-3 text-left transition-colors hover:bg-muted/30"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="text-sm font-bold text-primary">
                                  {invoice.invoiceNumber === null
                                    ? "Invoice"
                                    : `#${invoice.invoiceNumber}`}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                  {invoice.subject || "No subject"}
                                </p>
                              </div>
                              <div className="shrink-0 text-right">
                                <p className="text-sm font-semibold text-foreground">
                                  {formatCents(invoice.totalCents)}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  Balance {formatCents(invoice.balanceCents)}
                                </p>
                              </div>
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <Badge variant="outline" className={STATUS_BADGE[tone.tone]}>
                                {tone.label}
                              </Badge>
                              <span className="text-xs text-muted-foreground">
                                {invoice.dueDate
                                  ? `Due ${formatDateOnly(invoice.dueDate)}`
                                  : "No due date"}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </TabsContent>

              <TabsContent value="reminders" className="mt-0 space-y-2 px-6 py-8">
                <p className="text-sm text-foreground">{reminderSentence}</p>
                <p className="text-sm text-muted-foreground">
                  Reminders are sent automatically. There's nothing to configure on a job.
                </p>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </TooltipProvider>
  );
}
