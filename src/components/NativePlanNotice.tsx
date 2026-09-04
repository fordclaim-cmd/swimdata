/**
 * Shown in place of every subscription purchase or billing-portal control
 * inside the native shell. Text only, no link: App Store 3.1.1 forbids
 * selling the SaaS subscription outside In-App Purchase, and a hyperlink to
 * the web checkout is treated as the same thing.
 */
export const NATIVE_PLAN_NOTICE = "Manage your plan from a computer at onepolerapp.com";

export default function NativePlanNotice({ className = "" }: { className?: string }) {
  return (
    <p className={`rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground ${className}`}>
      {NATIVE_PLAN_NOTICE}
    </p>
  );
}
