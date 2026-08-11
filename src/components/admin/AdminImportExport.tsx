import { useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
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

export type CsvRowError = { line: number; message: string };
export type CsvParseResult = {
  headers: string[];
  rows: string[][];
  /** 1-based source line each row starts on. A record can span several lines, so this is NOT index + 2. */
  rowLines: number[];
  /** Records that could not be used (wrong column count, unterminated quote). */
  rowErrors: CsvRowError[];
};

/**
 * RFC-4180 CSV parser, shared by this component and src/pages/ImportData.tsx.
 *
 * Scans the whole text character by character instead of splitting on newlines first:
 * a quoted field may legitimately contain commas, CR/LF and escaped double quotes ("").
 * Splitting on newlines up front shifts every remaining column of a record that has a
 * multi-line cell (a Notes field, typically), which silently corrupts the import.
 */
export function parseCSV(text: string): CsvParseResult {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // strip UTF-8 BOM
  const records: { line: number; cells: string[] }[] = [];
  const rowErrors: CsvRowError[] = [];

  let cells: string[] = [];
  let current = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let started = false;

  const endRecord = () => {
    cells.push(current.trim());
    records.push({ line: recordLine, cells });
    cells = [];
    current = "";
    started = false;
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (!started) { recordLine = line; started = true; }

    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { current += '"'; i++; }
        else inQuotes = false;
      } else if (ch === "\r") {
        if (src[i + 1] === "\n") i++;
        current += "\n"; // normalise line breaks inside quoted cells
        line++;
      } else {
        if (ch === "\n") line++;
        current += ch;
      }
      continue;
    }

    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ",") { cells.push(current.trim()); current = ""; continue; }
    if (ch === "\r") {
      if (src[i + 1] === "\n") i++;
      line++;
      endRecord();
      continue;
    }
    if (ch === "\n") { line++; endRecord(); continue; }
    current += ch;
  }
  let unterminatedLine: number | null = null;
  if (started) {
    if (inQuotes) {
      unterminatedLine = recordLine;
      rowErrors.push({ line: recordLine, message: "Unterminated quote — everything after it was read as one cell. Row not imported." });
    }
    endRecord();
  }

  const used = records.filter((r) => r.cells.some((c) => c !== ""));
  if (used.length === 0) return { headers: [], rows: [], rowLines: [], rowErrors };

  const headers = used[0].cells;
  const rows: string[][] = [];
  const rowLines: number[] = [];
  for (const rec of used.slice(1)) {
    if (rec.line === unterminatedLine) continue; // already reported above
    if (rec.cells.length !== headers.length) {
      rowErrors.push({
        line: rec.line,
        message: `Expected ${headers.length} columns but found ${rec.cells.length}. Row not imported — check for a stray comma or an unclosed quote.`,
      });
      continue;
    }
    rows.push(rec.cells);
    rowLines.push(rec.line);
  }
  return { headers, rows, rowLines, rowErrors };
}

/** Returns 0-6, or null when the value is not a day we recognise (never guesses). */
export function resolveDay(raw: string): number | null {
  const key = raw.toLowerCase().replace(/[^a-z]/g, "");
  if (!key) return null;
  const day = DAYS_MAP[key];
  return day === undefined ? null : day;
}

/** Returns a visit_frequency enum value, or null when the value is unrecognised (never guesses). */
export function resolveFrequency(raw: string): string | null {
  const key = raw.toLowerCase().replace(/[^a-z]+/g, " ").trim();
  if (!key) return null;
  if (FREQUENCY_MAP[key]) return FREQUENCY_MAP[key];
  if (key.includes("biweek") || key.includes("bi week") || key.includes("every other")) return "biweekly_maintenance";
  if (key.includes("triweek") || key.includes("tri week")) return "triweekly_maintenance";
  if (key.includes("week")) return "weekly_maintenance";
  return null;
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
  const [rowLines, setRowLines] = useState<number[]>([]);
  const [parseErrors, setParseErrors] = useState<CsvRowError[]>([]);
  const [mapping, setMapping] = useState<Partial<Record<ImportField, string>>>({});
  const [importResult, setImportResult] = useState({ customers: 0, locations: 0, updated: 0, errors: 0, skipped: 0 });
  type LogStatus = "created" | "updated" | "skipped" | "error" | "warning";
  type LogEntry = { row: number; status: LogStatus; message: string; customer?: string; address?: string };
  const [importLog, setImportLog] = useState<LogEntry[]>([]);
  const [logFilter, setLogFilter] = useState<"all" | LogStatus>("all");

  const handleFile = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      const { headers: h, rows: r, rowLines: lines, rowErrors } = parseCSV(text);
      if (h.length === 0) { toast({ title: "Invalid file", description: "No data found in the CSV.", variant: "destructive" }); return; }
      const detectedType = detectImportType(h);
      const nextType = detectedType === "routes" ? "routes" : importType;
      setImportType(nextType);
      setHeaders(h);
      setRows(r);
      setRowLines(lines);
      setParseErrors(rowErrors);
      setMapping(autoMap(h, nextType));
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
    // Rows the parser rejected never reach the loops below — report them alongside import failures.
    parseErrors.forEach((e) => { errors++; addLog({ row: e.line, status: "error", message: e.message }); });
    const sortedLog = () => [...log].sort((a, b) => a.row - b.row);
    const lineOf = (i: number) => rowLines[i] ?? i + 2;

    const getValue = (row: string[], field: ImportField) => {
      const col = mapping[field];
      if (!col) return "";
      const idx = headers.indexOf(col);
      return idx >= 0 ? (row[idx] || "").trim() : "";
    };

    if (importType === "leads") {
      try {
        const normPhone = (p: string) => p.replace(/\D/g, "").slice(-10);
        const PAGE = 1000;
        const existingPhones = new Set<string>();
        const existingEmails = new Set<string>();
        const existingNames = new Set<string>();
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await supabase.from("customers").select("name, phone, email").range(from, from + PAGE - 1);
          if (error) throw error;
          (data || []).forEach((c: any) => {
            if (c.name) existingNames.add(String(c.name).trim().toLowerCase());
            if (c.email) existingEmails.add(String(c.email).trim().toLowerCase());
            const p = c.phone ? normPhone(String(c.phone)) : "";
            if (p.length === 10) existingPhones.add(p);
          });
          if (!data || data.length < PAGE) break;
        }

        const seenPhone = new Set<string>();
        const seenEmail = new Set<string>();
        const seenName = new Set<string>();

        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const rowNum = lineOf(i);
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
        setImportLog(sortedLog());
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

        // Paginate — Supabase caps a single select at 1000 rows by default.
        const PAGE = 1000;
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await supabase.from("customers").select("id, name").range(from, from + PAGE - 1);
          if (error) throw error;
          (data || []).forEach((c: any) => { if (c.name) customerCache.set(c.name.toLowerCase().trim(), c.id); });
          if (!data || data.length < PAGE) break;
        }
        // Unique constraint is on lower(trim(address)) GLOBALLY, not per customer.
        // Key by address alone so we update the existing row instead of hitting a dup-key error.
        const locByAddress = new Map<string, { id: string; customer_id: string }>();
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await supabase.from("locations").select("id, address, customer_id").range(from, from + PAGE - 1);
          if (error) throw error;
          (data || []).forEach((l: any) => locByAddress.set((l.address || "").toLowerCase().trim(), { id: l.id, customer_id: l.customer_id }));
          if (!data || data.length < PAGE) break;
        }
        // Track addresses already processed in THIS import so multi-visit-per-week rows
        // don't overwrite an earlier day_of_week for the same location.
        const seenAddressesThisRun = new Set<string>();

        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const rowNum = lineOf(i);
          const customerName = getValue(row, "customer_name");
          const address = getValue(row, "address");
          try {
            const techEmail = getValue(row, "tech_email").toLowerCase();
            const techUser = getValue(row, "tech_username").toLowerCase();
            const agentId = (techEmail && byUserEmail.get(techEmail)) || (techUser && byUserName.get(techUser));
            if (!agentId) { errors++; addLog({ row: rowNum, status: "error", message: `Technician not found: "${techEmail || techUser || "(blank)"}"`, customer: customerName, address }); continue; }

            const dayOfWeek = resolveDay(getValue(row, "service_day"));
            if (dayOfWeek === null) { errors++; addLog({ row: rowNum, status: "error", message: `Invalid Day of Week: "${getValue(row, "service_day") || "(blank)"}"`, customer: customerName, address }); continue; }

            if (!customerName || !address) { errors++; addLog({ row: rowNum, status: "error", message: `Missing ${!customerName ? "Customer Name" : "Address"}`, customer: customerName, address }); continue; }

            let customerId = customerCache.get(customerName.toLowerCase().trim());
            if (!customerId) {
              // Double-check the DB to avoid creating duplicates when the cache misses.
              const { data: found } = await supabase.from("customers").select("id").ilike("name", customerName).limit(1).maybeSingle();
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

            const freqRaw = getValue(row, "frequency");
            // Route CSVs carry a free-text "Service Type" column, so an unrecognised value
            // still imports as weekly — but it is logged rather than silently guessed.
            const resolvedFreq = resolveFrequency(freqRaw);
            const visitFrequency = resolvedFreq ?? "weekly_maintenance";
            if (resolvedFreq === null) {
              addLog({
                row: rowNum,
                status: "warning",
                message: freqRaw
                  ? `Unrecognised frequency "${freqRaw}" — imported as Weekly. Fix the row and re-import if that is wrong.`
                  : "No frequency in this row — imported as Weekly.",
                customer: customerName,
                address,
              });
            }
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
              const { error } = await supabase.from("locations").update({
                assigned_agent_id: agentId,
                day_of_week: dayOfWeek,
                visit_frequency: visitFrequency as any,
                city: getValue(row, "city") || undefined,
                state: getValue(row, "state") || undefined,
                zip: getValue(row, "zip") || undefined,
                notes: getValue(row, "notes") || undefined,
              }).eq("id", existing.id);
              if (error) throw error;
              updated++;
              seenAddressesThisRun.add(addrKey);
              addLog({ row: rowNum, status: "updated", message: "Existing location updated", customer: customerName, address });
            } else {
              const { data: loc, error } = await supabase.from("locations").insert({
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
              if (error) throw error;
              locByAddress.set(addrKey, { id: loc.id, customer_id: customerId });
              seenAddressesThisRun.add(addrKey);
              locations++;
              addLog({ row: rowNum, status: "created", message: "New location created", customer: customerName, address });
            }
          } catch (err: any) { console.error("Route import error:", err); errors++; addLog({ row: rowNum, status: "error", message: err?.message || String(err), customer: customerName, address }); }
        }
        setImportResult({ customers, locations, updated, errors, skipped });
        setImportLog(sortedLog());
        setStep("done");
        return;
      } catch (err: any) {
        toast({ title: "Route import failed", description: err.message, variant: "destructive" });
        setStep("map");
        return;
      }
    }

    const { data: existingLocations } = await supabase.from("locations").select("address");
    const existingAddresses = new Set((existingLocations || []).map((l) => l.address.toLowerCase().trim()));

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = lineOf(i);
      const customerName0 = getValue(row, "customer_name");
      const address0 = getValue(row, "address");
      try {
        const customerName = getValue(row, "customer_name");
        if (!customerName) { errors++; addLog({ row: rowNum, status: "error", message: "Missing Customer Name", address: address0 }); continue; }
        const address = getValue(row, "address");
        if (!address) { errors++; addLog({ row: rowNum, status: "error", message: "Missing Address", customer: customerName }); continue; }

        // Validated before any insert so a bad day/frequency doesn't leave an orphan customer behind.
        const dayRaw = getValue(row, "service_day");
        const resolvedDay = resolveDay(dayRaw);
        if (dayRaw && resolvedDay === null) {
          errors++;
          addLog({ row: rowNum, status: "error", message: `Unrecognised Service Day: "${dayRaw}". Use a weekday name such as Monday or Tue.`, customer: customerName, address });
          continue;
        }
        const dayOfWeek = resolvedDay ?? 1;

        const freqRaw = getValue(row, "frequency");
        const resolvedFreq = resolveFrequency(freqRaw);
        if (freqRaw && resolvedFreq === null) {
          errors++;
          addLog({ row: rowNum, status: "error", message: `Unrecognised Visit Frequency: "${freqRaw}". Use Weekly, Bi-Weekly or Tri-Weekly.`, customer: customerName, address });
          continue;
        }
        const visitFrequency = resolvedFreq ?? "weekly_maintenance";

        if (existingAddresses.has(address.toLowerCase().trim())) { skipped++; addLog({ row: rowNum, status: "skipped", message: "Duplicate address", customer: customerName, address }); continue; }

        if (resolvedDay === null) addLog({ row: rowNum, status: "warning", message: "No Service Day in this row — defaulted to Monday.", customer: customerName, address });
        if (resolvedFreq === null) addLog({ row: rowNum, status: "warning", message: "No Visit Frequency in this row — defaulted to Weekly.", customer: customerName, address });
        existingAddresses.add(address.toLowerCase().trim());

        let customerId = customerCache.get(customerName.toLowerCase());
        if (!customerId) {
          const { data: existing } = await supabase.from("customers").select("id").ilike("name", customerName).maybeSingle();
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

        const costStr = getValue(row, "service_cost").replace(/[^0-9.]/g, "");
        // service_cost is stored in cents — CSV column is dollars.
        const serviceCost = costStr ? Math.round(parseFloat(costStr) * 100) : null;

        const { error: locError } = await supabase.from("locations").insert({
          customer_id: customerId, name: getValue(row, "location_name") || `${customerName}'s Pool`,
          address, city: getValue(row, "city") || null, state: getValue(row, "state") || null, zip: getValue(row, "zip") || null,
          pool_size: getValue(row, "pool_size") || null, pool_type: getValue(row, "pool_type") || null,
          pool_surface: getValue(row, "pool_surface") || null, chemical_preferences: getValue(row, "chemical_preferences") || null,
          day_of_week: dayOfWeek, service_cost: serviceCost,
          visit_frequency: visitFrequency as any, assigned_agent_id: user?.id || null,
          gate_code: getValue(row, "gate_code") || null, pet_info: getValue(row, "pet_info") || null,
          notes: getValue(row, "notes") || null, service_notes: getValue(row, "service_notes") || null,
        });
        if (locError) throw locError;
        locations++;
        addLog({ row: rowNum, status: "created", message: "Location created", customer: customerName, address });
      } catch (err: any) { console.error("Row import error:", err); errors++; addLog({ row: rowNum, status: "error", message: err?.message || String(err), customer: customerName0, address: address0 }); }
    }
    setImportResult({ customers, locations, updated, errors, skipped });
    setImportLog(sortedLog());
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
    const escape = (v: string) => (v.includes(",") || v.includes('"') || v.includes("\n")) ? `"${v.replace(/"/g, '""')}"` : v;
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
        const { data, error } = await supabase.from("customers").select("*").order("name");
        if (error) throw error;
        const h = ["Name", "Email", "Phone", "Address", "City", "State", "Zip", "Status", "Lead Source", "Lead Pipeline Status", "Notes", "Created"];
        const r = (data || []).map((c) => [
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
          l.gate_code || "", l.pet_info || "", l.active ? "Yes" : "No",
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

        {(step === "map" || step === "preview") && parseErrors.length > 0 && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 space-y-2">
            <p className="text-sm font-semibold text-destructive flex items-center gap-2">
              <AlertCircle className="h-4 w-4" />
              {parseErrors.length} row{parseErrors.length === 1 ? "" : "s"} could not be read and will not be imported
            </p>
            <ScrollArea className="max-h-32">
              <ul className="text-xs text-muted-foreground space-y-1 pr-3">
                {parseErrors.map((e, i) => (
                  <li key={i}><span className="font-medium text-foreground">Line {e.line}:</span> {e.message}</li>
                ))}
              </ul>
            </ScrollArea>
          </div>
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
                {importLog.some((l) => l.status === "warning") && <Badge variant="outline">{importLog.filter((l) => l.status === "warning").length} warnings</Badge>}
                {importResult.errors > 0 && <Badge variant="destructive" className="flex items-center gap-1"><AlertCircle className="h-3 w-3" /> {importResult.errors} errors</Badge>}
              </div>
            </div>
            {importLog.length > 0 && (
              <div className="text-left max-w-3xl mx-auto space-y-2 pt-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <p className="text-sm font-semibold">Upload log ({importLog.length} rows) — “Line” is the line number in your CSV file</p>
                  <div className="flex gap-2 items-center">
                    <Select value={logFilter} onValueChange={(v) => setLogFilter(v as any)}>
                      <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All ({importLog.length})</SelectItem>
                        <SelectItem value="error">Errors ({importLog.filter(l => l.status === "error").length})</SelectItem>
                        <SelectItem value="warning">Warnings ({importLog.filter(l => l.status === "warning").length})</SelectItem>
                        <SelectItem value="created">Created ({importLog.filter(l => l.status === "created").length})</SelectItem>
                        <SelectItem value="updated">Updated ({importLog.filter(l => l.status === "updated").length})</SelectItem>
                        <SelectItem value="skipped">Skipped ({importLog.filter(l => l.status === "skipped").length})</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => {
                      downloadCSV("import_log.csv", ["CSV Line", "Status", "Customer", "Address", "Message"],
                        importLog.map(l => [String(l.row), l.status, l.customer || "", l.address || "", l.message]));
                    }}><Download className="h-3 w-3" /> Download Log</Button>
                  </div>
                </div>
                <ScrollArea className="h-72 border rounded-md">
                  <Table>
                    <TableHeader className="sticky top-0 bg-background z-10">
                      <TableRow>
                        <TableHead className="text-xs w-16">Line</TableHead>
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
                            <Badge variant={l.status === "error" ? "destructive" : l.status === "skipped" || l.status === "warning" ? "outline" : "secondary"} className="text-[10px]">{l.status}</Badge>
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
              <Button variant="outline" onClick={() => { setStep("upload"); setRows([]); setRowLines([]); setParseErrors([]); setHeaders([]); setMapping({}); setImportLog([]); }}>Import More</Button>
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
