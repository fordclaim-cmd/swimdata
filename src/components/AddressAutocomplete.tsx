import { useState, useRef, useEffect, useCallback } from "react";
import { autocompleteAddress, getPlaceDetails, PlacePrediction, PlaceDetailsResult } from "@/lib/geocode";
import { MapPin, Loader2 } from "lucide-react";

interface Props {
  value: string;
  onChange: (value: string) => void;
  onSelect: (details: PlaceDetailsResult) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

export default function AddressAutocomplete({ value, onChange, onSelect, placeholder = "123 Main St", className = "", disabled }: Props) {
  const [predictions, setPredictions] = useState<PlacePrediction[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sessionToken] = useState(() => crypto.randomUUID());
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  const containerRef = useRef<HTMLDivElement>(null);

  const fetchPredictions = useCallback((input: string) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (input.trim().length < 3) { setPredictions([]); setOpen(false); return; }
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      const results = await autocompleteAddress(input, sessionToken);
      setPredictions(results);
      setOpen(results.length > 0);
      setLoading(false);
    }, 300);
  }, [sessionToken]);

  const handleChange = (val: string) => {
    onChange(val);
    fetchPredictions(val);
  };

  const handleSelect = async (prediction: PlacePrediction) => {
    setOpen(false);
    setPredictions([]);
    setLoading(true);
    const details = await getPlaceDetails(prediction.place_id, sessionToken);
    setLoading(false);
    if (details) {
      onChange(details.address);
      onSelect(details);
    }
  };

  // Close dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <div ref={containerRef} className="relative flex-1">
      <div className="relative">
        <input
          type="text"
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          className={className}
          maxLength={255}
          autoComplete="off"
        />
        {loading && <Loader2 className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />}
      </div>
      {open && predictions.length > 0 && (
        <ul className="absolute z-50 mt-1 w-full max-h-48 overflow-auto rounded-lg border border-border bg-popover shadow-lg">
          {predictions.map((p) => (
            <li
              key={p.place_id}
              className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-accent/50 transition-colors"
              onMouseDown={() => handleSelect(p)}
            >
              <MapPin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{p.description}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
