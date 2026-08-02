import { ReactNode } from "react";
import { Label } from "@/components/ui/label";

interface MicroLabelProps {
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}

export default function MicroLabel({ children, htmlFor, className = "" }: MicroLabelProps) {
  return (
    <Label
      htmlFor={htmlFor}
      className={`text-xs font-semibold text-muted-foreground uppercase tracking-wider ${className}`}
    >
      {children}
    </Label>
  );
}