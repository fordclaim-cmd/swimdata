import * as React from "react";
import { Input } from "@/components/ui/input";
import { toNumber } from "@/lib/money";

export interface QuantityInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "step"> {
  /** The current quantity, always above 0. */
  value: number;
  /** Fired with a finite quantity above 0. Never NaN, 0 or negative. */
  onChange: (quantity: number) => void;
}

/**
 * A quantity that may be fractional (1.5 hours of labour), for the quote forms.
 *
 * They used parseInt, so 1.5 was saved as 1 (QT-30). The typed text is kept
 * locally so a half-typed "1." or "0." stays editable; only a finite value
 * above 0 reaches the parent while typing, and leaving the field empty or at 0
 * snaps it back to 1, which is what the old input did. Whether quantity times
 * price comes to whole cents is the form's save to judge, not this field's.
 */
export const QuantityInput = React.forwardRef<HTMLInputElement, QuantityInputProps>(
  ({ value, onChange, onBlur, onFocus, ...props }, ref) => {
    const [text, setText] = React.useState<string>(() => String(value));
    const focusedRef = React.useRef(false);

    // The parent can change the quantity too (a catalogue pick, a reset), so the
    // draft follows it, but not while the draft already means the same number.
    React.useEffect(() => {
      if (focusedRef.current) return;
      setText((prev) => (toNumber(prev, Number.NaN) === value ? prev : String(value)));
    }, [value]);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      setText(raw);
      const n = toNumber(raw, Number.NaN);
      if (Number.isFinite(n) && n > 0) onChange(n);
    };

    const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
      focusedRef.current = false;
      const n = toNumber(text, Number.NaN);
      if (!Number.isFinite(n) || n <= 0) {
        setText("1");
        onChange(1);
      }
      onBlur?.(e);
    };

    return (
      <Input
        {...props}
        ref={ref}
        // No inputMode: a bare type=number already brings up a keyboard with a
        // decimal point on phones, and the unit price is the one
        // inputmode="decimal" field on a line, which the e2e helpers rely on.
        type="number"
        step="any"
        min="0"
        value={text}
        onFocus={(e) => {
          focusedRef.current = true;
          onFocus?.(e);
        }}
        onChange={handleChange}
        onBlur={handleBlur}
      />
    );
  },
);
QuantityInput.displayName = "QuantityInput";
