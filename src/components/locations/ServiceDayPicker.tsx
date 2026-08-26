import { getDayName } from "@/lib/pool-data";

/** Mon-first, Sunday last — the order the day select has always listed. */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

interface Props {
  /** Weekdays currently serviced, as `route_assignments.day_of_week` values. */
  value: number[];
  onChange: (days: number[]) => void;
  disabled?: boolean;
  className?: string;
}

/**
 * Ticking a day here means one more active route_assignments row, unticking it
 * means that row is closed — so this is a set of stops, not a form field, and
 * it is written through `setServiceDays`.
 */
export default function ServiceDayPicker({ value, onChange, disabled, className = "" }: Props) {
  const selected = new Set(value);
  const toggle = (day: number) => {
    if (disabled) return;
    const next = new Set(selected);
    next.has(day) ? next.delete(day) : next.add(day);
    onChange([...next].sort((a, b) => a - b));
  };
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`} role="group" aria-label="Service days">
      {WEEKDAY_ORDER.map((day) => {
        const on = selected.has(day);
        const name = getDayName(day);
        return (
          <button
            key={day}
            type="button"
            role="checkbox"
            aria-checked={on}
            aria-label={name}
            data-testid={`service-day-${day}`}
            disabled={disabled}
            onClick={() => toggle(day)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
              on
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted"
            }`}
          >
            {name.slice(0, 3)}
          </button>
        );
      })}
    </div>
  );
}
