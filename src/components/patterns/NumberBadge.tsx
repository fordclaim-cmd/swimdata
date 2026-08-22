interface NumberBadgeProps {
  n: number;
  className?: string;
}

export default function NumberBadge({ n, className = "" }: NumberBadgeProps) {
  return (
    <div className={`flex items-center justify-center w-14 shrink-0 self-stretch bg-muted ${className}`}>
      <span className="text-lg font-extrabold text-muted-foreground">{n}</span>
    </div>
  );
}