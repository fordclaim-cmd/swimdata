import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import { ChevronRight, ClipboardList, FileText, Receipt, Wrench } from "lucide-react";
import { AttentionPill, IconChip, SectionHeading } from "@/components/ui/stat-tile";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Skeleton } from "@/components/ui/skeleton";
import QueryErrorState from "@/components/patterns/QueryErrorState";

/* ────────────────────────────────────────────────────────────────────────────
 * THE RPC CONTRACT
 *
 * public.workflow_pipeline_summary() returns ONE jsonb object. Every key is
 * always present and every *_cents value is INTEGER CENTS -- never dollars,
 * never a float. The database does the aggregating on purpose: PostgREST caps
 * a read at 1000 rows and a client-side .limit() cannot raise that cap, so a
 * fetch-and-count would quietly under-report the moment a tenant crosses 1000
 * invoices.
 * ──────────────────────────────────────────────────────────────────────────── */

export interface WorkflowPipelineSummary {
  work_orders: {
    new: number;
    triaged: number;
    overdue: number;
  };
  quotes: {
    approved_count: number;
    approved_cents: number;
    draft_count: number;
    draft_cents: number;
    awaiting_count: number;
    awaiting_cents: number;
  };
  jobs: {
    requires_invoicing_count: number;
    requires_invoicing_cents: number;
    active_count: number;
    active_cents: number;
    unscheduled_count: number;
    unscheduled_cents: number;
  };
  invoices: {
    awaiting_count: number;
    awaiting_cents: number;
    draft_count: number;
    draft_cents: number;
    past_due_count: number;
    past_due_cents: number;
  };
}

/* ── Parsing ────────────────────────────────────────────────────────────────
 * A missing key must NOT read as zero. "0 past due" and "the aggregate did not
 * return past_due_count" are the same pixels on screen and opposite facts, and
 * that confusion is the defining bug class in this repo. So every field is
 * required here, and anything short of the full contract throws -- React Query
 * turns that into the visible failure state below instead of a confident zero.
 */

function objectAt(source: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = source[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`workflow_pipeline_summary returned no "${key}" group`);
  }
  return value as Record<string, unknown>;
}

function intAt(source: Record<string, unknown>, group: string, key: string): number {
  const value = source[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`workflow_pipeline_summary returned no ${group}.${key}`);
  }
  return value;
}

function parseSummary(raw: unknown): WorkflowPipelineSummary {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("workflow_pipeline_summary returned an unexpected shape");
  }
  const root = raw as Record<string, unknown>;

  const workOrders = objectAt(root, "work_orders");
  const quotes = objectAt(root, "quotes");
  const jobs = objectAt(root, "jobs");
  const invoices = objectAt(root, "invoices");

  return {
    work_orders: {
      new: intAt(workOrders, "work_orders", "new"),
      triaged: intAt(workOrders, "work_orders", "triaged"),
      overdue: intAt(workOrders, "work_orders", "overdue"),
    },
    quotes: {
      approved_count: intAt(quotes, "quotes", "approved_count"),
      approved_cents: intAt(quotes, "quotes", "approved_cents"),
      draft_count: intAt(quotes, "quotes", "draft_count"),
      draft_cents: intAt(quotes, "quotes", "draft_cents"),
      awaiting_count: intAt(quotes, "quotes", "awaiting_count"),
      awaiting_cents: intAt(quotes, "quotes", "awaiting_cents"),
    },
    jobs: {
      requires_invoicing_count: intAt(jobs, "jobs", "requires_invoicing_count"),
      requires_invoicing_cents: intAt(jobs, "jobs", "requires_invoicing_cents"),
      active_count: intAt(jobs, "jobs", "active_count"),
      active_cents: intAt(jobs, "jobs", "active_cents"),
      unscheduled_count: intAt(jobs, "jobs", "unscheduled_count"),
      unscheduled_cents: intAt(jobs, "jobs", "unscheduled_cents"),
    },
    invoices: {
      awaiting_count: intAt(invoices, "invoices", "awaiting_count"),
      awaiting_cents: intAt(invoices, "invoices", "awaiting_cents"),
      draft_count: intAt(invoices, "invoices", "draft_count"),
      draft_cents: intAt(invoices, "invoices", "draft_cents"),
      past_due_count: intAt(invoices, "invoices", "past_due_count"),
      past_due_cents: intAt(invoices, "invoices", "past_due_cents"),
    },
  };
}

/* ── Money ──────────────────────────────────────────────────────────────────
 * Cents in, string out, integer arithmetic throughout. Figures at or above
 * $10,000 are abbreviated the way the reference does ($37.4k, $1.7M); anything
 * under that stays exact, because "$5,603" abbreviated to "$5.6k" loses money
 * the operator is looking straight at.
 */

// The THRESHOLD for abbreviating is $10,000; the UNIT of a "k" is $1,000. They
// used to be the same constant, so every k-figure was ten times too small:
// $10,000 rendered as "$1k" and $108,000 as "$10.8k".
const CENTS_PER_THOUSAND_DOLLARS = 100_000;
const CENTS_PER_10K_DOLLARS = 1_000_000;
const CENTS_PER_MILLION_DOLLARS = 100_000_000;
const CENTS_PER_BILLION_DOLLARS = 100_000_000_000;

function abbreviate(absCents: number, unitCents: number, suffix: string): string {
  // Tenths of the unit, so 3_740_000c -> 374 -> "37.4k". One decimal below 100
  // units, none above, which is what keeps "$370k" from reading "$370.0k".
  const tenths = Math.round(absCents / (unitCents / 10));
  if (tenths >= 1000) return `${Math.round(absCents / unitCents)}${suffix}`;
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  return frac === 0 ? `${whole}${suffix}` : `${whole}.${frac}${suffix}`;
}

function exactDollars(absCents: number): string {
  const dollars = Math.floor(absCents / 100);
  const remainder = absCents % 100;
  const whole = dollars.toLocaleString("en-US");
  return remainder === 0 ? whole : `${whole}.${String(remainder).padStart(2, "0")}`;
}

function formatCents(cents: number): string {
  const rounded = Math.trunc(cents);
  const abs = Math.abs(rounded);
  const sign = rounded < 0 ? "-" : "";

  if (abs >= CENTS_PER_BILLION_DOLLARS) return `${sign}$${abbreviate(abs, CENTS_PER_BILLION_DOLLARS, "B")}`;
  if (abs >= CENTS_PER_MILLION_DOLLARS) return `${sign}$${abbreviate(abs, CENTS_PER_MILLION_DOLLARS, "M")}`;
  if (abs >= CENTS_PER_10K_DOLLARS) return `${sign}$${abbreviate(abs, CENTS_PER_THOUSAND_DOLLARS, "k")}`;
  return `${sign}$${exactDollars(abs)}`;
}

function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

/* ── Stage model ────────────────────────────────────────────────────────────
 * NAVIGATION NOTE. Every figure here is a question ("which nine are past
 * due?"), so each one is a link. It links to the PLAIN list page: /requests,
 * /quotes, /jobs and /invoices all hold their status filter in local
 * useState and read nothing off the URL (verified -- none of the four imports
 * useSearchParams or reads location.state). Shipping `/invoices?status=past_due`
 * today would land on the unfiltered list while the URL claimed otherwise,
 * which is worse than an honest link to the list. When those pages learn to
 * hydrate their filter from the query string, fill in the `to` values below --
 * they are already per-row for exactly that reason.
 */

interface PipelineRow {
  label: string;
  count: number;
  /** null = no money shown: work orders carry none, and roles below dispatcher see counts only. */
  cents: number | null;
  to: string;
  /**
   * A row somebody should act on today. When its count is above zero the
   * card wears the one sunshine pill this page allows, so an overdue work
   * order or a past-due invoice is visible from across the room without the
   * four stages each needing a colour of their own.
   */
  attention?: boolean;
}

interface PipelineStage {
  key: string;
  name: string;
  icon: LucideIcon;
  headline: PipelineRow;
  /** The bold "what this count MEANS" label under the number. */
  headlineLabel: string;
  rows: [PipelineRow, PipelineRow];
}

function buildStages(summary: WorkflowPipelineSummary, showMoney: boolean): PipelineStage[] {
  const { work_orders, quotes, jobs, invoices } = summary;
  const money = (value: number): number | null => (showMoney ? value : null);

  return [
    {
      key: "work-orders",
      name: "Work Orders",
      icon: ClipboardList,
      headlineLabel: "New",
      headline: { label: "New", count: work_orders.new, cents: null, to: "/requests" },
      rows: [
        { label: "Triaged", count: work_orders.triaged, cents: null, to: "/requests" },
        { label: "Overdue", count: work_orders.overdue, cents: null, to: "/requests", attention: true },
      ],
    },
    {
      key: "quotes",
      name: "Quotes",
      icon: FileText,
      headlineLabel: "Approved",
      headline: {
        label: "Approved",
        count: quotes.approved_count,
        cents: money(quotes.approved_cents),
        to: "/quotes",
      },
      rows: [
        { label: "Draft", count: quotes.draft_count, cents: money(quotes.draft_cents), to: "/quotes" },
        {
          label: "Awaiting response",
          count: quotes.awaiting_count,
          cents: money(quotes.awaiting_cents),
          to: "/quotes",
        },
      ],
    },
    {
      key: "jobs",
      name: "Jobs",
      icon: Wrench,
      headlineLabel: "Requires invoicing",
      headline: {
        label: "Requires invoicing",
        count: jobs.requires_invoicing_count,
        cents: money(jobs.requires_invoicing_cents),
        to: "/jobs",
      },
      rows: [
        { label: "Active", count: jobs.active_count, cents: money(jobs.active_cents), to: "/jobs" },
        {
          label: "Unscheduled",
          count: jobs.unscheduled_count,
          cents: money(jobs.unscheduled_cents),
          to: "/jobs",
        },
      ],
    },
    {
      key: "invoices",
      name: "Invoices",
      icon: Receipt,
      headlineLabel: "Awaiting payment",
      headline: {
        label: "Awaiting payment",
        count: invoices.awaiting_count,
        cents: money(invoices.awaiting_cents),
        to: "/invoices",
      },
      rows: [
        {
          label: "Draft",
          count: invoices.draft_count,
          cents: money(invoices.draft_cents),
          to: "/invoices",
        },
        {
          label: "Past due",
          count: invoices.past_due_count,
          cents: money(invoices.past_due_cents),
          to: "/invoices",
          attention: true,
        },
      ],
    },
  ];
}

/* ── Layout ─────────────────────────────────────────────────────────────────
 * Four across on the desktop the operator actually uses, two columns below
 * 1100px, one on a phone. The connector chevrons live in the grid gap and are
 * hidden the moment the row stops being a row, so nothing ever hangs off the
 * side of the page.
 */

const GRID = "grid grid-cols-1 gap-3 sm:grid-cols-2 min-[1100px]:grid-cols-4";

function StageConnector() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute -left-[18px] top-1/2 z-10 hidden -translate-y-1/2 min-[1100px]:block"
    >
      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-border bg-background shadow-sm">
        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={2.5} />
      </span>
    </div>
  );
}

function SecondaryRow({ row, stageName }: { row: PipelineRow; stageName: string }) {
  return (
    <Link
      to={row.to}
      aria-label={`${row.label}: ${formatCount(row.count)} ${stageName}${
        row.cents !== null ? `, ${formatCents(row.cents)}` : ""
      }`}
      className="-mx-1.5 flex items-center justify-between gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-muted/50 active:bg-muted"
    >
      <span className="min-w-0 truncate text-[11px] text-muted-foreground">
        {row.label}{" "}
        <span className="font-semibold tabular-nums text-foreground">({formatCount(row.count)})</span>
      </span>
      {row.cents !== null && (
        <span className="shrink-0 text-[11px] font-semibold tabular-nums text-foreground">
          {formatCents(row.cents)}
        </span>
      )}
    </Link>
  );
}

function StageCard({ stage }: { stage: PipelineStage }) {
  const Icon = stage.icon;
  const attention = stage.rows.find((r) => r.attention && r.count > 0);

  return (
    <div className="glass-panel flex h-full flex-col overflow-hidden rounded-2xl transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-[var(--card-shadow-hover)]">
      <div className="flex flex-1 flex-col p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <IconChip icon={Icon} />
            <p className="truncate text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {stage.name}
            </p>
          </div>
          {attention && (
            <Link to={attention.to} className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
              <AttentionPill>{formatCount(attention.count)} {attention.label.toLowerCase()}</AttentionPill>
            </Link>
          )}
        </div>

        <Link
          to={stage.headline.to}
          aria-label={`${stage.headlineLabel}: ${formatCount(stage.headline.count)} ${stage.name}${
            stage.headline.cents !== null ? `, ${formatCents(stage.headline.cents)}` : ""
          }`}
          className="-mx-1.5 mt-3 block rounded-lg px-1.5 py-1 transition-colors hover:bg-muted/50 active:bg-muted"
        >
          <div className="flex items-baseline gap-1.5">
            <span className="font-display text-[30px] font-extrabold leading-none tracking-tight tabular-nums text-foreground">
              {formatCount(stage.headline.count)}
            </span>
            {stage.headline.cents !== null && (
              <span className="truncate text-[13px] font-semibold tabular-nums text-muted-foreground">
                {formatCents(stage.headline.cents)}
              </span>
            )}
          </div>
          <p className="mt-1.5 truncate text-xs font-bold text-foreground">{stage.headlineLabel}</p>
        </Link>

        <div className="mt-3 space-y-0.5 border-t border-border pt-2.5">
          {stage.rows.map((row) => (
            <SecondaryRow key={row.label} row={row} stageName={stage.name} />
          ))}
        </div>
      </div>
    </div>
  );
}

function StageCardSkeleton() {
  return (
    <div className="glass-panel flex h-full flex-col overflow-hidden rounded-2xl">
      <div className="flex flex-1 flex-col p-3.5">
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-7 rounded-lg" />
          <Skeleton className="h-3 w-20" />
        </div>
        <div className="mt-3 px-1.5">
          <Skeleton className="h-[30px] w-24" />
          <Skeleton className="mt-2 h-3 w-28" />
        </div>
        <div className="mt-3 space-y-2 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-3 w-12" />
          </div>
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-12" />
          </div>
        </div>
      </div>
    </div>
  );
}

function Heading() {
  return <SectionHeading id="home-workflow">Workflow</SectionHeading>;
}

export default function WorkflowPipeline({ className = "" }: { className?: string }) {
  const { user, isAdmin, isManager } = useAuth();
  // Quotes, Invoices and Payments send every role below dispatcher back to
  // Home, so Home must not print those pages' totals to them; they keep the
  // counts. The RPC still returns cents, which every staff role can already
  // read row by row under 20260827120000_role_fence_in_the_database.sql, so
  // this is presentation, not a fence.
  const showMoney = isAdmin || isManager;

  const { data, isError, error, refetch } = useQuery({
    queryKey: ["workflow-pipeline-summary"],
    enabled: !!user,
    staleTime: 1000 * 60 * 2,
    queryFn: async (): Promise<WorkflowPipelineSummary> => {
      // The function name is cast because the generated Database type is
      // regenerated separately from this component; the shape is enforced by
      // parseSummary() below, not by the cast.
      const { data: raw, error: rpcError } = await supabase.rpc(
        "workflow_pipeline_summary" as never,
      );
      if (rpcError) {
        throw new Error(`workflow_pipeline_summary failed: ${rpcError.message}`);
      }
      if (raw === null || raw === undefined) {
        throw new Error("workflow_pipeline_summary returned no row");
      }
      return parseSummary(raw as unknown);
    },
  });

  // This branch comes FIRST and it is not optional. React Query does not hand
  // a queryFn throw to an error boundary -- it sets isError and leaves data
  // undefined -- so without it the skeleton below would spin forever, and any
  // "render zeros on failure" shortcut would tell the operator there is nothing
  // past due when the truth is that nobody knows.
  if (isError) {
    return (
      <section className={`space-y-3 ${className}`} aria-labelledby="home-workflow">
        <Heading />
        <QueryErrorState
          title="Couldn't load your workflow"
          error={error}
          onRetry={() => refetch()}
        />
      </section>
    );
  }

  if (!data) {
    return (
      <section className={`space-y-3 ${className}`} aria-labelledby="home-workflow">
        <Heading />
        <div className={GRID}>
          {[0, 1, 2, 3].map((i) => (
            <StageCardSkeleton key={i} />
          ))}
        </div>
      </section>
    );
  }

  const stages = buildStages(data, showMoney);

  return (
    <section className={`space-y-3 ${className}`} aria-labelledby="home-workflow">
      <Heading />
      <div className={GRID}>
        {stages.map((stage, i) => (
          <div key={stage.key} className="relative">
            {i > 0 && <StageConnector />}
            <StageCard stage={stage} />
          </div>
        ))}
      </div>
    </section>
  );
}
