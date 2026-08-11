import { useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Upload, FileText, CheckCircle, AlertCircle, ArrowLeft, Loader2, Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
// One RFC-4180 parser for both importers — see AdminImportExport for why splitting on newlines is wrong.
import { parseCSV, resolveDay, resolveFrequency, type CsvRowError } from "@/components/admin/AdminImportExport";

type EntityType = "customers" | "locations" | "routes";

/** `line` is the line number in the uploaded file, not the row index — records can span lines. */
type RowIssue = { line: number; status: "error" | "warning"; reason: string; record?: string };

type FieldDef = { key: string; label: string; required?: boolean; match?: RegExp[] };

const SCHEMAS: Record<EntityType, FieldDef[]> = {
  customers: [
    { key: "name", label: "Customer Name", required: true, match: [/^(customer|client|owner)?name$/, /^customer$/, /^client$/, /^fullname$/] },
    { key: "email", label: "Email", match: [/email/] },
    { key: "phone", label: "Phone", match: [/phone/, /mobile/, /cell/, /tel/] },
    { key: "address", label: "Billing Address", match: [/address/, /street/] },
    { key: "city", label: "City", match: [/^city$/, /town/] },
    { key: "state", label: "State", match: [/^state$/, /^st$/] },
    { key: "zip", label: "Zip", match: [/zip/, /postal/] },
    { key: "status", label: "Status", match: [/status/] },
    { key: "lead_source", label: "Lead Source", match: [/source/, /referral/] },
    { key: "notes", label: "Notes", match: [/^notes?$/, /^comments?$/] },
  ],
  locations: [
    { key: "customer_email", label: "Customer Email (link)", required: true, match: [/email/] },
    { key: "customer_name", label: "Customer Name (fallback link)", match: [/^(customer|client|owner)?name$/, /^customer$/, /^client$/] },
    { key: "location_name", label: "Location / Pool Name", match: [/^(location|pool|property)name$/, /^location$/, /^pool$/] },
    { key: "address", label: "Service Address", required: true, match: [/address/, /^street$/, /serviceaddress/] },
    { key: "city", label: "City", match: [/^city$/, /town/] },
    { key: "state", label: "State", match: [/^state$/, /^st$/] },
    { key: "zip", label: "Zip", match: [/zip/, /postal/] },
    { key: "pool_size", label: "Pool Size", match: [/poolsize/, /size/, /gallons/] },
    { key: "pool_type", label: "Pool Type", match: [/pooltype/, /^type$/] },
    { key: "pool_surface", label: "Pool Surface", match: [/poolsurface/, /surface/, /finish/] },
    { key: "chemical_preferences", label: "Chemical Preferences", match: [/chemical/] },
    { key: "service_day", label: "Service Day", match: [/day/, /serviceday/, /routeday/] },
    { key: "service_cost", label: "Service Cost ($)", match: [/cost/, /price/, /rate/, /amount/, /fee/] },
    { key: "frequency", label: "Visit Frequency", match: [/frequency/, /schedule/, /visittype/] },
    { key: "gate_code", label: "Gate Code", match: [/gate/, /access/] },
    { key: "pet_info", label: "Pet Info", match: [/pet/, /animal/, /dog/] },
    { key: "notes", label: "Notes", match: [/^notes?$/, /^comments?$/] },
    { key: "service_notes", label: "Service Notes", match: [/servicenote/, /technote/] },
  ],
  routes: [
    { key: "tech_email", label: "Technician Email", required: true, match: [/techemail/, /technicianemail/, /agentemail/, /assignedemail/, /^email$/] },
    { key: "tech_username", label: "Technician Username (alt)", match: [/techusername/, /username/, /login/] },
    { key: "service_day", label: "Day of Week", required: true, match: [/dayofweek/, /^day$/, /serviceday/, /routeday/] },
    { key: "customer_name", label: "Customer Name", required: true, match: [/^(customer|client|owner)?name$/, /^customer$/, /^client$/] },
    { key: "location_name", label: "Location / Pool Name", match: [/^(location|pool|property)name$/, /^location$/, /^pool$/] },
    { key: "address", label: "Service Address", required: true, match: [/address/, /^street$/, /serviceaddress/] },
    { key: "city", label: "City", match: [/^city$/, /town/] },
    { key: "state", label: "State", match: [/^state$/, /^st$/] },
    { key: "zip", label: "Zip", match: [/zip/, /postal/] },
    { key: "frequency", label: "Service Type / Frequency", match: [/servicetype/, /frequency/, /visittype/, /^type$/] },
    { key: "notes", label: "Notes", match: [/^notes?$/, /^comments?$/] },
  ],
};

const REQUIRED_KEYS: Record<EntityType, string[]> = {
  customers: ["name"],
  locations: ["customer_email", "address"],
  routes: ["tech_email", "service_day", "customer_name", "address"],
};

function autoMap(entity: EntityType, headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const lower = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  for (const f of SCHEMAS[entity]) {
    if (!f.match) continue;
    for (let i = 0; i < lower.length; i++) {
      if (f.match.some((r) => r.test(lower[i])) && !Object.values(mapping).includes(headers[i])) {
        mapping[f.key] = headers[i];
        break;
      }
    }
  }
  return mapping;
}

export default function ImportData() {
  const [activeTab, setActiveTab] = useState<"import" | "export">("import");
  const [exporting, setExporting] = useState(false);

  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();

  const [entityType, setEntityType] = useState<EntityType>("customers");
  const [step, setStep] = useState<"upload" | "map" | "preview" | "importing" | "done">("upload");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [rowLines, setRowLines] = useState<number[]>([]);
  const [parseErrors, setParseErrors] = useState<CsvRowError[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [importResult, setImportResult] = useState({ created: 0, updated: 0, errors: 0, skipped: 0 });
  // Every row we refused to import (or imported with a guessed default), with its CSV line number.
  const [rowIssues, setRowIssues] = useState<RowIssue[]>([]);

  const handleFile = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      const { headers: h, rows: r, rowLines: lines, rowErrors } = parseCSV(text);
      if (h.length === 0) {
        toast({ title: "Invalid file", description: "No data found in the CSV.", variant: "destructive" });
        return;
      }
      setHeaders(h);
      setRows(r);
      setRowLines(lines);
      setParseErrors(rowErrors);
      setMapping(autoMap(entityType, h));
      setStep("map");
      if (rowErrors.length) {
        toast({
          title: `${rowErrors.length} malformed row${rowErrors.length === 1 ? "" : "s"} skipped`,
          description: `Line ${rowErrors[0].line}: ${rowErrors[0].message}`,
          variant: "destructive",
        });
      }
    };
    reader.readAsText(file);
  }, [toast, entityType]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file && (file.name.endsWith(".csv") || file.type === "text/csv")) handleFile(file);
  }, [handleFile]);

  const handleImport = async () => {
    const required = REQUIRED_KEYS[entityType];
    const missing = required.filter((k) => !mapping[k]);
    if (missing.length) {
      toast({ title: "Missing required mappings", description: missing.join(", "), variant: "destructive" });
      return;
    }
    setStep("importing");
    const getValue = (row: string[], key: string) => {
      const col = mapping[key];
      if (!col) return "";
      const idx = headers.indexOf(col);
      return idx >= 0 ? (row[idx] || "").trim() : "";
    };
    let created = 0, updated = 0, errors = 0, skipped = 0;
    const issues: RowIssue[] = [];
    const addIssue = (i: RowIssue) => issues.push(i);
    const lineOf = (i: number) => rowLines[i] ?? i + 2;
    // Rows the parser rejected never reach the loops below — count and report them too.
    parseErrors.forEach((e) => { errors++; addIssue({ line: e.line, status: "error", reason: e.message }); });

    try {
      if (entityType === "customers") {
        const { data: existing } = await supabase.from("customers").select("id, name, email");
        const byEmail = new Map<string, string>();
        const byName = new Map<string, string>();
        (existing || []).forEach((c: any) => {
          if (c.email) byEmail.set(c.email.toLowerCase().trim(), c.id);
          if (c.name) byName.set(c.name.toLowerCase().trim(), c.id);
        });
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const line = lineOf(i);
          const name = getValue(row, "name");
          try {
            const email = getValue(row, "email").toLowerCase();
            if (!name) { errors++; addIssue({ line, status: "error", reason: "Missing Customer Name" }); continue; }
            const dupId = (email && byEmail.get(email)) || byName.get(name.toLowerCase());
            if (dupId) { skipped++; continue; }
            const { data: ins, error } = await supabase.from("customers").insert({
              name,
              email: email || null,
              phone: getValue(row, "phone") || null,
              address: getValue(row, "address") || null,
              city: getValue(row, "city") || null,
              state: getValue(row, "state") || null,
              zip: getValue(row, "zip") || null,
              lead_source: getValue(row, "lead_source") || null,
              notes: getValue(row, "notes") || null,
            }).select("id").single();
            if (error) throw error;
            created++;
            if (email) byEmail.set(email, ins.id);
            byName.set(name.toLowerCase(), ins.id);
          } catch (err: any) {
            console.error("Customer row error:", err);
            errors++;
            addIssue({ line, status: "error", reason: err?.message || String(err), record: name });
          }
        }
      } else if (entityType === "locations") {
        const { data: customers } = await supabase.from("customers").select("id, name, email");
        const byEmail = new Map<string, string>();
        const byName = new Map<string, string>();
        (customers || []).forEach((c: any) => {
          if (c.email) byEmail.set(c.email.toLowerCase().trim(), c.id);
          if (c.name) byName.set(c.name.toLowerCase().trim(), c.id);
        });
        const { data: existingLocs } = await supabase.from("locations").select("customer_id, address");
        const existingKey = new Set(
          (existingLocs || []).map((l: any) => `${l.customer_id}|${(l.address || "").toLowerCase().trim()}`)
        );
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const line = lineOf(i);
          const address = getValue(row, "address");
          try {
            if (!address) { errors++; addIssue({ line, status: "error", reason: "Missing Service Address" }); continue; }
            const email = getValue(row, "customer_email").toLowerCase();
            const cname = getValue(row, "customer_name");
            const customerId = (email && byEmail.get(email)) || (cname && byName.get(cname.toLowerCase()));
            if (!customerId) {
              errors++;
              addIssue({ line, status: "error", reason: `No customer matches "${email || cname || "(blank)"}" — import that customer first.`, record: address });
              continue;
            }

            const dayRaw = getValue(row, "service_day");
            const resolvedDay = resolveDay(dayRaw);
            if (dayRaw && resolvedDay === null) {
              errors++;
              addIssue({ line, status: "error", reason: `Unrecognised Service Day: "${dayRaw}". Use a weekday name such as Monday or Tue.`, record: address });
              continue;
            }
            const dayOfWeek = resolvedDay ?? 1;

            const freqRaw = getValue(row, "frequency");
            const resolvedFreq = resolveFrequency(freqRaw);
            if (freqRaw && resolvedFreq === null) {
              errors++;
              addIssue({ line, status: "error", reason: `Unrecognised Visit Frequency: "${freqRaw}". Use Weekly, Bi-Weekly or Tri-Weekly.`, record: address });
              continue;
            }
            const visitFrequency = resolvedFreq ?? "weekly_maintenance";

            const key = `${customerId}|${address.toLowerCase().trim()}`;
            if (existingKey.has(key)) { skipped++; continue; }

            if (resolvedDay === null) addIssue({ line, status: "warning", reason: "No Service Day in this row — imported as Monday.", record: address });
            if (resolvedFreq === null) addIssue({ line, status: "warning", reason: "No Visit Frequency in this row — imported as Weekly.", record: address });

            const costStr = getValue(row, "service_cost").replace(/[^0-9.]/g, "");
            const { error: locError } = await supabase.from("locations").insert({
              customer_id: customerId,
              name: getValue(row, "location_name") || address,
              address,
              city: getValue(row, "city") || null,
              state: getValue(row, "state") || null,
              zip: getValue(row, "zip") || null,
              pool_size: getValue(row, "pool_size") || null,
              pool_type: getValue(row, "pool_type") || null,
              pool_surface: getValue(row, "pool_surface") || null,
              chemical_preferences: getValue(row, "chemical_preferences") || null,
              day_of_week: dayOfWeek,
              // service_cost is stored in cents — CSV column is dollars.
              service_cost: costStr ? Math.round(parseFloat(costStr) * 100) : null,
              visit_frequency: visitFrequency as any,
              assigned_agent_id: user?.id || null,
              gate_code: getValue(row, "gate_code") || null,
              pet_info: getValue(row, "pet_info") || null,
              notes: getValue(row, "notes") || null,
              service_notes: getValue(row, "service_notes") || null,
            });
            if (locError) throw locError;
            created++;
            existingKey.add(key);
          } catch (err: any) {
            console.error("Location row error:", err);
            errors++;
            addIssue({ line, status: "error", reason: err?.message || String(err), record: address });
          }
        }
      } else {
        // routes — find or create customer + location, then assign tech & day
        const { data: usersList, error: usersErr } = await supabase.functions.invoke("list-users");
        if (usersErr) throw usersErr;
        const byUserEmail = new Map<string, string>();
        const byUserName = new Map<string, string>();
        (usersList as any[] || []).forEach((u) => {
          if (u.email) byUserEmail.set(u.email.toLowerCase().trim(), u.user_id);
          if (u.username) byUserName.set(u.username.toLowerCase().trim(), u.user_id);
        });
        const { data: existingCustomers } = await supabase.from("customers").select("id, name");
        const custByName = new Map<string, string>();
        (existingCustomers || []).forEach((c: any) => {
          if (c.name) custByName.set(c.name.toLowerCase().trim(), c.id);
        });
        const { data: existingLocs } = await supabase.from("locations").select("id, address, customer_id");
        const locByKey = new Map<string, string>();
        (existingLocs || []).forEach((l: any) => {
          locByKey.set(`${l.customer_id}|${(l.address || "").toLowerCase().trim()}`, l.id);
        });
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const line = lineOf(i);
          const address = getValue(row, "address").trim();
          try {
            const techEmail = getValue(row, "tech_email").toLowerCase();
            const techUser = getValue(row, "tech_username").toLowerCase();
            const agentId = (techEmail && byUserEmail.get(techEmail)) || (techUser && byUserName.get(techUser));
            if (!agentId) {
              errors++;
              addIssue({ line, status: "error", reason: `Technician not found: "${techEmail || techUser || "(blank)"}"`, record: address });
              continue;
            }

            const dayRaw = getValue(row, "service_day");
            const dayOfWeek = resolveDay(dayRaw);
            if (dayOfWeek === null) {
              errors++;
              addIssue({ line, status: "error", reason: `Invalid Day of Week: "${dayRaw || "(blank)"}"`, record: address });
              continue;
            }

            const cname = getValue(row, "customer_name").trim();
            if (!cname || !address) {
              errors++;
              addIssue({ line, status: "error", reason: `Missing ${!cname ? "Customer Name" : "Service Address"}`, record: address || cname });
              continue;
            }

            // Find or create customer
            let customerId = custByName.get(cname.toLowerCase());
            if (!customerId) {
              const { data: ins, error: cErr } = await supabase
                .from("customers")
                .insert({ name: cname })
                .select("id")
                .single();
              if (cErr) throw cErr;
              customerId = ins.id;
              custByName.set(cname.toLowerCase(), customerId);
            }

            // Route CSVs carry a free-text "Service Type" column, so an unrecognised value still
            // imports as weekly — but it is reported instead of being silently guessed.
            const freqRaw = getValue(row, "frequency");
            const resolvedFreq = resolveFrequency(freqRaw);
            const visitFrequency = resolvedFreq ?? "weekly_maintenance";
            if (resolvedFreq === null) {
              addIssue({
                line,
                status: "warning",
                reason: freqRaw
                  ? `Unrecognised frequency "${freqRaw}" — imported as Weekly.`
                  : "No frequency in this row — imported as Weekly.",
                record: address,
              });
            }

            const key = `${customerId}|${address.toLowerCase()}`;
            const existingLocId = locByKey.get(key);

            if (existingLocId) {
              const { error: upErr } = await supabase.from("locations").update({
                assigned_agent_id: agentId,
                day_of_week: dayOfWeek,
                visit_frequency: visitFrequency as any,
                city: getValue(row, "city") || undefined,
                state: getValue(row, "state") || undefined,
                zip: getValue(row, "zip") || undefined,
                notes: getValue(row, "notes") || undefined,
              }).eq("id", existingLocId);
              if (upErr) throw upErr;
              updated++;
            } else {
              const { data: locIns, error: locErr } = await supabase.from("locations").insert({
                customer_id: customerId,
                name: getValue(row, "location_name") || address,
                address,
                city: getValue(row, "city") || null,
                state: getValue(row, "state") || null,
                zip: getValue(row, "zip") || null,
                day_of_week: dayOfWeek,
                visit_frequency: visitFrequency as any,
                assigned_agent_id: agentId,
                notes: getValue(row, "notes") || null,
              }).select("id").single();
              if (locErr) throw locErr;
              locByKey.set(key, locIns.id);
              created++;
            }
          } catch (err: any) {
            console.error("Route row error:", err);
            errors++;
            addIssue({ line, status: "error", reason: err?.message || String(err), record: address });
          }
        }
      }
    } catch (err: any) {
      console.error("Import failed:", err);
      toast({ title: "Import failed", description: err.message || "Unknown error", variant: "destructive" });
      addIssue({ line: 0, status: "error", reason: `Import stopped: ${err.message || "Unknown error"}` });
    }

    setImportResult({ created, updated, errors, skipped });
    setRowIssues(issues.sort((a, b) => a.line - b.line));
    setStep("done");
  };

  const updateMapping = (field: string, value: string) => {
    setMapping((prev) => {
      const next = { ...prev };
      if (value === "__none__") delete next[field];
      else next[field] = value;
      return next;
    });
  };

  const resetImport = () => {
    setStep("upload"); setRows([]); setRowLines([]); setParseErrors([]); setHeaders([]); setMapping({}); setRowIssues([]);
  };

  const downloadCSV = (filename: string, headers: string[], rows: string[][]) => {
    const escape = (v: string) => {
      if (v.includes(",") || v.includes('"') || v.includes("\n")) return `"${v.replace(/"/g, '""')}"`;
      return v;
    };
    const csv = [headers.map(escape).join(","), ...rows.map((r) => r.map(escape).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportData = async (type: "customers" | "locations" | "all") => {
    setExporting(true);
    try {
      if (type === "customers") {
        const cols = "id, name, email, phone, address, city, state, zip, status, lead_source, lead_pipeline_status, notes, created_at";
        const pageSize = 1000;
        const data: any[] = [];
        for (let from = 0; ; from += pageSize) {
          const { data: batch, error } = await supabase
            .from("customers")
            .select(cols)
            .order("name")
            .range(from, from + pageSize - 1);
          if (error) throw error;
          const rows = batch || [];
          data.push(...rows);
          if (rows.length < pageSize) break;
        }
        const h = ["Name", "Email", "Phone", "Address", "City", "State", "Zip", "Status", "Lead Source", "Lead Pipeline Status", "Notes", "Created"];
        const r = data.map((c: any) => [
          c.name, c.email || "", c.phone || "", c.address || "", c.city || "", c.state || "", c.zip || "",
          c.status || "", c.lead_source || "", c.lead_pipeline_status || "", c.notes || "", c.created_at?.split("T")[0] || "",
        ]);
        downloadCSV("customers_export.csv", h, r);
      } else if (type === "locations") {
        const { data, error } = await supabase.from("locations").select("*, customers(name)").order("name");
        if (error) throw error;
        const h = ["Customer", "Location Name", "Address", "City", "State", "Zip", "Pool Size", "Pool Type", "Pool Surface", "Chemical Preferences", "Service Day", "Service Cost", "Frequency", "Preferred Time", "Monthly Service Client", "Notes", "Service Notes", "Gate Code", "Pet Info", "Active", "Lat", "Lng"];
        const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        const freqLabels: Record<string, string> = { weekly_maintenance: "Weekly", biweekly_maintenance: "Bi-Weekly", triweekly_maintenance: "Tri-Weekly" };
        const r = (data || []).map((l: any) => [
          l.customers?.name || "", l.name, l.address, l.city || "", l.state || "", l.zip || "",
          l.pool_size || "", l.pool_type || "", l.pool_surface || "", l.chemical_preferences || "",
          // service_cost is stored in cents — export in dollars.
          days[l.day_of_week] || "", l.service_cost != null ? (Number(l.service_cost) / 100).toFixed(2) : "",
          freqLabels[l.visit_frequency] || l.visit_frequency, l.preferred_time || "",
          l.monthly_service_client ? "Yes" : "No", l.notes || "", l.service_notes || "",
          l.gate_code || "", l.pet_info || "", l.active ? "Yes" : "No",
          l.lat?.toString() || "", l.lng?.toString() || "",
        ]);
        downloadCSV("locations_export.csv", h, r);
      } else {
        const { data: locs, error } = await supabase.from("locations").select("*, customers(name, email, phone, address, city, state, zip, status, lead_source, lead_pipeline_status)").order("name");
        if (error) throw error;
        const h = ["Customer", "Email", "Phone", "Customer Address", "Customer City", "Customer State", "Customer Zip", "Status", "Lead Source", "Lead Pipeline", "Location Name", "Address", "City", "State", "Zip", "Pool Size", "Pool Type", "Pool Surface", "Chemical Preferences", "Service Day", "Service Cost", "Frequency", "Preferred Time", "Monthly Service Client", "Notes", "Service Notes", "Gate Code", "Pet Info", "Active", "Lat", "Lng"];
        const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        const freqLabels: Record<string, string> = { weekly_maintenance: "Weekly", biweekly_maintenance: "Bi-Weekly", triweekly_maintenance: "Tri-Weekly" };
        const r = (locs || []).map((l: any) => [
          l.customers?.name || "", l.customers?.email || "", l.customers?.phone || "",
          l.customers?.address || "", l.customers?.city || "", l.customers?.state || "", l.customers?.zip || "",
          l.customers?.status || "", l.customers?.lead_source || "", l.customers?.lead_pipeline_status || "",
          l.name, l.address, l.city || "", l.state || "", l.zip || "",
          l.pool_size || "", l.pool_type || "", l.pool_surface || "", l.chemical_preferences || "",
          // service_cost is stored in cents — export in dollars.
          days[l.day_of_week] || "", l.service_cost != null ? (Number(l.service_cost) / 100).toFixed(2) : "",
          freqLabels[l.visit_frequency] || l.visit_frequency, l.preferred_time || "",
          l.monthly_service_client ? "Yes" : "No", l.notes || "", l.service_notes || "",
          l.gate_code || "", l.pet_info || "", l.active ? "Yes" : "No",
          l.lat?.toString() || "", l.lng?.toString() || "",
        ]);
        downloadCSV("full_export.csv", h, r);
      }
      toast({ title: "Export complete", description: "Your CSV file has been downloaded." });
    } catch (err: any) {
      toast({ title: "Export failed", description: err.message, variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background pb-24">
      <div className="pool-gradient px-4 pt-12 pb-6">
        <div className="flex items-center gap-3 mb-2">
          <Button variant="ghost" size="icon" className="text-primary-foreground" title="Go back" onClick={() => navigate("/profile")}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-xl font-bold text-primary-foreground">Import & Export Data</h1>
        </div>
        <p className="text-primary-foreground/80 text-sm ml-11">Upload CSV to import or download your data</p>
      </div>

      <div className="px-4 -mt-3 space-y-4">
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as any)}>
          <TabsList className="w-full">
            <TabsTrigger value="import" className="flex-1 gap-2"><Upload className="h-4 w-4" /> Import</TabsTrigger>
            <TabsTrigger value="export" className="flex-1 gap-2"><Download className="h-4 w-4" /> Export</TabsTrigger>
          </TabsList>

          <TabsContent value="import" className="space-y-4 mt-4">
        {/* Entity type selector */}
        {step === "upload" && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">What are you importing?</CardTitle>
              <CardDescription>Import in this order: Customers → Locations → Routes</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-3 gap-2">
                {(["customers", "locations", "routes"] as EntityType[]).map((t, i) => (
                  <Button
                    key={t}
                    variant={entityType === t ? "default" : "outline"}
                    onClick={() => setEntityType(t)}
                    className="flex-col h-auto py-3"
                  >
                    <span className="text-xs opacity-60">Step {i + 1}</span>
                    <span className="capitalize font-semibold">{t}</span>
                  </Button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground mt-3">
                {entityType === "customers" && "Dedupes by email (preferred) or name."}
                {entityType === "locations" && "Links each pool to an existing customer by email. Dedupes by customer + address."}
                {entityType === "routes" && "Assigns techs to existing pools by matching service address + technician email."}
              </p>
            </CardContent>
          </Card>
        )}

        {/* Step 1: Upload */}
        {step === "upload" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <Upload className="h-4 w-4 text-primary" /> Upload CSV File
              </CardTitle>
              <CardDescription>Drag & drop or click to select your CSV export</CardDescription>
            </CardHeader>
            <CardContent>
              <div
                onDrop={handleDrop}
                onDragOver={(e) => e.preventDefault()}
                className="border-2 border-dashed border-border rounded-xl p-8 text-center cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => {
                  const input = document.createElement("input");
                  input.type = "file";
                  input.accept = ".csv";
                  input.onchange = (e) => {
                    const file = (e.target as HTMLInputElement).files?.[0];
                    if (file) handleFile(file);
                  };
                  input.click();
                }}
              >
                <FileText className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
                <p className="text-sm font-medium text-foreground">Click to browse or drop file here</p>
                <p className="text-xs text-muted-foreground mt-1">Supports .csv files</p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Rows the parser could not read — surfaced before the user commits to importing */}
        {(step === "map" || step === "preview") && parseErrors.length > 0 && (
          <Card className="border-destructive/40 bg-destructive/5">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2 text-destructive">
                <AlertCircle className="h-4 w-4" />
                {parseErrors.length} row{parseErrors.length === 1 ? "" : "s"} could not be read
              </CardTitle>
              <CardDescription>These rows will not be imported. Fix them in your CSV and upload again.</CardDescription>
            </CardHeader>
            <CardContent>
              <ScrollArea className="max-h-40">
                <ul className="text-xs text-muted-foreground space-y-1 pr-3">
                  {parseErrors.map((e, i) => (
                    <li key={i}><span className="font-medium text-foreground">Line {e.line}:</span> {e.message}</li>
                  ))}
                </ul>
              </ScrollArea>
            </CardContent>
          </Card>
        )}

        {/* Step 2: Map Fields */}
        {step === "map" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base capitalize">Map Your Columns — {entityType}</CardTitle>
              <CardDescription>
                We found {headers.length} columns and {rows.length} rows. Match them to the right fields.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {SCHEMAS[entityType].map((field) => (
                <div key={field.key} className="flex items-center gap-3">
                  <div className="w-48 shrink-0">
                    <span className="text-sm font-medium">{field.label}</span>
                    {field.required && <span className="text-destructive ml-1">*</span>}
                  </div>
                  <Select value={mapping[field.key] || "__none__"} onValueChange={(v) => updateMapping(field.key, v)}>
                    <SelectTrigger className="flex-1">
                      <SelectValue placeholder="Select column..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">— Skip —</SelectItem>
                      {headers.map((h) => (
                        <SelectItem key={h} value={h}>{h}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
              <div className="flex gap-2 pt-4">
                <Button variant="outline" onClick={resetImport}>Back</Button>
                <Button onClick={() => setStep("preview")} disabled={REQUIRED_KEYS[entityType].some((k) => !mapping[k])}>
                  Preview Data
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Step 3: Preview */}
        {step === "preview" && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Preview Import</CardTitle>
              <CardDescription>
                {rows.length} records will be imported. Showing first 5.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ScrollArea className="w-full">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {SCHEMAS[entityType]
                        .filter((f) => mapping[f.key])
                        .map((f) => (
                          <TableHead key={f.key} className="text-xs whitespace-nowrap">{f.label}</TableHead>
                        ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.slice(0, 5).map((row, i) => (
                      <TableRow key={i}>
                        {SCHEMAS[entityType]
                          .filter((f) => mapping[f.key])
                          .map((f) => {
                            const idx = headers.indexOf(mapping[f.key]!);
                            return <TableCell key={f.key} className="text-xs">{idx >= 0 ? row[idx] : ""}</TableCell>;
                          })}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
              <div className="flex gap-2 pt-4">
                <Button variant="outline" onClick={() => setStep("map")}>Back</Button>
                <Button onClick={handleImport}>
                  Import {rows.length} Records
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Importing */}
        {step === "importing" && (
          <Card>
            <CardContent className="py-12 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-primary mx-auto mb-3" />
              <p className="font-medium">Importing your data...</p>
              <p className="text-sm text-muted-foreground mt-1">This may take a moment</p>
            </CardContent>
          </Card>
        )}

        {/* Done */}
        {step === "done" && (
          <Card>
            <CardContent className="py-8 text-center space-y-4">
              <CheckCircle className="h-10 w-10 text-[hsl(var(--success))] mx-auto" />
              <div>
                <p className="font-bold text-lg">Import Complete!</p>
                <div className="flex justify-center gap-3 mt-3">
                  {importResult.created > 0 && (
                    <Badge variant="secondary">{importResult.created} created</Badge>
                  )}
                  {importResult.updated > 0 && (
                    <Badge variant="secondary">{importResult.updated} updated</Badge>
                  )}
                  {importResult.skipped > 0 && (
                    <Badge variant="outline" className="flex items-center gap-1">
                      {importResult.skipped} duplicates skipped
                    </Badge>
                  )}
                  {rowIssues.some((i) => i.status === "warning") && (
                    <Badge variant="outline" className="flex items-center gap-1">
                      {rowIssues.filter((i) => i.status === "warning").length} warnings
                    </Badge>
                  )}
                  {importResult.errors > 0 && (
                    <Badge variant="destructive" className="flex items-center gap-1">
                      <AlertCircle className="h-3 w-3" /> {importResult.errors} errors
                    </Badge>
                  )}
                </div>
              </div>

              {rowIssues.length > 0 && (
                <div className="text-left space-y-2 pt-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="text-sm font-semibold">
                      Rows that need attention — “Line” is the line number in your CSV
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1"
                      onClick={() =>
                        downloadCSV(
                          "import_issues.csv",
                          ["CSV Line", "Status", "Record", "Reason"],
                          rowIssues.map((i) => [i.line ? String(i.line) : "", i.status, i.record || "", i.reason])
                        )
                      }
                    >
                      <Download className="h-3 w-3" /> Download Report
                    </Button>
                  </div>
                  <ScrollArea className="h-64 border rounded-md">
                    <Table>
                      <TableHeader className="sticky top-0 bg-background z-10">
                        <TableRow>
                          <TableHead className="text-xs w-16">Line</TableHead>
                          <TableHead className="text-xs w-24">Status</TableHead>
                          <TableHead className="text-xs">Record</TableHead>
                          <TableHead className="text-xs">Reason</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {rowIssues.map((issue, i) => (
                          <TableRow key={i}>
                            <TableCell className="text-xs">{issue.line || "—"}</TableCell>
                            <TableCell className="text-xs">
                              <Badge variant={issue.status === "error" ? "destructive" : "outline"} className="text-[10px]">
                                {issue.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs">{issue.record || "—"}</TableCell>
                            <TableCell className="text-xs">{issue.reason}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </ScrollArea>
                </div>
              )}

              <div className="flex gap-2 justify-center pt-2">
                <Button variant="outline" onClick={resetImport}>
                  Import More
                </Button>
                <Button onClick={() => navigate("/pools")}>View Locations</Button>
              </div>
            </CardContent>
          </Card>
        )}
          </TabsContent>

          <TabsContent value="export" className="space-y-4 mt-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <Download className="h-4 w-4 text-primary" /> Export Your Data
                </CardTitle>
                <CardDescription>Download your customers and locations as CSV files</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Button className="w-full justify-start gap-3" variant="outline" disabled={exporting} onClick={() => exportData("customers")}>
                  {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                  Export Customers Only
                </Button>
                <Button className="w-full justify-start gap-3" variant="outline" disabled={exporting} onClick={() => exportData("locations")}>
                  {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                  Export Locations Only
                </Button>
                <Button className="w-full justify-start gap-3 pool-gradient-gold text-white border-0" disabled={exporting} onClick={() => exportData("all")}>
                  {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                  Export All Data (Customers + Locations)
                </Button>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
