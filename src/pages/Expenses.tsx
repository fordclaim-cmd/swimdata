import { useState, useMemo, useEffect } from "react";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { ScrollSentinel } from "@/components/ScrollSentinel";
import { logActivity } from "@/lib/activity-log";
import { useSearchParams, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import { useAuth } from "@/hooks/useAuth";
import { tenantPath } from "@/lib/storage-paths";
import { usePermissions } from "@/hooks/usePermissions";
import { PERMISSION_KEYS } from "@/lib/permission-keys";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Plus, Receipt, Search, CheckCircle2, XCircle, Archive, Eye, X } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import { format } from "date-fns";
import { toast } from "sonner";
import { StorageImage } from "@/components/StorageImage";
import MobileHeader from "@/components/MobileHeader";
import PageHeader from "@/components/patterns/PageHeader";
import MobileTabBar from "@/components/MobileTabBar";
import { parseDateOnly } from "@/lib/date-only";

export default function Expenses() {
  const { user, companyId } = useAuth();
  const { canManageEverything, hasPermission } = usePermissions();
  const canCreateExpense = hasPermission(PERMISSION_KEYS.EXPENSES_CREATE);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  // Default tab must exist in BOTH tab sets: admins get pending/approved/denied/archived,
  // everyone else gets submitted/history. "pending" left non-admins on a blank page.
  const [tab, setTab] = useState(canManageEverything ? "pending" : "submitted");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [viewExpense, setViewExpense] = useState<any>(null);
  const [saving, setSaving] = useState(false);

  // Auto-open new expense dialog when navigated with ?new=1.
  // ?jobId= seeds the job picker. JobDetail's "Add Expense" has always linked
  // here with that parameter, but nothing read it, so the expense landed with
  // no job attached and the job's own Expenses card stayed empty — the link
  // looked wired and was not. The effect body runs after this render, so the
  // `jobId` state declared below is initialised by the time it fires.
  useEffect(() => {
    const seededJobId = searchParams.get("jobId");
    const wantsNew = searchParams.get("new") === "1";
    if (!wantsNew && !seededJobId) return;
    if (seededJobId) setJobId(seededJobId);
    if (wantsNew) setDialogOpen(true);
    setSearchParams({}, { replace: true });
  }, []);

  // New expense form state
  const [expenseDate, setExpenseDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [itemName, setItemName] = useState("");
  const [details, setDetails] = useState("");
  const [total, setTotal] = useState("0.00");
  const [reimburseTo, setReimburseTo] = useState("not_reimbursable");
  const [jobId, setJobId] = useState("none");
  const [receiptFile, setReceiptFile] = useState<File | null>(null);

  const { data: expenses = [], isLoading } = useQuery({
    queryKey: ["expenses"],
    queryFn: async () => {
      const data = await paginateAll<any>((from, to) => {
        let query = supabase
          .from("expenses")
          .select("*")
          .order("created_at", { ascending: false })
          .order("id") // expenses entered in the same batch share a timestamp; pages need a unique key
          .range(from, to);
        // Techs only see their own expenses
        if (!canManageEverything) {
          query = query.eq("entered_by", user?.id || "");
        }
        return query;
      });
      return data;
    },
  });

  const { data: profiles = [] } = useQuery({
    queryKey: ["profiles"],
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("user_id, full_name");
      if (error) throw error;
      return data;
    },
  });

  // jobMap below labels each expense with its job and client, so these two are
  // lookups that have to be complete — not just pickers. The old .limit(200)
  // and .limit(2000) both truncated (PostgREST answers with at most 1000 rows
  // however high the client asks), leaving expenses attached to a job that had
  // simply not been loaded showing a blank.
  const { data: jobs = [] } = useQuery({
    queryKey: ["jobs-list"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        supabase.from("jobs").select("id, title, customer_id").is("deleted_at", null).order("created_at", { ascending: false }).order("id").range(from, to)
      ),
  });

  const { data: customers = [] } = useQuery({
    queryKey: ["customers-list"],
    queryFn: async () =>
      await paginateAll<any>((from, to) =>
        // Ranging without a sort key returns arbitrary, possibly overlapping pages.
        supabase.from("customers").select("id, name").order("name").order("id").range(from, to)
      ),
  });

  const jobMap = useMemo(() => {
    const map: Record<string, { title: string; customerName: string }> = {};
    const custMap: Record<string, string> = {};
    customers.forEach((c) => { custMap[c.id] = c.name; });
    jobs.forEach((j) => {
      map[j.id] = { title: j.title, customerName: j.customer_id ? custMap[j.customer_id] || "" : "" };
    });
    return map;
  }, [jobs, customers]);

  const profileMap = useMemo(() => {
    const map: Record<string, string> = {};
    profiles.forEach((p) => { map[p.user_id] = p.full_name; });
    return map;
  }, [profiles]);

  // Filter by tab status and search
  const filtered = useMemo(() => {
    return expenses.filter((e) => {
      const matchesSearch = !search || e.title.toLowerCase().includes(search.toLowerCase()) || e.description?.toLowerCase().includes(search.toLowerCase());

      if (tab === "pending") return matchesSearch && (e.status === "pending");
      if (tab === "approved") return matchesSearch && (e.status === "approved" || e.status === "reimbursed");
      if (tab === "denied") return matchesSearch && e.status === "rejected";
      if (tab === "archived") return matchesSearch && e.status === "archived";
      // Tech view: "submitted" shows pending, "history" shows all others
      if (tab === "submitted") return matchesSearch && e.status === "pending";
      if (tab === "history") return matchesSearch && e.status !== "pending";
      return matchesSearch;
    });
  }, [expenses, search, tab]);

  const { visibleItems: visibleExpenses, hasMore: expensesHasMore, sentinelRef: expensesSentinel } = useInfiniteScroll(filtered);

  const updateStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const { error } = await supabase.from("expenses").update({ status }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      toast.success("Expense updated");
    },
    onError: (err: any) => {
      toast.error("Failed to update", { description: err.message });
    },
  });

  const resetForm = () => {
    setExpenseDate(format(new Date(), "yyyy-MM-dd"));
    setItemName("");
    setDetails("");
    setTotal("0.00");
    setReimburseTo("not_reimbursable");
    setJobId("none");
    setReceiptFile(null);
  };

  const openDialog = () => {
    resetForm();
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!itemName.trim()) {
      toast.error("Item name is required");
      return;
    }

    setSaving(true);
    try {
      let receiptUrl: string | null = null;

      if (receiptFile) {
        // Storage is tenant-fenced: every object path must start with the company id.
        if (!companyId) throw new Error("Your account has no company assigned, so the receipt could not be uploaded.");
        let body: Blob = receiptFile;
        let ext = receiptFile.name.split(".").pop() || "bin";
        if (receiptFile.type?.startsWith("image/")) {
          try {
            const { compressImage } = await import("@/lib/image-compress");
            body = await compressImage(receiptFile);
            ext = "jpg";
          } catch { body = receiptFile; }
        }
        const path = tenantPath(companyId, "task-attachments", "receipts", `${crypto.randomUUID()}.${ext}`);
        const { error: uploadError } = await supabase.storage.from("task-attachments").upload(path, body, { contentType: body.type || receiptFile.type });
        if (uploadError) throw uploadError;
        receiptUrl = `task-attachments/${path}`;
      }

      const { error } = await supabase.from("expenses").insert({
        title: itemName.trim(),
        description: details.trim() || null,
        amount: parseFloat(total) || 0,
        amount_cents: Math.round((parseFloat(total) || 0) * 100),
        expense_date: expenseDate,
        // Techs never see the "Reimburse to" control, so their submissions must
        // default to Reimbursable rather than silently filing as non-reimbursable.
        category: canManageEverything && reimburseTo === "not_reimbursable"
          ? "Non-reimbursable"
          : "Reimbursable",
        reimbursed_to: canManageEverything && reimburseTo !== "not_reimbursable" ? reimburseTo : null,
        status: "pending",
        entered_by: user?.id || null,
        job_id: jobId !== "none" ? jobId : null,
        receipt_url: receiptUrl,
      });

      if (error) throw error;

      toast.success("Expense submitted");
      logActivity({ action: "created", entityType: "expense", entityLabel: itemName.trim(), metadata: { amount: parseFloat(total) || 0 } });
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      setDialogOpen(false);
    } catch (err: any) {
      toast.error("Failed to save expense", { description: err.message });
    } finally {
      setSaving(false);
    }
  };

  const statusBadge = (status: string) => {
    const variants: Record<string, { label: string; className: string }> = {
      pending: { label: "Pending", className: "bg-amber-100 text-amber-800 border-amber-200" },
      approved: { label: "Approved", className: "bg-emerald-100 text-emerald-800 border-emerald-200" },
      reimbursed: { label: "Reimbursed", className: "bg-blue-100 text-blue-800 border-blue-200" },
      rejected: { label: "Denied", className: "bg-red-100 text-red-800 border-red-200" },
      archived: { label: "Archived", className: "bg-muted text-muted-foreground border-border" },
    };
    const v = variants[status] || { label: status, className: "" };
    return <Badge variant="outline" className={v.className}>{v.label}</Badge>;
  };

  const pendingCount = expenses.filter(e => e.status === "pending").length;

  const renderExpenseRow = (expense: any, showActions: boolean) => {
    const job = expense.job_id ? jobMap[expense.job_id] : null;
    return (
      <TableRow key={expense.id} className="cursor-pointer" onClick={() => setViewExpense(expense)}>
        <TableCell className="font-semibold text-sm">{expense.title}</TableCell>
        <TableCell className="text-sm text-muted-foreground">
          {expense.entered_by ? (profileMap[expense.entered_by] || "Unknown") : "—"}
        </TableCell>
        <TableCell className="text-sm">{format(parseDateOnly(expense.expense_date), "MMM d, yyyy")}</TableCell>
        <TableCell className="text-sm font-semibold text-right">${Number(expense.amount).toFixed(2)}</TableCell>
        <TableCell>{statusBadge(expense.status)}</TableCell>
        <TableCell className="text-sm text-muted-foreground truncate max-w-[150px]">
          {job ? `${job.title}${job.customerName ? ` — ${job.customerName}` : ""}` : "—"}
        </TableCell>
        <TableCell onClick={(e) => e.stopPropagation()}>
          {showActions && expense.status === "pending" && canManageEverything && (
            <div className="flex items-center gap-1">
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                onClick={() => updateStatus.mutate({ id: expense.id, status: "approved" })}
                title="Approve"
              >
                <CheckCircle2 className="h-4 w-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8 text-red-600 hover:text-red-700 hover:bg-red-50"
                onClick={() => updateStatus.mutate({ id: expense.id, status: "rejected" })}
                title="Deny"
              >
                <XCircle className="h-4 w-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8 text-muted-foreground hover:text-foreground"
                onClick={() => updateStatus.mutate({ id: expense.id, status: "archived" })}
                title="Archive"
              >
                <Archive className="h-4 w-4" />
              </Button>
            </div>
          )}
        </TableCell>
      </TableRow>
    );
  };

  const renderExpenseTable = (items: any[], showActions: boolean) => (
    <div className="rounded-xl bg-card border border-border overflow-hidden">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/30">
            <TableHead>Title</TableHead>
            <TableHead>Submitted By</TableHead>
            <TableHead>Date</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Job</TableHead>
            <TableHead className="w-28">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleExpenses.map((e) => renderExpenseRow(e, showActions))}
        </TableBody>
      </Table>
      <ScrollSentinel sentinelRef={expensesSentinel} hasMore={expensesHasMore} visibleCount={visibleExpenses.length} totalCount={filtered.length} />
    </div>
  );

  const emptyState = (
    <div className="flex items-center gap-4 py-12 px-4">
      <div className="h-14 w-14 rounded-full bg-muted flex items-center justify-center shrink-0">
        <Receipt className="h-7 w-7 text-muted-foreground" strokeWidth={2.5} />
      </div>
      <div>
        <p className="font-semibold text-foreground">No expenses here</p>
        <p className="text-sm text-muted-foreground">
          {canManageEverything
            ? "All expenses in this category have been handled."
            : "Submit a reimbursement to get started."}
        </p>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-background">
      <MobileHeader
        title={canManageEverything ? "Expenses" : "Reimbursements"}
        rightActions={
          <button onClick={openDialog} className="text-foreground p-1.5 rounded-lg hover:bg-muted transition-colors">
            <Plus className="h-5 w-5" />
          </button>
        }
      />
    <div className="p-4 md:p-8 w-full pb-[calc(9rem+env(safe-area-inset-bottom))] md:pb-24 md:pb-8">
      <PageHeader
        title={canManageEverything ? "Expenses" : "My Reimbursements"}
        subtitle={canManageEverything ? "Track and approve team spending" : "Submit and track your reimbursements"}
        className="hidden md:flex"
        actions={
          canCreateExpense ? (
            <Button onClick={openDialog} >
              <Plus className="h-4 w-4 mr-1" strokeWidth={2.5} />
              {canManageEverything ? "New Expense" : "New Reimbursement"}
            </Button>
          ) : null
        }
      />

      {/* Search */}
      <div className="relative mb-4 max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input placeholder="Search expenses..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
      </div>

      {/* Tabs — different for admin vs tech */}
      {canManageEverything ? (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-4">
            <TabsTrigger value="pending" className="relative">
              Pending
              {pendingCount > 0 && (
                <span className="ml-1.5 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground text-xs font-bold h-5 min-w-[20px] px-1.5">
                  {pendingCount}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="approved">Approved</TabsTrigger>
            <TabsTrigger value="denied">Denied</TabsTrigger>
            <TabsTrigger value="archived">Archived</TabsTrigger>
          </TabsList>

          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : (
            <>
              <TabsContent value="pending">
                <p className="text-sm text-muted-foreground mb-3">{filtered.length} awaiting review</p>
                {filtered.length === 0 ? emptyState : renderExpenseTable(filtered, true)}
              </TabsContent>
              <TabsContent value="approved">
                <p className="text-sm text-muted-foreground mb-3">{filtered.length} approved</p>
                {filtered.length === 0 ? emptyState : renderExpenseTable(filtered, false)}
              </TabsContent>
              <TabsContent value="denied">
                <p className="text-sm text-muted-foreground mb-3">{filtered.length} denied</p>
                {filtered.length === 0 ? emptyState : renderExpenseTable(filtered, false)}
              </TabsContent>
              <TabsContent value="archived">
                <p className="text-sm text-muted-foreground mb-3">{filtered.length} archived</p>
                {filtered.length === 0 ? emptyState : renderExpenseTable(filtered, false)}
              </TabsContent>
            </>
          )}
        </Tabs>
      ) : (
        /* Tech view */
        <Tabs value={tab} onValueChange={setTab} defaultValue="submitted">
          <TabsList className="mb-4">
            <TabsTrigger value="submitted">Submitted</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>

          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : (
            <>
              <TabsContent value="submitted">
                <p className="text-sm text-muted-foreground mb-3">{filtered.length} pending</p>
                {filtered.length === 0 ? emptyState : renderExpenseTable(filtered, false)}
              </TabsContent>
              <TabsContent value="history">
                <p className="text-sm text-muted-foreground mb-3">{filtered.length} past reimbursements</p>
                {filtered.length === 0 ? emptyState : renderExpenseTable(filtered, false)}
              </TabsContent>
            </>
          )}
        </Tabs>
      )}

      {/* View Expense Detail Dialog */}
      <Dialog open={!!viewExpense} onOpenChange={(open) => !open && setViewExpense(null)}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">Expense Details</DialogTitle>
          </DialogHeader>
          {viewExpense && (
            <div className="space-y-3 py-2">
              <div className="flex justify-between items-start">
                <div>
                  <p className="font-semibold text-lg text-foreground">{viewExpense.title}</p>
                  <p className="text-sm text-muted-foreground">{viewExpense.category}</p>
                </div>
                <div className="text-right">
                  <p className="font-bold text-lg text-foreground">${Number(viewExpense.amount).toFixed(2)}</p>
                  {statusBadge(viewExpense.status)}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <p className="text-muted-foreground">Date</p>
                  <p className="text-foreground">{format(parseDateOnly(viewExpense.expense_date), "MMM d, yyyy")}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Submitted by</p>
                  <p className="text-foreground">{viewExpense.entered_by ? profileMap[viewExpense.entered_by] || "Unknown" : "—"}</p>
                </div>
              </div>

              {viewExpense.description && (
                <div>
                  <p className="text-sm text-muted-foreground">Details</p>
                  <p className="text-sm text-foreground">{viewExpense.description}</p>
                </div>
              )}

              {viewExpense.job_id && jobMap[viewExpense.job_id] && (
                <div>
                  <p className="text-sm text-muted-foreground">Job</p>
                  <p className="text-sm text-foreground">{jobMap[viewExpense.job_id].title}</p>
                </div>
              )}

              {viewExpense.receipt_url && (
                <div>
                  <p className="text-sm text-muted-foreground mb-1">Receipt</p>
                  <StorageImage storedPath={viewExpense.receipt_url} className="max-h-48 rounded-md border border-border" alt="Receipt" />
                </div>
              )}

              {canManageEverything && viewExpense.status === "pending" && (
                <div className="flex gap-2 pt-2">
                  <Button
                    className="flex-1 bg-primary hover:bg-primary-hover text-white"
                    onClick={() => { updateStatus.mutate({ id: viewExpense.id, status: "approved" }); setViewExpense(null); }}
                  >
                    <CheckCircle2 className="h-4 w-4 mr-1.5" />
                    Approve
                  </Button>
                  <Button
                    variant="destructive"
                    className="flex-1"
                    onClick={() => { updateStatus.mutate({ id: viewExpense.id, status: "rejected" }); setViewExpense(null); }}
                  >
                    <XCircle className="h-4 w-4 mr-1.5" />
                    Deny
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* New Expense – mobile full-screen */}
      {isMobile && dialogOpen && (
        <div className="fixed inset-0 z-[60] bg-card flex flex-col">
          <div className="sticky top-0 z-10 bg-card border-b border-border px-4 py-3 flex items-center gap-3">
            <button onClick={() => setDialogOpen(false)} className="p-1">
              <X className="h-5 w-5 text-foreground" />
            </button>
            <span className="text-lg font-bold text-foreground">New Expense</span>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-4 pb-24 space-y-4">
            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground">Date</Label>
              <Input type="date" value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} />
            </div>
            <div>
              <Input placeholder="Item name" value={itemName} onChange={(e) => setItemName(e.target.value)} />
            </div>
            <div>
              <Textarea placeholder="Details" value={details} onChange={(e) => setDetails(e.target.value)} rows={3} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground">Total $</Label>
              <Input type="number" step="0.01" min="0" value={total} onChange={(e) => setTotal(e.target.value)} />
            </div>
            {canManageEverything && (
              <div className="space-y-1.5">
                <Label className="text-sm font-medium text-muted-foreground">Reimburse to</Label>
                <Select value={reimburseTo} onValueChange={setReimburseTo}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="not_reimbursable">Not reimbursable</SelectItem>
                    {profiles.map((p) => (
                      <SelectItem key={p.user_id} value={p.user_id}>{p.full_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground">Job</Label>
              <Select value={jobId} onValueChange={setJobId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">—</SelectItem>
                  {jobs.map((j) => (
                    <SelectItem key={j.id} value={j.id}>{j.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground">Receipt</Label>
              <Input type="file" accept="image/*,.pdf" onChange={(e) => setReceiptFile(e.target.files?.[0] || null)} />
            </div>
          </div>
          <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-0 left-0 right-0 bg-card border-t border-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] z-20">
            <Button onClick={handleSave} disabled={saving} className="w-full h-12 text-[15px] font-bold bg-[hsl(120,50%,30%)] hover:bg-[hsl(120,50%,25%)] text-white">
              {saving ? "Saving..." : "Submit"}
            </Button>
          </div>
        </div>
      )}

      {/* New Expense Dialog – desktop */}
      {!isMobile && (
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              {canManageEverything ? "New expense" : "New reimbursement"}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground">Date</Label>
              <Input type="date" value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} />
            </div>

            <div>
              <Input placeholder="Item name" value={itemName} onChange={(e) => setItemName(e.target.value)} />
            </div>

            <div>
              <Textarea placeholder="Details" value={details} onChange={(e) => setDetails(e.target.value)} rows={3} />
            </div>

            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground">Total $</Label>
              <Input type="number" step="0.01" min="0" value={total} onChange={(e) => setTotal(e.target.value)} />
            </div>

            {canManageEverything && (
              <div className="space-y-1.5">
                <Label className="text-sm font-medium text-muted-foreground">Reimburse to</Label>
                <Select value={reimburseTo} onValueChange={setReimburseTo}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="not_reimbursable">Not reimbursable</SelectItem>
                    {profiles.map((p) => (
                      <SelectItem key={p.user_id} value={p.user_id}>{p.full_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground">Job</Label>
              <Select value={jobId} onValueChange={setJobId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">—</SelectItem>
                  {jobs.map((j) => (
                    <SelectItem key={j.id} value={j.id}>{j.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-sm font-medium text-muted-foreground">Receipt</Label>
              <Input type="file" accept="image/*,.pdf" onChange={(e) => setReceiptFile(e.target.files?.[0] || null)} />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving} className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold">
              {saving ? "Saving..." : "Submit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      )}
    </div>
      
    </div>
  );
}
