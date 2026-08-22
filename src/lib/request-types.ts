export const REQUEST_TYPE_CONFIG: Record<string, { label: string; color: string; dot: string }> = {
  "Service Call": { label: "Service Call", color: "bg-blue-50 text-blue-700 border-blue-200", dot: "bg-blue-500" },
  "New Client Pool Inspection": { label: "New Client Pool Inspection", color: "bg-emerald-50 text-emerald-700 border-emerald-200", dot: "bg-emerald-500" },
  "Paid Pool Inspection": { label: "Paid Pool Inspection", color: "bg-teal-50 text-teal-700 border-teal-200", dot: "bg-teal-500" },
  "Plaster and Tile Inspection": { label: "Plaster and Tile Inspection", color: "bg-indigo-50 text-indigo-700 border-indigo-200", dot: "bg-indigo-500" },
  "Repair": { label: "Repair", color: "bg-amber-50 text-amber-700 border-amber-200", dot: "bg-amber-500" },
  "Pool Startup": { label: "Pool Startup", color: "bg-purple-50 text-purple-700 border-purple-200", dot: "bg-purple-500" },
};

export const REQUEST_TYPES = Object.keys(REQUEST_TYPE_CONFIG);