import { useState, useMemo } from "react";
import { X, Plus, Search, SlidersHorizontal, Check } from "lucide-react";
import { useProductsServices, productCost, productPrice, type ProductService } from "@/hooks/use-products-services";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import AddLineItemSheet from "@/components/AddLineItemSheet";

type Product = ProductService;

/**
 * What one picked line hands back to the page that opened the sheet.
 *
 * `product_id` is the catalogue row the line came from, or null for a line the
 * user typed by hand. It used to be dropped here: the sheet flattened the
 * ProductService down to four display fields, so every line added on MOBILE
 * reached QuoteCreate/InvoiceCreate/JobCreate with no idea which catalogue row
 * priced it -- and the cost column on the job page had nothing to look up.
 */
export interface PickedLineItem {
  description: string;
  detailDescription: string;
  quantity: number;
  unit_amount: number;
  /**
   * The catalogue's cost in dollars, per productCost: 0 when the row has no
   * known cost, and for a line typed by hand. JobCreate saves it as the line's
   * cost; it used to reuse unit_amount, so a picked job line cost its price.
   */
  unit_cost: number;
  product_id: string | null;
}

interface LineItemPickerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onItemsSelected: (items: PickedLineItem[]) => void;
  /** Passed to the create sheet: quotes keep a fractional quantity (QT-30). */
  allowDecimalQuantity?: boolean;
}

export default function LineItemPickerSheet({ open, onOpenChange, onItemsSelected, allowDecimalQuantity = false }: LineItemPickerSheetProps) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showCreate, setShowCreate] = useState(false);

  const { data: products = [] } = useProductsServices();

  const filtered = useMemo(() => {
    if (!search.trim()) return products;
    const q = search.toLowerCase();
    return products.filter(
      (p) => p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q)
    );
  }, [products, search]);

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDone = () => {
    const items = products
      .filter((p) => selected.has(p.id))
      .map((p) => ({
        description: p.name,
        detailDescription: p.description || "",
        quantity: 1,
        unit_amount: productPrice(p),
        unit_cost: productCost(p),
        // The row this line was priced from, carried through instead of thrown
        // away with the rest of the record.
        product_id: p.id,
      }));
    onItemsSelected(items);
    handleClose();
  };

  const handleClose = () => {
    setSearch("");
    setSelected(new Set());
    onOpenChange(false);
  };

  const handleCreateSave = (item: { name: string; description: string; type: string; unit_price: number; quantity: number; service_date?: string; product_id?: string | null }) => {
    onItemsSelected([{
      description: item.name,
      detailDescription: item.description,
      quantity: item.quantity,
      unit_amount: item.unit_price,
      // The create sheet collects no cost, so it is unknown.
      unit_cost: 0,
      // The catalog row the create sheet just saved this line as, or null when
      // it saved none (the switch was off, or the catalog refused the row).
      product_id: item.product_id ?? null,
    }]);
    handleClose();
  };

  return (
    <>
      <Sheet open={open && !showCreate} onOpenChange={(v) => { if (!v) handleClose(); }}>
        <SheetContent side="bottom" className="h-[100dvh] p-0 rounded-none [&>button]:hidden flex flex-col">
          {/* Header */}
          <div className="sticky top-0 z-10 bg-background border-b border-border px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))] flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button onClick={handleClose} className="p-1 -ml-1">
                <X className="h-5 w-5 text-foreground" />
              </button>
              <h2 className="text-lg font-bold text-foreground">Add line item</h2>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={() => setShowCreate(true)} className="p-1.5">
                <Plus className="h-5 w-5 text-primary" />
              </button>
              <button className="p-1.5">
                <SlidersHorizontal className="h-5 w-5 text-muted-foreground" />
              </button>
            </div>
          </div>

          {/* Search */}
          <div className="px-4 py-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search line items"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-11 pl-10 text-base bg-muted/30 border-muted"
              />
            </div>
          </div>

          {/* Divider */}
          <div className="h-px bg-border" />

          {/* Product list */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain pb-24 touch-pan-y" style={{ WebkitOverflowScrolling: "touch" }}>
            {filtered.length === 0 ? (
              <div className="py-12 text-center text-sm text-muted-foreground">
                No items found
              </div>
            ) : (
              filtered.map((p) => {
                const isSelected = selected.has(p.id);
                return (
                  <button
                    key={p.id}
                    className="w-full text-left px-4 py-3.5 border-b border-border/50 flex items-center justify-between gap-3 active:bg-muted/30 transition-colors"
                    onClick={() => toggleSelect(p.id)}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[15px] font-semibold text-foreground truncate">{p.name}</p>
                      {p.description && (
                        <p className="text-sm text-muted-foreground truncate mt-0.5">{p.description}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-sm text-muted-foreground">
                        ${productPrice(p).toFixed(2)}
                      </span>
                      {isSelected && (
                        <div className="w-5 h-5 rounded-full bg-primary flex items-center justify-center">
                          <Check className="h-3 w-3 text-primary-foreground" />
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Footer with selection count */}
          {selected.size > 0 && (
            <div className="fixed bottom-0 left-0 right-0 p-4 bg-background border-t border-border pb-[calc(1rem+env(safe-area-inset-bottom))]">
              <Button
                onClick={handleDone}
                className="w-full h-12 text-base font-semibold bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                Add {selected.size} item{selected.size !== 1 ? "s" : ""}
              </Button>
            </div>
          )}
        </SheetContent>
      </Sheet>

      <AddLineItemSheet
        open={showCreate}
        onOpenChange={setShowCreate}
        onSave={handleCreateSave}
        allowDecimalQuantity={allowDecimalQuantity}
      />
    </>
  );
}
