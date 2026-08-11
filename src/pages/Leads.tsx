import { useState, useEffect, useRef, useMemo } from "react";
import { useIsMobile } from "@/hooks/use-mobile";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  DndContext,
  DragEndEvent,
  DragOverlay,
  DragStartEvent,
  DragOverEvent,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  pointerWithin,
  rectIntersection,
  closestCenter,
  MeasuringStrategy,
} from "@dnd-kit/core";
import { cn } from "@/lib/utils";
import { Phone, MapPin, StickyNote, User, Plus, GripVertical, Megaphone, Calendar, Clock, LayoutGrid, List as ListIcon, ArrowUpDown, ArrowUp, ArrowDown, Search, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import MobileHeader from "@/components/MobileHeader";
import QueryErrorState from "@/components/patterns/QueryErrorState";
import { useUnreadLeads } from "@/hooks/useUnreadLeads";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { format } from "date-fns";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/hooks/useAuth";
import { Archive } from "lucide-react";

const PIPELINE_COLUMNS = [
  { id: "lead", label: "Lead", color: "bg-blue-500" },
  { id: "contacted", label: "Contacted", color: "bg-amber-500" },
  { id: "scheduled", label: "Scheduled", color: "bg-purple-500" },
  { id: "quote_sent", label: "Quote Sent", color: "bg-cyan-500" },
  { id: "job_created", label: "Job Created", color: "bg-indigo-500" },
  { id: "invoice_sent", label: "Invoice Sent", color: "bg-emerald-500" },
] as const;

const ARCHIVED_COLUMN = { id: "archived", label: "Archived (Dead Lead)", color: "bg-muted-foreground" } as const;
const ALL_DROP_TARGETS = [...PIPELINE_COLUMNS, ARCHIVED_COLUMN];

interface Lead {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  lead_source: string | null;
  notes: string | null;
  lead_pipeline_status: string;
  address: string | null;
  created_at: string;
  last_contacted_at?: string | null;
}

type ListSortKey = "name" | "lead_source" | "lead_pipeline_status" | "created_at" | "last_contacted_at";
type ListSortDir = "asc" | "desc";

function DraggableLeadCard({ lead }: { lead: Lead }) {
  const navigate = useNavigate();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: lead.id,
    data: { lead },
  });

  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      data-card
      onClick={() => navigate(`/lead/${lead.id}`)}
      style={{ touchAction: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none" }}
      className={cn(
        "bg-card border border-border rounded-2xl p-3 shadow-sm cursor-pointer select-none",
        isDragging && "opacity-30"
      )}
    >
      <div className="flex items-start gap-2">
        <div
          className="mt-0.5 -ml-1 -my-1 p-2 text-muted-foreground/60"
        >
          <GripVertical className="h-4 w-4" />
        </div>
        <div
          className="flex-1 min-w-0"
        >
          <div className="flex items-center gap-1.5 mb-1.5">
            <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <span className="font-semibold text-sm text-foreground truncate">{lead.name}</span>
          </div>
          {lead.phone && (
            <a
              href={`openphone://dial?number=${encodeURIComponent(lead.phone)}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1.5 text-xs text-primary font-medium mb-1 px-2 py-1 rounded-md bg-primary/10 hover:bg-primary/20 transition-colors w-fit"
            >
              <Phone className="h-3 w-3 shrink-0" />
              <span>{lead.phone}</span>
            </a>
          )}
          {lead.lead_source && (
            <div className="text-xs text-muted-foreground mb-1">
              <span className="inline-flex items-center gap-1 bg-muted rounded px-1.5 py-0.5 font-medium">
                <Megaphone className="h-2.5 w-2.5" /> {lead.lead_source}
              </span>
            </div>
          )}
          {lead.address && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
              <MapPin className="h-3 w-3 shrink-0" />
              <span className="truncate">{lead.address}</span>
            </div>
          )}
          {lead.notes && (
            <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <StickyNote className="h-3 w-3 shrink-0 mt-0.5" />
              <span className="line-clamp-2">{lead.notes}</span>
            </div>
          )}
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
            <Calendar className="h-3 w-3 shrink-0" />
            <span>
              Created:{" "}
              {new Date(lead.created_at).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </span>
          </div>
          <div
            className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1"
            title={lead.last_contacted_at ? new Date(lead.last_contacted_at).toLocaleString() : undefined}
          >
            <Clock className="h-3 w-3 shrink-0" />
            <span>
              Last Contacted:{" "}
              {lead.last_contacted_at
                ? new Date(lead.last_contacted_at).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })
                : "—"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function StaticLeadCard({ lead }: { lead: Lead }) {
  return (
    <div className="bg-card border border-border rounded-lg p-3 shadow-xl rotate-2 scale-105">
      <div className="flex items-start gap-2">
        <div className="mt-0.5 text-muted-foreground/50">
          <GripVertical className="h-4 w-4" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-1.5">
            <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
            <span className="font-semibold text-sm text-foreground truncate">{lead.name}</span>
          </div>
          {lead.phone && (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-1">
              <Phone className="h-3 w-3 shrink-0" />
              <span>{lead.phone}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function LeadListView({ leads, search }: { leads: Lead[]; search: string }) {
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const [sortKey, setSortKey] = useState<ListSortKey>("created_at");
  const [sortDir, setSortDir] = useState<ListSortDir>("desc");
  const [selected, setSelected] = useState<string[]>([]);
  const [archiving, setArchiving] = useState(false);

  const q = search.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      leads.filter((l) => {
        if (!q) return true;
        return (
          (l.name || "").toLowerCase().includes(q) ||
          (l.phone || "").toLowerCase().includes(q) ||
          (l.email || "").toLowerCase().includes(q) ||
          (l.address || "").toLowerCase().includes(q) ||
          (l.notes || "").toLowerCase().includes(q) ||
          (l.lead_source || "").toLowerCase().includes(q) ||
          (l.lead_pipeline_status || "").toLowerCase().includes(q)
        );
      }),
    [leads, q]
  );

  const sorted = useMemo(() => {
    const dir = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const aVal = a[sortKey];
      const bVal = b[sortKey];
      if (sortKey === "created_at" || sortKey === "last_contacted_at") {
        const aTime = aVal ? new Date(aVal as string).getTime() : 0;
        const bTime = bVal ? new Date(bVal as string).getTime() : 0;
        return (aTime - bTime) * dir;
      }
      return ((aVal || "").toString().toLowerCase().localeCompare((bVal || "").toString().toLowerCase())) * dir;
    });
  }, [filtered, sortKey, sortDir]);

  const cycleSort = (key: ListSortKey) => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir("asc");
      return;
    }
    setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
  };

  const SortHeader = ({ label, field }: { label: string; field: ListSortKey }) => {
    const active = sortKey === field;
    const Icon = active ? (sortDir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
    const nextLabel = active ? (sortDir === "asc" ? "Sort descending" : "Sort ascending") : "Sort ascending";
    return (
      <TableHead
        className="cursor-pointer select-none hover:bg-muted/50 transition-colors"
        title={nextLabel}
        onClick={() => cycleSort(field)}
      >
        <div className="flex items-center gap-1">
          {label}
          <Icon className={cn("h-3.5 w-3.5", active ? "text-primary" : "text-muted-foreground/60")} />
        </div>
      </TableHead>
    );
  };

  const columnConfig = PIPELINE_COLUMNS.find((c) => c.id === "lead") || { color: "bg-blue-500" };

  const allSelected = sorted.length > 0 && selected.length === sorted.length;
  const toggleAll = () => setSelected(allSelected ? [] : sorted.map((l) => l.id));
  const toggleOne = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const bulkArchive = async () => {
    if (selected.length === 0) return;
    setArchiving(true);
    try {
      const { error } = await supabase
        .from("customers")
        .update({ lead_pipeline_status: "archived", status: "archived" })
        .in("id", selected);
      if (error) throw error;
      toast.success(`Archived ${selected.length} lead${selected.length === 1 ? "" : "s"}`);
      setSelected([]);
      queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });
    } catch (e: any) {
      toast.error("Archive failed", { description: e.message });
    } finally {
      setArchiving(false);
    }
  };

  return (
    <div className="rounded-2xl glass-panel overflow-hidden bg-card border border-border">
      {isAdmin && selected.length > 0 && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-muted border-b border-border">
          <span className="text-sm font-semibold">{selected.length} selected</span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelected([])}>Clear</Button>
            <Button size="sm" onClick={bulkArchive} disabled={archiving} className="gap-1.5">
              <Archive className="h-3.5 w-3.5" /> {archiving ? "Archiving…" : "Archive"}
            </Button>
          </div>
        </div>
      )}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {isAdmin && (
                <TableHead className="w-10">
                  <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all leads" />
                </TableHead>
              )}
              <SortHeader label="Name" field="name" />
              <SortHeader label="Status" field="lead_pipeline_status" />
              <SortHeader label="Lead Source" field="lead_source" />
              <TableHead>Phone</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Address</TableHead>
              <SortHeader label="Created" field="created_at" />
              <SortHeader label="Last Contacted" field="last_contacted_at" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.length === 0 ? (
              <TableRow>
                <TableCell colSpan={isAdmin ? 9 : 8} className="text-center py-12">
                  <p className="text-sm font-medium text-foreground">
                    {q ? "No leads match your search" : "No leads yet"}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    {q
                      ? "Try a different name, phone, or address."
                      : "Add your first lead to start the pipeline."}
                  </p>
                  {!q && (
                    <Button
                      variant="outline"
                      className="mt-4 gap-2"
                      onClick={() => navigate("/add?status=lead")}
                    >
                      <Plus className="h-4 w-4" /> New Lead
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ) : (
              sorted.map((lead) => (
                <TableRow
                  key={lead.id}
                  className="cursor-pointer"
                  onClick={() => navigate(`/lead/${lead.id}`)}
                >
                  {isAdmin && (
                    <TableCell onClick={(e) => e.stopPropagation()} className="w-10">
                      <Checkbox
                        checked={selected.includes(lead.id)}
                        onCheckedChange={() => toggleOne(lead.id)}
                        aria-label={`Select ${lead.name}`}
                      />
                    </TableCell>
                  )}
                  <TableCell className="font-medium">
                    <div className="flex items-center gap-2">
                      <div className={cn("h-2 w-2 rounded-full", columnConfig.color)} />
                      {lead.name}
                    </div>
                  </TableCell>
                  <TableCell>
                    <span className="text-xs capitalize px-2 py-1 rounded-full bg-muted font-medium">
                      {lead.lead_pipeline_status.replace(/_/g, " ")}
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{lead.lead_source || "—"}</TableCell>
                  <TableCell>
                    {lead.phone ? (
                      <a
                        href={`openphone://dial?number=${encodeURIComponent(lead.phone)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 text-primary hover:underline text-sm"
                      >
                        <Phone className="h-3 w-3 shrink-0" />
                        {lead.phone}
                      </a>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>
                    {lead.email ? (
                      <a
                        href={`mailto:${lead.email}`}
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 text-primary hover:underline text-sm max-w-[180px] truncate"
                      >
                        <Mail className="h-3 w-3 shrink-0" />
                        {lead.email}
                      </a>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground max-w-[220px] truncate">
                    {lead.address || "—"}
                  </TableCell>
                  <TableCell className="text-muted-foreground whitespace-nowrap">
                    {lead.created_at ? format(new Date(lead.created_at), "MMM d, yyyy") : "—"}
                  </TableCell>
                  <TableCell className="text-muted-foreground whitespace-nowrap">
                    {lead.last_contacted_at ? format(new Date(lead.last_contacted_at), "MMM d, yyyy") : "—"}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}


function DropBucket({ column }: { column: { id: string; label: string; color: string } }) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex-1 flex items-center justify-center rounded-xl border-2 border-dashed py-3 transition-all duration-150",
        isOver
          ? "border-primary bg-primary/15 scale-105"
          : "border-muted-foreground/30 bg-muted/40"
      )}
    >
      <div className="flex flex-col items-center gap-0.5">
        <div className={cn("h-2 w-2 rounded-full", column.color)} />
        <span className={cn(
          "text-[11px] font-semibold",
          isOver ? "text-primary" : "text-muted-foreground"
        )}>{column.label}</span>
      </div>
    </div>
  );
}

function DroppableColumn({ column, leads, isActiveTarget }: { column: typeof PIPELINE_COLUMNS[number]; leads: Lead[]; isActiveTarget: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  const highlight = isOver || isActiveTarget;
  const [visibleCount, setVisibleCount] = useState(7);
  const visibleLeads = leads.slice(0, visibleCount);
  const hasMore = leads.length > visibleCount;

  return (
    <div className="flex flex-col min-w-[280px] w-[280px] snap-center shrink-0">
      <div className="flex items-center gap-2 mb-2 px-1">
        <div className={cn("h-2.5 w-2.5 rounded-full", column.color)} />
        <h3 className="font-semibold text-sm text-foreground">{column.label}</h3>
        <span className="text-xs text-muted-foreground bg-muted rounded-full px-2 py-0.5 font-semibold">{leads.length}</span>
      </div>
      <div
        ref={setNodeRef}
        className={cn(
          "flex-1 bg-muted/40 rounded-2xl p-2.5 space-y-2 min-h-[300px] transition-colors overflow-y-auto max-h-[calc(100vh-260px)]",
          highlight && "bg-primary/15 ring-2 ring-primary outline-dashed outline-2 outline-primary/40"
        )}
      >
        {visibleLeads.map((lead) => (
          <DraggableLeadCard key={lead.id} lead={lead} />
        ))}
        {leads.length === 0 && (
          <p className="text-xs text-muted-foreground text-center py-8">No leads</p>
        )}
        {hasMore && (
          <button
            data-no-drag-scroll
            onClick={() => setVisibleCount((c) => c + 50)}
            className="w-full text-center text-xs font-medium text-primary py-2 hover:bg-primary/10 rounded-lg transition-colors"
          >
            Show more ({leads.length - visibleCount} remaining)
          </button>
        )}
      </div>
    </div>
  );
}

function ArchiveDropZone() {
  const { setNodeRef, isOver } = useDroppable({ id: "archived" });
  return (
    <div className="flex flex-col min-w-[280px] w-[280px] snap-center shrink-0">
      <div className="flex items-center gap-2 mb-2 px-1">
        <div className={cn("h-2.5 w-2.5 rounded-full bg-muted-foreground")} />
        <h3 className="font-semibold text-sm text-foreground">Archived</h3>
      </div>
      <div
        ref={setNodeRef}
        className={cn(
          "flex-1 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-2.5 min-h-[300px] transition-all overflow-y-auto max-h-[calc(100vh-260px)]",
          isOver
            ? "border-destructive bg-destructive/10"
            : "border-muted-foreground/30 bg-muted/30"
        )}
      >
        <div className="flex flex-col items-center gap-2 text-sm font-medium text-muted-foreground text-center">
          <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground" />
          Drag here to archive
          <span className="text-xs">(mark as dead lead)</span>
        </div>
      </div>
    </div>
  );
}

function HorizontalScrollbar({ containerRef }: { containerRef: React.RefObject<HTMLDivElement> }) {
  const [thumbWidth, setThumbWidth] = useState(0);
  const [thumbLeft, setThumbLeft] = useState(0);
  const [showTrack, setShowTrack] = useState(false);
  const dragRef = useRef({ isDragging: false, startX: 0, startLeft: 0 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const trackWidth = el.clientWidth;
      const scrollRatio = trackWidth / el.scrollWidth;
      const tw = Math.max(48, trackWidth * scrollRatio);
      const maxScroll = el.scrollWidth - el.clientWidth;
      const left = maxScroll > 0 ? (el.scrollLeft / maxScroll) * (trackWidth - tw) : 0;
      setThumbWidth(tw);
      setThumbLeft(left);
      setShowTrack(el.scrollWidth > el.clientWidth + 1);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [containerRef]);

  const handleThumbDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = { isDragging: true, startX: e.clientX, startLeft: thumbLeft };
    const handleMove = (ev: MouseEvent) => {
      if (!dragRef.current.isDragging) return;
      const el = containerRef.current;
      if (!el) return;
      const trackWidth = el.clientWidth;
      const maxThumbLeft = trackWidth - thumbWidth;
      const newLeft = Math.max(0, Math.min(maxThumbLeft, dragRef.current.startLeft + (ev.clientX - dragRef.current.startX)));
      const maxScroll = el.scrollWidth - el.clientWidth;
      const newScroll = maxThumbLeft > 0 ? (newLeft / maxThumbLeft) * maxScroll : 0;
      el.scrollLeft = newScroll;
    };
    const handleUp = () => {
      dragRef.current.isDragging = false;
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
  };

  const handleTrackClick = (e: React.MouseEvent) => {
    const el = containerRef.current;
    if (!el || e.target === e.currentTarget) return;
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const trackWidth = rect.width;
    const maxScroll = el.scrollWidth - el.clientWidth;
    const maxThumbLeft = trackWidth - thumbWidth;
    const newLeft = Math.max(0, Math.min(maxThumbLeft, clickX - thumbWidth / 2));
    el.scrollLeft = maxThumbLeft > 0 ? (newLeft / maxThumbLeft) * maxScroll : 0;
  };

  if (!showTrack) return null;
  return (
    <div
      className="h-3 w-full rounded-full bg-muted/60 cursor-pointer mb-2 relative select-none"
      onClick={handleTrackClick}
    >
      <div
        className="absolute top-0 h-3 rounded-full bg-primary/60 hover:bg-primary/80 transition-colors"
        style={{ width: thumbWidth, left: thumbLeft }}
        onMouseDown={handleThumbDown}
      />
    </div>
  );
}

export default function Leads() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [overColumnId, setOverColumnId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"pipeline" | "list">("pipeline");
  const { markSeen } = useUnreadLeads();
  const isMobile = useIsMobile();
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragScrollRef = useRef({ isDragging: false, startX: 0, scrollLeft: 0 });

  const handleContainerMouseDown = (e: React.MouseEvent) => {
    if (e.target instanceof HTMLElement && (e.target.closest("[data-card]") || e.target.closest("[data-no-drag-scroll]"))) return;
    const el = scrollRef.current;
    if (!el) return;
    dragScrollRef.current = { isDragging: true, startX: e.clientX, scrollLeft: el.scrollLeft };
    el.style.cursor = "grabbing";
    el.style.userSelect = "none";
  };

  const handleContainerMouseMove = (e: React.MouseEvent) => {
    if (!dragScrollRef.current.isDragging) return;
    const el = scrollRef.current;
    if (!el) return;
    const dx = e.clientX - dragScrollRef.current.startX;
    el.scrollLeft = dragScrollRef.current.scrollLeft - dx;
  };

  const handleContainerMouseUp = () => {
    dragScrollRef.current.isDragging = false;
    const el = scrollRef.current;
    if (el) {
      el.style.cursor = "grab";
      el.style.userSelect = "";
    }
  };

  // Mark leads as seen when visiting this page
  useEffect(() => { markSeen(); }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } })
  );

  const {
    data: leads = [],
    isLoading,
    isError: leadsFailed,
    error: leadsError,
    refetch: refetchLeads,
  } = useQuery({
    queryKey: ["leads-pipeline"],
    queryFn: async () => {
      const { data: customers, error } = await supabase
        .from("customers")
        .select("id, name, phone, email, notes, lead_source, lead_pipeline_status, address, created_at")
        .eq("status", "lead")
        .order("created_at", { ascending: false })
        .limit(500);

      if (error) throw error;
      const list = (customers || []) as Lead[];
      const ids = list.map((l) => l.id);
      if (ids.length === 0) return list;

      // Last contact = most recent Quo (OpenPhone) call or text, either direction.
      // Computed server-side so it isn't capped by row limits on the comms tables.
      const { data: contacts } = await (supabase as any).rpc("get_lead_last_contact");
      const lastMap = new Map<string, string>();
      (contacts || []).forEach((r: any) => {
        if (r.customer_id && r.last_contacted_at) lastMap.set(r.customer_id, r.last_contacted_at);
      });
      return list.map((l) => ({ ...l, last_contacted_at: lastMap.get(l.id) ?? null }));
    },
  });

  const updatePipeline = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const updates: any = { lead_pipeline_status: status };
      if (status === "archived") updates.status = "archived";
      const { error } = await supabase
        .from("customers")
        .update(updates)
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["leads-pipeline"] });

      // Fire Google Ads conversion webhook when moved to "invoice_sent"
      if (variables.status === "invoice_sent") {
        const lead = leads.find((l) => l.id === variables.id);
        if (lead) fireConversionWebhook(lead);
      }
    },
    onError: () => {
      toast.error("Error", { description: "Failed to update lead status" });
    },
  });

  const fireConversionWebhook = async (lead: Lead) => {
    try {
      // Fetch webhook URL from company settings
      const { data: settings } = await supabase
        .from("company_settings")
        .select("google_ads_webhook_url")
        .eq("id", 1)
        .maybeSingle();

      const webhookUrl = (settings as any)?.google_ads_webhook_url;
      if (!webhookUrl) return;

      // Fetch full customer data for attribution fields
      const { data: customer } = await supabase
        .from("customers")
        .select("name, email, phone, lead_source, utm_source, utm_medium, utm_campaign, campaign_name, form_name, ad_name")
        .eq("id", lead.id)
        .single();

      if (!customer) return;

      await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        mode: "no-cors",
        body: JSON.stringify({
          event: "lead_invoice_sent",
          lead_name: customer.name,
          email: customer.email,
          phone: customer.phone,
          lead_source: customer.lead_source,
          utm_source: customer.utm_source,
          utm_medium: customer.utm_medium,
          utm_campaign: customer.utm_campaign,
          campaign_name: customer.campaign_name,
          form_name: customer.form_name,
          ad_name: customer.ad_name,
          conversion_value: 0,
          timestamp: new Date().toISOString(),
        }),
      });

      toast.success("Conversion fired", { description: "Google Ads conversion webhook sent." });
    } catch (err) {
      console.error("Webhook fire error:", err);
    }
  };

  const activeLead = leads.find((l) => l.id === activeId);

  function handleDragStart(event: DragStartEvent) {
    setActiveId(event.active.id as string);
  }

  function handleDragOver(event: DragOverEvent) {
    const { over } = event;
    if (!over) {
      setOverColumnId(null);
      return;
    }
    let target = over.id as string;
    if (!ALL_DROP_TARGETS.some((c) => c.id === target)) {
      const overLead = leads.find((l) => l.id === target);
      target = overLead ? overLead.lead_pipeline_status : "";
    }
    setOverColumnId(ALL_DROP_TARGETS.some((c) => c.id === target) ? target : null);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    setOverColumnId(null);
    const { active, over } = event;
    if (!over) return;

    const leadId = active.id as string;
    let targetColumn = over.id as string;

    // If dropped on a card, resolve to that card's column
    if (!ALL_DROP_TARGETS.some((c) => c.id === targetColumn)) {
      const overLead = leads.find((l) => l.id === targetColumn);
      if (overLead) targetColumn = overLead.lead_pipeline_status;
      else return;
    }

    if (!ALL_DROP_TARGETS.some((c) => c.id === targetColumn)) return;

    const currentLead = leads.find((l) => l.id === leadId);
    if (!currentLead || currentLead.lead_pipeline_status === targetColumn) return;

    // Optimistic update
    queryClient.setQueryData(["leads-pipeline"], (old: Lead[] | undefined) =>
      (old || []).map((l) => (l.id === leadId ? { ...l, lead_pipeline_status: targetColumn } : l))
    );

    updatePipeline.mutate({ id: leadId, status: targetColumn });
  }

  const groupedLeads = PIPELINE_COLUMNS.reduce(
    (acc, col) => {
      const q = search.trim().toLowerCase();
      acc[col.id] = leads
        .filter((l) => {
          if (l.lead_pipeline_status !== col.id) return false;
          if (!q) return true;
          return (
            (l.name || "").toLowerCase().includes(q) ||
            (l.phone || "").toLowerCase().includes(q) ||
            (l.email || "").toLowerCase().includes(q) ||
            (l.address || "").toLowerCase().includes(q) ||
            (l.notes || "").toLowerCase().includes(q) ||
            (l.lead_source || "").toLowerCase().includes(q)
          );
        })
        .sort((a, b) => {
          // Sort by last contact date ascending: oldest first, most recent at the bottom.
          // Never-contacted leads appear at the top.
          if (!a.last_contacted_at && !b.last_contacted_at) return 0;
          if (!a.last_contacted_at) return -1;
          if (!b.last_contacted_at) return 1;
          return new Date(a.last_contacted_at).getTime() - new Date(b.last_contacted_at).getTime();
        });
      return acc;
    },
    {} as Record<string, Lead[]>
  );

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader title="Lead Pipeline" rightActions={
        <button onClick={() => navigate("/add?status=lead")} className="text-primary-foreground p-1.5 rounded-lg hover:bg-white/10 transition-colors">
          <Plus className="h-5 w-5" />
        </button>
      } />
      <div className="p-4 md:p-6">
      <div className="rounded-2xl glass-panel overflow-hidden mb-6">
        <div className="pool-gradient px-4 py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-extrabold text-white tracking-tight truncate">Lead Pipeline</h1>
            <p className="text-sm text-white/80 mt-0.5">Drag leads between stages to track progress</p>
          </div>
          <Button
            onClick={() => navigate("/add?status=lead")}
            className="gap-2 shrink-0 bg-white/10 text-white border border-white/20 hover:bg-white/20 font-bold shadow-sm transition-colors"
          >
            <Plus className="h-4 w-4" /> New Lead
          </Button>
        </div>
        <div className="px-4 py-3 bg-card border-t border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search leads by name, phone, address…"
              className="pl-9"
            />
          </div>
          <div className="flex items-center gap-1 bg-muted rounded-lg p-1 shrink-0">
            <button
              onClick={() => setView("pipeline")}
              className={cn(
                "flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors",
                view === "pipeline"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <LayoutGrid className="h-3.5 w-3.5" /> Pipeline
            </button>
            <button
              onClick={() => setView("list")}
              className={cn(
                "flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors",
                view === "list"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <ListIcon className="h-3.5 w-3.5" /> List
            </button>
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-20">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      ) : leadsFailed ? (
        <QueryErrorState
          title="Couldn't load leads"
          error={leadsError}
          onRetry={refetchLeads}
        />
      ) : view === "list" ? (
        <LeadListView leads={leads} search={search} />
      ) : (
        <DndContext
          sensors={sensors}
          measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
          collisionDetection={(args) => {
            const pointer = pointerWithin(args);
            if (pointer.length > 0) return pointer;
            const intersect = rectIntersection(args);
            if (intersect.length > 0) return intersect;
            return closestCenter(args);
          }}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragCancel={() => { setActiveId(null); setOverColumnId(null); }}
          onDragEnd={handleDragEnd}
        >
          <div className="relative">
            <HorizontalScrollbar containerRef={scrollRef} />
            <div
              ref={scrollRef}
              onMouseDown={handleContainerMouseDown}
              onMouseMove={handleContainerMouseMove}
              onMouseUp={handleContainerMouseUp}
              onMouseLeave={handleContainerMouseUp}
              className="flex gap-4 overflow-x-auto pb-4 snap-x -mx-4 px-4 cursor-grab"
            >
              {PIPELINE_COLUMNS.map((col) => (
                <DroppableColumn key={col.id} column={col} leads={groupedLeads[col.id] || []} isActiveTarget={overColumnId === col.id} />
              ))}
              {isMobile && <ArchiveDropZone />}
            </div>
            <div className="sticky bottom-0 bg-background/80 backdrop-blur-sm z-10 py-1">
              <HorizontalScrollbar containerRef={scrollRef} />
            </div>
          </div>

          <DragOverlay>
            {activeLead ? <StaticLeadCard lead={activeLead} /> : null}
          </DragOverlay>

          {/* Mobile drop buckets - visible only while dragging on mobile */}
          {activeId && isMobile && (
            <div className="md:hidden fixed bottom-[calc(3.75rem+env(safe-area-inset-bottom)+0.5rem)] left-3 right-3 z-[60] flex gap-2 animate-in fade-in slide-in-from-bottom-3 duration-200">
              {ALL_DROP_TARGETS
                .filter((col) => {
                  const draggedLead = leads.find((l) => l.id === activeId);
                  return draggedLead?.lead_pipeline_status !== col.id;
                })
                .map((col) => (
                  <DropBucket key={col.id} column={col} />
                ))}
            </div>
          )}
        </DndContext>
      )}
      </div>
    </div>
  );
}
