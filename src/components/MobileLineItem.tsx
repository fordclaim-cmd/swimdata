import { StorageImage } from "@/components/StorageImage";
import { Badge } from "@/components/ui/badge";

interface MobileLineItemProps {
  name: string;
  description?: string;
  quantity: number;
  unitAmount: number; // in cents
  totalAmount: number; // in cents
  imageUrl?: string | null;
  isOptional?: boolean;
}

function formatCents(cents: number) {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function MobileLineItem({ name, description, quantity, unitAmount, totalAmount, imageUrl, isOptional }: MobileLineItemProps) {
  return (
    <div className="py-4 border-b border-border last:border-b-0">
      <div className="flex gap-3">
        {imageUrl && (
          <StorageImage storedPath={imageUrl} className="h-16 w-16 rounded-md object-cover flex-shrink-0" />
        )}
        <div className="flex-1 min-w-0">
          <p className="font-bold text-foreground leading-snug">{name}</p>
          {isOptional && <Badge variant="outline" className="mt-1 text-[10px]">Optional</Badge>}
          {description && (
            <p className="text-sm text-muted-foreground mt-1 leading-relaxed">{description}</p>
          )}
          <div className="flex items-center justify-between mt-2">
            <span className="text-sm text-muted-foreground">{quantity} × {formatCents(unitAmount)}</span>
            <span className="text-sm font-semibold text-foreground">{formatCents(totalAmount)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
