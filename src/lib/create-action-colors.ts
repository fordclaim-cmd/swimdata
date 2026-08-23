/**
 * Shared colors for the "Create" actions so the desktop sidebar and the
 * mobile FAB render the same entity in the same color. One map, two surfaces.
 */
export const CREATE_ACTION_COLORS: Record<string, string> = {
  customer: "text-success",
  work_order: "text-warning",
  quote: "text-info",
  invoice: "text-primary",
  job: "text-orange-600",
  task: "text-muted-foreground",
  expense: "text-destructive",
};
