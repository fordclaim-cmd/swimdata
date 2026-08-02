import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Formats a raw digit string into (XXX) XXX-XXXX pattern.
 */
export function formatPhoneNumber(value: string): string {
  const digits = value.replace(/\D/g, "");
  // Strip leading "1" country code if 11 digits
  const cleaned = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  const d = cleaned.slice(0, 10);
  if (d.length === 0) return "";
  if (d.length <= 3) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

/**
 * Strips formatting to return just digits (with optional +1 prefix for storage).
 */
export function stripPhone(formatted: string): string {
  const digits = formatted.replace(/\D/g, "");
  if (!digits) return "";
  // Store as +1XXXXXXXXXX if 10 digits
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return digits;
}

interface PhoneInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "type"> {
  /** The raw or formatted phone value */
  value: string;
  /** Called with the formatted display value */
  onChange: (value: string) => void;
  /** Optional: use native input styling instead of shadcn Input */
  useNativeStyle?: boolean;
  /** Native input class (for pages using raw <input> instead of <Input>) */
  nativeClassName?: string;
}

const PhoneInput = React.forwardRef<HTMLInputElement, PhoneInputProps>(
  ({ value, onChange, className, useNativeStyle, nativeClassName, ...props }, ref) => {
    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const formatted = formatPhoneNumber(e.target.value);
      onChange(formatted);
    };

    const displayValue = value.startsWith("+") ? formatPhoneNumber(value) : value;

    if (useNativeStyle) {
      return (
        <input
          ref={ref}
          type="tel"
          inputMode="numeric"
          value={displayValue}
          onChange={handleChange}
          placeholder="(555) 123-4567"
          maxLength={14}
          className={nativeClassName}
          {...props}
        />
      );
    }

    return (
      <input
        ref={ref}
        type="tel"
        inputMode="numeric"
        value={displayValue}
        onChange={handleChange}
        placeholder="(555) 123-4567"
        maxLength={14}
        className={cn(
          "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
          className,
        )}
        {...props}
      />
    );
  }
);
PhoneInput.displayName = "PhoneInput";

export default PhoneInput;
