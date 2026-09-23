import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { format } from "date-fns";
import {
  CalendarDays,
  Copy,
  Download,
  Eye,
  History,
  Mail,
  MessageSquare,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  PenLine,
  Printer,
  Receipt,
  RotateCcw,
  Send,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PhoneLink } from "@/components/PhoneLink";
import { useToast } from "@/hooks/use-toast";
import { STATUS_BADGE, STATUS_DOT, type StatusTone } from "@/lib/status-colors";
import { formatDateOnly } from "@/lib/date-only";
import { cn } from "@/lib/utils";

/* ────────────────────────────────────────────────────────────────────────────
 * Types. Declared and exported HERE on purpose: there is intentionally no
 * shared types module for the five job/* components, so the small duplicated
 * shapes (a person summary, a status union) cost less than a merge conflict.
 * ──────────────────────────────────────────────────────────────────────────── */

export type JobStatus =
  | "unscheduled"
  | "scheduled"
  | "in_progress"
  | "complete"
  | "invoiced"
  | "cancelled";

export type JobMoreActionKey =
  | "reopen"
  | "create_similar"
  | "followup_email"
  | "text_confirmation"
  | "email_confirmation"
  | "collect_signature"
  | "download_costs_csv"
  | "print_pdf"
  | "view_as_client"
  | "edit_job"
  | "schedule_visit";

export interface JobMoreAction {
  key: JobMoreActionKey;
  /** false => rendered disabled with `disabledReason` in a tooltip. */
  enabled: boolean;
  /** Required whenever enabled === false. Shown verbatim. */
  disabledReason?: string;
  /** false => not rendered at all (e.g. reopen on an open job). */
  visible: boolean;
}

export interface JobClientSummary {
  id: string | null;
  name: string;
  businessName: string | null;
  isCommercial: boolean;
  status: "lead" | "active" | "archived" | null;
  phone: string | null;
  email: string | null;
  autopayEnabled: boolean | null;
}

export interface JobPropertySummary {
  id: string | null;
  name: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
}

export interface JobPersonSummary {
  id: string;
  fullName: string;
  avatarUrl: string | null;
}

export interface JobQuoteLink {
  id: string;
  label: string;
}

export interface JobOverviewHeaderProps {
  jobId: string;
  jobNumber: number | null;
  title: string;
  status: JobStatus;
  statusLabel: string;
  /** Non-null replaces statusLabel and forces the warning tone. e.g. "Requires Invoicing". */
  derivedStatusLabel: string | null;
  jobTypeLabel: string;
  /** YYYY-MM-DD, already date-only; the component formats with parseDateOnly. */
  endDate: string | null;
  /** ISO timestamptz. */
  completedAt: string | null;
  billingFrequencyLabel: string;
  client: JobClientSummary;
  property: JobPropertySummary;
  salesperson: JobPersonSummary | null;
  quote: JobQuoteLink | null;
  canEdit: boolean;
  /**
   * The job is soft-deleted (jobs.deleted_at is set). The page still renders it
   * — Jobs.tsx's trash view links straight here — but the ONE money control
   * this component owns, "Create Invoice", is withdrawn. Everything else
   * editable in this header already follows `canEdit`, which the parent turns
   * off for a trashed job.
   */
  trashed: boolean;
  /**
   * /invoices/new admits owners and dispatchers only, so the button is
   * withdrawn for anyone else instead of bouncing them to /home.
   */
  canCreateInvoice: boolean;
  updating: boolean;
  savingTitle: boolean;
  railCollapsed: boolean;
  moreActions: JobMoreAction[];
  onStatusChange: (next: JobStatus) => void;
  onTitleSave: (nextTitle: string) => void;
  onToggleRail: () => void;
  onOpenHistory: () => void;
  onMoreAction: (key: JobMoreActionKey) => void;
  onCreateInvoice: () => void;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Local constants.
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Tones come from src/lib/status-colors.ts. The raw palette classes still in
 * JobDetail.tsx:45 / QuoteDetail.tsx:47 (`bg-amber-50`, `bg-emerald-50`,
 * `text-orange-500`) are the un-migrated tail — the list pages already moved.
 * `primary` is used here for in_progress only because it is the WORK-IN-HAND
 * tone in STATUS_BADGE, not as a brand accent.
 */
const STATUS_TONE: Record<JobStatus, StatusTone> = {
  unscheduled: "neutral",
  scheduled: "info",
  in_progress: "primary",
  complete: "success",
  invoiced: "neutral",
  cancelled: "destructive",
};

/**
 * The six `job_status` enum members, in lifecycle order. e2e/lifecycle.spec.ts
 * asserts 'unscheduled' and 'invoiced' by name — the VALUES are contractual,
 * the labels are free copy.
 */
const JOB_STATUS_OPTIONS: ReadonlyArray<{ value: JobStatus; label: string }> = [
  { value: "unscheduled", label: "Unscheduled" },
  { value: "scheduled", label: "Scheduled" },
  { value: "in_progress", label: "In Progress" },
  { value: "complete", label: "Completed" },
  { value: "invoiced", label: "Invoiced" },
  { value: "cancelled", label: "Cancelled" },
];

const CLIENT_STATUS_TONE: Record<"lead" | "active" | "archived", StatusTone> = {
  active: "success",
  lead: "info",
  archived: "neutral",
};

interface MoreMenuEntry {
  key: JobMoreActionKey;
  label: string;
  Icon: LucideIcon;
}

/**
 * The More menu, as sections. A DropdownMenuSeparator is drawn BETWEEN
 * sections, and only between sections that both survived the visibility
 * filter — otherwise hiding "Reopen Job" (the common case: 93% of jobs are
 * not complete) would leave a stray rule at the top of the menu.
 */
const MORE_SECTIONS: ReadonlyArray<ReadonlyArray<MoreMenuEntry>> = [
  [
    { key: "reopen", label: "Reopen Job", Icon: RotateCcw },
    { key: "create_similar", label: "Create Similar Job", Icon: Copy },
    { key: "followup_email", label: "Send Job Follow-up Email", Icon: Mail },
  ],
  [
    { key: "text_confirmation", label: "Text Booking Confirmation", Icon: MessageSquare },
    { key: "email_confirmation", label: "Email Booking Confirmation", Icon: Send },
  ],
  [
    { key: "collect_signature", label: "Collect Signature", Icon: PenLine },
    { key: "download_costs_csv", label: "Download Job Costs CSV", Icon: Download },
    { key: "print_pdf", label: "Print or Save PDF", Icon: Printer },
  ],
  [{ key: "view_as_client", label: "View as Client", Icon: Eye }],
];

/**
 * MOBILE ONLY, and prepended. Today `Schedule Visit` and `Edit` live only in
 * the `hidden md:block` header, so on a phone ScheduleVisitDialog is mounted
 * but unreachable and there is no edit route at all. The desktop menu keeps
 * the reference's exact order; the phone gets these two on top.
 */
const MOBILE_ONLY_SECTION: ReadonlyArray<MoreMenuEntry> = [
  { key: "edit_job", label: "Edit Job", Icon: Pencil },
  { key: "schedule_visit", label: "Schedule Visit", Icon: CalendarDays },
];

/** The house dual-size icon button: 44px on touch, 28px on desktop. */
const ICON_BUTTON = "h-11 w-11 md:h-7 md:w-7";

/* ────────────────────────────────────────────────────────────────────────────
 * Small local pieces. DetailRow is declared here rather than imported from
 * JobDetail.tsx on purpose — the five job/* components share no module.
 * ──────────────────────────────────────────────────────────────────────────── */

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 text-sm">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="font-medium text-foreground text-right min-w-0 truncate">{children}</span>
    </div>
  );
}

function StatusPill({ tone, label }: { tone: StatusTone; label: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap",
        STATUS_BADGE[tone],
      )}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_DOT[tone])} />
      {label}
    </span>
  );
}

function initialsOf(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/** Timestamptz — parsed raw, unlike the date-only columns. */
function formatTimestamp(value: string | null): string | null {
  if (!value) return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : format(d, "MMM d, yyyy");
}

/* ────────────────────────────────────────────────────────────────────────────
 * Component.
 * ──────────────────────────────────────────────────────────────────────────── */

export default function JobOverviewHeader({
  jobId,
  jobNumber,
  title,
  status,
  statusLabel,
  derivedStatusLabel,
  jobTypeLabel,
  endDate,
  completedAt,
  billingFrequencyLabel,
  client,
  property,
  salesperson,
  quote,
  canEdit,
  trashed,
  canCreateInvoice,
  updating,
  savingTitle,
  railCollapsed,
  moreActions,
  onStatusChange,
  onTitleSave,
  onToggleRail,
  onOpenHistory,
  onMoreAction,
  onCreateInvoice,
}: JobOverviewHeaderProps): JSX.Element {
  const { toast } = useToast();

  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(title);
  const [pendingTitle, setPendingTitle] = useState<string | null>(null);
  const wasSavingTitle = useRef(savingTitle);

  // Close the inline editor once the parent has actually landed the change:
  // either the `title` prop caught up, or `savingTitle` fell from true. If the
  // save FAILED, neither fires and the typed text is still there to retry —
  // closing optimistically would throw the user's edit away on an RLS denial.
  useEffect(() => {
    if (pendingTitle !== null && title === pendingTitle) {
      setPendingTitle(null);
      setEditingTitle(false);
    }
  }, [title, pendingTitle]);

  useEffect(() => {
    const fell = wasSavingTitle.current && !savingTitle;
    wasSavingTitle.current = savingTitle;
    if (fell) {
      setPendingTitle(null);
      setEditingTitle(false);
    }
  }, [savingTitle]);

  const startEditTitle = () => {
    setDraftTitle(title);
    setEditingTitle(true);
  };

  const handleSaveTitle = () => {
    const next = draftTitle.trim();
    // No-op on empty or unchanged — do not spend a write, and do not let a
    // blank title through: jobs.title is NOT NULL.
    if (!next || next === title) {
      setEditingTitle(false);
      return;
    }
    setPendingTitle(next);
    onTitleSave(next);
  };

  const handleStatusChange = (raw: string) => {
    const match = JOB_STATUS_OPTIONS.find((o) => o.value === raw);
    if (match) onStatusChange(match.value);
  };

  const copyToClipboard = async (value: string, what: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: `${what} copied` });
    } catch {
      toast({ title: `Couldn't copy ${what.toLowerCase()}`, variant: "destructive" });
    }
  };

  const tone: StatusTone = derivedStatusLabel ? "warning" : STATUS_TONE[status];
  const pillLabel = derivedStatusLabel ?? statusLabel;

  const actionMap = new Map<JobMoreActionKey, JobMoreAction>(
    moreActions.map((a) => [a.key, a]),
  );

  /**
   * Visibility only. ENABLED/DISABLED is the parent's call and is read
   * verbatim off `moreActions` — this component must not decide what is
   * backed. "Reopen" is additionally gated on job state, which is a state
   * question, not a backing one.
   */
  const isVisible = (key: JobMoreActionKey): boolean => {
    const action = actionMap.get(key);
    if (!action || !action.visible) return false;
    if (key === "reopen") return canEdit && (status === "complete" || status === "invoiced");
    return true;
  };

  const renderMenuEntry = (entry: MoreMenuEntry) => {
    const action = actionMap.get(entry.key);
    if (!action) return null;
    const { Icon } = entry;

    const item = (
      <DropdownMenuItem
        disabled={!action.enabled}
        onSelect={() => {
          if (action.enabled) onMoreAction(entry.key);
        }}
      >
        <Icon className="h-4 w-4 mr-2" />
        {entry.label}
      </DropdownMenuItem>
    );

    if (action.enabled) return <Fragment key={entry.key}>{item}</Fragment>;

    // A disabled DropdownMenuItem does not fire hover in every browser, so the
    // tooltip has to hang off a wrapper element, not off the item itself.
    return (
      <Tooltip key={entry.key}>
        <TooltipTrigger asChild>
          <span className="block">{item}</span>
        </TooltipTrigger>
        <TooltipContent side="left" className="max-w-[15rem]">
          {action.disabledReason ?? "Not available yet."}
        </TooltipContent>
      </Tooltip>
    );
  };

  const renderMoreMenu = (variant: "desktop" | "mobile") => {
    const sections: ReadonlyArray<ReadonlyArray<MoreMenuEntry>> =
      variant === "mobile" ? [MOBILE_ONLY_SECTION, ...MORE_SECTIONS] : MORE_SECTIONS;

    const live = sections
      .map((section) => section.filter((entry) => isVisible(entry.key)))
      .filter((section) => section.length > 0);

    if (live.length === 0) {
      return <DropdownMenuItem disabled>No actions available</DropdownMenuItem>;
    }

    return live.map((section, index) => (
      <Fragment key={section[0].key}>
        {index > 0 && <DropdownMenuSeparator />}
        {section.map(renderMenuEntry)}
      </Fragment>
    ));
  };

  const statusControl = canEdit ? (
    <div className="flex items-center gap-2">
      <Select value={status} onValueChange={handleStatusChange} disabled={updating}>
        {/*
          SelectTrigger renders role="combobox", which is NOT a name-from-content
          role: neither the selected status inside SelectValue nor the placeholder
          contributes to this control's accessible name, so it announced as an
          unlabelled combobox and getByRole("combobox", { name: ... }) matched
          nothing on this page. Same fix as CustomerCombobox.tsx.
        */}
        <SelectTrigger aria-label="Job status" className="h-8 w-[160px] text-xs font-semibold">
          <SelectValue placeholder={statusLabel} />
        </SelectTrigger>
        <SelectContent>
          {JOB_STATUS_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value} className="text-xs font-semibold">
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/*
        The derived "Requires Invoicing" signal is never stored, so it has no
        place in the select. It is shown ALONGSIDE it because the person who
        can edit the status is exactly the person who needs to see that the
        job is finished and unbilled.
      */}
      {derivedStatusLabel && <StatusPill tone="warning" label={derivedStatusLabel} />}
    </div>
  ) : (
    <StatusPill tone={tone} label={pillLabel} />
  );

  const cityLine = [
    property.city,
    [property.state, property.zip].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(", ");
  const propertyLines = [property.name, property.address, cityLine].filter(
    (line): line is string => Boolean(line),
  );
  const hasProperty = propertyLines.length > 0;

  const clientTone: StatusTone = client.status ? CLIENT_STATUS_TONE[client.status] : "neutral";
  const hasContact = Boolean(client.phone || client.email);
  const markedClosed = formatTimestamp(completedAt);

  return (
    <>
      {/* ── STICKY DESKTOP BAR ────────────────────────────────────────────── */}
      <div className="hidden md:block sticky top-0 z-20 bg-card border-b border-border px-4 md:px-6 py-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground mb-2">
          <Link to="/jobs" className="hover:text-foreground transition-colors">
            Jobs
          </Link>
          <span>/</span>
          <span className="text-foreground font-medium truncate">{title}</span>
        </div>

        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Wrench className="h-5 w-5 text-primary shrink-0" />
            {statusControl}
            {editingTitle ? (
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <Input
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveTitle();
                    if (e.key === "Escape") setEditingTitle(false);
                  }}
                  disabled={savingTitle}
                  // The other unnamed control in this header: no <label>, no
                  // placeholder, so the inline rename field announced as a bare
                  // edit box. It replaces the <h1> when open, so the heading is
                  // not there to name it either.
                  aria-label="Job title"
                  className="h-9 text-base font-semibold"
                  autoFocus
                />
                <Button size="sm" className="h-9 px-3" onClick={handleSaveTitle} disabled={savingTitle}>
                  {savingTitle ? "Saving…" : "Save"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-9 px-3"
                  onClick={() => setEditingTitle(false)}
                  disabled={savingTitle}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-1 min-w-0">
                <h1 className="text-2xl font-bold text-foreground truncate">{title}</h1>
                {canEdit && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn(ICON_BUTTON, "shrink-0 text-muted-foreground hover:text-foreground")}
                    onClick={startEditTitle}
                    aria-label="Edit job title"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button variant="ghost" size="icon" onClick={onOpenHistory} aria-label="Job history">
              <History className="h-4 w-4" />
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="gap-1.5">
                  <MoreHorizontal className="h-4 w-4" />
                  More
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {renderMoreMenu("desktop")}
              </DropdownMenuContent>
            </DropdownMenu>

            {/*
              The ONE primary action. Default solid variant = the brand blue.
              Never `success` — green means paid/complete in this app and the
              brand primary is never used as a status signal.

              Gone entirely on a trashed job rather than disabled: the trash
              banner directly above already says why, and a greyed primary
              button next to it would only ask the reader to work that out
              twice.
            */}
            {!trashed && canCreateInvoice && (
              <Button size="sm" className="gap-1.5" onClick={onCreateInvoice}>
                <Receipt className="h-4 w-4" />
                Create Invoice
              </Button>
            )}

            <Button
              variant="ghost"
              size="icon"
              className="hidden lg:inline-flex"
              onClick={onToggleRail}
              aria-label={railCollapsed ? "Show insights rail" : "Hide insights rail"}
            >
              {railCollapsed ? (
                <PanelRightOpen className="h-4 w-4" />
              ) : (
                <PanelRightClose className="h-4 w-4" />
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* ── MOBILE ACTION ROW ─────────────────────────────────────────────── */}
      {/* No mobile header of its own — JobDetail keeps <MobileHeader> above. */}
      <div className="md:hidden flex items-center justify-between gap-2 px-4 pt-4">
        {statusControl}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="h-11 gap-1.5">
              <MoreHorizontal className="h-4 w-4" />
              More
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {renderMoreMenu("mobile")}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* ── CLIENT CARD + DETAILS GRID ────────────────────────────────────── */}
      <div className="w-full px-4 md:px-6 pt-4 md:pt-6 grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* LEFT: client */}
        <Card className="md:col-span-1">
          <CardContent className="p-4 md:p-6">
            {client.isCommercial && client.businessName && (
              <p className="text-sm font-medium text-muted-foreground">{client.businessName}</p>
            )}

            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className={cn("h-2 w-2 rounded-full shrink-0", STATUS_DOT[clientTone])} />
                {client.id ? (
                  <Link
                    to={`/customer/${client.id}`}
                    className="text-lg font-bold text-primary hover:underline truncate"
                  >
                    {client.name}
                  </Link>
                ) : (
                  <span className="text-lg font-bold text-foreground">No Client</span>
                )}
              </div>

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className={cn(ICON_BUTTON, "shrink-0 text-muted-foreground hover:text-foreground")}
                    aria-label="Client actions"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {client.id ? (
                    <DropdownMenuItem asChild>
                      <Link to={`/customer/${client.id}`}>
                        <Eye className="h-4 w-4 mr-2" />
                        View Client
                      </Link>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem disabled>
                      <Eye className="h-4 w-4 mr-2" />
                      View Client
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    disabled={!client.phone}
                    onSelect={() => {
                      if (client.phone) void copyToClipboard(client.phone, "Phone number");
                    }}
                  >
                    <Copy className="h-4 w-4 mr-2" />
                    Copy Phone
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!client.email}
                    onSelect={() => {
                      if (client.email) void copyToClipboard(client.email, "Email address");
                    }}
                  >
                    <Copy className="h-4 w-4 mr-2" />
                    Copy Email
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <div className="mt-4">
              <h4 className="font-semibold text-foreground text-sm mb-1">Property Address</h4>
              {hasProperty ? (
                property.id ? (
                  <Link
                    to={`/location/${property.id}`}
                    className="block text-sm text-foreground hover:text-primary transition-colors"
                  >
                    {propertyLines.map((line) => (
                      <span key={line} className="block">
                        {line}
                      </span>
                    ))}
                  </Link>
                ) : (
                  <div className="text-sm text-foreground">
                    {propertyLines.map((line) => (
                      <span key={line} className="block">
                        {line}
                      </span>
                    ))}
                  </div>
                )
              ) : (
                <p className="text-sm text-muted-foreground">No property assigned</p>
              )}
            </div>

            <div className="mt-4">
              {hasContact ? (
                <div className="space-y-1 text-sm">
                  {client.phone && (
                    <div>
                      <PhoneLink phone={client.phone} className="text-primary hover:underline">
                        {client.phone}
                      </PhoneLink>
                    </div>
                  )}
                  {client.email && (
                    <div>
                      <a
                        href={`mailto:${client.email}`}
                        className="text-primary hover:underline break-all"
                      >
                        {client.email}
                      </a>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No contact info</p>
              )}
            </div>
          </CardContent>
        </Card>

        {/* CENTRE: job details */}
        <Card className="md:col-span-2">
          <CardContent className="p-4 md:p-6">
            <div className="space-y-3">
              {/* job_number IS nullable — never render "#null". */}
              <DetailRow label="Job #">{jobNumber === null ? "—" : `#${jobNumber}`}</DetailRow>
              <Separator />

              {/* The KIND of work, not a one-off/recurring choice: jobs are
                  one-off only in this product (owner ruling 1). */}
              <DetailRow label="Job type">{jobTypeLabel || "—"}</DetailRow>
              <Separator />

              {/* "End date", deliberately: a one-off job ends the day it
                  starts, and there is no jobs.end_date. */}
              <DetailRow label="End date">{formatDateOnly(endDate)}</DetailRow>
              <Separator />

              <DetailRow label="Marked closed">{markedClosed ?? "No"}</DetailRow>
              <Separator />

              {/* Static copy. Single bill only — no column, no control. */}
              <DetailRow label="Billing frequency">{billingFrequencyLabel}</DetailRow>
              <Separator />

              {/* Reads the CUSTOMER's flag. There is deliberately no
                  job-level autopay column; it is changed on the customer. */}
              <DetailRow label="Automatic payments">
                {client.id ? (
                  <Link to={`/customer/${client.id}`} className="text-primary hover:underline">
                    {client.autopayEnabled ? "Yes" : "No"}
                  </Link>
                ) : (
                  "—"
                )}
              </DetailRow>
              <Separator />

              <DetailRow label="Salesperson">
                {salesperson ? (
                  <span className="inline-flex items-center gap-2 justify-end">
                    <Avatar className="h-5 w-5">
                      {salesperson.avatarUrl && (
                        <AvatarImage src={salesperson.avatarUrl} alt={salesperson.fullName} />
                      )}
                      <AvatarFallback className="text-[10px] font-semibold">
                        {initialsOf(salesperson.fullName)}
                      </AvatarFallback>
                    </Avatar>
                    <span className="truncate">{salesperson.fullName}</span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">Unassigned</span>
                )}
              </DetailRow>
              <Separator />

              {/* 93% of jobs have no quote — the em dash is the common case. */}
              <DetailRow label="From Quote">
                {quote ? (
                  <Link to={`/quotes/${quote.id}`} className="text-primary hover:underline">
                    {quote.label}
                  </Link>
                ) : (
                  "—"
                )}
              </DetailRow>
              <Separator />

              {/* jobs.status IS the stage. No dot, no control here — the
                  control is the pill/select in the top bar. */}
              <DetailRow label="Job Stage">{statusLabel}</DetailRow>
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
