import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface CopyableValueProps {
  /** Raw value that gets copied to the clipboard. */
  value: string;
  /** Optional link target — when set the text renders as an anchor. */
  href?: string;
  /** Label shown to the user (defaults to the value). */
  children?: React.ReactNode;
  /** What to call the field in the confirmation toast, e.g. "Email". */
  label?: string;
  className?: string;
  iconClassName?: string;
  external?: boolean;
}

/**
 * Renders a value that is always selectable with the mouse plus a one-tap copy
 * button, so staff never have to retype emails/phones/addresses by hand.
 */
export default function CopyableValue({
  value,
  href,
  children,
  label = "Value",
  className,
  iconClassName,
  external,
}: CopyableValueProps) {
  const [copied, setCopied] = useState(false);

  const copy = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Fallback for webviews without the async clipboard API.
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    toast.success(`${label} copied`);
    setTimeout(() => setCopied(false), 1500);
  };

  const content = children ?? value;

  return (
    <span className={cn("inline-flex items-center gap-1.5 max-w-full", className)}>
      {href ? (
        <a
          href={href}
          {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          onClick={(e) => e.stopPropagation()}
          className="select-text break-all text-primary hover:underline"
        >
          {content}
        </a>
      ) : (
        <span className="select-text break-all">{content}</span>
      )}
      <button
        type="button"
        onClick={copy}
        title={`Copy ${label.toLowerCase()}`}
        aria-label={`Copy ${label.toLowerCase()}`}
        className="shrink-0 p-1 rounded text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      >
        {copied
          ? <Check className={cn("h-3.5 w-3.5 text-primary", iconClassName)} />
          : <Copy className={cn("h-3.5 w-3.5", iconClassName)} />}
      </button>
    </span>
  );
}
