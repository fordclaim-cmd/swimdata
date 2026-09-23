import * as React from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { toCents, toDollars } from "@/lib/money";

export interface MoneyInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> {
  /** Current value in integer cents. */
  valueCents: number;
  /** Fired with the new value in integer cents. Never NaN. */
  onChangeCents: (cents: number) => void;
  /** Render a leading "$" adornment. Defaults to true. */
  showSymbol?: boolean;
  /** Allow negative amounts (credits/refund lines). Defaults to false. */
  allowNegative?: boolean;
  /**
   * The largest amount the field accepts, in integer cents. Anything above it
   * is reported as this and shown as this once the field loses focus. A parent
   * that caps the value itself cannot fix the text: capping down to the value
   * the field already held changes nothing, so the sync effect never runs and
   * the field keeps showing what was typed (IP-44).
   */
  maxCents?: number;
}

/**
 * Money input with a cents-in / cents-out contract.
 *
 * The user types dollars; the parent only ever sees integer cents. Prevents the
 * 100x scaling and NaN-write bugs that come from ad-hoc parseFloat(...) * 100.
 */
export const MoneyInput = React.forwardRef<HTMLInputElement, MoneyInputProps>(
  ({ valueCents, onChangeCents, showSymbol = true, allowNegative = false, maxCents, className, onBlur, ...props }, ref) => {
    // Local text state so partial input ("1.", "", "-") stays editable.
    const [text, setText] = React.useState<string>(() =>
      valueCents ? String(toDollars(valueCents)) : ""
    );
    const focusedRef = React.useRef(false);

    // Keep in sync when the parent changes the value while we're not editing.
    React.useEffect(() => {
      if (focusedRef.current) return;
      const next = valueCents ? String(toDollars(valueCents)) : "";
      setText((prev) => (toCents(prev) === valueCents ? prev : next));
    }, [valueCents]);

    const cap = (cents: number) => (maxCents !== undefined && cents > maxCents ? maxCents : cents);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      const pattern = allowNegative ? /^-?\d*\.?\d{0,2}$/ : /^\d*\.?\d{0,2}$/;
      if (raw !== "" && !pattern.test(raw)) return;
      // The typed text stays as typed while focused; the parent already sees
      // the capped figure, and the text catches up on blur.
      setText(raw);
      onChangeCents(cap(toCents(raw)));
    };

    const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
      focusedRef.current = false;
      const cents = cap(toCents(text));
      setText(cents ? toDollars(cents).toFixed(2) : "");
      onChangeCents(cents);
      onBlur?.(e);
    };

    return (
      <div className="relative">
        {showSymbol && (
          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
            $
          </span>
        )}
        <Input
          {...props}
          ref={ref}
          type="text"
          inputMode="decimal"
          value={text}
          placeholder={props.placeholder ?? "0.00"}
          onFocus={(e) => {
            focusedRef.current = true;
            props.onFocus?.(e);
          }}
          onChange={handleChange}
          onBlur={handleBlur}
          className={cn(showSymbol && "pl-5", className)}
        />
      </div>
    );
  }
);
MoneyInput.displayName = "MoneyInput";