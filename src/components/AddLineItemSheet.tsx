import { useState } from "react";
import { X, CalendarDays } from "lucide-react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { supabase } from "@/integrations/supabase/client";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { reportDbError } from "@/lib/db-errors";
import { toNumber } from "@/lib/money";
import { format } from "date-fns";

interface AddLineItemSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (item: {
    name: string;
    description: string;
    type: string;
    unit_price: number;
    quantity: number;
    service_date?: string;
    /** The catalog row saved from this sheet, or null when none was saved. */
    product_id: string | null;
  }) => void;
  /**
   * Keep a fractional quantity (1.5) instead of truncating it. Quotes take
   * decimals (QT-30); the invoice and job forms take whole units by design
   * (e2e/invoices-office.spec.ts), so they leave this off and keep parseInt.
   */
  allowDecimalQuantity?: boolean;
}

export default function AddLineItemSheet({ open, onOpenChange, onSave, allowDecimalQuantity = false }: AddLineItemSheetProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [type, setType] = useState("service");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [unitPrice, setUnitPrice] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [serviceDate, setServiceDate] = useState<Date | undefined>();
  const [saveToCatalog, setSaveToCatalog] = useState(true);
  const [nameError, setNameError] = useState(false);
  const [saving, setSaving] = useState(false);

  const reset = () => {
    setType("service");
    setName("");
    setDescription("");
    setUnitPrice("");
    setQuantity("1");
    setServiceDate(undefined);
    setSaveToCatalog(true);
    setNameError(false);
  };

  const handleClose = () => {
    reset();
    onOpenChange(false);
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setNameError(true);
      return;
    }
    setNameError(false);
    setSaving(true);

    const parsedPrice = parseFloat(unitPrice) || 0;
    // At least 1: a quantity of 0 or less is refused by the invoice, and a
    // negative one beside larger lines slipped past the negative-total check.
    const parsedQty = Math.max(1, parseInt(quantity) || 1);
    // A quote keeps a fractional quantity (QT-30); still never 0 or less.
    const typedQty = allowDecimalQuantity ? toNumber(quantity, Number.NaN) : Number.NaN;
    const lineQty = allowDecimalQuantity ? (Number.isFinite(typedQty) && typedQty > 0 ? typedQty : 1) : parsedQty;

    // The catalog row this line becomes, so the form can link the line to it
    // (QT-13). Null when the switch is off or the catalog refused the row.
    let productId: string | null = null;

    // Optionally save to products_services catalog
    if (saveToCatalog) {
      // The price only. This sheet collects no cost, and it used to write the
      // sale price into unit_cost as well, so every later pick of the item
      // recorded its price as its cost (JB-10). An unknown cost stays unknown.
      const { data: created, error: catalogError } = await supabase.from("products_services").insert({
        name: name.trim(),
        description: description.trim() || null,
        type,
        unit_price_cents: Math.round(parsedPrice * 100),
      }).select("id").single();
      if (catalogError) {
        // The line still reaches the form below; only the catalog copy failed,
        // and a technician's insert is refused by design. Say so rather than
        // letting them look for the item later.
        toast({
          title: "Added to this form, but not saved to your catalog",
          description: reportDbError("AddLineItemSheet catalog insert", catalogError),
          variant: "destructive",
        });
      } else {
        queryClient.invalidateQueries({ queryKey: ["products-services-picker"] });
        queryClient.invalidateQueries({ queryKey: ["products-services"] });
        productId = created.id;
      }
    }

    onSave({
      name: name.trim(),
      description: description.trim(),
      type,
      unit_price: parsedPrice,
      quantity: lineQty,
      service_date: serviceDate ? format(serviceDate, "yyyy-MM-dd") : undefined,
      product_id: productId,
    });

    setSaving(false);
    handleClose();
  };

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      <SheetContent side="bottom" className="h-[100dvh] p-0 rounded-none [&>button]:hidden">
        {/* Header */}
        <div className="sticky top-0 z-10 bg-background border-b border-border px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))] flex items-center gap-3">
          <button onClick={handleClose} className="p-1 -ml-1">
            <X className="h-5 w-5 text-foreground" />
          </button>
          <h2 className="text-lg font-bold text-foreground">Add line item</h2>
        </div>

        <div className="flex-1 overflow-y-auto pb-24">
          {/* Type / Name / Description section */}
          <div className="px-4 pt-5 pb-4 space-y-4">
            {/* Type */}
            <div>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger className="h-14">
                  <div className="flex flex-col items-start">
                    <span className="text-xs text-muted-foreground">Type</span>
                    <SelectValue />
                  </div>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="service">Service</SelectItem>
                  <SelectItem value="product">Product</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Name */}
            <div>
              <Input
                placeholder="Name"
                value={name}
                onChange={(e) => { setName(e.target.value); setNameError(false); }}
                className={`h-14 text-base ${nameError ? "border-destructive text-destructive placeholder:text-destructive" : ""}`}
              />
              {nameError && (
                <p className="text-destructive text-xs mt-1 flex items-center gap-1">
                  <span className="inline-block w-3.5 h-3.5 rounded-full border border-destructive text-destructive text-[10px] flex items-center justify-center font-bold">!</span>
                  Enter a name
                </p>
              )}
            </div>

            {/* Description */}
            <Textarea
              placeholder="Description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="min-h-[80px] text-base resize-none"
            />
          </div>

          {/* Divider */}
          <div className="h-2 bg-muted/40" />

          {/* Pricing section */}
          <div className="px-4 py-4 space-y-4">
            {/* Unit Price */}
            <div className="relative">
              <Input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={unitPrice}
                onChange={(e) => setUnitPrice(e.target.value)}
                placeholder="$0"
                className="h-14 text-base pl-4 pt-6"
              />
              <span className="absolute left-4 top-2 text-xs text-muted-foreground">Unit Price</span>
            </div>

            {/* Quantity */}
            <div className="relative">
              <Input
                type="number"
                inputMode={allowDecimalQuantity ? "decimal" : "numeric"}
                step={allowDecimalQuantity ? "any" : undefined}
                min={allowDecimalQuantity ? "0" : "1"}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder="1"
                className="h-14 text-base pl-4 pt-6"
              />
              <span className="absolute left-4 top-2 text-xs text-muted-foreground">Quantity</span>
            </div>

            {/* Service date */}
            <Popover>
              <PopoverTrigger asChild>
                <button className="w-full h-14 border border-input rounded-md px-4 flex items-center gap-3 text-left bg-background hover:bg-muted/30 transition-colors">
                  <CalendarDays className="h-5 w-5 text-muted-foreground shrink-0" />
                  <span className={serviceDate ? "text-base text-foreground" : "text-base text-muted-foreground"}>
                    {serviceDate ? format(serviceDate, "MMM d, yyyy") : "Service date"}
                  </span>
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={serviceDate}
                  onSelect={setServiceDate}
                  initialFocus
                />
              </PopoverContent>
            </Popover>
          </div>

          {/* Divider */}
          <div className="h-2 bg-muted/40" />

          {/* Save toggle */}
          <div className="px-4 py-4 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-sm text-foreground">Save to products and services</span>
              <Switch checked={saveToCatalog} onCheckedChange={setSaveToCatalog} />
            </div>
          </div>
        </div>

        {/* Sticky footer */}
        <div className="fixed bottom-0 left-0 right-0 p-4 bg-background border-t border-border safe-area-bottom">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="w-full h-12 text-base font-semibold bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {saving ? "Saving…" : "Save Line Item"}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
