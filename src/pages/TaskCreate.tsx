import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { tenantPath } from "@/lib/storage-paths";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "@/hooks/use-toast";
import {
  X, User, Plus, CalendarIcon, Users, ChevronRight,
  Loader2, Paperclip, Image, Video,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";

export default function TaskCreate() {
  const navigate = useNavigate();
  const { user, companyId } = useAuth();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  const preCustomer = searchParams.get("customer") || "";

  const [saving, setSaving] = useState(false);
  const [subject, setSubject] = useState("");
  const [instructions, setInstructions] = useState("");
  const [customerId, setCustomerId] = useState(preCustomer);
  const [locationId, setLocationId] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [dueDate, setDueDate] = useState<Date | undefined>();
  // tasks.priority is the `job_priority` enum, not free text. Inferring `string`
  // from useState("normal") is what let an arbitrary value reach the insert;
  // the four SelectItems below are exactly the enum's members.
  const [priority, setPriority] =
    useState<Database["public"]["Enums"]["job_priority"]>("normal");
  // Radix hands onValueChange a plain `string`. Narrow with a real runtime
  // check rather than a cast: if a SelectItem value and the enum ever drift
  // apart, this keeps the last valid value instead of sending a 22P02.
  const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
  const handlePriorityChange = (value: string) => {
    if ((PRIORITIES as readonly string[]).includes(value)) {
      setPriority(value as (typeof PRIORITIES)[number]);
    }
  };
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);

  // Client selection
  const [showClientPicker, setShowClientPicker] = useState(false);
  const [clientSearch, setClientSearch] = useState("");

  // PostgREST caps a response at 1000 rows regardless of .limit(), so the old
  // .limit(2000) quietly hid every client past the first 1000 by name.
  // Distinct key from the Tasks page list: same name, different columns.
  const { data: customers = [] } = useQuery({
    queryKey: ["customers-picker-for-task"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase.from("customers").select("id, name, email, phone").order("name").order("id").range(from, to)
      ),
  });

  const { data: locations = [] } = useQuery({
    queryKey: ["locations-list", customerId],
    queryFn: async () => {
      if (!customerId) return [];
      const { data, error: locationsError } = await supabase.from("locations").select("id, name, address, customer_id").eq("customer_id", customerId).eq("active", true).order("name");
      if (locationsError) throw locationsError;
      return data || [];
    },
    enabled: !!customerId,
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ["profiles-list"],
    queryFn: async () => {
      // Technicians, managers and admins (admins are dual-rolled techs here)
      const { fetchRouteTechs } = await import("@/lib/route-techs");
      const techs = await fetchRouteTechs(true);
      const { data: mgrs, error: mgrsError } = await supabase
        .from("profiles")
        .select("user_id, full_name, agent_type")
        .eq("agent_type", "manager");
      if (mgrsError) throw mgrsError;
      const map = new Map<string, any>();
      for (const p of [...techs, ...((mgrs as any[]) || [])]) map.set(p.user_id, p);
      return Array.from(map.values()).sort((a, b) =>
        (a.full_name || "").localeCompare(b.full_name || "")
      );
    },
  });

  const selectedCustomer = customers.find((c) => c.id === customerId);

  const handleSave = async () => {
    if (!subject.trim()) {
      toast({ title: "Please add a title", variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      const { data, error } = await supabase.from("tasks").insert({
        subject: subject.trim(),
        instructions: instructions || null,
        customer_id: customerId || null,
        // property_id, not location_id -- see RequestCreate. tasks has no
        // location_id column, so creating a task failed outright with PGRST204.
        property_id: locationId || null,
        assigned_to: assignedTo || null,
        due_date: dueDate ? format(dueDate, "yyyy-MM-dd") : null,
        priority,
        status: "open",
        created_by: user?.id,
      }).select().single();
      if (error) throw error;

      // Upload files
      if (pendingFiles.length > 0 && data) {
        // Storage is tenant-fenced: every object path must start with the company id.
        if (!companyId) throw new Error("Your account has no company assigned, so attachments could not be uploaded.");
        for (const file of pendingFiles) {
          let blob: Blob = file;
          let ext = file.name.split(".").pop();
          if (file.type.startsWith("video")) {
            try {
              const { compressVideo } = await import("@/lib/video-compress");
              blob = await compressVideo(file);
              ext = "mp4";
            } catch (e) { console.error("Video compress failed:", e); continue; }
          } else if (file.type.startsWith("image/")) {
            try {
              const { compressImage } = await import("@/lib/image-compress");
              blob = await compressImage(file);
              ext = "jpg";
            } catch (e) { console.error("Image compress failed:", e); blob = file; }
          }
          const path = tenantPath(companyId, "task-attachments", (data as any).id, `${crypto.randomUUID()}.${ext}`);
          const { error: upErr } = await supabase.storage.from("task-attachments").upload(path, blob, { contentType: blob.type || file.type });
          if (!upErr) {
            await supabase.from("task_attachments").insert({
              task_id: (data as any).id,
              file_url: `task-attachments/${path}`,
              file_type: file.type.startsWith("video") ? "video" : "photo",
              uploaded_by: user?.id,
            });
          }
        }
      }

      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      toast({ title: "Task created" });
      navigate(`/tasks`, { replace: true });
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) setPendingFiles((prev) => [...prev, ...Array.from(e.target.files!)]);
  };

  // ── Client picker overlay (mobile) ──
  if (showClientPicker) {
    const search = clientSearch.toLowerCase();
    const filtered = customers.filter(
      (c) => c.name.toLowerCase().includes(search) || (c.phone || "").includes(search) || (c.email || "").toLowerCase().includes(search)
    );
    return (
      <div className="min-h-screen bg-background">
        <div className="sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center gap-3">
          <button onClick={() => setShowClientPicker(false)} className="p-1"><X className="h-5 w-5 text-foreground" /></button>
          <span className="text-lg font-bold text-foreground">Select Client</span>
        </div>
        <div className="px-4 pt-4 pb-[calc(8rem+env(safe-area-inset-bottom))] md:pb-20">
          <div className="relative mb-4">
            <Input
              placeholder="Search clients..."
              value={clientSearch}
              onChange={(e) => setClientSearch(e.target.value)}
              className="pl-9 h-11"
            />
            <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          </div>
          <div className="border border-border rounded-xl overflow-hidden max-h-[70vh] overflow-y-auto">
            {filtered.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">No clients found</div>
            ) : (
              filtered.map((c) => (
                <button
                  key={c.id}
                  onClick={() => { setCustomerId(c.id); setLocationId(""); setShowClientPicker(false); }}
                  className="w-full flex items-center gap-3 px-4 py-3 active:bg-muted/60 transition-colors border-b border-border last:border-b-0 text-left"
                >
                  <div className="h-9 w-9 rounded-full bg-muted flex items-center justify-center shrink-0">
                    <User className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-[15px] font-semibold text-foreground truncate">{c.name}</p>
                    <p className="text-[13px] text-muted-foreground truncate">
                      {c.email || "No email"}{c.phone ? ` · ${c.phone}` : ""}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  // ── MAIN FORM ──
  return (
    <div className="min-h-screen bg-background pb-28">
      {/* Header */}
      <div className="sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate(-1)} className="p-1">
            <X className="h-5 w-5 text-foreground" />
          </button>
          <span className="text-lg font-bold text-foreground">New task</span>
        </div>
      </div>

      <div className="px-4 space-y-0">
        {/* Title */}
        <div className="py-4 border-b border-border">
          <Input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Title"
            className="border border-border rounded-lg h-12 text-[15px] bg-card"
          />
        </div>

        {/* Description */}
        <div className="py-4 border-b border-border">
          <Textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="Description"
            className="border border-border rounded-lg min-h-[80px] text-[15px] bg-card resize-y"
          />
        </div>

        {/* Client section */}
        <div className="border-b border-border">
          <div className="bg-muted/30 h-2" />
          <button
            onClick={() => setShowClientPicker(true)}
            className="w-full flex items-center justify-between px-0 py-4"
          >
            <div className="flex items-center gap-3">
              <User className="h-5 w-5 text-foreground" />
              <span className="text-[15px] font-bold text-foreground">
                {selectedCustomer ? selectedCustomer.name : "Client"}
              </span>
            </div>
            <Plus className="h-5 w-5 text-primary" />
          </button>
        </div>

        {/* Location (if client selected) */}
        {customerId && locations.length > 0 && (
          <div className="py-4 border-b border-border">
            <Label className="text-xs text-muted-foreground mb-1.5 block">Property</Label>
            <Select value={locationId} onValueChange={setLocationId}>
              <SelectTrigger className="h-10 text-sm">
                <SelectValue placeholder="Select property" />
              </SelectTrigger>
              <SelectContent>
                {locations.map((l: any) => (
                  <SelectItem key={l.id} value={l.id}>{l.name} — {l.address}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* Schedule section */}
        <div className="border-b border-border">
          <div className="bg-muted/30 h-2" />
          <div className="py-4">
            <p className="text-sm font-bold text-muted-foreground mb-3">Schedule</p>
            <Popover>
              <PopoverTrigger asChild>
                <button className="w-full flex items-center gap-3 bg-card border border-border rounded-lg px-4 py-3">
                  <CalendarIcon className="h-5 w-5 text-muted-foreground" />
                  <div className="text-left">
                    <p className="text-xs text-muted-foreground">Date</p>
                    <p className="text-[15px] text-foreground">
                      {dueDate ? format(dueDate, "MMM d, yyyy") : "Unscheduled"}
                    </p>
                  </div>
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar mode="single" selected={dueDate} onSelect={setDueDate} className="p-3 pointer-events-auto" />
              </PopoverContent>
            </Popover>
          </div>
        </div>

        {/* Team section */}
        <div className="border-b border-border">
          <div className="py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Users className="h-5 w-5 text-foreground" />
                <div>
                  <p className="text-[15px] font-bold text-foreground">Team</p>
                  <p className="text-[13px] text-muted-foreground">
                    {assignedTo ? profiles.find((p) => p.user_id === assignedTo)?.full_name || "Assigned" : "Unassigned"}
                  </p>
                </div>
              </div>
              <ChevronRight className="h-5 w-5 text-muted-foreground" />
            </div>
            <div className="mt-3">
              <Select value={assignedTo} onValueChange={setAssignedTo}>
                <SelectTrigger className="h-10 text-sm">
                  <SelectValue placeholder="Select team member" />
                </SelectTrigger>
                <SelectContent>
                  {profiles.map((p) => (
                    <SelectItem key={p.user_id} value={p.user_id}>{p.full_name}{p.agent_type ? ` (${p.agent_type})` : ""}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {/* Priority */}
        <div className="py-4 border-b border-border">
          <Label className="text-xs text-muted-foreground mb-1.5 block">Priority</Label>
          <Select value={priority} onValueChange={handlePriorityChange}>
            <SelectTrigger className="h-10 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="low">Low</SelectItem>
              <SelectItem value="normal">Normal</SelectItem>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="urgent">Urgent</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Attachments */}
        <div className="py-4">
          <label className="flex items-center gap-2 cursor-pointer text-sm text-primary font-medium">
            <Paperclip className="h-4 w-4" />
            Add files
            <input type="file" multiple accept="image/*,video/*" className="hidden" onChange={handleFileChange} />
          </label>
          {pendingFiles.length > 0 && (
            <div className="mt-2 space-y-1">
              {pendingFiles.map((f, i) => (
                <div key={i} className="flex items-center gap-2 text-sm text-muted-foreground">
                  {f.type.startsWith("video") ? <Video className="h-3 w-3" /> : <Image className="h-3 w-3" />}
                  <span className="truncate flex-1">{f.name}</span>
                  <button onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}>
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Sticky save button */}
      <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-0 left-0 right-0 bg-card border-t border-border z-20 pb-[env(safe-area-inset-bottom)]">
        <div className="px-4 py-3">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="w-full h-12 text-[15px] font-bold bg-[hsl(120,50%,30%)] hover:bg-[hsl(120,50%,25%)] text-white"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Create
          </Button>
        </div>
      </div>
    </div>
  );
}
