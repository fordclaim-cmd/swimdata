import { usePhoneHref } from "@/hooks/use-phone-href";
import { cn } from "@/lib/utils";

interface PhoneLinkProps {
  phone: string;
  className?: string;
  children?: React.ReactNode;
  onClick?: (e: React.MouseEvent) => void;
}

/**
 * Renders the phone number as a clickable OpenPhone link on mobile/native,
 * and as plain selectable text on desktop so users can copy instead.
 */
export function PhoneLink({ phone, className, children, onClick }: PhoneLinkProps) {
  const href = usePhoneHref(phone);

  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
        className={cn(className)}
      >
        {children}
      </a>
    );
  }

  return (
    <span onClick={onClick} className={cn("select-text", className)}>
      {children}
    </span>
  );
}
