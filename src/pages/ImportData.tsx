import { useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { paginateAll } from "@/lib/paginate";
import {
  toVisitFrequency,
  updatePrimaryBodyOfWater,
  upsertRouteAssignment,
  upsertServiceAgreement,
} from "@/lib/property-write";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Upload, FileText, CheckCircle, AlertCircle, ArrowLeft, Loader2, Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { csvCell, stripCsvFormulaGuard } from "@/lib/csv";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const DAYS_MAP: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};

const FREQUENCY_MAP: Record<string, string> = {
  weekly: "weekly_maintenance",
  "bi-weekly": "biweekly_maintenance",
  biweekly: "biweekly_maintenance",
  "bi weekly": "biweekly_maintenance",
  "tri-weekly": "triweekly_maintenance",
  triweekly: "triweekly_maintenance",
  "tri weekly": "triweekly_maintenance",
};

type EntityType = "customers" | "locations" | "routes";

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

function parseCSV(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return { headers: [], rows: [] };

  // The export puts a ' before a cell a spreadsheet would run as a formula; it
  // comes off here so an exported file imports exactly as it was written.
  const cell = (raw: string) => stripCsvFormulaGuard(raw.trim()).trim();

  const parseLine = (line: string) => {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        result.push(cell(current));
        current = "";
      } else {
        current += ch;
      }
    }
    result.push(cell(current));
    return result;
  };

  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map(parseLine);
  return { headers, rows };
}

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

const READ_PAGE = 1000;

/**
 * Read every row of a table and prove the read was complete before the caller
 * uses it.
 *
 * PostgREST caps a single select at 1000 rows server-side and returns 200, so a
 * truncated read is indistinguishable from a small table — a client `.limit()`
 * cannot raise that ceiling. Two things follow, and both matter here:
 *
 *  - `.range()` alone is not enough. Without a total-order `.order()` Postgres
 *    may break ties differently between pages, so a paged read can skip a row
 *    and repeat another. Every caller below orders on a unique tiebreaker.
 *  - Paging can still come up short (a transport hiccup, a maxRows guard). A
 *    short export looks like a finished backup and a short dedupe map looks
 *    like the whole book, so we count first and throw rather than hand back
 *    rows we cannot account for. Refusing is recoverable; a short file, or an
 *    import that re-creates customers it failed to see, is not.
 */
async function readAllOrFail<T = any>(
  label: string,
  countQuery: () => PromiseLike<{ count: number | null; error: any }>,
  pageQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>,
): Promise<T[]> {
  const { count, error: countError } = await countQuery();
  if (countError) throw countError;
  const expected = count ?? 0;
  const rows = await paginateAll<T>(pageQuery, READ_PAGE, expected + READ_PAGE);
  if (rows.length < expected) {
    throw new Error(
      `${label}: read ${rows.length} of ${expected} rows, so nothing was written. Please try again.`,
    );
  }
  return rows;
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
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [importResult, setImportResult] = useState({ created: 0, updated: 0, errors: 0, skipped: 0 });

  const handleFile = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      const { headers: h, rows: r } = parseCSV(text);
      if (h.length === 0) {
        toast({ title: "Invalid file", description: "No data found in the CSV.", variant: "destructive" });
        return;
      }
      setHeaders(h);
      setRows(r.filter((row) => row.some((cell) => cell.trim())));
      setMapping(autoMap(entityType, h));
      setStep("map");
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

    try {
      if (entityType === "customers") {
        // Dedupe is matched case-insensitively on email and name, and PostgREST
        // has no lower() filter, so we cannot ask the database to match only the
        // keys in this file — the whole book has to come to the browser. Three
        // narrow columns is a cheap read at book size; it is the row cap, not the
        // payload, that breaks it, so page and verify. If the book ever outgrows
        // this, the fix is a match-keys RPC or a unique index on lower(email),
        // both of which need a migration.
        const existing = await readAllOrFail<any>(
          "Duplicate check",
          () => supabase.from("customers").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("customers").select("id, name, email").order("id").range(from, to),
        );
        const byEmail = new Map<string, string>();
        const byName = new Map<string, string>();
        existing.forEach((c: any) => {
          if (c.email) byEmail.set(c.email.toLowerCase().trim(), c.id);
          if (c.name) byName.set(c.name.toLowerCase().trim(), c.id);
        });
        for (const row of rows) {
          try {
            const name = getValue(row, "name");
            const email = getValue(row, "email").toLowerCase();
            if (!name) { errors++; continue; }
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
          } catch (err) {
            console.error("Customer row error:", err); errors++;
          }
        }
      } else if (entityType === "locations") {
        // A customer we fail to load reads as "unknown customer" and the row is
        // rejected; a location we fail to load reads as new and is inserted
        // again. Both maps must cover the whole book or the import must not run.
        const customers = await readAllOrFail<any>(
          "Customer lookup",
          () => supabase.from("customers").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("customers").select("id, name, email").order("id").range(from, to),
        );
        const byEmail = new Map<string, string>();
        const byName = new Map<string, string>();
        customers.forEach((c: any) => {
          if (c.email) byEmail.set(c.email.toLowerCase().trim(), c.id);
          if (c.name) byName.set(c.name.toLowerCase().trim(), c.id);
        });
        const existingLocs = await readAllOrFail<any>(
          "Existing location check",
          () => supabase.from("locations").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("locations").select("id, customer_id, address").order("id").range(from, to),
        );
        const existingKey = new Set(
          existingLocs.map((l: any) => `${l.customer_id}|${(l.address || "").toLowerCase().trim()}`)
        );
        for (const row of rows) {
          try {
            const address = getValue(row, "address");
            if (!address) { errors++; continue; }
            const email = getValue(row, "customer_email").toLowerCase();
            const cname = getValue(row, "customer_name");
            const customerId = (email && byEmail.get(email)) || (cname && byName.get(cname.toLowerCase()));
            if (!customerId) { errors++; continue; }
            const key = `${customerId}|${address.toLowerCase().trim()}`;
            if (existingKey.has(key)) { skipped++; continue; }
            const dayStr = getValue(row, "service_day").toLowerCase();
            const dayOfWeek = DAYS_MAP[dayStr] ?? 1;
            const freqStr = getValue(row, "frequency").toLowerCase().replace(/[^a-z ]/g, "");
            const visitFrequency = FREQUENCY_MAP[freqStr] || "weekly_maintenance";
            const costStr = getValue(row, "service_cost").replace(/[^0-9.]/g, "");
            const { data: prop, error: locError } = await supabase.from("properties").insert({
              customer_id: customerId,
              nickname: getValue(row, "location_name") || address,
              line1: address,
              city: getValue(row, "city") || null,
              state: getValue(row, "state") || null,
              postal_code: getValue(row, "zip") || null,
              gate_code: getValue(row, "gate_code") || null,
              pet_info: getValue(row, "pet_info") || null,
              access_notes: getValue(row, "notes") || null,
              service_notes: getValue(row, "service_notes") || null,
            }).select("id").single();
            if (locError) throw locError;
            // Pool description, route and price each live on their own record.
            const frequency = toVisitFrequency(visitFrequency);
            const { error: waterErr } = await updatePrimaryBodyOfWater(prop.id, {
              pool_size: getValue(row, "pool_size") || null,
              pool_type: getValue(row, "pool_type") || null,
              surface_type: getValue(row, "pool_surface") || null,
              chemical_preferences: getValue(row, "chemical_preferences") || null,
            });
            if (waterErr) throw waterErr;
            const { error: routeErr } = await upsertRouteAssignment(prop.id, {
              agentId: user?.id || null, dayOfWeek, visitFrequency: frequency,
            });
            if (routeErr) throw routeErr;
            if (costStr) {
              // service_cost is stored in cents — CSV column is dollars.
              const { error: agrErr } = await upsertServiceAgreement(customerId, prop.id, {
                serviceCost: Math.round(parseFloat(costStr) * 100), visitFrequency: frequency,
              });
              if (agrErr) throw agrErr;
            }
            created++;
            existingKey.add(key);
          } catch (err) {
            console.error("Location row error:", err); errors++;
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
        const existingCustomers = await readAllOrFail<any>(
          "Customer lookup",
          () => supabase.from("customers").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("customers").select("id, name").order("id").range(from, to),
        );
        const custByName = new Map<string, string>();
        existingCustomers.forEach((c: any) => {
          if (c.name) custByName.set(c.name.toLowerCase().trim(), c.id);
        });
        const existingLocs = await readAllOrFail<any>(
          "Existing location check",
          () => supabase.from("locations").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("locations").select("id, address, customer_id").order("id").range(from, to),
        );
        const locByKey = new Map<string, string>();
        existingLocs.forEach((l: any) => {
          locByKey.set(`${l.customer_id}|${(l.address || "").toLowerCase().trim()}`, l.id);
        });
        for (const row of rows) {
          try {
            const techEmail = getValue(row, "tech_email").toLowerCase();
            const techUser = getValue(row, "tech_username").toLowerCase();
            const agentId = (techEmail && byUserEmail.get(techEmail)) || (techUser && byUserName.get(techUser));
            if (!agentId) { console.error("Route row: no tech match for", techEmail || techUser); errors++; continue; }

            const dayStr = getValue(row, "service_day").toLowerCase().trim();
            const dayOfWeek = DAYS_MAP[dayStr];
            if (dayOfWeek === undefined) { console.error("Route row: bad day", dayStr); errors++; continue; }

            const cname = getValue(row, "customer_name").trim();
            const address = getValue(row, "address").trim();
            if (!cname || !address) { errors++; continue; }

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

            const freqStr = getValue(row, "frequency").toLowerCase().replace(/[^a-z _]/g, "").trim();
            const visitFrequency =
              FREQUENCY_MAP[freqStr] ||
              (freqStr.includes("biweek") ? "biweekly_maintenance" :
               freqStr.includes("triweek") ? "triweekly_maintenance" :
               freqStr.includes("weekly") || freqStr.includes("maintenance") ? "weekly_maintenance" :
               "weekly_maintenance");

            const key = `${customerId}|${address.toLowerCase()}`;
            const existingLocId = locByKey.get(key);

            if (existingLocId) {
              // Address parts live on the property; the tech, day and cadence
              // live on its active route assignment.
              const propPatch = {
                ...(getValue(row, "city") ? { city: getValue(row, "city") } : {}),
                ...(getValue(row, "state") ? { state: getValue(row, "state") } : {}),
                ...(getValue(row, "zip") ? { postal_code: getValue(row, "zip") } : {}),
                ...(getValue(row, "notes") ? { access_notes: getValue(row, "notes") } : {}),
              };
              if (Object.keys(propPatch).length > 0) {
                const { error: upErr } = await supabase.from("properties").update(propPatch).eq("id", existingLocId);
                if (upErr) throw upErr;
              }
              const { error: routeErr } = await upsertRouteAssignment(existingLocId, {
                agentId, dayOfWeek, visitFrequency: toVisitFrequency(visitFrequency),
              });
              if (routeErr) throw routeErr;
              updated++;
            } else {
              const { data: locIns, error: locErr } = await supabase.from("properties").insert({
                customer_id: customerId,
                nickname: getValue(row, "location_name") || address,
                line1: address,
                city: getValue(row, "city") || null,
                state: getValue(row, "state") || null,
                postal_code: getValue(row, "zip") || null,
                access_notes: getValue(row, "notes") || null,
              }).select("id").single();
              if (locErr) throw locErr;
              const { error: routeErr } = await upsertRouteAssignment(locIns.id, {
                agentId, dayOfWeek, visitFrequency: toVisitFrequency(visitFrequency),
              });
              if (routeErr) throw routeErr;
              locByKey.set(key, locIns.id);
              created++;
            }
          } catch (err) {
            console.error("Route row error:", err); errors++;
          }
        }
      }
    } catch (err: any) {
      console.error("Import failed:", err);
      toast({ title: "Import failed", description: err.message || "Unknown error", variant: "destructive" });
      // Nothing was written — the dedupe reads happen before the first insert.
      // Showing "Import Complete" with four zeroes reads as a no-op success.
      if (created + updated + skipped + errors === 0) {
        setStep("preview");
        return;
      }
    }

    setImportResult({ created, updated, errors, skipped });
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
    setStep("upload"); setRows([]); setHeaders([]); setMapping({});
  };

  const downloadCSV = (filename: string, headers: string[], rows: string[][]) => {
    // A row wider or narrower than the header silently mislabels every column
    // after the mismatch. Fail here instead of shipping the file.
    const ragged = rows.find((r) => r.length !== headers.length);
    if (ragged) {
      throw new Error(`${filename}: ${ragged.length} values under ${headers.length} headers — export aborted.`);
    }
    // Quoted only where needed, since the importer above reads this file back;
    // a cell that would run as a formula still gets its guard.
    const escape = (v: string) => csvCell(v, "when-needed");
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
        // Ordered by name for the reader, then by id so the page boundaries are
        // reproducible — names are not unique in a customer book, and a tie that
        // straddles a page boundary drops one row and repeats another.
        const cols = "id, name, email, phone, address, city, state, zip, status, lead_source, lead_pipeline_status, notes, created_at";
        const data = await readAllOrFail<any>(
          "Customer export",
          () => supabase.from("customers").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("customers").select(cols).order("name").order("id").range(from, to),
        );
        const h = ["Name", "Email", "Phone", "Address", "City", "State", "Zip", "Status", "Lead Source", "Lead Pipeline Status", "Notes", "Created"];
        const r = data.map((c: any) => [
          c.name, c.email || "", c.phone || "", c.address || "", c.city || "", c.state || "", c.zip || "",
          c.status || "", c.lead_source || "", c.lead_pipeline_status || "", c.notes || "", c.created_at?.split("T")[0] || "",
        ]);
        downloadCSV("customers_export.csv", h, r);
      } else if (type === "locations") {
        const data = await readAllOrFail<any>(
          "Location export",
          () => supabase.from("locations").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("locations").select("*, customers(name)").order("name").order("id").range(from, to),
        );
        const h = ["Customer", "Location Name", "Address", "City", "State", "Zip", "Pool Size", "Pool Type", "Pool Surface", "Chemical Preferences", "Service Day", "Service Cost", "Frequency", "Preferred Time", "Monthly Service Client", "Notes", "Service Notes", "Gate Code", "Pet Info", "Active", "Lat", "Lng"];
        const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        const freqLabels: Record<string, string> = { weekly_maintenance: "Weekly", biweekly_maintenance: "Bi-Weekly", triweekly_maintenance: "Tri-Weekly" };
        const r = data.map((l: any) => [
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
        const locs = await readAllOrFail<any>(
          "Full export",
          () => supabase.from("locations").select("id", { count: "exact", head: true }),
          (from, to) => supabase
            .from("locations")
            .select("*, customers(name, email, phone, address, city, state, zip, status, lead_source, lead_pipeline_status)")
            .order("name").order("id").range(from, to),
        );
        const h = ["Customer", "Email", "Phone", "Customer Address", "Customer City", "Customer State", "Customer Zip", "Status", "Lead Source", "Lead Pipeline", "Location Name", "Address", "City", "State", "Zip", "Pool Size", "Pool Type", "Pool Surface", "Chemical Preferences", "Service Day", "Service Cost", "Frequency", "Preferred Time", "Monthly Service Client", "Notes", "Service Notes", "Gate Code", "Pet Info", "Active", "Lat", "Lng"];
        const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        const freqLabels: Record<string, string> = { weekly_maintenance: "Weekly", biweekly_maintenance: "Bi-Weekly", triweekly_maintenance: "Tri-Weekly" };
        const r = locs.map((l: any) => [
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
                  {importResult.errors > 0 && (
                    <Badge variant="destructive" className="flex items-center gap-1">
                      <AlertCircle className="h-3 w-3" /> {importResult.errors} errors
                    </Badge>
                  )}
                </div>
              </div>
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
                <Button className="w-full justify-start gap-3 border-0" disabled={exporting} onClick={() => exportData("all")}>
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
