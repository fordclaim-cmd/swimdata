import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2, AlertTriangle, Loader2, ExternalLink, CreditCard, Landmark,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { openExternal } from "@/lib/open-external";

/**
 * Settings → Payments. Connects the pool company's own Stripe account.
 *
 * Until this is done, the product cannot take card payments from homeowners at
 * all — deliberately. Every charge routes through the company's connected
 * account, so their customers' money reaches their bank rather than the
 * platform's, and they own their own payouts, disputes and 1099.
 *
 * Onboarding is hosted by Stripe: bank details, tax IDs and identity documents
 * are collected on Stripe's domain and never touch this application.
 */

interface ConnectStatus {
  connected: boolean;
  account_id?: string;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  details_submitted?: boolean;
  requirements_due?: string[];
  disabled_reason?: string | null;
}

/** Turns Stripe's requirement keys into something a pool company can act on. */
function humanizeRequirement(key: string): string {
  const map: Record<string, string> = {
    "individual.verification.document": "A photo ID for the account owner",
    "company.verification.document": "A business verification document",
    "external_account": "A bank account for payouts",
    "business_profile.url": "Your business website or a description",
    "individual.id_number": "The account owner's SSN or ITIN",
    "company.tax_id": "Your business tax ID (EIN)",
    "tos_acceptance.date": "Accepting Stripe's terms of service",
  };
  if (map[key]) return map[key];
  // Fall back to the raw key made readable rather than hiding it — a vague
  // "more information needed" leaves someone stuck with nothing to act on.
  return key.replace(/[._]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function PaymentsTab() {
  const { isAdmin } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const { data: status, isLoading } = useQuery({
    queryKey: ["connect-status"],
    enabled: isAdmin,
    staleTime: 15 * 1000,
    queryFn: async (): Promise<ConnectStatus> => {
      const { data, error } = await supabase.functions.invoke("connect-onboarding", {
        body: { action: "status" },
      });
      if (error) throw error;
      return data as ConnectStatus;
    },
  });

  // Returning from Stripe's hosted onboarding.
  const connectParam = searchParams.get("connect");
  useEffect(() => {
    if (!connectParam) return;
    if (connectParam === "done") {
      toast({
        title: "Back from Stripe",
        description: "Checking your account status…",
      });
    } else if (connectParam === "refresh") {
      toast({
        title: "Onboarding not finished",
        description: "Your link expired. Start again to pick up where you left off.",
      });
    }
    queryClient.invalidateQueries({ queryKey: ["connect-status"] });
    const next = new URLSearchParams(searchParams);
    next.delete("connect");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectParam]);

  const startOnboarding = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("connect-onboarding", {
        body: { action: "start" },
      });
      if (error) throw error;
      if (!data?.url) throw new Error("Stripe did not return an onboarding link.");
      return data.url as string;
    },
    onSuccess: (url) => {
      window.location.href = url;
    },
    onError: (err) => {
      toast({
        variant: "destructive",
        title: "Could not start setup",
        description: err instanceof Error ? err.message : "Please try again.",
      });
    },
  });

  const openDashboard = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("connect-onboarding", {
        body: { action: "dashboard" },
      });
      if (error) throw error;
      if (!data?.url) throw new Error("Stripe did not return a dashboard link.");
      return data.url as string;
    },
    onSuccess: (url) => openExternal(url),
    onError: (err) => {
      toast({
        variant: "destructive",
        title: "Could not open Stripe",
        description: err instanceof Error ? err.message : "Please try again.",
      });
    },
  });

  if (!isAdmin) {
    return (
      <div className="space-y-2">
        <h2 className="text-xl font-bold text-foreground">Payments</h2>
        <p className="text-sm text-muted-foreground">
          Only the account owner can connect a payment account.
        </p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  const connected = status?.connected === true;
  const live = status?.charges_enabled === true;
  const pending = connected && !live;
  const due = status?.requirements_due ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-foreground">Payments</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Connect your Stripe account so customers can pay invoices and deposits by card.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-base">
                Card payments
                {live ? (
                  <Badge variant="outline" className="border-emerald-500/20 bg-emerald-500/10 text-emerald-600">
                    <CheckCircle2 className="mr-1 h-3 w-3" /> Active
                  </Badge>
                ) : pending ? (
                  <Badge variant="outline" className="border-amber-500/20 bg-amber-500/10 text-amber-600">
                    Verifying
                  </Badge>
                ) : (
                  <Badge variant="outline">Not set up</Badge>
                )}
              </CardTitle>
              <CardDescription className="mt-1">
                {live
                  ? "Payments go straight to your bank account."
                  : pending
                    ? "Stripe is still reviewing your details."
                    : "Takes about five minutes."}
              </CardDescription>
            </div>

            {live && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => openDashboard.mutate()}
                disabled={openDashboard.isPending}
              >
                {openDashboard.isPending
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  : <Landmark className="h-3.5 w-3.5" />}
                Stripe dashboard
                <ExternalLink className="h-3 w-3 opacity-60" />
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {!connected && (
            <>
              <p className="text-sm text-muted-foreground">
                Your customers' payments go directly to your own bank account — we never hold
                your money. Stripe collects your bank and tax details on their own secure site,
                so they never pass through this app.
              </p>
              <Button onClick={() => startOnboarding.mutate()} disabled={startOnboarding.isPending}>
                {startOnboarding.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                <CreditCard className="mr-2 h-4 w-4" />
                Connect with Stripe
              </Button>
            </>
          )}

          {pending && (
            <>
              <p className="flex items-start gap-2 text-sm text-amber-600">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {status?.disabled_reason === "requirements.past_due"
                  ? "Stripe needs a few more details before you can accept payments."
                  : "Stripe is verifying your account. This usually takes a few minutes."}
              </p>

              {due.length > 0 && (
                <div className="rounded-lg border border-border bg-muted/40 p-3">
                  <p className="mb-2 text-xs font-bold uppercase tracking-wider text-foreground">
                    Still needed
                  </p>
                  <ul className="space-y-1">
                    {due.map((r) => (
                      <li key={r} className="flex items-start gap-2 text-xs text-muted-foreground">
                        <span aria-hidden="true" className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-amber-500" />
                        {humanizeRequirement(r)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <Button
                variant="outline"
                onClick={() => startOnboarding.mutate()}
                disabled={startOnboarding.isPending}
              >
                {startOnboarding.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Finish setup on Stripe
              </Button>
            </>
          )}

          {live && (
            <>
              <Separator />
              <div className="grid gap-2 text-sm sm:grid-cols-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  <span className="text-muted-foreground">Accepting card payments</span>
                </div>
                <div className="flex items-center gap-2">
                  {status?.payouts_enabled ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      <span className="text-muted-foreground">Payouts to your bank enabled</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="h-4 w-4 text-amber-600" />
                      <span className="text-muted-foreground">Payouts not enabled yet</span>
                    </>
                  )}
                </div>
              </div>
              {status?.account_id && (
                <p className="text-xs tabular-nums text-muted-foreground">
                  Stripe account {status.account_id}
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        OnePolerApp does not take a percentage of your customer payments. Standard Stripe
        processing fees apply and are billed by Stripe directly.
      </p>
    </div>
  );
}
