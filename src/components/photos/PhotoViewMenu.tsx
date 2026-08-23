import { SlidersHorizontal } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";

/**
 * "View" control for the Photos page — type filter, thumbnail size and sort
 * order, collapsed behind a single button.
 *
 * These three controls used to live in an always-open right rail marked
 * `hidden lg:flex w-60`, which meant they permanently ate 240px of gallery on
 * desktop and were completely unreachable on phones and tablets — the devices
 * techs actually shoot photos on. Behind a popover they cost nothing when
 * closed and work on every screen size.
 *
 * The trigger shows a dot when any control is off its default, so a filtered
 * gallery is never silently filtered.
 */

export type MediaTypeFilter = "all" | "photos" | "videos";
export type PhotoSize = "small" | "medium" | "large";
export type SortOrder = "newest" | "oldest";

interface Props {
  mediaTypeFilter: MediaTypeFilter;
  setMediaTypeFilter: (v: MediaTypeFilter) => void;
  photoSize: PhotoSize;
  setPhotoSize: (v: PhotoSize) => void;
  sortOrder: SortOrder;
  setSortOrder: (v: SortOrder) => void;
}

const TYPE_OPTIONS: { value: MediaTypeFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "photos", label: "Photos Only" },
  { value: "videos", label: "Videos Only" },
];

const SIZE_OPTIONS: { value: PhotoSize; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];

const ORDER_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: "newest", label: "Newest First" },
  { value: "oldest", label: "Oldest First" },
];

function Section<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
  inline,
}: {
  label: string;
  name: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  inline?: boolean;
}) {
  return (
    <fieldset>
      <legend className="mb-2.5 block text-[11px] font-bold uppercase tracking-wider text-foreground">
        {label}
      </legend>
      <div
        className={
          inline
            ? "flex items-center gap-3 text-muted-foreground"
            : "space-y-2 text-muted-foreground"
        }
      >
        {options.map((o) => (
          <label
            key={o.value}
            className={
              (inline ? "flex items-center gap-1.5" : "flex items-center gap-2.5") +
              " cursor-pointer text-xs font-medium hover:text-foreground"
            }
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="cursor-pointer accent-primary focus:ring-primary"
            />
            <span className={value === o.value ? "font-bold text-foreground" : ""}>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default function PhotoViewMenu({
  mediaTypeFilter,
  setMediaTypeFilter,
  photoSize,
  setPhotoSize,
  sortOrder,
  setSortOrder,
}: Props) {
  const isDefault =
    mediaTypeFilter === "all" && photoSize === "small" && sortOrder === "newest";

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="relative h-8 gap-1.5 rounded-lg text-xs font-semibold shadow-2xs"
          aria-label="View options"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          View
          {!isDefault && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-primary ring-2 ring-card"
            />
          )}
          {!isDefault && <span className="sr-only">(filters applied)</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 select-none p-5">
        <div className="flex flex-col gap-6">
          <Section
            label="Type"
            name="mediaTypeFilter"
            options={TYPE_OPTIONS}
            value={mediaTypeFilter}
            onChange={setMediaTypeFilter}
          />
          <Section
            label="Photo Size"
            name="photoSizeToggle"
            options={SIZE_OPTIONS}
            value={photoSize}
            onChange={setPhotoSize}
            inline
          />
          <Section
            label="Order"
            name="sortOrderToggle"
            options={ORDER_OPTIONS}
            value={sortOrder}
            onChange={setSortOrder}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
