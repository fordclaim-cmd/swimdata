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
import { Upload, FileText, CheckCircle, AlertCircle, Loader2, Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { csvCell, stripCsvFormulaGuard } from "@/lib/csv";

const DAYS_MAP: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3, thursday: 4, thu: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
};

const FREQUENCY_MAP: Record<string, string> = {
  weekly: "weekly_maintenance", "bi-weekly": "biweekly_maintenance", biweekly: "biweekly_maintenance",
  "bi weekly": "biweekly_maintenance", "tri-weekly": "triweekly_maintenance", triweekly: "triweekly_maintenance",
  "tri weekly": "triweekly_maintenance",
};

type FieldMapping = {
  customer_name: string; customer_email: string; customer_phone: string;
  customer_address: string; customer_city: string; customer_state: string; customer_zip: string;
  customer_status: string; lead_source: string;
  location_name: string; address: string; city: string; state: string; zip: string;
  pool_size: string; pool_type: string; pool_surface: string; chemical_preferences: string;
  service_day: string; service_cost: string; frequency: string;
  gate_code: string; pet_info: string;
  notes: string; service_notes: string;
};

type ImportType = "customers_locations" | "routes" | "leads";
type ImportField = keyof FieldMapping | "tech_email" | "tech_username" | "date_created";

const FIELD_LABELS: Record<keyof FieldMapping, { label: string; required: boolean }> = {
  customer_name: { label: "Customer Name", required: true },
  customer_email: { label: "Customer Email", required: false },
  customer_phone: { label: "Customer Phone", required: false },
  customer_address: { label: "Customer Address", required: false },
  customer_city: { label: "Customer City", required: false },
  customer_state: { label: "Customer State", required: false },
  customer_zip: { label: "Customer Zip", required: false },
  customer_status: { label: "Customer Status", required: false },
  lead_source: { label: "Lead Source", required: false },
  location_name: { label: "Location / Pool Name", required: false },
  address: { label: "Service Address", required: true },
  city: { label: "City", required: false },
  state: { label: "State", required: false },
  zip: { label: "Zip Code", required: false },
  pool_size: { label: "Pool Size", required: false },
  pool_type: { label: "Pool Type", required: false },
  pool_surface: { label: "Pool Surface", required: false },
  chemical_preferences: { label: "Chemical Preferences", required: false },
  service_day: { label: "Service Day", required: false },
  service_cost: { label: "Service Cost ($)", required: false },
  frequency: { label: "Visit Frequency", required: false },
  gate_code: { label: "Gate Code", required: false },
  pet_info: { label: "Pet Info", required: false },
  notes: { label: "Notes", required: false },
  service_notes: { label: "Service Notes", required: false },
};
const ROUTE_FIELD_LABELS: Record<ImportField, { label: string; required: boolean }> = {
  tech_email: { label: "Technician Email", required: true },
  tech_username: { label: "Technician Username", required: false },
  service_day: { label: "Day of Week", required: true },
  customer_name: { label: "Customer Name", required: true },
  location_name: { label: "Location / Pool Name", required: false },
  address: { label: "Service Address", required: true },
  city: { label: "City", required: false },
  state: { label: "State", required: false },
  zip: { label: "Zip Code", required: false },
  frequency: { label: "Service Type / Frequency", required: false },
  notes: { label: "Notes", required: false },
  customer_email: { label: "Customer Email", required: false },
  customer_phone: { label: "Customer Phone", required: false },
  customer_address: { label: "Customer Address", required: false },
  customer_city: { label: "Customer City", required: false },
  customer_state: { label: "Customer State", required: false },
  customer_zip: { label: "Customer Zip", required: false },
  customer_status: { label: "Customer Status", required: false },
  lead_source: { label: "Lead Source", required: false },
  pool_size: { label: "Pool Size", required: false },
  pool_type: { label: "Pool Type", required: false },
  pool_surface: { label: "Pool Surface", required: false },
  chemical_preferences: { label: "Chemical Preferences", required: false },
  service_cost: { label: "Service Cost ($)", required: false },
  gate_code: { label: "Gate Code", required: false },
  pet_info: { label: "Pet Info", required: false },
  service_notes: { label: "Service Notes", required: false },
  date_created: { label: "Date Created", required: false },
};

const ROUTE_FIELD_ORDER: ImportField[] = ["tech_email", "tech_username", "service_day", "customer_name", "location_name", "address", "city", "state", "zip", "frequency", "notes"];

const LEAD_FIELD_LABELS: Partial<Record<ImportField, { label: string; required: boolean }>> = {
  customer_name: { label: "Name", required: true },
  customer_phone: { label: "Phone", required: false },
  customer_email: { label: "Email", required: false },
  customer_address: { label: "Address", required: false },
  customer_city: { label: "City", required: false },
  customer_state: { label: "State", required: false },
  customer_zip: { label: "Zip", required: false },
  notes: { label: "Notes", required: false },
  lead_source: { label: "Lead Source", required: false },
  date_created: { label: "Date Created", required: false },
};
const LEAD_FIELD_ORDER: ImportField[] = ["customer_name","customer_phone","customer_email","customer_address","customer_city","customer_state","customer_zip","notes","lead_source","date_created"];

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
        if (inQuotes && line[i + 1] === '"') { current += '"'; i++; }
        else inQuotes = !inQuotes;
      } else if (ch === "," && !inQuotes) { result.push(cell(current)); current = ""; }
      else current += ch;
    }
    result.push(cell(current));
    return result;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map(parseLine);
  return { headers, rows };
}

function autoMap(headers: string[], importType: ImportType): Partial<Record<ImportField, string>> {
  const mapping: Partial<Record<ImportField, string>> = {};
  const lower = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const patterns: [ImportField, RegExp[]][] = [
    ["tech_email", [/^technicianemail$/, /^techemail$/, /^agentemail$/, /^assignedemail$/]],
    ["tech_username", [/^technicianusername$/, /^techusername$/, /^username$/, /^login$/]],
    ["customer_name", [/^(customer|client|owner)?name$/, /^customer$/, /^client$/, /^fullname$/]],
    ["customer_email", importType === "routes" ? [/^customeremail$/, /^clientemail$/, /^owneremail$/] : [/email/, /^emailaddress$/]],
    ["customer_phone", [/phone/, /mobile/, /cell/, /tel/]],
    ["customer_address", [/^customeraddress$/, /^billingaddress$/]],
    ["customer_city", [/^customercity$/, /^billingcity$/]],
    ["customer_state", [/^customerstate$/, /^billingstate$/]],
    ["customer_zip", [/^customerzip$/, /^billingzip$/]],
    ["customer_status", [/^customerstatus$/, /^status$/]],
    ["lead_source", [/^leadsource$/, /^source$/, /^referral$/]],
    ["location_name", [/^(location|pool|property)name$/, /^location$/, /^pool$/]],
    ["address", [/address/, /^street$/, /^serviceaddress$/]],
    ["city", [/^city$/, /^town$/]],
    ["state", [/^state$/, /^st$/]],
    ["zip", [/^zip$/, /^zipcode$/, /^postalcode$/, /^postal$/]],
    ["pool_size", [/poolsize/, /size/, /gallons/]],
    ["pool_type", [/pooltype/, /^type$/]],
    ["pool_surface", [/poolsurface/, /surface/, /finish/]],
    ["chemical_preferences", [/chemical/, /chemicalpref/]],
    ["service_day", [/^dayofweek$/, /^day$/, /serviceday/, /routeday/]],
    ["service_cost", [/cost/, /price/, /rate/, /amount/, /fee/]],
    ["frequency", [/frequency/, /schedule/, /visittype/, /servicetype/]],
    ["gate_code", [/gate/, /gatecode/, /access/]],
    ["pet_info", [/pet/, /petinfo/, /animal/, /dog/]],
    ["notes", [/^notes?$/, /^comments?$/, /^description$/]],
    ["service_notes", [/servicenote/, /^servicenotes?$/, /^technote/, /^techn?notes?$/]],
    ["date_created", [/^datecreated$/, /^createdat$/, /^created$/, /^date$/]],
  ];
  for (const [field, regexes] of patterns) {
    for (let i = 0; i < lower.length; i++) {
      if (regexes.some((r) => r.test(lower[i])) && !Object.values(mapping).includes(headers[i])) {
        mapping[field] = headers[i];
        break;
      }
    }
  }
  return mapping;
}

function detectImportType(headers: string[]): ImportType {
  const normalized = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const hasTech = normalized.some((h) => ["technicianemail", "techemail", "agentemail", "assignedemail", "technicianusername", "techusername"].includes(h));
  const hasRouteDay = normalized.some((h) => ["dayofweek", "routeday"].includes(h));
  return hasTech || hasRouteDay ? "routes" : "customers_locations";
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
 *    rows we cannot account for. Refusing is recoverable; a short file is not.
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

export default function AdminImportExport() {
  const [activeTab, setActiveTab] = useState<"import" | "export">("import");
  const [exporting, setExporting] = useState(false);
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();
  const [importType, setImportType] = useState<ImportType>("customers_locations");
  const [step, setStep] = useState<"upload" | "map" | "preview" | "importing" | "done">("upload");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Partial<Record<ImportField, string>>>({});
  const [importResult, setImportResult] = useState({ customers: 0, locations: 0, updated: 0, errors: 0, skipped: 0 });
  type LogEntry = { row: number; status: "created" | "updated" | "skipped" | "error"; message: string; customer?: string; address?: string };
  const [importLog, setImportLog] = useState<LogEntry[]>([]);
  const [logFilter, setLogFilter] = useState<"all" | "error" | "created" | "updated" | "skipped">("all");

  const handleFile = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      const { headers: h, rows: r } = parseCSV(text);
      if (h.length === 0) { toast({ title: "Invalid file", description: "No data found in the CSV.", variant: "destructive" }); return; }
      const detectedType = detectImportType(h);
      const nextType = detectedType === "routes" ? "routes" : importType;
      setImportType(nextType);
      setHeaders(h);
      setRows(r.filter((row) => row.some((cell) => cell.trim())));
      setMapping(autoMap(h, nextType));
      setStep("map");
    };
    reader.readAsText(file);
  }, [toast, importType]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file && (file.name.endsWith(".csv") || file.type === "text/csv")) handleFile(file);
  }, [handleFile]);

  const handleImport = async () => {
    const missingRouteFields = importType === "routes" && (!mapping.tech_email || !mapping.service_day || !mapping.customer_name || !mapping.address);
    const missingLocationFields = importType === "customers_locations" && (!mapping.customer_name || !mapping.address);
    const missingLeadFields = importType === "leads" && !mapping.customer_name;
    if (missingRouteFields || missingLocationFields || missingLeadFields) {
      toast({
        title: "Missing fields",
        description: importType === "routes"
          ? "Technician Email, Day of Week, Customer Name, and Address are required."
          : importType === "leads"
            ? "Name is required."
            : "Customer Name and Address are required.",
        variant: "destructive",
      });
      return;
    }
    setStep("importing");
    let customers = 0, locations = 0, updated = 0, errors = 0, skipped = 0;
    const customerCache = new Map<string, string>();
    const log: LogEntry[] = [];
    const addLog = (e: LogEntry) => log.push(e);

    const getValue = (row: string[], field: ImportField) => {
      const col = mapping[field];
      if (!col) return "";
      const idx = headers.indexOf(col);
      return idx >= 0 ? (row[idx] || "").trim() : "";
    };

    if (importType === "leads") {
      try {
        const normPhone = (p: string) => p.replace(/\D/g, "").slice(-10);
        const existingPhones = new Set<string>();
        const existingEmails = new Set<string>();
        const existingNames = new Set<string>();
        // A dedupe key we never loaded is a lead we re-create. Read the whole
        // book, ordered by id so the pages tile, or abort the import.
        const existingLeads = await readAllOrFail<any>(
          "Duplicate check",
          () => supabase.from("customers").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("customers").select("id, name, phone, email").order("id").range(from, to),
        );
        existingLeads.forEach((c: any) => {
          if (c.name) existingNames.add(String(c.name).trim().toLowerCase());
          if (c.email) existingEmails.add(String(c.email).trim().toLowerCase());
          const p = c.phone ? normPhone(String(c.phone)) : "";
          if (p.length === 10) existingPhones.add(p);
        });

        const seenPhone = new Set<string>();
        const seenEmail = new Set<string>();
        const seenName = new Set<string>();

        for (const row of rows) {
          const rowNum = rows.indexOf(row) + 2;
          const name = getValue(row, "customer_name");
          const emailRaw = getValue(row, "customer_email");
          const phoneRaw = getValue(row, "customer_phone");
          const email = emailRaw.toLowerCase();
          const phone = normPhone(phoneRaw);
          const nameKey = name.trim().toLowerCase();
          try {
            if (!name) { errors++; addLog({ row: rowNum, status: "error", message: "Missing Name" }); continue; }

            const dupInDb =
              (phone.length === 10 && existingPhones.has(phone)) ||
              (email && existingEmails.has(email)) ||
              (nameKey && existingNames.has(nameKey));
            const dupInFile =
              (phone.length === 10 && seenPhone.has(phone)) ||
              (email && seenEmail.has(email)) ||
              (nameKey && seenName.has(nameKey));
            if (dupInDb || dupInFile) {
              skipped++;
              addLog({ row: rowNum, status: "skipped", message: dupInDb ? "Duplicate of existing record" : "Duplicate within file", customer: name });
              continue;
            }

            const parts = name.trim().split(/\s+/);
            const first_name = parts.shift() || null;
            const last_name = parts.length ? parts.join(" ") : null;
            const dateStr = getValue(row, "date_created");
            let created_at: string | undefined;
            if (dateStr) {
              const d = new Date(dateStr);
              if (!isNaN(d.getTime())) created_at = d.toISOString();
            }

            const insertPayload: any = {
              name: name.trim(),
              first_name,
              last_name,
              phone: phoneRaw || null,
              email: emailRaw || null,
              address: getValue(row, "customer_address") || null,
              city: getValue(row, "customer_city") || null,
              state: getValue(row, "customer_state") || null,
              zip: getValue(row, "customer_zip") || null,
              notes: getValue(row, "notes") || null,
              lead_source: getValue(row, "lead_source") || "csv_upload",
              status: "lead",
              lead_pipeline_status: "lead",
              customer_type: "residential",
            };
            if (created_at) insertPayload.created_at = created_at;

            const { error } = await supabase.from("customers").insert(insertPayload);
            if (error) throw error;
            customers++;
            if (phone.length === 10) { existingPhones.add(phone); seenPhone.add(phone); }
            if (email) { existingEmails.add(email); seenEmail.add(email); }
            if (nameKey) { existingNames.add(nameKey); seenName.add(nameKey); }
            addLog({ row: rowNum, status: "created", message: "Lead created", customer: name });
          } catch (err: any) {
            console.error("Lead import error:", err);
            errors++;
            addLog({ row: rowNum, status: "error", message: err?.message || String(err), customer: name });
          }
        }
        setImportResult({ customers, locations, updated, errors, skipped });
        setImportLog(log);
        setStep("done");
        return;
      } catch (err: any) {
        toast({ title: "Lead import failed", description: err.message, variant: "destructive" });
        setStep("map");
        return;
      }
    }

    if (importType === "routes") {
      try {
        const { data: usersList, error: usersErr } = await supabase.functions.invoke("list-users");
        if (usersErr) throw usersErr;
        if ((usersList as any)?.error) throw new Error((usersList as any).error);

        const byUserEmail = new Map<string, string>();
        const byUserName = new Map<string, string>();
        (usersList as any[] || []).forEach((u) => {
          if (u.email) byUserEmail.set(String(u.email).toLowerCase().trim(), u.user_id);
          if (u.username) byUserName.set(String(u.username).toLowerCase().trim(), u.user_id);
          if (u.full_name) byUserName.set(String(u.full_name).toLowerCase().trim(), u.user_id);
        });

        // Paged and ordered — a `.range()` with no `.order()` lets Postgres break
        // ties differently per page, which drops and repeats rows silently.
        const allCustomers = await readAllOrFail<any>(
          "Customer lookup",
          () => supabase.from("customers").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("customers").select("id, name").order("id").range(from, to),
        );
        allCustomers.forEach((c: any) => { if (c.name) customerCache.set(c.name.toLowerCase().trim(), c.id); });
        // Unique constraint is on lower(trim(address)) GLOBALLY, not per customer.
        // Key by address alone so we update the existing row instead of hitting a dup-key error.
        const locByAddress = new Map<string, { id: string; customer_id: string }>();
        const allLocations = await readAllOrFail<any>(
          "Location lookup",
          () => supabase.from("locations").select("id", { count: "exact", head: true }),
          (from, to) => supabase.from("locations").select("id, address, customer_id").order("id").range(from, to),
        );
        allLocations.forEach((l: any) => locByAddress.set((l.address || "").toLowerCase().trim(), { id: l.id, customer_id: l.customer_id }));
        // Track addresses already processed in THIS import so multi-visit-per-week rows
        // don't overwrite an earlier day_of_week for the same location.
        const seenAddressesThisRun = new Set<string>();

        for (const row of rows) {
          const rowNum = rows.indexOf(row) + 2; // +1 for header, +1 for 1-indexed
          const customerName = getValue(row, "customer_name");
          const address = getValue(row, "address");
          try {
            const techEmail = getValue(row, "tech_email").toLowerCase();
            const techUser = getValue(row, "tech_username").toLowerCase();
            const agentId = (techEmail && byUserEmail.get(techEmail)) || (techUser && byUserName.get(techUser));
            if (!agentId) { errors++; addLog({ row: rowNum, status: "error", message: `Technician not found: "${techEmail || techUser || "(blank)"}"`, customer: customerName, address }); continue; }

            const dayOfWeek = DAYS_MAP[getValue(row, "service_day").toLowerCase().trim()];
            if (dayOfWeek === undefined) { errors++; addLog({ row: rowNum, status: "error", message: `Invalid Day of Week: "${getValue(row, "service_day")}"`, customer: customerName, address }); continue; }

            if (!customerName || !address) { errors++; addLog({ row: rowNum, status: "error", message: `Missing ${!customerName ? "Customer Name" : "Address"}`, customer: customerName, address }); continue; }

            let customerId = customerCache.get(customerName.toLowerCase().trim());
            if (!customerId) {
              // Double-check the DB to avoid creating duplicates when the cache misses.
              // Unbound, a failure here reads as "no such customer" and the
              // insert below runs — once per row, so one bad read partway
              // through a CSV duplicates the rest of the customer list.
              const { data: found, error: lookupError } = await supabase.from("customers").select("id").ilike("name", customerName).limit(1).maybeSingle();
              if (lookupError) throw new Error(`Couldn't check whether "${customerName}" already exists: ${lookupError.message}`);
              if (found) {
                customerId = found.id;
              } else {
                const { data: created, error } = await supabase.from("customers").insert({ name: customerName }).select("id").single();
                if (error) throw error;
                customerId = created.id;
                customers++;
              }
              customerCache.set(customerName.toLowerCase().trim(), customerId);
            }

            const freqStr = getValue(row, "frequency").toLowerCase().replace(/[^a-z _-]/g, "").trim();
            const visitFrequency = FREQUENCY_MAP[freqStr] || (freqStr.includes("biweek") ? "biweekly_maintenance" : freqStr.includes("triweek") ? "triweekly_maintenance" : "weekly_maintenance");
            const addrKey = address.toLowerCase().trim();
            const existing = locByAddress.get(addrKey);

            if (existing && seenAddressesThisRun.has(addrKey)) {
              // Same address appeared earlier in this CSV — this is an additional
              // visit day for the same property. Don't overwrite the first day and
              // don't create a new location.
              skipped++;
              addLog({
                row: rowNum,
                status: "skipped",
                message: `Additional visit day for same address (${getValue(row, "service_day")}). Location keeps the first day; extra days aren't supported on a single location.`,
                customer: customerName,
                address,
              });
              continue;
            }

            if (existing) {
              // Address parts live on the property; the tech, day and cadence
              // live on its active route assignment.
              const propPatch = {
                ...(getValue(row, "city") ? { city: getValue(row, "city") } : {}),
                ...(getValue(row, "state") ? { state: getValue(row, "state") } : {}),
                ...(getValue(row, "zip") ? { postal_code: getValue(row, "zip") } : {}),
                ...(getValue(row, "notes") ? { access_notes: getValue(row, "notes") } : {}),
              };
              if (Object.keys(propPatch).length > 0) {
                const { error } = await supabase.from("properties").update(propPatch).eq("id", existing.id);
                if (error) throw error;
              }
              const { error: routeErr } = await upsertRouteAssignment(existing.id, {
                agentId,
                dayOfWeek,
                visitFrequency: toVisitFrequency(visitFrequency),
              });
              if (routeErr) throw routeErr;
              updated++;
              seenAddressesThisRun.add(addrKey);
              addLog({ row: rowNum, status: "updated", message: "Existing location updated", customer: customerName, address });
            } else {
              const { data: loc, error } = await supabase.from("properties").insert({
                customer_id: customerId,
                nickname: getValue(row, "location_name") || address,
                line1: address,
                city: getValue(row, "city") || null,
                state: getValue(row, "state") || null,
                postal_code: getValue(row, "zip") || null,
                access_notes: getValue(row, "notes") || null,
              }).select("id").single();
              if (error) throw error;
              const { error: routeErr } = await upsertRouteAssignment(loc.id, {
                agentId,
                dayOfWeek,
                visitFrequency: toVisitFrequency(visitFrequency),
              });
              if (routeErr) throw routeErr;
              locByAddress.set(addrKey, { id: loc.id, customer_id: customerId });
              seenAddressesThisRun.add(addrKey);
              locations++;
              addLog({ row: rowNum, status: "created", message: "New location created", customer: customerName, address });
            }
          } catch (err: any) { console.error("Route import error:", err); errors++; addLog({ row: rowNum, status: "error", message: err?.message || String(err), customer: customerName, address }); }
        }
        setImportResult({ customers, locations, updated, errors, skipped });
        setImportLog(log);
        setStep("done");
        return;
      } catch (err: any) {
        toast({ title: "Route import failed", description: err.message, variant: "destructive" });
        setStep("map");
        return;
      }
    }

    // Addresses are globally unique; missing one here means the insert below
    // fails on the constraint instead of being skipped as a known duplicate.
    // A short read is not recoverable mid-import, so bail before writing a row.
    let existingLocations: any[];
    try {
      existingLocations = await readAllOrFail<any>(
        "Existing address check",
        () => supabase.from("locations").select("id", { count: "exact", head: true }),
        (from, to) => supabase.from("locations").select("id, address").order("id").range(from, to),
      );
    } catch (err: any) {
      toast({ title: "Import cancelled", description: err?.message || String(err), variant: "destructive" });
      setStep("map");
      return;
    }
    const existingAddresses = new Set(existingLocations.map((l: any) => (l.address || "").toLowerCase().trim()));

    for (const row of rows) {
      const rowNum = rows.indexOf(row) + 2;
      const customerName0 = getValue(row, "customer_name");
      const address0 = getValue(row, "address");
      try {
        const customerName = getValue(row, "customer_name");
        if (!customerName) { errors++; addLog({ row: rowNum, status: "error", message: "Missing Customer Name", address: address0 }); continue; }
        const address = getValue(row, "address");
        if (!address) { errors++; addLog({ row: rowNum, status: "error", message: "Missing Address", customer: customerName }); continue; }
        if (existingAddresses.has(address.toLowerCase().trim())) { skipped++; addLog({ row: rowNum, status: "skipped", message: "Duplicate address", customer: customerName, address }); continue; }
        existingAddresses.add(address.toLowerCase().trim());

        let customerId = customerCache.get(customerName.toLowerCase());
        if (!customerId) {
          // Same duplicate guard as the route import above: a discarded error
          // here means every remaining row inserts a fresh copy of a customer
          // that already exists.
          const { data: existing, error: lookupError } = await supabase.from("customers").select("id").ilike("name", customerName).maybeSingle();
          if (lookupError) throw new Error(`Couldn't check whether "${customerName}" already exists: ${lookupError.message}`);
          if (existing) { customerId = existing.id; }
          else {
            const { data: created, error } = await supabase.from("customers").insert({
              name: customerName, email: getValue(row, "customer_email") || null, phone: getValue(row, "customer_phone") || null,
              address: getValue(row, "customer_address") || null, city: getValue(row, "customer_city") || null,
              state: getValue(row, "customer_state") || null, zip: getValue(row, "customer_zip") || null,
              lead_source: getValue(row, "lead_source") || null,
            }).select("id").single();
            if (error) throw error;
            customerId = created.id;
            customers++;
          }
          customerCache.set(customerName.toLowerCase(), customerId);
        }

        const dayStr = getValue(row, "service_day").toLowerCase();
        const dayOfWeek = DAYS_MAP[dayStr] ?? 1;
        const freqStr = getValue(row, "frequency").toLowerCase().replace(/[^a-z ]/g, "");
        const visitFrequency = FREQUENCY_MAP[freqStr] || "weekly_maintenance";
        const costStr = getValue(row, "service_cost").replace(/[^0-9.]/g, "");
        // service_cost is stored in cents — CSV column is dollars.
        const serviceCost = costStr ? Math.round(parseFloat(costStr) * 100) : null;

        const { data: prop, error: locError } = await supabase.from("properties").insert({
          customer_id: customerId, nickname: getValue(row, "location_name") || `${customerName}'s Pool`,
          line1: address, city: getValue(row, "city") || null, state: getValue(row, "state") || null,
          postal_code: getValue(row, "zip") || null,
          gate_code: getValue(row, "gate_code") || null, pet_info: getValue(row, "pet_info") || null,
          access_notes: getValue(row, "notes") || null, service_notes: getValue(row, "service_notes") || null,
        }).select("id").single();
        if (locError) throw locError;
        // The pool description belongs to the body of water the property just
        // auto-created; the route and the price to their own records.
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
        if (serviceCost != null) {
          const { error: agrErr } = await upsertServiceAgreement(customerId, prop.id, {
            serviceCost, visitFrequency: frequency,
          });
          if (agrErr) throw agrErr;
        }
        locations++;
        addLog({ row: rowNum, status: "created", message: "Location created", customer: customerName, address });
      } catch (err: any) { console.error("Row import error:", err); errors++; addLog({ row: rowNum, status: "error", message: err?.message || String(err), customer: customerName0, address: address0 }); }
    }
    setImportResult({ customers, locations, updated, errors, skipped });
    setImportLog(log);
    setStep("done");
  };

  const updateMapping = (field: ImportField, value: string) => {
    setMapping((prev) => ({ ...prev, [field]: value === "__none__" ? undefined : value }));
  };

  const handleImportTypeChange = (value: ImportType) => {
    setImportType(value);
    if (headers.length > 0) setMapping(autoMap(headers, value));
  };

  const downloadCSV = (filename: string, csvHeaders: string[], csvRows: string[][]) => {
    // A row wider than the header is how three unlabelled columns rode along in
    // the combined export unnoticed. Fail here instead of shipping the file.
    const ragged = csvRows.find((r) => r.length !== csvHeaders.length);
    if (ragged) {
      throw new Error(`${filename}: ${ragged.length} values under ${csvHeaders.length} headers — export aborted.`);
    }
    // Quoted only where needed, since the importer above reads this file back;
    // a cell that would run as a formula still gets its guard.
    const escape = (v: string) => csvCell(v, "when-needed");
    const csv = [csvHeaders.map(escape).join(","), ...csvRows.map((r) => r.map(escape).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  };

  const exportData = async (type: "customers" | "locations" | "all") => {
    setExporting(true);
    try {
      if (type === "customers") {
        // Ordered by name for the reader, then by id so the page boundaries are
        // reproducible — names are not unique in a customer book.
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
    } finally { setExporting(false); }
  };

  const activeFields =
    importType === "routes" ? ROUTE_FIELD_ORDER :
    importType === "leads" ? LEAD_FIELD_ORDER :
    (Object.keys(FIELD_LABELS) as ImportField[]);
  const activeLabels = (
    importType === "routes" ? ROUTE_FIELD_LABELS :
    importType === "leads" ? LEAD_FIELD_LABELS :
    FIELD_LABELS
  ) as Record<ImportField, { label: string; required: boolean }>;

  return (
    <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as any)}>
      <TabsList className="w-full mb-4">
        <TabsTrigger value="import" className="flex-1 gap-2"><Upload className="h-4 w-4" /> Import</TabsTrigger>
        <TabsTrigger value="export" className="flex-1 gap-2"><Download className="h-4 w-4" /> Export</TabsTrigger>
      </TabsList>

      <TabsContent value="import" className="space-y-4">
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-foreground">Import type</p>
          <Select value={importType} onValueChange={(value) => handleImportTypeChange(value as ImportType)} disabled={step === "importing"}>
            <SelectTrigger className="max-w-sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="customers_locations">Customers / Locations</SelectItem>
              <SelectItem value="routes">Technician Routes</SelectItem>
              <SelectItem value="leads">Leads</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {step === "upload" && (
          <Card className="border-0 shadow-none">
            <CardHeader className="px-0 pt-0">
              <CardTitle className="text-base flex items-center gap-2"><Upload className="h-4 w-4 text-primary" /> Upload CSV File</CardTitle>
              <CardDescription>Drag & drop or click to select your CSV export</CardDescription>
            </CardHeader>
            <CardContent className="px-0">
              <div
                onDrop={handleDrop} onDragOver={(e) => e.preventDefault()}
                className="border-2 border-dashed border-border rounded-xl p-8 text-center cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => {
                  const input = document.createElement("input");
                  input.type = "file"; input.accept = ".csv";
                  input.onchange = (e) => { const file = (e.target as HTMLInputElement).files?.[0]; if (file) handleFile(file); };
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

        {step === "map" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Found {headers.length} columns and {rows.length} rows. Match them to the right fields.</p>
            {activeFields.map((field) => (
              <div key={field} className="flex items-center gap-3">
                <div className="w-40 shrink-0">
                  <span className="text-sm font-medium">{activeLabels[field].label}</span>
                  {activeLabels[field].required && <span className="text-destructive ml-1">*</span>}
                </div>
                <Select value={mapping[field] || "__none__"} onValueChange={(v) => updateMapping(field, v)}>
                  <SelectTrigger className="flex-1"><SelectValue placeholder="Select column..." /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— Skip —</SelectItem>
                    {headers.map((h) => (<SelectItem key={h} value={h}>{h}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
            ))}
            <div className="flex gap-2 pt-4">
              <Button variant="outline" onClick={() => setStep("upload")}>Back</Button>
              <Button onClick={() => setStep("preview")} disabled={
                importType === "routes"
                  ? (!mapping.tech_email || !mapping.service_day || !mapping.customer_name || !mapping.address)
                  : importType === "leads"
                    ? !mapping.customer_name
                    : (!mapping.customer_name || !mapping.address)
              }>Preview Data</Button>
            </div>
          </div>
        )}

        {step === "preview" && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{rows.length} records will be imported. Showing first 5.</p>
            <ScrollArea className="w-full">
              <Table>
                <TableHeader>
                  <TableRow>
                    {activeFields.filter((f) => mapping[f]).map((f) => (
                      <TableHead key={f} className="text-xs whitespace-nowrap">{activeLabels[f].label}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.slice(0, 5).map((row, i) => (
                    <TableRow key={i}>
                      {activeFields.filter((f) => mapping[f]).map((f) => {
                        const idx = headers.indexOf(mapping[f]!);
                        return <TableCell key={f} className="text-xs">{idx >= 0 ? row[idx] : ""}</TableCell>;
                      })}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollArea>
            <div className="flex gap-2 pt-4">
              <Button variant="outline" onClick={() => setStep("map")}>Back</Button>
              <Button onClick={handleImport}>Import {rows.length} Records</Button>
            </div>
          </div>
        )}

        {step === "importing" && (
          <div className="py-12 text-center">
            <Loader2 className="h-8 w-8 animate-spin text-primary mx-auto mb-3" />
            <p className="font-medium">Importing your data...</p>
            <p className="text-sm text-muted-foreground mt-1">This may take a moment</p>
          </div>
        )}

        {step === "done" && (
          <div className="py-8 text-center space-y-4">
            <CheckCircle className="h-10 w-10 text-[hsl(var(--success))] mx-auto" />
            <div>
              <p className="font-bold text-lg">Import Complete!</p>
              <div className="flex justify-center gap-3 mt-3 flex-wrap">
                <Badge variant="secondary">{importResult.customers} new customers</Badge>
                <Badge variant="secondary">{importResult.locations} locations</Badge>
                {importResult.updated > 0 && <Badge variant="secondary">{importResult.updated} updated</Badge>}
                {importResult.skipped > 0 && <Badge variant="outline">{importResult.skipped} duplicates skipped</Badge>}
                {importResult.errors > 0 && <Badge variant="destructive" className="flex items-center gap-1"><AlertCircle className="h-3 w-3" /> {importResult.errors} errors</Badge>}
              </div>
            </div>
            {importLog.length > 0 && (
              <div className="text-left max-w-3xl mx-auto space-y-2 pt-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <p className="text-sm font-semibold">Upload log ({importLog.length} rows)</p>
                  <div className="flex gap-2 items-center">
                    <Select value={logFilter} onValueChange={(v) => setLogFilter(v as any)}>
                      <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All ({importLog.length})</SelectItem>
                        <SelectItem value="error">Errors ({importLog.filter(l => l.status === "error").length})</SelectItem>
                        <SelectItem value="created">Created ({importLog.filter(l => l.status === "created").length})</SelectItem>
                        <SelectItem value="updated">Updated ({importLog.filter(l => l.status === "updated").length})</SelectItem>
                        <SelectItem value="skipped">Skipped ({importLog.filter(l => l.status === "skipped").length})</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => {
                      downloadCSV("import_log.csv", ["Row", "Status", "Customer", "Address", "Message"],
                        importLog.map(l => [String(l.row), l.status, l.customer || "", l.address || "", l.message]));
                    }}><Download className="h-3 w-3" /> Download Log</Button>
                  </div>
                </div>
                <ScrollArea className="h-72 border rounded-md">
                  <Table>
                    <TableHeader className="sticky top-0 bg-background z-10">
                      <TableRow>
                        <TableHead className="text-xs w-16">Row</TableHead>
                        <TableHead className="text-xs w-24">Status</TableHead>
                        <TableHead className="text-xs">Customer</TableHead>
                        <TableHead className="text-xs">Address</TableHead>
                        <TableHead className="text-xs">Reason</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {importLog.filter(l => logFilter === "all" || l.status === logFilter).map((l, i) => (
                        <TableRow key={i}>
                          <TableCell className="text-xs">{l.row}</TableCell>
                          <TableCell className="text-xs">
                            <Badge variant={l.status === "error" ? "destructive" : l.status === "skipped" ? "outline" : "secondary"} className="text-[10px]">{l.status}</Badge>
                          </TableCell>
                          <TableCell className="text-xs">{l.customer || "—"}</TableCell>
                          <TableCell className="text-xs">{l.address || "—"}</TableCell>
                          <TableCell className="text-xs">{l.message}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </ScrollArea>
              </div>
            )}
            <div className="flex gap-2 justify-center pt-2">
              <Button variant="outline" onClick={() => { setStep("upload"); setRows([]); setHeaders([]); setMapping({}); }}>Import More</Button>
              <Button onClick={() => navigate("/pools")}>View Locations</Button>
            </div>
          </div>
        )}
      </TabsContent>

      <TabsContent value="export" className="space-y-3">
        <p className="text-sm text-muted-foreground mb-2">Download your customers and locations as CSV files</p>
        <Button className="w-full justify-start gap-3" variant="outline" disabled={exporting} onClick={() => exportData("customers")}>
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Export Customers Only
        </Button>
        <Button className="w-full justify-start gap-3" variant="outline" disabled={exporting} onClick={() => exportData("locations")}>
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Export Locations Only
        </Button>
        <Button className="w-full justify-start gap-3 pool-gradient text-primary-foreground border-0" disabled={exporting} onClick={() => exportData("all")}>
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Export All Data
        </Button>
      </TabsContent>
    </Tabs>
  );
}
