import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";

/**
 * `bodies_of_water.pool_type` is text with
 * CHECK (pool_type IS NULL OR pool_type IN ('commercial','residential')).
 *
 * NULL is not "missing data" — it is the third state, "nobody has decided yet".
 * The class drives pricing, so an undecided pool must stay undecided until
 * someone says otherwise; nothing here may quietly pick a default, and the
 * unset state has to be reachable again after a class has been chosen.
 */
export type PoolClass = "commercial" | "residential";

export const POOL_CLASS_LABELS: Record<PoolClass, string> = {
  commercial: "Commercial",
  residential: "Residential",
};

/** What an unset pool class reads as, everywhere it is shown. */
export const POOL_CLASS_UNSET_LABEL = "Please select";

/** Radix Select has no value for "no selection", so the unset state needs a token. */
const UNSET = "__unset";

export function poolClassLabel(value: string | null | undefined): string {
  if (value === "commercial" || value === "residential") return POOL_CLASS_LABELS[value];
  return POOL_CLASS_UNSET_LABEL;
}

/** Anything the database would reject (legacy free text) reads back as unset. */
export function toPoolClass(value: string | null | undefined): PoolClass | null {
  const v = (value ?? "").toLowerCase().trim();
  return v === "commercial" || v === "residential" ? v : null;
}

interface Props {
  value: string | null | undefined;
  onChange: (value: PoolClass | null) => void;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "data-testid"?: string;
}

export default function PoolClassSelect({ value, onChange, disabled, className, ...rest }: Props) {
  const current = toPoolClass(value);
  return (
    <Select
      value={current ?? UNSET}
      disabled={disabled}
      onValueChange={(v) => onChange(v === UNSET ? null : (v as PoolClass))}
    >
      <SelectTrigger
        className={className}
        aria-label={rest["aria-label"] ?? "Pool class"}
        data-testid={rest["data-testid"] ?? "pool-class-select"}
      >
        <SelectValue placeholder={POOL_CLASS_UNSET_LABEL} />
      </SelectTrigger>
      <SelectContent className="bg-popover z-50">
        <SelectItem value={UNSET}>{POOL_CLASS_UNSET_LABEL}</SelectItem>
        <SelectItem value="commercial">{POOL_CLASS_LABELS.commercial}</SelectItem>
        <SelectItem value="residential">{POOL_CLASS_LABELS.residential}</SelectItem>
      </SelectContent>
    </Select>
  );
}
