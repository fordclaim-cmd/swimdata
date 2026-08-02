import { useState, useMemo, useRef, useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Search, Package, Plus } from "lucide-react";
import { useProductsServices, useInvalidateProductsServices, type ProductService } from "@/hooks/use-products-services";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

type Product = ProductService;

interface InlineProductPickerProps {
  value: string;
  onChange: (value: string) => void;
  onProductSelect: (product: Product) => void;
  placeholder?: string;
  className?: string;
}

export default function InlineProductPicker({
  value,
  onChange,
  onProductSelect,
  placeholder = "Item name",
  className,
}: InlineProductPickerProps) {
  const [focused, setFocused] = useState(false);
  const [search, setSearch] = useState("");
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const invalidateProducts = useInvalidateProductsServices();

  const { data: products = [] } = useProductsServices();

  // Use input value as search when focused
  const query = focused ? value : "";

  const filtered = useMemo(() => {
    if (!query.trim()) return products.slice(0, 8);
    const q = query.toLowerCase();
    return products.filter(
      (p) => p.name.toLowerCase().includes(q) || p.description?.toLowerCase().includes(q)
    );
  }, [products, query]);

  const showDropdown = focused && products.length > 0;

  // Create new product on the fly
  const createProduct = useMutation({
    mutationFn: async (name: string) => {
      const { data, error } = await supabase
        .from("products_services")
        .insert({ name, type: "service" } as any)
        .select()
        .single();
      if (error) throw error;
      return data as Product;
    },
    onSuccess: (product) => {
      invalidateProducts();
      onProductSelect(product);
    },
  });

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setFocused(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const exactMatch = products.some((p) => p.name.toLowerCase() === value.toLowerCase());

  return (
    <div ref={wrapperRef} className="relative">
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
        <Input
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          placeholder={placeholder}
          className={cn("pl-8", className)}
        />
      </div>

      {showDropdown && (
        <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-popover border border-border rounded-lg shadow-lg overflow-hidden">
          <div className="max-h-48 overflow-y-auto">
            {filtered.length === 0 && !value.trim() ? (
              <div className="py-4 text-center text-xs text-muted-foreground">
                No products or services yet
              </div>
            ) : (
              <>
                {filtered.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="w-full text-left px-3 py-2 hover:bg-muted/50 transition-colors flex items-center justify-between gap-2"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onProductSelect(p);
                      setFocused(false);
                    }}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground truncate">{p.name}</p>
                      {p.description && (
                        <p className="text-xs text-muted-foreground truncate">{p.description}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge variant="secondary" className="text-[10px] capitalize">
                        {p.type}
                      </Badge>
                      {p.unit_cost != null && (
                        <span className="text-xs font-medium text-foreground">
                          ${Number(p.unit_cost).toFixed(2)}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
                {value.trim() && !exactMatch && (
                  <button
                    type="button"
                    className="w-full text-left px-3 py-2.5 hover:bg-muted/50 transition-colors flex items-center gap-2 border-t border-border text-primary"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      createProduct.mutate(value.trim());
                      setFocused(false);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span className="text-sm font-medium">Create "{value.trim()}"</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
