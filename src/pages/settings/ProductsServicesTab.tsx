import { useEffect, useState, useMemo, useRef } from "react";
import PhoneInput from "@/components/PhoneInput";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchProfile, AGENT_TYPE_LABELS } from "@/lib/pool-data";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { StorageImage } from "@/components/StorageImage";
import { compressImage } from "@/lib/image-compress";
import {
  CheckCircle2, LogOut, Save, Link2, Unlink, RefreshCw, Users, SlidersHorizontal,
  Bell, DatabaseBackup, UserCircle, Plug, Building2, Palette, Briefcase, Package,
  CreditCard, Receipt, Bot, CircleDot, Plus, Search, X, ChevronLeft, ChevronRight, Upload, Download, Pencil, Trash2,
  History, Eye, ExternalLink, Mail,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import AdminUsersTable from "@/components/admin/AdminUsersTable";
import AdminCustomFields from "@/components/admin/AdminCustomFields";
import AdminImportExport from "@/components/admin/AdminImportExport";
import AdminDuplicateCustomers from "@/components/admin/AdminDuplicateCustomers";
import PhotoCompressionBackfill from "@/components/admin/PhotoCompressionBackfill";
import LocationCoordsBackfill from "@/components/admin/LocationCoordsBackfill";
import AdminAuditLog from "@/components/admin/AdminAuditLog";
import AdminEmailLog from "@/components/admin/AdminEmailLog";
import MobileHeader from "@/components/MobileHeader";
import CustomerCombobox from "@/components/CustomerCombobox";
import { useIsMobile } from "@/hooks/use-mobile";
import BrandingTab from "@/pages/settings/BrandingTab";
import ExpenseTrackingTab from "@/pages/settings/ExpenseTrackingTab";
import { productPrice } from "@/hooks/use-products-services";
import { csvLine, stripCsvFormulaGuard } from "@/lib/csv";

/**
 * Internal cost in dollars. The catalog stores `unit_cost_cents`; `unit_cost`
 * is the legacy dollar-denominated column kept as the fallback for older rows.
 */
function productCost(p: { unit_cost_cents?: number | null; unit_cost?: number | null }): number {
  const cost = Number(p?.unit_cost_cents ?? 0) / 100;
  if (cost > 0) return cost;
  return Number(p?.unit_cost ?? 0) || 0;
}

function ProductsServicesContent() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(25);
  const [showCosts, setShowCosts] = useState(true);
  const [showCostsLoaded, setShowCostsLoaded] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [editItem, setEditItem] = useState<any>(null);
  const [formName, setFormName] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formType, setFormType] = useState<"service" | "product">("service");
  const [formCost, setFormCost] = useState("");
  const [formPrice, setFormPrice] = useState("");

  // Load/persist the "Show costs" toggle from company_settings. The row is a
  // per-tenant singleton keyed on company_id, so RLS alone selects the right one.
  useEffect(() => {
    supabase
      .from("company_settings")
      .select("show_costs")
      .maybeSingle()
      .then(({ data, error }) => {
        // `showCostsLoaded` is what lets the toggle write back, so a failed read
        // must not mark it loaded — otherwise the on-screen default gets saved
        // over the stored preference.
        if (error) {
          console.error("Couldn't read the show-costs preference", error);
          return;
        }
        if (typeof data?.show_costs === "boolean") {
          setShowCosts(data.show_costs);
        }
        setShowCostsLoaded(true);
      });
  }, []);

  const handleShowCostsChange = async (val: boolean) => {
    setShowCosts(val);
    // Upsert so a missing singleton row can't silently no-op the toggle.
    // company_id is defaulted to the caller's tenant, so it is also the conflict target.
    const { error } = await supabase
      .from("company_settings")
      .upsert({ show_costs: val, updated_at: new Date().toISOString() }, { onConflict: "company_id" });
    if (error) {
      toast({ title: "Error saving", description: error.message, variant: "destructive" });
      setShowCosts(!val);
    }
  };

  const { data: items = [], isLoading } = useQuery({
    queryKey: ["products-services"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products_services")
        .select("id, name, description, type, unit_cost, unit_cost_cents, unit_price_cents")
        .order("name");
      if (error) throw error;
      return data || [];
    },
    staleTime: 1000 * 60 * 30,
  });

  const saveMutation = useMutation({
    mutationFn: async (item: { id?: string; name: string; description: string; type: string; unit_cost: number; unit_price: number }) => {
      // The catalog stores money in cents; `unit_cost` is the legacy dollar
      // column other readers still fall back to, so keep it in step.
      const row = {
        name: item.name,
        description: item.description,
        type: item.type,
        unit_cost: item.unit_cost,
        unit_cost_cents: Math.round(item.unit_cost * 100),
        unit_price_cents: Math.round(item.unit_price * 100),
      };
      if (item.id) {
        const { error } = await supabase.from("products_services").update({ ...row, updated_at: new Date().toISOString() }).eq("id", item.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("products_services").insert(row);
        if (error) throw error;
      }
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["products-services"] }); toast({ title: editItem ? "Item updated" : "Item added" }); resetForm(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("products_services").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["products-services"] }); toast({ title: "Item deleted" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const resetForm = () => { setAddOpen(false); setEditItem(null); setFormName(""); setFormDesc(""); setFormType("service"); setFormCost(""); setFormPrice(""); };

  const openEdit = (item: any) => {
    setEditItem(item); setFormName(item.name); setFormDesc(item.description || ""); setFormType(item.type); setFormCost(String(productCost(item) || "")); setFormPrice(String(productPrice(item) || "")); setAddOpen(true);
  };

  const handleSubmit = () => {
    if (!formName.trim()) return;
    const cost = parseFloat(formCost) || 0;
    const price = formPrice.trim() === "" ? cost : parseFloat(formPrice) || 0;
    saveMutation.mutate({ id: editItem?.id, name: formName.trim(), description: formDesc.trim(), type: formType, unit_cost: cost, unit_price: price });
  };

  const filtered = useMemo(() => {
    if (!search) return items;
    const q = search.toLowerCase();
    return items.filter((i: any) => i.name?.toLowerCase().includes(q) || i.description?.toLowerCase().includes(q));
  }, [items, search]);

  const totalPages = Math.ceil(filtered.length / perPage);
  const paginated = filtered.slice((page - 1) * perPage, page * perPage);

  const handleExport = () => {
    const csv = ["Name,Description,Type,Unit Cost,Unit Price", ...items.map((i: any) => csvLine([i.name, i.description || "", i.type, productCost(i), productPrice(i)]))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "products_services.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  // The export puts a ' before a cell a spreadsheet would run as a formula; it
  // comes off every field here so the catalog reads back exactly as exported.
  const parseCsv = (text: string): string[][] => {
    const rows: string[][] = [];
    let cur: string[] = [];
    let field = "";
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQuotes) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
        } else field += c;
      } else {
        if (c === '"') inQuotes = true;
        else if (c === ",") { cur.push(stripCsvFormulaGuard(field)); field = ""; }
        else if (c === "\n" || c === "\r") {
          if (c === "\r" && text[i + 1] === "\n") i++;
          cur.push(stripCsvFormulaGuard(field)); rows.push(cur); cur = []; field = "";
        } else field += c;
      }
    }
    if (field.length > 0 || cur.length > 0) { cur.push(stripCsvFormulaGuard(field)); rows.push(cur); }
    return rows.filter(r => r.some(v => v.trim() !== ""));
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const rows = parseCsv(text);
      if (rows.length < 2) throw new Error("CSV is empty");
      const headers = rows[0].map(h => h.trim().toLowerCase());
      const idx = {
        name: headers.findIndex(h => h === "name"),
        description: headers.findIndex(h => h === "description"),
        type: headers.findIndex(h => h === "type" || h === "category"),
        cost: headers.findIndex(h => h === "unit cost" || h === "unit_cost" || h === "cost"),
        price: headers.findIndex(h => h === "unit price" || h === "unit_price" || h === "price"),
      };
      if (idx.name === -1) throw new Error("CSV must include a 'Name' column");

      const records = rows.slice(1).map(r => {
        const rawType = (idx.type >= 0 ? r[idx.type] : "service").trim().toLowerCase();
        const type = rawType === "product" ? "product" : "service";
        const costStr = idx.cost >= 0 ? r[idx.cost].replace(/[$,]/g, "").trim() : "0";
        const priceStr = idx.price >= 0 ? r[idx.price].replace(/[$,]/g, "").trim() : "";
        const cost = parseFloat(costStr) || 0;
        const price = priceStr === "" ? cost : parseFloat(priceStr) || 0;
        return {
          name: (r[idx.name] || "").trim(),
          description: idx.description >= 0 ? (r[idx.description] || "").trim() : "",
          type,
          unit_cost: cost,
          unit_cost_cents: Math.round(cost * 100),
          unit_price_cents: Math.round(price * 100),
        };
      }).filter(r => r.name.length > 0);

      if (records.length === 0) throw new Error("No valid rows to import");

      // Dedupe within the file (case-insensitive by name) — keep first occurrence
      const seen = new Set<string>();
      const fileDeduped = records.filter(r => {
        const k = r.name.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });

      // Skip names that already exist in the database
      const { data: existing, error: existErr } = await supabase
        .from("products_services")
        .select("name");
      if (existErr) throw existErr;
      const existingSet = new Set((existing || []).map((x: any) => (x.name || "").toLowerCase()));
      const toInsert = fileDeduped.filter(r => !existingSet.has(r.name.toLowerCase()));
      const skipped = records.length - toInsert.length;

      let inserted = 0;
      for (let i = 0; i < toInsert.length; i += 500) {
        const chunk = toInsert.slice(i, i + 500);
        const { error } = await supabase.from("products_services").insert(chunk);
        if (error) throw error;
        inserted += chunk.length;
      }

      queryClient.invalidateQueries({ queryKey: ["products-services"] });
      toast({
        title: "Import complete",
        description: `Imported ${inserted} item${inserted === 1 ? "" : "s"}${skipped > 0 ? `, skipped ${skipped} duplicate${skipped === 1 ? "" : "s"}` : ""}.`,
      });
    } catch (err: any) {
      toast({ title: "Import failed", description: err.message, variant: "destructive" });
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Products & services</h2>
        <p className="text-sm text-muted-foreground mt-1">Add and update your products & services to stay organized when creating quotes, quote templates, jobs, and invoices.</p>
      </div>

      {/* Add/Edit Form */}
      {addOpen && (
        <Card className="border-border">
          <CardContent className="pt-5 space-y-4">
            <h3 className="text-sm font-semibold">{editItem ? "Edit Item" : "Add Item"}</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Name</Label>
                <Input value={formName} onChange={(e) => setFormName(e.target.value)} placeholder="Item name" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Type</Label>
                <Select value={formType} onValueChange={(v: any) => setFormType(v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="service">Service</SelectItem>
                    <SelectItem value="product">Product</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Description</Label>
              <Input value={formDesc} onChange={(e) => setFormDesc(e.target.value)} placeholder="Description" />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-w-[420px]">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Your Cost ($)</Label>
                <Input type="number" value={formCost} onChange={(e) => setFormCost(e.target.value)} placeholder="0.00" />
                <p className="text-[11px] text-muted-foreground">Internal only — never shown to clients.</p>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Client Price ($)</Label>
                <Input type="number" value={formPrice} onChange={(e) => setFormPrice(e.target.value)} placeholder="0.00" />
                <p className="text-[11px] text-muted-foreground">Used on quotes, jobs & invoices.</p>
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={resetForm}>Cancel</Button>
              <Button size="sm" onClick={handleSubmit} disabled={saveMutation.isPending}>{saveMutation.isPending ? "Saving..." : editItem ? "Update" : "Add"}</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Search + Add */}
      <Card className="border-border">
        <CardContent className="pt-5">
          <div className="flex items-center gap-3 mb-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search" className="pl-9 pr-8" />
              {search && (
                <button onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2">
                  <X className="h-4 w-4 text-muted-foreground" />
                </button>
              )}
            </div>
            <Button size="sm" onClick={() => { resetForm(); setAddOpen(true); }} className="gap-1.5 shrink-0">
              <Plus className="h-4 w-4" /> Add Item
            </Button>
          </div>

          {/* Table */}
          <div className="border border-border rounded-lg overflow-hidden">
            <div className={`grid ${showCosts ? "grid-cols-[1fr_2fr_100px_100px_auto]" : "grid-cols-[1fr_2fr_100px_auto]"} gap-0 text-xs font-semibold text-muted-foreground bg-muted/50 border-b border-border`}>
              <div className="px-3 py-2">Name ↕</div>
              <div className="px-3 py-2">Description</div>
              {showCosts && <div className="px-3 py-2 text-right">Your Cost</div>}
              <div className="px-3 py-2 text-right">Client Price</div>
              <div className="px-3 py-2 w-24 text-right">Type</div>
            </div>
            {isLoading ? (
              <div className="px-3 py-8 text-center text-sm text-muted-foreground">Loading...</div>
            ) : paginated.length === 0 ? (
              <div className="px-3 py-8 text-center text-sm text-muted-foreground">No items found</div>
            ) : (
              paginated.map((item: any) => (
                <div key={item.id} className={`grid ${showCosts ? "grid-cols-[1fr_2fr_100px_100px_auto]" : "grid-cols-[1fr_2fr_100px_auto]"} gap-0 border-b border-border last:border-0 hover:bg-muted/30 group cursor-pointer`} onClick={() => openEdit(item)}>
                  <div className="px-3 py-2.5 text-sm text-foreground flex items-center gap-2">
                    {item.name}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        // Destructive — confirm first. This was a one-tap
                        // instant delete hiding behind a hover-revealed icon.
                        if (window.confirm(`Delete "${item.name}"? This cannot be undone.`)) {
                          deleteMutation.mutate(item.id);
                        }
                      }}
                      className="opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Delete item"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </button>
                  </div>
                  <div className="px-3 py-2.5 text-sm text-muted-foreground truncate">{item.description || "—"}</div>
                  {showCosts && <div className="px-3 py-2.5 text-sm text-muted-foreground text-right">${productCost(item).toFixed(2)}</div>}
                  <div className="px-3 py-2.5 text-sm text-foreground text-right">${productPrice(item).toFixed(2)}</div>
                  <div className="px-3 py-2.5 text-sm text-muted-foreground w-24 text-right capitalize">{item.type}</div>
                </div>
              ))
            )}
          </div>

          {/* Pagination */}
          {filtered.length > 0 && (
            <div className="flex items-center justify-between mt-3 text-xs text-muted-foreground">
              <span>Showing {(page - 1) * perPage + 1}-{Math.min(page * perPage, filtered.length)} of {filtered.length} items</span>
              <div className="flex items-center gap-2">
                <Select value={String(perPage)} onValueChange={(v) => { setPerPage(Number(v)); setPage(1); }}>
                  <SelectTrigger className="h-7 w-16 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="10">10</SelectItem>
                    <SelectItem value="25">25</SelectItem>
                    <SelectItem value="50">50</SelectItem>
                  </SelectContent>
                </Select>
                <span>per page</span>
                <Button variant="outline" size="icon" className="h-7 w-7" disabled={page <= 1} onClick={() => setPage(p => p - 1)}><ChevronLeft className="h-3.5 w-3.5" /></Button>
                <Button variant="outline" size="icon" className="h-7 w-7" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}><ChevronRight className="h-3.5 w-3.5" /></Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Costs */}
      <Card className="border-border">
        <CardContent className="pt-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-foreground">Costs</h3>
              <p className="text-sm font-medium text-foreground mt-1">Product & Services costs</p>
              <p className="text-xs text-muted-foreground">Add costs to your products and services on quotes and jobs.</p>
            </div>
            <Switch checked={showCosts} disabled={!showCostsLoaded} onCheckedChange={handleShowCostsChange} />
          </div>
        </CardContent>
      </Card>

      {/* Import */}
      <Card className="border-border">
        <CardContent className="pt-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-foreground">Import products & services</h3>
              <p className="text-xs text-muted-foreground mt-1">Bulk import your products & services by uploading a .csv exported from programs like Microsoft Excel, Google Sheets, or Numbers.</p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={handleImportFile}
            />
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 shrink-0"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="h-4 w-4" /> {importing ? "Importing…" : "Import CSV"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Export */}
      <Card className="border-border">
        <CardContent className="pt-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-foreground">Export products & services</h3>
              <p className="text-xs text-muted-foreground mt-1">Export all products & services from this account.</p>
            </div>
            <Button variant="outline" size="sm" onClick={handleExport} className="gap-1.5 shrink-0">
              <Download className="h-4 w-4" /> Export CSV
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default ProductsServicesContent;
