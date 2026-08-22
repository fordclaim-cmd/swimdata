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
}

/**
 * Money input with a cents-in / cents-out contract.
 *
 * The user types dollars; the parent only ever sees integer cents. Prevents the
 * 100x scaling and NaN-write bugs that come from ad-hoc parseFloat(...) * 100.
 */
export const MoneyInput = React.forwardRef<HTMLInputElement, MoneyInputProps>(
  ({ valueCents, onChangeCents, showSymbol = true, allowNegative = false, className, onBlur, ...props }, ref) => {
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

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      const pattern = allowNegative ? /^-?\d*\.?\d{0,2}$/ : /^\d*\.?\d{0,2}$/;
      if (raw !== "" && !pattern.test(raw)) return;
      setText(raw);
      onChangeCents(toCents(raw));
    };

    const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
      focusedRef.current = false;
      const cents = toCents(text);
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