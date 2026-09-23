/**
 * Job detail — the composition root for the five presentational cards in
 * src/components/job/*.
 *
 * THE DIVISION OF LABOUR. Every Supabase read and every Supabase write lives in
 * this file; the five components take plain data and callbacks. That is both
 * the brief's rule and a CI one: scripts/schema-audit/baseline.json pins a
 * write count against THIS path, and a query in a component file would start
 * at 0 and fail the audit outright.
 *
 * THE RULE THAT SHAPES EVERY QUERY BELOW. An error must never degrade into an
 * empty list that the UI then presents as "no data". So each query binds and
 * checks `error`, throws it, and this component destructures `isError` and
 * hands the components an explicit `...Error` flag. "Nothing here", "the read
 * broke" and "this table has not been migrated yet" are three different
 * screens, never one.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2, MoreHorizontal, Pencil, Play, RotateCcw, Square, Trash2 } from "lucide-react";
import type { Database } from "@/integrations/supabase/types";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useCompany } from "@/hooks/useCompany";
import { useToast } from "@/hooks/use-toast";
import { PRINT_UNAVAILABLE_TOAST, printCurrentPage } from "@/lib/print-document";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import { logActivity } from "@/lib/activity-log";
import { paginateAll } from "@/lib/paginate";
import { fetchRouteTechs } from "@/lib/route-techs";
import { reportDbError } from "@/lib/db-errors";
import { toDollars } from "@/lib/money";
import { clockInRefusal, jobTakesNewTime } from "@/lib/job-clock";
import { jobTeam, nextLead } from "@/lib/job-team";
import { cn } from "@/lib/utils";
import { csvLine } from "@/lib/csv";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import MobileHeader from "@/components/MobileHeader";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { RecordProvenance } from "@/components/RecordProvenance";
import { DocumentCompanyHeader } from "@/components/DocumentCompanyHeader";
import { ClientPreviewDialog } from "@/components/ClientPreviewDialog";
import { JobPhotos } from "@/components/JobPhotos";
import ScheduleVisitDialog from "@/components/ScheduleVisitDialog";
import ActivityFeedSheet from "@/components/ActivityFeedSheet";
import { completedAtOnStatusChange, jobNeedsInvoice } from "@/lib/job-status";
import { saveCsv } from "@/lib/save-file";
import { openTimeEntryKey } from "@/hooks/useOpenJobTimeEntry";
import { JOB_ACTION_UNAVAILABLE } from "@/components/job/job-action-reasons";
import { jobQuoteTotals } from "@/lib/job-quote-totals";

import JobOverviewHeader, {
  type JobClientSummary,
  type JobMoreAction,
  type JobMoreActionKey,
  type JobPersonSummary,
  type JobPropertySummary,
  type JobQuoteLink,
  type JobStatus,
} from "@/components/job/JobOverviewHeader";
import JobInsightsRail, {
  type JobCostSource,
  type JobNote,
  type JobPlanBadge,
  type JobProfitMargin,
  type JobRevenueSource,
} from "@/components/job/JobInsightsRail";
import JobProductService, {
  type JobLineItem,
  type JobTotals,
} from "@/components/job/JobProductService";
import JobCostTracking, {
  type JobExpenseRow,
  type JobOpenTimeEntry,
  type JobTimeEntry,
} from "@/components/job/JobCostTracking";
import JobScheduleBilling, {
  type JobInvoiceRow,
  type JobVisitRow,
  type VisitStatusFilter,
} from "@/components/job/JobScheduleBilling";

/* ──────────────────────────────────────────────────────────────────────────
 * Constants
 * ────────────────────────────────────────────────────────────────────────── */

const STATUS_LABELS: Record<JobStatus, string> = {
  unscheduled: "Unscheduled",
  scheduled: "Scheduled",
  in_progress: "In Progress",
  complete: "Completed",
  invoiced: "Invoiced",
  cancelled: "Cancelled",
};

/**
 * jobs.job_type is FREE TEXT and means the KIND of work ("filter clean",
 * "green-to-clean"). This map covers a minority of real values, so the
 * title-cased fallback is the common path, not the exception.
 */
const JOB_TYPE_LABELS: Record<string, string> = {
  repair: "Repair",
  service_call: "Service Call",
  sales_call: "Sales Call",
  pool_startup: "Pool Startup",
  weekly_maintenance: "Weekly Maintenance",
  biweekly_maintenance: "Bi-Weekly Maintenance",
  triweekly_maintenance: "Tri-Weekly Maintenance",
};

const PRIORITY_LABELS: Record<Database["public"]["Enums"]["job_priority"], string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

/** Nothing stores a margin threshold — see the schema ruling. This is UI-only. */
const LOW_MARGIN_THRESHOLD_PCT = 20;

/** Owner ruling 4: single bill only. Static copy, no control. */
const BILLING_FREQUENCY_LABEL = "Single bill";
/** Static product copy. No automation row carries a job_id. */
const REMINDER_SENTENCE = "When the job is marked closed";
/** Checklists are per-visit; no job-level source exists. */
const CHECKLISTS_LABEL = "Set per visit";

const RAIL_STORAGE_KEY = "job-detail:rail-collapsed";

const EXPENSE_EXCLUDED_STATUSES = new Set(["rejected", "denied", "archived"]);

/** A stable empty crew, so the team memo below does not rebuild on every render before the read lands. */
const NO_TEAM_ROWS: string[] = [];

/* ──────────────────────────────────────────────────────────────────────────
 * Row shapes. The embeds are named explicitly so nothing in this file needs
 * `any` — src/components/job/* has no lint baseline and this page's own
 * `no-explicit-any` count only ever ratchets down.
 * ────────────────────────────────────────────────────────────────────────── */

type JobsRow = Database["public"]["Tables"]["jobs"]["Row"];

interface JobCustomerEmbed {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  customer_type: string | null;
  business_name: string | null;
  status: Database["public"]["Enums"]["customer_status"];
  autopay_enabled: boolean | null;
}

interface JobLocationEmbed {
  id: string;
  name: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  gate_code: string | null;
  assigned_agent_id: string | null;
}

type JobDetailRow = JobsRow & {
  customers: JobCustomerEmbed | null;
  locations: JobLocationEmbed | null;
};

interface ProfileRow {
  id: string;
  user_id: string | null;
  full_name: string;
  avatar_url: string | null;
}

interface QuoteRow {
  id: string;
  quote_number: number | null;
  subject: string | null;
  amount_total: number;
  deposit_mode: string | null;
  deposit_type: string | null;
  deposit_value: number | null;
  deposit_paid_cents: number;
}

interface QuoteLineItemRow {
  id: string;
  description: string;
  quantity: number;
  unit_amount: number | null;
  unit_price_cents: number;
  amount: number | null;
  sort_order: number;
  product_id: string | null;
}

interface ExpenseQueryRow {
  id: string;
  title: string | null;
  category: string | null;
  expense_date: string;
  amount_cents: number;
  status: string | null;
}

interface VisitQueryRow {
  id: string;
  scheduled_date: string;
  scheduled_time: string | null;
  status: Database["public"]["Enums"]["visit_status"];
  /** visits.title — what ScheduleVisitDialog's "Visit title" field writes. */
  title: string | null;
  notes: string | null;
  agent_id: string | null;
}

interface InvoiceQueryRow {
  id: string;
  invoice_number: number | null;
  status: Database["public"]["Enums"]["invoice_status"];
  due_date: string | null;
  description: string | null;
  amount_due: number;
  amount_paid: number;
}

interface JobNoteRow {
  id: string;
  body: string;
  user_id: string | null;
  created_at: string;
}

interface TimeEntryRow {
  id: string;
  agent_id: string;
  started_at: string;
  ended_at: string | null;
  duration_minutes: number | null;
  note: string | null;
}

interface OpenEntryRow {
  id: string;
  job_id: string;
  started_at: string;
}

/* ──────────────────────────────────────────────────────────────────────────
 * Helpers
 * ────────────────────────────────────────────────────────────────────────── */

function readRailCollapsed(): boolean {
  // There is no per-user UI-preference table (notification_preferences is
  // unrelated), and a private window can throw on the read itself.
  try {
    return window.localStorage.getItem(RAIL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeRailCollapsed(value: boolean): void {
  try {
    window.localStorage.setItem(RAIL_STORAGE_KEY, value ? "1" : "0");
  } catch {
    /* Storage blocked. The preference is a nicety; losing it is not an error. */
  }
}

/**
 * "This table has not been migrated into this environment yet" is NOT the same
 * failure as "the read broke", and the components take separate props for the
 * two. Postgres answers 42P01 for a missing relation; PostgREST answers
 * PGRST205 when its schema cache has never seen it.
 */
function isMissingRelation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: unknown; message?: unknown };
  if (e.code === "42P01" || e.code === "PGRST205" || e.code === "PGRST204") return true;
  return typeof e.message === "string" && /schema cache|does not exist/i.test(e.message);
}

function titleCase(value: string): string {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Quote line descriptions encode two or three fields in one text column as
 * `${optional ? "[OPTIONAL] " : ""}${name}: ${description}`.
 *
 * Split on ": " and skip 2 — the canonical reader used by QuoteDetail and
 * ClientPreviewDialog. The old JobDetail split on a bare ":" and skipped 1, so
 * "Pump 2:1 Ratio: mounted on pad" was named "Pump 2" here and "Pump 2:1
 * Ratio" on the quote page: one row, two names, two screens.
 *
 * The prefix is removed with slice(), never replace() — replace would also
 * strip a second "[OPTIONAL] " embedded in the description body.
 */
function parseLineDescription(raw: string | null): {
  name: string;
  description: string;
  optional: boolean;
} {
  let text = (raw || "").trim();
  const optional = text.startsWith("[OPTIONAL] ");
  if (optional) text = text.slice("[OPTIONAL] ".length);
  const idx = text.indexOf(": ");
  if (idx < 0) return { name: text || "—", description: "", optional };
  return {
    name: text.slice(0, idx).trim() || "—",
    description: text.slice(idx + 2).trim(),
    optional,
  };
}

/* ──────────────────────────────────────────────────────────────────────────
 * Page
 * ────────────────────────────────────────────────────────────────────────── */

export default function JobDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // isReporter: a read-only seat writes nothing -- the database's role fence
  // refuses its clock entries, notes, photos, visits and jobs -- so none of
  // those controls is offered to it.
  const { user, isAdmin, isManager, isReporter } = useAuth();
  /** The ROLE half of "may edit". The record half — whether this job is in the
   *  trash — is folded in below, once the job itself has loaded. */
  const canManage = isAdmin || isManager;
  // The same rule as InvoiceCreate's canAccess: anyone else is sent to /home.
  const canCreateInvoice = canManage;
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const keyboardVisible = useKeyboardVisible();
  const { company, trialDaysLeft } = useCompany();

  const [updating, setUpdating] = useState(false);
  const [savingTitle, setSavingTitle] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [clockBusy, setClockBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [clientPreviewOpen, setClientPreviewOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState<boolean>(readRailCollapsed);
  const [marginExpanded, setMarginExpanded] = useState(false);
  const [visitStatusFilter, setVisitStatusFilter] = useState<VisitStatusFilter>("all");

  /* ── Job ───────────────────────────────────────────────────────────────
   * `select("*")` and the `locations(...)` alias are both load-bearing.
   * Narrowing the select breaks RecordProvenance, ClientPreviewDialog and
   * ScheduleVisitDialog, which read job fields this page never renders.
   * Renaming the alias to `properties(...)` compiles, typechecks, passes every
   * e2e test and silently renders "No property assigned": jobs->locations is a
   * composite FK on (company_id, property_id) that four relationships could
   * satisfy. Only ADD to the embed — here, customers.status and
   * customers.autopay_enabled.
   */
  const {
    data: job,
    isLoading: jobLoading,
    isError: jobFailed,
    error: jobError,
    refetch: refetchJob,
  } = useQuery({
    queryKey: ["job-detail", id],
    enabled: !!id,
    queryFn: async (): Promise<JobDetailRow> => {
      /* soft-delete-ok: the trash view links here to restore; a fence would turn "restore this job" into "Job not found" -- `trashed` below withdraws every write instead */
      const { data, error } = await supabase
        .from("jobs")
        .select(
          "*, customers(id, name, email, phone, address, city, state, zip, customer_type, business_name, status, autopay_enabled), locations(id, name, address, city, state, zip, gate_code, assigned_agent_id)",
        )
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data as unknown as JobDetailRow;
    },
  });

  /* ── Trash ─────────────────────────────────────────────────────────────
   * The query above deliberately has NO `.is("deleted_at", null)` filter, and
   * must not grow one: Jobs.tsx's trash view links straight here, so a filter
   * would turn "restore this job" into "Job not found" with nothing failing.
   *
   * The record stays readable; what it stops being is WRITEABLE. Everything
   * that spends money, dispatches a truck, or changes the job's state is
   * withdrawn below, and the banner says why — the old page offered the full
   * set of controls on a deleted job with no indication it was deleted at all.
   */
  const trashed = !!job?.deleted_at;
  const canEdit = canManage && !trashed;

  const quoteId = job?.quote_id ?? null;

  /* ── Document settings ─────────────────────────────────────────────────── */
  const { data: docSettings } = useQuery({
    queryKey: ["document-settings-for-job"],
    staleTime: 1000 * 60 * 5,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("document_settings")
        .select("job_contract_disclaimer, job_show_signature_line")
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  /* ── Cost visibility ───────────────────────────────────────────────────── */
  const { data: showCostsSetting } = useQuery({
    queryKey: ["company-settings-show-costs"],
    staleTime: 1000 * 60 * 5,
    queryFn: async (): Promise<boolean> => {
      const { data, error } = await supabase
        .from("company_settings")
        .select("show_costs")
        .maybeSingle();
      if (error) throw error;
      // A missing row is not "hide the costs" — the setting defaults on.
      return typeof data?.show_costs === "boolean" ? data.show_costs : true;
    },
  });
  const showCosts = showCostsSetting ?? true;

  /* ── Visits ────────────────────────────────────────────────────────────── */
  const { data: visits = [], isError: visitsFailed } = useQuery({
    queryKey: ["job-visits", id],
    enabled: !!id,
    queryFn: async (): Promise<VisitQueryRow[]> => {
      const { data, error } = await supabase
        .from("visits")
        .select("id, scheduled_date, scheduled_time, status, title, notes, agent_id")
        .eq("job_id", id!)
        .order("scheduled_date", { ascending: false });
      if (error) throw error;
      return (data || []) as VisitQueryRow[];
    },
  });

  /* ── Linked quote (deposit ledger + totals) ────────────────────────────── */
  const { data: linkedQuote, isError: quoteFailed } = useQuery({
    queryKey: ["job-linked-quote", quoteId],
    enabled: !!quoteId,
    queryFn: async (): Promise<QuoteRow> => {
      const { data, error } = await supabase
        .from("quotes")
        .select(
          "id, quote_number, subject, amount_total, deposit_mode, deposit_type, deposit_value, deposit_paid_cents",
        )
        .eq("id", quoteId!)
        .single();
      if (error) throw error;
      return data as QuoteRow;
    },
  });

  /* ── Quote line items ──────────────────────────────────────────────────── */
  const { data: quoteLineItems = [], isError: lineItemsFailed, isPending: lineItemsPending } = useQuery({
    queryKey: ["job-quote-line-items", quoteId],
    enabled: !!quoteId,
    queryFn: async (): Promise<QuoteLineItemRow[]> => {
      const { data, error } = await supabase
        .from("quote_line_items")
        .select("id, description, quantity, unit_amount, unit_price_cents, amount, sort_order, product_id")
        .eq("quote_id", quoteId!)
        .order("sort_order");
      if (error) throw error;
      return (data || []) as QuoteLineItemRow[];
    },
  });

  /* ── Per-line unit cost ────────────────────────────────────────────────
   * quote_line_items.product_id is NULL on every row in every tenant today and
   * no writer sets it, so this query is almost always disabled. It is here so
   * that the day product_id starts being written, per-line cost appears
   * without another change — and so the coverage line in the margin card can
   * tell the truth about how many lines have a known cost.
   */
  const productIds = useMemo(
    () =>
      Array.from(
        new Set(
          quoteLineItems
            .map((li) => li.product_id)
            .filter((pid): pid is string => typeof pid === "string" && pid.length > 0),
        ),
      ).sort(),
    [quoteLineItems],
  );

  const { data: productCosts, isError: productCostsFailed } = useQuery({
    queryKey: ["job-line-item-product-costs", productIds],
    enabled: productIds.length > 0,
    queryFn: async (): Promise<Record<string, number>> => {
      const { data, error } = await supabase
        .from("products_services")
        .select("id, unit_cost_cents")
        .in("id", productIds);
      if (error) throw error;
      const map: Record<string, number> = {};
      for (const row of data || []) map[row.id] = row.unit_cost_cents;
      return map;
    },
  });

  /* ── Invoices ──────────────────────────────────────────────────────────── */
  const { data: invoices = [], isError: invoicesFailed } = useQuery({
    queryKey: ["job-invoices", id],
    enabled: !!id,
    queryFn: async (): Promise<InvoiceQueryRow[]> => {
      const { data, error } = await supabase
        .from("invoices")
        .select("id, invoice_number, status, due_date, description, amount_due, amount_paid")
        .eq("job_id", id!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as InvoiceQueryRow[];
    },
  });

  /* ── Expenses ──────────────────────────────────────────────────────────
   * amount_cents (integer NOT NULL), not the nullable numeric `amount`.
   */
  const { data: expenses = [], isError: expensesFailed } = useQuery({
    queryKey: ["job-expenses", id],
    enabled: !!id,
    queryFn: async (): Promise<ExpenseQueryRow[]> => {
      const { data, error } = await supabase
        .from("expenses")
        .select("id, title, category, expense_date, amount_cents, status")
        .eq("job_id", id!)
        .order("expense_date", { ascending: false });
      if (error) throw error;
      return (data || []) as ExpenseQueryRow[];
    },
  });

  /* ── Profiles ──────────────────────────────────────────────────────────
   * PAGED. The old query was `.select("user_id, full_name")` with no filter
   * and no pagination; PostgREST caps that at 1000 rows regardless of any
   * client .limit(), so on a large tenant an assigned tech silently rendered
   * as "Unassigned" — an error-shaped answer with no error.
   *
   * `id` is selected because job_time_entries.agent_id references profiles(id),
   * NOT profiles.user_id. Those are equal on every row today; the new table
   * must not inherit that coincidence.
   */
  const { data: profiles = [], isError: profilesFailed } = useQuery({
    queryKey: ["job-detail-profiles"],
    staleTime: 1000 * 60 * 5,
    queryFn: async (): Promise<ProfileRow[]> =>
      paginateAll<ProfileRow>((from, to) =>
        supabase
          .from("profiles")
          .select("id, user_id, full_name, avatar_url")
          .order("id")
          .range(from, to),
      ),
  });

  /** Keyed on BOTH ids so a caller need not know which one a column holds. */
  const profileByAnyId = useMemo(() => {
    const map = new Map<string, ProfileRow>();
    for (const p of profiles) {
      map.set(p.id, p);
      if (p.user_id) map.set(p.user_id, p);
    }
    return map;
  }, [profiles]);

  const myProfileId = useMemo(() => {
    if (!user?.id) return null;
    const mine = profiles.find((p) => p.user_id === user.id);
    return mine?.id ?? null;
  }, [profiles, user?.id]);

  /* ── Route techs (scheduling + team assignment) ────────────────────────── */
  const { data: routeTechs = [] } = useQuery({
    queryKey: ["route-techs-for-job"],
    queryFn: () => fetchRouteTechs(),
    staleTime: 1000 * 60 * 5,
  });

  /* ── Team members ──────────────────────────────────────────────────────
   * `isError` is destructured on purpose and toggleTeamMember bails on it.
   * Swallowing this error resolved the query to an empty array, react-query
   * treated that as "nobody is assigned", and every toggle became an INSERT —
   * including for people already on the job. Do not remove the guard.
   *
   * These rows are the CREW. The job's lead is jobs.assigned_agent_id, the
   * column every route and list reads to put a job on someone's day; the card
   * used to show and write only the crew, so a tech added here was on no
   * route, and a job assigned in the form showed "None assigned". The team
   * shown and toggled is both, lead first (src/lib/job-team.ts). Ordered, so
   * the member promoted when the lead is removed is always the one shown next.
   */
  const { data: teamRows = NO_TEAM_ROWS, isError: teamMembersFailed } = useQuery({
    queryKey: ["job-team-members", id],
    enabled: !!id,
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await supabase
        .from("job_team_members")
        .select("agent_id")
        .eq("job_id", id!)
        .order("agent_id");
      if (error) throw error;
      return (data || []).map((r) => r.agent_id);
    },
  });
  const jobLeadId = job?.assigned_agent_id ?? null;
  const teamMembers = useMemo(() => jobTeam(jobLeadId, teamRows), [jobLeadId, teamRows]);

  /* ── Notes ─────────────────────────────────────────────────────────────── */
  const {
    data: noteRows = [],
    isError: notesQueryFailed,
    error: notesQueryError,
  } = useQuery({
    queryKey: ["job-notes", id],
    enabled: !!id,
    retry: false,
    queryFn: async (): Promise<JobNoteRow[]> => {
      const { data, error } = await supabase
        .from("job_notes")
        .select("id, body, user_id, created_at")
        .eq("job_id", id!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data || []) as JobNoteRow[];
    },
  });
  const notesMissing = isMissingRelation(notesQueryError);
  const notesEnabled = !notesMissing;
  const notesError = notesQueryFailed && !notesMissing;

  /* ── Time entries ──────────────────────────────────────────────────────── */
  const {
    data: entryRows = [],
    isError: entriesQueryFailed,
    error: entriesQueryError,
  } = useQuery({
    queryKey: ["job-time-entries", id],
    enabled: !!id,
    retry: false,
    queryFn: async (): Promise<TimeEntryRow[]> => {
      const { data, error } = await supabase
        .from("job_time_entries")
        .select("id, agent_id, started_at, ended_at, duration_minutes, note")
        .eq("job_id", id!)
        .order("started_at", { ascending: false });
      if (error) throw error;
      return (data || []) as TimeEntryRow[];
    },
  });
  const entriesMissing = isMissingRelation(entriesQueryError);
  const entriesEnabled = !entriesMissing;
  const entriesError = entriesQueryFailed && !entriesMissing;

  /**
   * The signed-in tech's open entry on ANY job. Scoped to their own agent_id:
   * SELECT is tenant-wide so the office can total everyone's hours, and without
   * this filter a tech would see a colleague's running clock as their own.
   * At most one row can exist — the partial unique index guarantees it.
   */
  const { data: openEntry = null } = useQuery({
    queryKey: ["job-time-entry-open", myProfileId],
    enabled: !!myProfileId && entriesEnabled,
    retry: false,
    staleTime: 0,
    queryFn: async (): Promise<OpenEntryRow | null> => {
      const { data, error } = await supabase
        .from("job_time_entries")
        .select("id, job_id, started_at")
        .eq("agent_id", myProfileId!)
        .is("ended_at", null)
        .order("started_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      return (data?.[0] as OpenEntryRow | undefined) ?? null;
    },
  });

  /**
   * Only when the running clock is on a DIFFERENT job — the component names it
   * in "You're clocked in on {jobTitle}. Clock out there first." No embed is
   * used: job_time_entries reaches jobs through a composite FK, and a second
   * one-row read is cheaper to reason about than an ambiguous embed.
   */
  const otherOpenJobId = openEntry && openEntry.job_id !== id ? openEntry.job_id : null;
  const { data: otherOpenJobTitle } = useQuery({
    queryKey: ["job-title", otherOpenJobId],
    enabled: !!otherOpenJobId,
    queryFn: async (): Promise<string | null> => {
      // A clock can legitimately still be running on a job that was trashed
      // after clock-in -- `canClock` below allows exactly that so the tech can
      // clock out. Naming the job is how they find it; fencing this would blank
      // the name and leave "Clock out there first" pointing at nothing.
      /* soft-delete-ok: must name a job that was trashed while its clock was running, so the tech can go clock out */
      const { data, error } = await supabase
        .from("jobs")
        .select("title")
        .eq("id", otherOpenJobId!)
        .maybeSingle();
      if (error) throw error;
      return data?.title ?? null;
    },
  });

  /* ── Derived: expenses ─────────────────────────────────────────────────── */
  const expenseRows = useMemo<JobExpenseRow[]>(
    () =>
      expenses.map((e) => ({
        id: e.id,
        title: e.title || "Expense",
        category: e.category,
        date: e.expense_date,
        amountCents: e.amount_cents,
        status: e.status,
        countsToward: !EXPENSE_EXCLUDED_STATUSES.has(String(e.status || "").toLowerCase()),
      })),
    [expenses],
  );
  const countedExpenses = useMemo(
    () => expenseRows.filter((e) => e.countsToward),
    [expenseRows],
  );
  const expenseTotalCents = useMemo(
    () => countedExpenses.reduce((s, e) => s + e.amountCents, 0),
    [countedExpenses],
  );

  /* ── Derived: line items ───────────────────────────────────────────────── */
  const lineItems = useMemo<JobLineItem[]>(
    () =>
      quoteLineItems.map((li) => {
        const parsed = parseLineDescription(li.description);
        // `?? 1` not `|| 1`: a stored quantity of 0 is a real value and must
        // not silently become 1.
        const quantity = li.quantity ?? 1;
        const unitPriceCents = li.unit_price_cents ?? li.unit_amount ?? 0;
        const rawCost = li.product_id ? productCosts?.[li.product_id] : undefined;
        return {
          id: li.id,
          name: parsed.name,
          // No column stores a meta tier and none is being added.
          metaLines: [],
          description: parsed.description,
          optional: parsed.optional,
          quantity,
          // 0 means UNKNOWN here, not free — products_services.unit_cost_cents
          // is 0 on every row and a rendered $0.00 would be a flattering lie.
          unitCostCents: rawCost !== undefined && rawCost > 0 ? rawCost : null,
          unitPriceCents,
          // `??` not `||` so a legitimate zero total survives.
          totalCents: li.amount ?? Math.round(quantity * unitPriceCents),
        };
      }),
    [quoteLineItems, productCosts],
  );

  const nonOptionalSubtotalCents = useMemo(
    () => lineItems.filter((li) => !li.optional).reduce((s, li) => s + li.totalCents, 0),
    [lineItems],
  );

  const lineCostCoverage = useMemo(() => {
    const total = lineItems.length;
    const known = lineItems.filter((li) => li.unitCostCents !== null).length;
    return { known, total };
  }, [lineItems]);

  /* ── Derived: money ────────────────────────────────────────────────────
   * Cents first, dollars only as a fallback. Reading only the numeric
   * jobs.estimated_cost is why the old profitability card reported $0 revenue
   * on 297 of 298 real jobs.
   */
  const estimatedCents = job
    ? job.estimated_cost_cents || Math.round(Number(job.estimated_cost ?? 0) * 100)
    : 0;
  const actualCostCents = job
    ? job.actual_cost_cents || Math.round(Number(job.actual_cost ?? 0) * 100)
    : 0;

  let revenueCents = estimatedCents;
  let revenueSource: JobRevenueSource = estimatedCents > 0 ? "job_estimate" : "none";
  if (revenueCents === 0 && nonOptionalSubtotalCents > 0) {
    revenueCents = nonOptionalSubtotalCents;
    revenueSource = "quote_lines";
  }

  // NULL means "no cost is tracked". Never 0 — a rendered zero cost is
  // indistinguishable from a genuinely free job.
  const hasJobCost = actualCostCents > 0;
  const hasExpenseCost = countedExpenses.length > 0;
  const costCents = hasJobCost || hasExpenseCost ? actualCostCents + expenseTotalCents : null;
  const costSource: JobCostSource =
    hasJobCost && hasExpenseCost
      ? "job_actual_and_expenses"
      : hasJobCost
        ? "job_actual"
        : hasExpenseCost
          ? "expenses"
          : "none";

  const margin: JobProfitMargin = {
    revenueCents,
    revenueSource,
    costCents,
    costSource,
    lineCostCoverage,
  };

  /* ── Derived: quote subtotal and deposit ───────────────────────────────
   * The quote row's stored subtotal and required-deposit columns are written
   * by no app path, so reading them showed Subtotal $0.00 and no deposit for
   * every job made from a quote built in the app (QT-18). The page derives both instead:
   * the subtotal from the quote's non-optional lines, the deposit from the
   * shared rule every other deposit reader uses (capped at the quote total,
   * "deposit" mode only). The subtotal is a dash, not a guess, until the lines
   * have loaded; job-quote-totals.ts says why.
   */
  const quoteTotals = linkedQuote
    ? jobQuoteTotals(linkedQuote, {
        status: lineItemsFailed ? "failed" : lineItemsPending ? "loading" : "loaded",
        count: quoteLineItems.length,
        nonOptionalSubtotalCents,
      })
    : null;
  const requiredDepositCents = quoteTotals?.requiredDepositCents ?? null;
  const depositLabel = quoteTotals?.depositLabel ?? null;
  const outstandingDepositCents = quoteTotals?.outstandingDepositCents ?? null;

  const totals: JobTotals = {
    subtotalCents: quoteTotals ? quoteTotals.subtotalCents : revenueCents,
    totalPriceCents: linkedQuote ? linkedQuote.amount_total : estimatedCents,
    // Job-level, never a line cost.
    totalCostCents: actualCostCents > 0 ? actualCostCents : null,
    requiredDepositCents,
    depositLabel,
    outstandingDepositCents,
  };

  const productServiceSource: "quote" | "job_estimate" | "none" = quoteId
    ? "quote"
    : estimatedCents > 0
      ? "job_estimate"
      : "none";

  /* ── Derived: time entries ─────────────────────────────────────────────── */
  const timeEntries = useMemo<JobTimeEntry[]>(
    () =>
      entryRows.map((row) => ({
        id: row.id,
        techId: row.agent_id,
        techName: profileByAnyId.get(row.agent_id)?.full_name || "Unknown",
        startedAt: row.started_at,
        endedAt: row.ended_at,
        // GENERATED in the database. Never recomputed here — two records of the
        // same number drift, which is the whole point of the generated column.
        durationMinutes: row.duration_minutes,
        note: row.note,
        isMine: !!myProfileId && row.agent_id === myProfileId,
      })),
    [entryRows, profileByAnyId, myProfileId],
  );

  const totalMinutes = useMemo(
    () => timeEntries.reduce((s, e) => s + (e.durationMinutes ?? 0), 0),
    [timeEntries],
  );

  const myOpenEntry: JobOpenTimeEntry | null = openEntry
    ? {
        id: openEntry.id,
        jobId: openEntry.job_id,
        jobTitle:
          openEntry.job_id === id
            ? job?.title || "this job"
            : otherOpenJobTitle || "another job",
        startedAt: openEntry.started_at,
      }
    : null;

  /* ── Derived: visits ───────────────────────────────────────────────────── */
  const visitRows = useMemo<JobVisitRow[]>(
    () =>
      visits.map((v) => ({
        id: v.id,
        scheduledDate: v.scheduled_date,
        scheduledTime: v.scheduled_time,
        // title is the visit's own headline, notes is the instructions field.
        title: v.title,
        instructions: v.notes,
        status: v.status,
        assignedName: v.agent_id
          ? profileByAnyId.get(v.agent_id)?.full_name ?? null
          : null,
      })),
    [visits, profileByAnyId],
  );

  const firstVisitDate = useMemo(() => {
    const dates = visits.map((v) => v.scheduled_date).filter(Boolean).sort();
    return dates[0] ?? job?.scheduled_date ?? null;
  }, [visits, job?.scheduled_date]);

  /* ── Derived: invoices ─────────────────────────────────────────────────── */
  const invoiceRows = useMemo<JobInvoiceRow[]>(
    () =>
      invoices.map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoice_number,
        dueDate: inv.due_date,
        status: inv.status,
        subject: inv.description,
        totalCents: inv.amount_due,
        balanceCents: inv.amount_due - inv.amount_paid,
      })),
    [invoices],
  );

  /* ── Derived: notes ────────────────────────────────────────────────────── */
  const notes = useMemo<JobNote[]>(
    () =>
      noteRows.map((n) => ({
        id: n.id,
        body: n.body,
        authorName: n.user_id
          ? profileByAnyId.get(n.user_id)?.full_name || "Unknown"
          : "Unknown",
        createdAt: n.created_at,
        canDelete: (!!user?.id && n.user_id === user.id) || canEdit,
      })),
    [noteRows, profileByAnyId, user?.id, canEdit],
  );

  /* ── Writes ────────────────────────────────────────────────────────────
   * All payloads are OBJECT LITERALS, never a spread variable. The schema
   * audit resolves a literal's columns; a second dynamic
   * `.update(updates as never)` would push the pinned unresolved-write count
   * from 1 to 2 and fail `npm run schema:audit`.
   */

  const jobLabel = job?.title || (job?.job_number ? `Job #${job.job_number}` : "Job");

  const handleStatusChange = useCallback(
    async (next: JobStatus) => {
      if (!id || !job) return;
      setUpdating(true);
      const completedAt = completedAtOnStatusChange(job, next, new Date().toISOString());
      const { data, error } = await supabase
        .from("jobs")
        .update({ status: next, completed_at: completedAt })
        .eq("id", id)
        // The status control is withdrawn while the job is trashed, but this is
        // the statement that actually writes, and the read that feeds this page
        // deliberately returns trashed rows (see the Trash note above). Fencing
        // here means a stale tab cannot advance a job the office deleted.
        .is("deleted_at", null)
        .select("id");
      setUpdating(false);
      if (error) {
        toast({
          title: "Error updating job",
          description: reportDbError("job status", error, {
            fallback: "The status wasn't saved.",
          }),
          variant: "destructive",
        });
        return;
      }
      // A zero-row UPDATE is a SUCCESS in Postgres: an RLS refusal comes back
      // as `{ data: [], error: null }`. Without this branch a refused status
      // change said "Job updated" and left the header's select sitting on a
      // status the row never took — the same defect as the clock-out branch.
      // Since the statement now also fences `deleted_at`, zero rows has a
      // second cause, and the message has to cover both rather than assert the
      // wrong one.
      if (!data || data.length === 0) {
        toast({
          title: "Status not changed",
          description: job.deleted_at
            ? "This job is in the trash. Restore it before changing its status."
            : "You may not have permission to change this job's status.",
          variant: "destructive",
        });
        queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
      toast({ title: "Job updated" });
      // ActivityFeedSheet and AdminAuditLog deep-link back into this page off
      // these rows. Dropping the call kills those links with nothing failing.
      logActivity({
        action: next === "complete" ? "completed" : "updated",
        entityType: "job",
        entityId: id,
        entityLabel: jobLabel,
      });
    },
    [id, job, queryClient, toast, jobLabel],
  );

  const handleTitleSave = useCallback(
    async (nextTitle: string) => {
      if (!id) return;
      const trimmed = nextTitle.trim();
      if (!trimmed) return;
      setSavingTitle(true);
      const { data, error } = await supabase
        .from("jobs")
        .update({ title: trimmed })
        .eq("id", id)
        // Same reasoning as handleStatusChange: do not rename a trashed job.
        .is("deleted_at", null)
        .select("id");
      setSavingTitle(false);
      if (error) {
        toast({
          title: "Couldn't rename the job",
          description: reportDbError("job title", error, {
            fallback: "The new name wasn't saved.",
          }),
          variant: "destructive",
        });
        return;
      }
      // `{ data: [], error: null }` is what an RLS refusal looks like, and it
      // would otherwise be reported as "Job renamed" — and logged to the
      // activity feed under the new name the row never took. The `deleted_at`
      // fence on the statement is a second way to land here, so the message
      // names both instead of asserting the one it cannot distinguish (`job`
      // is deliberately not a dependency of this callback).
      if (!data || data.length === 0) {
        toast({
          title: "Job not renamed",
          description:
            "It may be in the trash, or you may not have permission to rename it.",
          variant: "destructive",
        });
        queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
      toast({ title: "Job renamed" });
      logActivity({ action: "updated", entityType: "job", entityId: id, entityLabel: trimmed });
    },
    [id, queryClient, toast],
  );

  const handleReopen = useCallback(async () => {
    if (!id || !job) return;
    setUpdating(true);
    const { data, error } = await supabase
      .from("jobs")
      .update({
        status: job.scheduled_date ? "scheduled" : "unscheduled",
        completed_at: null,
      })
      .eq("id", id)
      // Reopening a TRASHED job is the worst of both states: still deleted, but
      // now "open", so it counts as outstanding work in every roll-up while
      // being invisible to the lists those roll-ups link to. Restore first --
      // handleRestore below is the path for that, and it clears deleted_at.
      .is("deleted_at", null)
      .select("id");
    setUpdating(false);
    if (error) {
      toast({
        title: "Couldn't reopen the job",
        description: reportDbError("job reopen", error, {
          fallback: "The job is still closed.",
        }),
        variant: "destructive",
      });
      return;
    }
    // Zero rows with no error is an RLS refusal. "Job reopened" on a job that
    // is still closed is worse than the refusal itself: the More menu hides
    // Reopen once the status looks open, so the user loses the way to retry.
    if (!data || data.length === 0) {
      toast({
        title: "Job not reopened",
        description: job.deleted_at
          ? "This job is in the trash. Restore it before reopening it."
          : "You may not have permission to reopen this job.",
        variant: "destructive",
      });
      queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
    toast({ title: "Job reopened" });
    logActivity({ action: "reopened", entityType: "job", entityId: id, entityLabel: jobLabel });
  }, [id, job, queryClient, toast, jobLabel]);

  /**
   * Restore from the trash. Mirrors Jobs.tsx's bulk restore — the same column,
   * the same `["jobs"]` invalidation — with one addition: `.select("id")` and
   * an empty-rows branch. An RLS refusal on an UPDATE comes back as
   * `{ data: [], error: null }`, so without that branch a tech would be told
   * "Job restored" while the row stayed in the trash.
   */
  const handleRestore = useCallback(async () => {
    if (!id) return;
    setRestoring(true);
    const { data, error } = await supabase
      .from("jobs")
      .update({ deleted_at: null })
      .eq("id", id)
      .select("id");
    setRestoring(false);
    if (error) {
      toast({
        title: "Couldn't restore this job",
        description: reportDbError("job restore", error, {
          fallback: "The job is still in the trash.",
        }),
        variant: "destructive",
      });
      return;
    }
    if (!data || data.length === 0) {
      toast({
        title: "Job not restored",
        description: "You may not have permission to restore this job.",
        variant: "destructive",
      });
      queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
      return;
    }
    queryClient.invalidateQueries({ queryKey: ["job-detail", id] });
    queryClient.invalidateQueries({ queryKey: ["jobs"] });
    toast({ title: "Job restored" });
    logActivity({ action: "restored", entityType: "job", entityId: id, entityLabel: jobLabel });
  }, [id, queryClient, toast, jobLabel]);

  /**
   * The refusal handed to the controls that live INSIDE the child components,
   * where there is no prop to hide a single button. A trashed job answers the
   * click with a reason; it never silently does nothing.
   */
  const refuseWhileTrashed = useCallback(() => {
    toast({
      title: "This job is in the trash",
      description: "Restore it before scheduling work or billing against it.",
      variant: "destructive",
    });
  }, [toast]);

  /**
   * A team toggle in flight, and the re-read of the card that follows it.
   *
   * Every toggle decides what to write from the page's copy of the team and
   * the lead: which branch to take, and who nextLead hands the job to. A tick
   * that lands before that copy is re-read acts on a team that is no longer
   * true. Unticking the lead hands the job to the next member; unticking that
   * member straight after, while the page still shows the old lead, hands it
   * back to the person the office just took off. So the boxes are disabled
   * until the write AND the re-read are done, and the ref refuses a tick that
   * arrives before React has rendered them disabled.
   */
  const teamBusyRef = useRef(false);
  const [teamBusy, setTeamBusy] = useState(false);

  const applyTeamToggle = useCallback(
    async (agentId: string): Promise<unknown> => {
      if (!id) return;
      // The default `[]` above is also what a failed load looks like, and the
      // branch below is DELETE-or-INSERT off exactly that value. Never write
      // against a team list we do not actually have.
      if (teamMembersFailed) {
        toast({
          title: "Team list unavailable",
          description: "Reload the job before changing its team.",
          variant: "destructive",
        });
        return;
      }
      // Every branch that refreshes RETURNS this, so toggleTeamMember below
      // keeps the boxes disabled until the card shows the job as it now is.
      const refreshTeam = () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: ["job-team-members", id] }),
          queryClient.invalidateQueries({ queryKey: ["job-detail", id] }),
          queryClient.invalidateQueries({ queryKey: ["jobs"] }),
        ]);
      const leadFailed = (error: unknown) =>
        toast({
          title: "Couldn't update team",
          description: reportDbError("job team", error, {
            fallback: "The team wasn't changed. Reload the job and try again.",
          }),
          variant: "destructive",
        });
      // A lead write that matched no row proves nothing on its own. It is what
      // removing a crew member who is not the lead looks like, and adding to a
      // job that already has a lead; it is also what a job trashed since the
      // page loaded looks like, and a write the database refused. The page's
      // copy of the job cannot tell these apart, because it goes stale under
      // the page's own writes (a second tick before the first one's re-read
      // lands), not only under someone else's. So zero rows re-reads the job,
      // and the crew write goes ahead only on a job that is still live and did
      // not refuse the lead write. `leadRefused` says, from the lead the job
      // has now, whether the lead write should have landed.
      const crewWriteRefused = async (
        title: string,
        leadRefused: (currentLead: string | null) => boolean,
      ): Promise<boolean> => {
        /* soft-delete-ok: reads deleted_at ON PURPOSE, to refuse the crew write on a job trashed since the page loaded */
        const { data: current, error } = await supabase
          .from("jobs")
          .select("id, deleted_at, assigned_agent_id")
          .eq("id", id)
          .maybeSingle();
        if (error) {
          leadFailed(error);
          return true;
        }
        if (!current || current.deleted_at) {
          toast({
            title,
            description: "This job was moved to the trash or deleted after this page loaded.",
            variant: "destructive",
          });
          return true;
        }
        if (leadRefused(current.assigned_agent_id)) {
          toast({
            title,
            description: "You may not have permission to change this job's team.",
            variant: "destructive",
          });
          return true;
        }
        return false;
      };

      // The lead is written BEFORE the crew row in both directions, so by the
      // time the crew write returns, the route assignment has already landed.
      // Each lead write is bound in the database on the person and on
      // deleted_at, not on this page's copy of the job.
      if (teamMembers.includes(agentId)) {
        // Removing the lead hands the job to the next member shown, or leaves
        // it unassigned, so it does not stay on the route of someone who is no
        // longer on it.
        const { data: leadRows, error: leadError } = await supabase
          .from("jobs")
          .update({ assigned_agent_id: nextLead(teamMembers, agentId) })
          .eq("id", id)
          .eq("assigned_agent_id", agentId)
          .is("deleted_at", null)
          .select("id");
        if (leadError) {
          leadFailed(leadError);
          return;
        }
        // A live job that still names them as lead refused the write. Deleting
        // their crew row then would leave the job on their route with the box
        // saying they are off it.
        if (
          (leadRows?.length ?? 0) === 0 &&
          (await crewWriteRefused("Couldn't remove them from the team", (lead) => lead === agentId))
        ) {
          return refreshTeam();
        }
        // A lead assigned in the job form has no crew row, so there is nothing
        // to delete for them.
        if (teamRows.includes(agentId)) {
          // The DELETE half needs `.select()`: an INSERT refused by RLS raises
          // 42501, but a refused DELETE comes back `{ data: [], error: null }`,
          // so the un-assign would have been silently dropped — the checkbox
          // flicked off, the refetch put it straight back, and nothing said why.
          const { data, error } = await supabase
            .from("job_team_members")
            .delete()
            .eq("job_id", id)
            .eq("agent_id", agentId)
            .select("agent_id");
          if (error) {
            toast({
              title: "Couldn't update team",
              description: error.message,
              variant: "destructive",
            });
            return refreshTeam();
          }
          if (!data || data.length === 0) {
            toast({
              title: "Couldn't remove them from the team",
              description: "You may not have permission to change this job's team.",
              variant: "destructive",
            });
            return refreshTeam();
          }
        }
      } else {
        // Someone added to a job with no lead becomes its lead, which puts the
        // job on their route. A job that already has a lead keeps it, and they
        // join the crew.
        const { data: leadRows, error: leadError } = await supabase
          .from("jobs")
          .update({ assigned_agent_id: agentId })
          .eq("id", id)
          .is("assigned_agent_id", null)
          .is("deleted_at", null)
          .select("id");
        if (leadError) {
          leadFailed(leadError);
          return;
        }
        // A live job that still has no lead refused the write. A crew row on
        // its own would put them on the team and on nobody's route.
        if (
          (leadRows?.length ?? 0) === 0 &&
          (await crewWriteRefused("Couldn't add them to the team", (lead) => lead === null))
        ) {
          return refreshTeam();
        }
        const { error } = await supabase
          .from("job_team_members")
          .insert({ job_id: id, agent_id: agentId });
        if (error) {
          toast({
            title: "Couldn't update team",
            description: error.message,
            variant: "destructive",
          });
          return refreshTeam();
        }
      }
      // Invalidate on SUCCESS — the UI used to refresh regardless and show a
      // team state that never actually saved. The failure branches above
      // refresh too, except a lead write that errored, so the card shows what
      // did change or what the job has become since the page loaded.
      return refreshTeam();
    },
    [id, teamMembers, teamRows, teamMembersFailed, queryClient, toast],
  );

  const toggleTeamMember = useCallback(
    async (agentId: string) => {
      if (teamBusyRef.current) return;
      teamBusyRef.current = true;
      setTeamBusy(true);
      try {
        await applyTeamToggle(agentId);
      } finally {
        teamBusyRef.current = false;
        setTeamBusy(false);
      }
    },
    [applyTeamToggle],
  );

  const handleAddNote = useCallback(
    // Resolves whether the note saved, so the composer keeps the typed text
    // when it did not.
    async (body: string): Promise<boolean> => {
      const trimmed = body.trim();
      if (!id || !trimmed || !user?.id) return false;
      setSavingNote(true);
      const { error } = await supabase
        .from("job_notes")
        .insert({ job_id: id, body: trimmed, user_id: user.id });
      setSavingNote(false);
      if (error) {
        toast({
          title: "Couldn't save the note",
          description: reportDbError("job note", error, {
            fallback: "Your note wasn't saved. Copy it before leaving this page.",
          }),
          variant: "destructive",
        });
        return false;
      }
      queryClient.invalidateQueries({ queryKey: ["job-notes", id] });
      toast({ title: "Note added" });
      return true;
    },
    [id, user?.id, queryClient, toast],
  );

  const handleDeleteNote = useCallback(
    async (noteId: string) => {
      if (!id) return;
      const { data, error } = await supabase
        .from("job_notes")
        .delete()
        .eq("id", noteId)
        .select("id");
      if (error) {
        toast({
          title: "Couldn't delete the note",
          description: reportDbError("job note", error, { fallback: "The note is still there." }),
          variant: "destructive",
        });
        return;
      }
      // A DELETE that matched nothing comes back `{ data: [], error: null }` —
      // which is exactly what an RLS refusal looks like. Do not report success.
      if (!data || data.length === 0) {
        toast({
          title: "Note not deleted",
          description: "You may not have permission to remove this note.",
          variant: "destructive",
        });
        queryClient.invalidateQueries({ queryKey: ["job-notes", id] });
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["job-notes", id] });
      toast({ title: "Note deleted" });
    },
    [id, queryClient, toast],
  );

  const invalidateClock = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["job-time-entries", id] });
    queryClient.invalidateQueries({ queryKey: ["job-time-entry-open", myProfileId] });
    // The tech's route screen owns its own open-entry query; keep the two
    // surfaces from disagreeing about whether a clock is running.
    queryClient.invalidateQueries({ queryKey: openTimeEntryKey(user?.id) });
  }, [queryClient, id, myProfileId, user?.id]);

  const handleClockIn = useCallback(async () => {
    if (!id || !myProfileId) return;
    setClockBusy(true);
    // Re-read the job before starting a clock. `trashed` and the status this
    // page rendered with were loaded when it opened, and a phone left on this
    // page keeps them: that is how a stale tab booked payroll onto a job the
    // office had since put in the trash. The database does not refuse it
    // either, because a soft-deleted job still satisfies the foreign key.
    /* soft-delete-ok: reads deleted_at ON PURPOSE and refuses on it -- the page-load trashed flag is what let a stale tab book payroll onto a deleted job */
    const { data: current, error: currentError } = await supabase
      .from("jobs")
      .select("id, deleted_at, status")
      .eq("id", id)
      .maybeSingle();
    if (currentError) {
      // A read that failed is not "the job is fine". Not starting a clock is
      // recoverable; starting one on a deleted job is money.
      setClockBusy(false);
      toast({
        title: "Couldn't clock in",
        description: reportDbError("job clock-in", currentError, {
          fallback: "Your time wasn't started. Please try again.",
        }),
        variant: "destructive",
      });
      return;
    }
    const refusal = clockInRefusal(current);
    if (refusal) {
      setClockBusy(false);
      toast({
        title: "Can't clock in on this job",
        description:
          refusal.reason === "missing" ? "This job isn't available any more. Reload the page." : refusal.message,
        variant: "destructive",
      });
      // Bring the page up to date, so the trash banner or the closed status
      // explains the refusal instead of the stale controls that allowed it.
      void refetchJob();
      return;
    }
    const { data, error } = await supabase
      .from("job_time_entries")
      .insert({ job_id: id, agent_id: myProfileId })
      .select("id")
      .maybeSingle();
    setClockBusy(false);
    if (error) {
      // The database is the real guard: a partial unique index on
      // (agent_id) where ended_at is null. A double tap on a flaky phone beats
      // any read-then-insert check, so translate 23505 rather than shouting a
      // raw Postgres error at a tech.
      const code = (error as { code?: string }).code;
      if (code === "23505") {
        toast({
          title: "You're already clocked in",
          description: "Clock out of the job you're on before starting another.",
          variant: "destructive",
        });
        invalidateClock();
        return;
      }
      toast({
        title: "Couldn't clock in",
        description: reportDbError("job clock-in", error, {
          fallback: "Your time wasn't started. Please try again.",
        }),
        variant: "destructive",
      });
      return;
    }
    if (!data) {
      toast({
        title: "Couldn't clock in",
        description: "The clock-in wasn't saved. Please try again.",
        variant: "destructive",
      });
      return;
    }
    toast({ title: "Clocked in" });
    invalidateClock();
  }, [id, myProfileId, toast, invalidateClock, refetchJob]);

  const handleClockOut = useCallback(
    async (entryId: string) => {
      if (!myProfileId) return;
      setClockBusy(true);
      const { data, error } = await supabase
        .from("job_time_entries")
        .update({ ended_at: new Date().toISOString() })
        .eq("id", entryId)
        .eq("agent_id", myProfileId)
        // Only close an entry that is still open, so a retry after a flaky
        // response cannot overwrite an ended_at that already landed.
        .is("ended_at", null)
        .select("id, duration_minutes");
      setClockBusy(false);
      if (error) {
        toast({
          title: "Couldn't clock out",
          description: reportDbError("job clock-out", error, {
            fallback: "Your hours weren't saved — the clock is still running.",
          }),
          variant: "destructive",
        });
        invalidateClock();
        return;
      }
      // THE important branch. `data === []` with `error === null` is what an
      // RLS refusal looks like. Reporting success here would clear the running
      // timer on screen while the row stayed open in the database — the tech's
      // hours silently lost, which is the one failure this feature cannot have.
      if (!data || data.length === 0) {
        toast({
          title: "Couldn't clock out",
          description: "Your hours weren't saved — the clock is still running. Try again.",
          variant: "destructive",
        });
        invalidateClock();
        return;
      }
      const mins = data[0].duration_minutes;
      toast({
        title:
          mins === null || mins === undefined
            ? "Clocked out"
            : `Clocked out — ${Math.floor(mins / 60)}h ${mins % 60}m logged`,
      });
      invalidateClock();
    },
    [myProfileId, toast, invalidateClock],
  );

  const handleToggleRail = useCallback(() => {
    setRailCollapsed((prev) => {
      const next = !prev;
      writeRailCollapsed(next);
      return next;
    });
  }, []);

  /* ── Job costs CSV ─────────────────────────────────────────────────────── */
  const downloadCostsCsv = useCallback(() => {
    const rows: (string | number | null)[][] = [
      ["Section", "Item", "Detail", "Date", "Quantity", "Unit price", "Amount"],
    ];
    for (const li of lineItems) {
      rows.push([
        li.optional ? "Line item (optional)" : "Line item",
        li.name,
        li.description,
        "",
        li.quantity,
        toDollars(li.unitPriceCents).toFixed(2),
        toDollars(li.totalCents).toFixed(2),
      ]);
    }
    for (const e of expenseRows) {
      rows.push([
        e.countsToward ? "Expense" : `Expense (${e.status || "excluded"})`,
        e.title,
        e.category || "",
        e.date,
        "",
        "",
        toDollars(e.amountCents).toFixed(2),
      ]);
    }
    for (const t of timeEntries) {
      rows.push([
        "Time",
        t.techName,
        t.note || "",
        t.startedAt,
        t.durationMinutes === null ? "" : `${t.durationMinutes} min`,
        "",
        // No labour rate exists anywhere in this schema. An amount here would
        // be fabricated payroll.
        "",
      ]);
    }
    // Quoted only where needed, as before; the cost file's exact text is pinned.
    const csv = rows.map((r) => csvLine(r, "when-needed")).join("\r\n");
    // Through saveCsv, not a bare <a download>: the iOS app ignores that, so
    // the button did nothing there.
    void saveCsv(csv, `job-${job?.job_number ?? id}-costs.csv`).then((ok) => {
      if (!ok) toast({ title: "Couldn't save the CSV", variant: "destructive" });
    });
  }, [lineItems, expenseRows, timeEntries, job?.job_number, id, toast]);

  /* ── More menu ─────────────────────────────────────────────────────────── */
  const moreActions = useMemo<JobMoreAction[]>(() => {
    const closed = job?.status === "complete" || job?.status === "invoiced";
    return [
      { key: "reopen", enabled: true, visible: !!canEdit && closed },
      { key: "create_similar", enabled: true, visible: !isReporter },
      {
        key: "followup_email",
        enabled: false,
        visible: true,
        disabledReason: "There's no job follow-up email template yet.",
      },
      {
        key: "text_confirmation",
        enabled: false,
        visible: true,
        disabledReason: JOB_ACTION_UNAVAILABLE.text_confirmation,
      },
      {
        key: "email_confirmation",
        enabled: false,
        visible: true,
        disabledReason: JOB_ACTION_UNAVAILABLE.email_confirmation,
      },
      {
        key: "collect_signature",
        enabled: false,
        visible: true,
        disabledReason: "Signatures are printed and signed on paper — nothing captures one here.",
      },
      { key: "download_costs_csv", enabled: true, visible: true },
      { key: "print_pdf", enabled: true, visible: true },
      { key: "view_as_client", enabled: true, visible: true },
      // `edit_job` and `reopen` are already gone with canEdit while the job is
      // trashed. Scheduling a visit is the one left that would send someone to
      // a property for work that has been deleted, so it says so.
      { key: "edit_job", enabled: true, visible: !!canEdit },
      {
        key: "schedule_visit",
        enabled: !trashed,
        visible: !isReporter,
        disabledReason: "This job is in the trash. Restore it before scheduling a visit.",
      },
    ];
  }, [job?.status, canEdit, trashed, isReporter]);

  const handleMoreAction = useCallback(
    (key: JobMoreActionKey) => {
      if (!job) return;
      switch (key) {
        case "reopen":
          void handleReopen();
          return;
        case "create_similar":
          navigate(`/jobs/new?clone=${job.id}`);
          return;
        case "download_costs_csv":
          downloadCostsCsv();
          return;
        case "print_pdf":
          // The iOS app ignores window.print(), so say so there (XC-28).
          if (printCurrentPage() === "unavailable") toast(PRINT_UNAVAILABLE_TOAST);
          return;
        case "view_as_client":
          setClientPreviewOpen(true);
          return;
        // Both of these are already withdrawn from the menu while the job is
        // trashed — `edit_job` with canEdit, `schedule_visit` with enabled —
        // so neither branch fires today. They re-check anyway: this switch is
        // the last place before a navigation and a dialog that the banner
        // promises are unavailable, and a visibility flag is not a fence.
        case "edit_job":
          if (trashed) {
            refuseWhileTrashed();
            return;
          }
          navigate(`/jobs/new?edit=${job.id}`);
          return;
        case "schedule_visit":
          if (trashed) {
            refuseWhileTrashed();
            return;
          }
          setScheduleDialogOpen(true);
          return;
        default:
          // followup_email / text_confirmation / email_confirmation /
          // collect_signature ship disabled with a reason; they never fire.
          return;
      }
    },
    [job, navigate, handleReopen, downloadCostsCsv, trashed, refuseWhileTrashed, toast],
  );

  /* ── Loading / not found / failed ─────────────────────────────────────── */
  if (jobLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  // A failed read is NOT a missing record. Before this branch existed, an RLS
  // denial, a network drop and a 400 from a bad column all rendered as "Job not
  // found", indistinguishable from a job someone deleted.
  if (jobFailed) {
    return (
      <div className="min-h-screen bg-background">
        <MobileHeader title="Job" showBack />
        <div className="w-full px-4 md:px-6 py-6">
          <QueryErrorState
            title="Couldn't load this job"
            error={jobError}
            onRetry={() => void refetchJob()}
          />
        </div>
      </div>
    );
  }

  if (!job) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <p className="text-muted-foreground">Job not found</p>
        <Button variant="outline" onClick={() => navigate("/jobs")}>
          Back to Jobs
        </Button>
      </div>
    );
  }

  /* ── Props for the five components ─────────────────────────────────────── */

  const customer = job.customers;
  const location = job.locations;

  const client: JobClientSummary = {
    id: job.customer_id ?? null,
    name: customer?.name || "No Client",
    businessName: customer?.business_name ?? null,
    isCommercial: customer?.customer_type === "commercial",
    status: customer?.status ?? null,
    phone: customer?.phone ?? null,
    email: customer?.email ?? null,
    // Owner ruling 5: automatic payments already live on the CUSTOMER. There is
    // deliberately no job-level column; this row reads and links through.
    autopayEnabled: customer?.autopay_enabled ?? null,
  };

  const property: JobPropertySummary = {
    id: location?.id ?? null,
    name: location?.name ?? null,
    address: location?.address ?? null,
    city: location?.city ?? null,
    state: location?.state ?? null,
    zip: location?.zip ?? null,
  };

  // jobs.salesperson_id — the column JobCreate now writes — NOT created_by.
  // created_by means "who clicked Save": it named the office manager who typed
  // the job in as the person who sold it, and on 298 of 304 rows it is NULL, so
  // the row read "Unassigned" for almost every real job whether or not a
  // salesperson had been chosen. Never fall back to it.
  //
  // Resolved client-side: the embed would need `profiles(...)` on a jobs select
  // and jobs reaches profiles through a COMPOSITE fk, which PostgREST cannot
  // disambiguate from the other candidates any more than it can for locations.
  //
  // An id that is set but does not resolve renders "Unknown", never
  // "Unassigned" — the header's empty state means "nobody was chosen", and a
  // profile this page failed to page in is not that.
  const salespersonProfile = job.salesperson_id
    ? profileByAnyId.get(job.salesperson_id)
    : undefined;
  const salesperson: JobPersonSummary | null = job.salesperson_id
    ? {
        id: salespersonProfile?.id ?? job.salesperson_id,
        fullName: salespersonProfile?.full_name ?? "Unknown",
        avatarUrl: salespersonProfile?.avatar_url ?? null,
      }
    : null;

  const quoteLink: JobQuoteLink | null = quoteId
    ? {
        id: quoteId,
        label: linkedQuote?.quote_number
          ? `Quote #${linkedQuote.quote_number}`
          : linkedQuote?.subject || "View quote",
      }
    : null;

  // A void invoice billed nothing, so it does not clear the flag: the Jobs list
  // and the Home pipeline count such a job as still needing an invoice. The
  // Billing card keeps listing the void invoice; only this label ignores it.
  const derivedStatusLabel =
    !invoicesFailed &&
    jobNeedsInvoice(
      job.status,
      invoices.map((i) => i.status),
    )
      ? "Requires Invoicing"
      : null;

  const jobTypeLabel = job.job_type
    ? JOB_TYPE_LABELS[job.job_type] || titleCase(job.job_type)
    : "—";

  const plan: JobPlanBadge | null = company
    ? { plan: company.plan, status: company.status, trialDaysLeft }
    : null;

  // A tech clocks in from the job page because the job page IS the field
  // surface for a job: RouteStopRow navigates job stops to /jobs/:id.
  // Only complete and cancelled close the clock (jobTakesNewTime says why
  // invoiced does not). handleClockIn re-checks the same rule against the job
  // as it is now, so the button and the refusal cannot disagree.
  const jobOpen = jobTakesNewTime(job.status);

  // Guarded HERE rather than at each button, because three surfaces call it:
  // the header, the mobile bar and the Schedule & Billing card.
  const goToInvoiceCreate = () => {
    if (trashed) {
      refuseWhileTrashed();
      return;
    }
    // Every entry point already hides for these roles; this stops a future one
    // from bouncing a technician off /invoices/new to /home without a word.
    if (!canCreateInvoice) {
      toast({ title: "Only owners and dispatchers can create invoices", variant: "destructive" });
      return;
    }
    navigate(`/invoices/new?jobId=${job.id}`);
  };

  const openScheduleVisit = () => {
    // The button is hidden for a read-only seat; this is the fence behind it.
    if (isReporter) {
      toast({
        title: "Your account is read-only",
        description: "It can view records and run reports, but can't add or change them.",
        variant: "destructive",
      });
      return;
    }
    if (trashed) {
      refuseWhileTrashed();
      return;
    }
    setScheduleDialogOpen(true);
  };

  const goToAddExpense = () => {
    if (trashed) {
      refuseWhileTrashed();
      return;
    }
    navigate(`/expenses?new=1&jobId=${job.id}`);
  };

  const clockedInHere = !!myOpenEntry && myOpenEntry.jobId === job.id;

  /**
   * A trashed, completed or cancelled job takes no NEW time — the entry is
   * payroll and the total feeds the margin card. But a clock ALREADY running on
   * it must stay stoppable, whichever of those happened after clock-in:
   * `canClock` is the single flag JobCostTracking uses for both directions, so
   * dropping it outright would leave the tech with a running timer and no
   * control to end it, which is the one failure the clock cannot have. The old
   * `jobOpen && ...` did exactly that when the office completed or cancelled
   * the job under a running clock.
   */
  // A read-only seat can never have a running entry (its job_time_entries
  // insert is refused), so leaving it out cannot strand a running clock. A
  // running clock stays stoppable whatever the job's status (JB-03).
  const canClock = !isReporter && !!myProfileId && (clockedInHere || (jobOpen && !trashed));

  const trashedOnLabel = (() => {
    if (!job.deleted_at) return null;
    const d = new Date(job.deleted_at);
    return isNaN(d.getTime()) ? null : format(d, "MMM d, yyyy");
  })();

  return (
    <div className="min-h-screen bg-background pb-24">
      <MobileHeader title="Job" subtitle={job.title} showBack />

      {/* ── TRASH BANNER ────────────────────────────────────────────────────
          Above everything, because until this shipped a job in the trash was
          indistinguishable from a live one: same header, same buttons, same
          Create Invoice. Restore is admin-only, matching Jobs.tsx, where the
          restore control is likewise gated on isAdmin — this page must not be
          a way around that. Not printed: it is a state of the record, not part
          of the document. */}
      {trashed && (
        <div className="w-full px-4 md:px-6 pt-4 print:hidden">
          <div className="rounded-lg border-2 border-destructive/60 bg-destructive/10 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
            <Trash2 className="h-5 w-5 text-destructive shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-destructive">This job is in the trash</p>
              <p className="text-sm text-muted-foreground">
                {trashedOnLabel ? `Deleted ${trashedOnLabel}. ` : ""}
                It stays readable, but it can&apos;t be scheduled, invoiced, edited or clocked
                against until it&apos;s restored.
              </p>
            </div>
            {isAdmin ? (
              <Button
                variant="destructive"
                className="shrink-0 gap-1.5 h-11 md:h-9"
                disabled={restoring}
                onClick={() => void handleRestore()}
              >
                <RotateCcw className="h-4 w-4" />
                {restoring ? "Restoring…" : "Restore Job"}
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground shrink-0">An admin can restore it.</p>
            )}
          </div>
        </div>
      )}

      <JobOverviewHeader
        jobId={job.id}
        jobNumber={job.job_number}
        title={job.title}
        status={job.status}
        statusLabel={STATUS_LABELS[job.status]}
        derivedStatusLabel={derivedStatusLabel}
        jobTypeLabel={jobTypeLabel}
        endDate={job.scheduled_date}
        completedAt={job.completed_at}
        billingFrequencyLabel={BILLING_FREQUENCY_LABEL}
        client={client}
        property={property}
        salesperson={salesperson}
        quote={quoteLink}
        canEdit={canEdit}
        trashed={trashed}
        canCreateInvoice={canCreateInvoice}
        updating={updating}
        savingTitle={savingTitle}
        railCollapsed={railCollapsed}
        moreActions={moreActions}
        onStatusChange={(next) => void handleStatusChange(next)}
        onTitleSave={(next) => void handleTitleSave(next)}
        onToggleRail={handleToggleRail}
        onOpenHistory={() => setHistoryOpen(true)}
        onMoreAction={handleMoreAction}
        onCreateInvoice={goToInvoiceCreate}
      />

      {/* `minmax(0,1fr)` is not optional: a bare `1fr` lets a wide table blow
          the grid out and the page body scrolls sideways. */}
      <div
        className={cn(
          "w-full px-4 md:px-6 py-6 grid gap-6",
          railCollapsed ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px]",
        )}
      >
        <div className="min-w-0 space-y-6">
          {/* Instructions, not notes — jobs.description is written by JobCreate
              from its Instructions box plus the line-item descriptions. The
              whole card is omitted when empty, exactly as before. */}
          {job.description && (
            <Card>
              <CardContent className="p-4 md:p-6">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                  Description
                </p>
                <p className="text-sm text-foreground whitespace-pre-wrap">{job.description}</p>
              </CardContent>
            </Card>
          )}

          {/* Priority + the team picker. Neither has a home in the reference
              layout, and both exist on the page this replaces — the team
              toggle in particular carries the data-corruption guard. */}
          {(canEdit || teamMembers.length > 0) && (
            <Card>
              <CardContent className="p-4 md:p-6">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-base font-bold text-foreground">Assignment</h2>
                  <Badge variant="outline" className="text-xs">
                    {PRIORITY_LABELS[job.priority]} priority
                  </Badge>
                </div>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">
                      Team
                    </p>
                    {teamMembersFailed ? (
                      <p className="text-sm text-destructive">
                        Couldn't load the team for this job.
                      </p>
                    ) : teamMembers.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {teamMembers.map((agentId) => {
                          const person =
                            profileByAnyId.get(agentId) ||
                            routeTechs.find((t) => t.user_id === agentId);
                          return (
                            <Badge key={agentId} variant="secondary" className="text-xs">
                              {person?.full_name || "Unnamed"}
                            </Badge>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">None assigned</p>
                    )}
                  </div>
                  {canEdit && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-11 w-11 md:h-7 md:w-7 text-muted-foreground hover:text-foreground shrink-0"
                          aria-label="Edit team"
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-64 p-2">
                        <p className="text-xs font-semibold text-muted-foreground px-2 py-1">
                          Assign team members
                        </p>
                        <div className="max-h-64 overflow-y-auto">
                          {routeTechs.length === 0 && (
                            <p className="text-xs text-muted-foreground px-2 py-2">
                              No techs available.
                            </p>
                          )}
                          {routeTechs.map((t) => (
                            <label
                              key={t.user_id}
                              className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted cursor-pointer text-sm"
                            >
                              <Checkbox
                                checked={teamMembers.includes(t.user_id)}
                                disabled={teamBusy}
                                onCheckedChange={() => void toggleTeamMember(t.user_id)}
                              />
                              <span>{t.full_name || "Unnamed"}</span>
                            </label>
                          ))}
                        </div>
                      </PopoverContent>
                    </Popover>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {/* The rail is NOT collapsible below lg — margin and notes are useful
              on a phone. It renders inline here and disappears at lg, where the
              real rail takes over. */}
          <div className="lg:hidden">
            <JobInsightsRail
              collapsed={false}
              expanded={marginExpanded}
              onToggleExpanded={() => setMarginExpanded((v) => !v)}
              plan={plan}
              margin={margin}
              lowMarginThresholdPct={LOW_MARGIN_THRESHOLD_PCT}
              showCosts={showCosts}
              notes={notes}
              notesEnabled={notesEnabled}
              notesError={notesError}
              savingNote={savingNote}
              canAddNotes={!isReporter}
              onAddNote={handleAddNote}
              onDeleteNote={(noteId) => void handleDeleteNote(noteId)}
            />
          </div>

          <JobProductService
            items={lineItems}
            totals={totals}
            source={productServiceSource}
            quoteId={quoteId}
            jobId={job.id}
            jobTitle={job.title}
            canEdit={canEdit}
            showCosts={showCosts}
            // The quote read and the product-cost read feed the same table; a
            // failure in either means the rows on screen are not the rows.
            itemsError={lineItemsFailed || quoteFailed || productCostsFailed}
            onEdit={() =>
              quoteId ? navigate(`/quotes/${quoteId}`) : navigate(`/jobs/new?edit=${job.id}`)
            }
          />

          <JobCostTracking
            jobId={job.id}
            entries={timeEntries}
            entriesEnabled={entriesEnabled}
            // Deliberately NOT folded in with profilesFailed, unlike visits
            // below: an unresolved tech name renders "Unknown", which asserts
            // nothing false, and the hours and totals are still correct. An
            // unresolved VISIT tech renders the italic "Unassigned", which
            // does assert something false, so that one takes the error state.
            entriesError={entriesError}
            totalMinutes={totalMinutes}
            // No labour rate exists in this schema — profiles has no rate
            // column and company_settings has mileage only. Hours, and say so.
            laborCostCents={null}
            myOpenEntry={myOpenEntry}
            canClock={canClock}
            // There is no manual time-entry form in this codebase, and shipping
            // a button that silently does nothing is worse than not shipping
            // one. See follow-ups.
            canManageEntries={false}
            clockBusy={clockBusy}
            onClockIn={() => void handleClockIn()}
            onClockOut={(entryId) => void handleClockOut(entryId)}
            onAddManualEntry={() => undefined}
            expenses={expenseRows}
            expensesError={expensesFailed}
            expenseTotalCents={expenseTotalCents}
            onAddExpense={goToAddExpense}
          />

          <JobScheduleBilling
            jobId={job.id}
            visits={visitRows}
            visitsError={visitsFailed || profilesFailed}
            statusFilter={visitStatusFilter}
            onStatusFilterChange={setVisitStatusFilter}
            firstVisitDate={firstVisitDate}
            checklistsLabel={CHECKLISTS_LABEL}
            checklistsEditable={false}
            // jobs.scheduled_time is a single TEXT start; no window is stored.
            arrivalWindowLabel={job.scheduled_time || "Anytime"}
            arrivalWindowEditable={false}
            canScheduleVisit={!isReporter}
            onScheduleVisit={openScheduleVisit}
            onOpenVisit={(visitId) => navigate(`/visit/${visitId}`)}
            reminderSentence={REMINDER_SENTENCE}
            invoices={invoiceRows}
            invoicesError={invoicesFailed}
            canCreateInvoice={canCreateInvoice}
            onCreateInvoice={goToInvoiceCreate}
            onOpenInvoice={(invoiceId) => navigate(`/invoices/${invoiceId}`)}
          />

          <JobPhotos
            jobId={job.id}
            locationId={job.property_id ?? null}
            location={
              location
                ? {
                    id: location.id,
                    name: location.name,
                    address: location.address,
                    city: location.city,
                    state: location.state,
                    zip: location.zip,
                  }
                : undefined
            }
          />

          {/* PRINT ONLY. This is the letterhead that makes "Print or Save PDF"
              produce a document with the company's name and logo on it, which
              is why it must not be deleted — but the reference job page has no
              company block on screen, and DocumentCompanyHeader returns null
              until company_settings resolves (and again for a tenant with
              nothing to show), so on screen it was an empty padded Card sitting
              at full width waiting for a query.

              A bare div, not a Card: a Card that renders null children prints
              as an empty bordered box. And no longer gated on the contract /
              signature settings it used to sit behind — those decide whether a
              CONTRACT prints, not whose letterhead is on the page. */}
          <div className="hidden print:block">
            <DocumentCompanyHeader />
          </div>

          {docSettings?.job_contract_disclaimer && (
            <Card>
              <CardContent className="p-4 md:p-6">
                <h2 className="text-base font-bold text-foreground mb-2">Contract / Disclaimer</h2>
                <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                  {docSettings.job_contract_disclaimer}
                </p>
              </CardContent>
            </Card>
          )}

          {docSettings?.job_show_signature_line && (
            <Card>
              <CardContent className="p-4 md:p-6 space-y-6">
                <h2 className="text-base font-bold text-foreground">Client Acceptance</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-4">
                  <div>
                    <div className="border-b border-foreground/40 h-10" />
                    <p className="text-xs text-muted-foreground mt-1">Client signature</p>
                  </div>
                  <div>
                    <div className="border-b border-foreground/40 h-10" />
                    <p className="text-xs text-muted-foreground mt-1">Date</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          <RecordProvenance record={job} className="px-1" />
        </div>

        {/* The lg+ rail. Below lg the copy above renders inline instead, so the
            two are mutually exclusive and never both mount. */}
        {!railCollapsed && (
          <div className="hidden lg:block">
            <JobInsightsRail
              collapsed={false}
              expanded={marginExpanded}
              onToggleExpanded={() => setMarginExpanded((v) => !v)}
              plan={plan}
              margin={margin}
              lowMarginThresholdPct={LOW_MARGIN_THRESHOLD_PCT}
              showCosts={showCosts}
              notes={notes}
              notesEnabled={notesEnabled}
              notesError={notesError}
              savingNote={savingNote}
              canAddNotes={!isReporter}
              onAddNote={handleAddNote}
              onDeleteNote={(noteId) => void handleDeleteNote(noteId)}
            />
          </div>
        )}
      </div>

      {/* Mobile sticky action bar. The page root's pb-24 exists for this. */}
      <div
        className={cn(
          "md:hidden fixed bottom-0 left-0 right-0 z-50 bg-card/95 backdrop-blur-sm border-t border-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] flex gap-2 items-stretch",
          keyboardVisible && "hidden",
        )}
      >
        {/* Trash takes over the primary slot: Restore is the only thing worth
            doing to a deleted job, and "Create Invoice" is the last button that
            should sit under a thumb on one. A clock already running still wins
            the slot, for the reason canClock spells out. */}
        {trashed && !clockedInHere ? (
          isAdmin ? (
            <Button
              variant="destructive"
              className="flex-1 h-11 gap-2 text-sm font-semibold"
              disabled={restoring}
              onClick={() => void handleRestore()}
            >
              <RotateCcw className="h-4 w-4" /> {restoring ? "Restoring…" : "Restore Job"}
            </Button>
          ) : (
            <div className="flex-1 flex items-center justify-center text-sm font-semibold text-destructive">
              In the trash
            </div>
          )
        ) : canClock && clockedInHere ? (
          <Button
            variant="destructive"
            className="flex-1 h-11 gap-2 text-sm font-semibold"
            disabled={clockBusy}
            onClick={() => myOpenEntry && void handleClockOut(myOpenEntry.id)}
          >
            <Square className="h-4 w-4" /> Clock Out
          </Button>
        ) : canClock && !myOpenEntry ? (
          <Button
            className="flex-1 h-11 gap-2 text-sm font-semibold"
            disabled={clockBusy || !entriesEnabled}
            onClick={() => void handleClockIn()}
          >
            <Play className="h-4 w-4" /> Clock In
          </Button>
        ) : canCreateInvoice ? (
          <Button
            className="flex-1 h-11 gap-2 text-sm font-semibold"
            onClick={goToInvoiceCreate}
          >
            Create Invoice
          </Button>
        ) : (
          // Only owners and dispatchers can open /invoices/new, so everyone else
          // gets the next thing they can do on a live job.
          <Button
            className="flex-1 h-11 gap-2 text-sm font-semibold"
            onClick={openScheduleVisit}
          >
            Schedule Visit
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label="More actions">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {/* Scheduling, editing and invoicing are all withdrawn while the
                job is in the trash; viewing it is not. */}
            {!trashed && !isReporter && (
              <DropdownMenuItem onClick={openScheduleVisit}>Schedule Visit</DropdownMenuItem>
            )}
            {canEdit && (
              <DropdownMenuItem onClick={() => navigate(`/jobs/new?edit=${job.id}`)}>
                Edit Job
              </DropdownMenuItem>
            )}
            {!trashed && canCreateInvoice && (
              <DropdownMenuItem onClick={goToInvoiceCreate}>Create Invoice</DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => setClientPreviewOpen(true)}>
              View as Client
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Mounted below the early returns on purpose: ScheduleVisitDialog seeds
          its state from `job` at MOUNT with no re-seeding effect, so hoisting
          it above the job query would open it with no tech pre-selected. */}
      <ScheduleVisitDialog
        open={scheduleDialogOpen}
        onOpenChange={setScheduleDialogOpen}
        job={job}
        agents={routeTechs}
      />

      <ClientPreviewDialog
        open={clientPreviewOpen}
        onOpenChange={setClientPreviewOpen}
        type="job"
        data={job}
        docSettings={docSettings}
      />

      <ActivityFeedSheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        entity={job ? { type: "job", id: job.id } : undefined}
      />
    </div>
  );
}
