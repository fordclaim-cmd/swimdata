import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Handshake, X } from "lucide-react";

export interface PartnerReferralValue {
  partner_company_id: string | null;
  rev_share_type: "flat" | "percent" | null;
  rev_share_value: number | null;
}

interface Props {
  value: PartnerReferralValue;
  onChange: (next: PartnerReferralValue) => void;
  className?: string;
}

/**
 * Compact admin-only widget to tag a Quote/Job/Invoice as referred by a partner company.
 * Pulls active partners and lets the admin override the default rev-share per record.
 */
export default function PartnerReferralSelector({ value, onChange, className }: Props) {
  const { isAdmin, isManager } = useAuth();
  const [showOverride, setShowOverride] = useState(
    value.rev_share_type !== null && value.rev_share_value !== null
  );

  const { data: partners = [] } = useQuery({
    queryKey: ["partner-companies-active"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("partner_companies")
        .select("id, name, default_rev_share_type, default_rev_share_value")
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return data as Array<{
        id: string;
        name: string;
        default_rev_share_type: "flat" | "percent";
        default_rev_share_value: number;
      }>;
    },
    enabled: isAdmin || isManager,
    staleTime: 1000 * 60 * 5,
  });

  // Hide widget entirely if the user can't manage partners or there are none
  if ((!isAdmin && !isManager) || partners.length === 0) return null;

  const selected = partners.find((p) => p.id === value.partner_company_id);
  const effectiveType = value.rev_share_type ?? selected?.default_rev_share_type ?? "percent";
  const effectiveValue =
    value.rev_share_value ?? selected?.default_rev_share_value ?? 0;

  const clear = () => {
    onChange({ partner_company_id: null, rev_share_type: null, rev_share_value: null });
    setShowOverride(false);
  };

  return (
    <div className={`bg-card rounded-xl border border-border border-dashed p-6 md:p-8 space-y-4 ${className || ""}`}>
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-extrabold text-foreground flex items-center gap-2">
          <Handshake className="h-5 w-5 text-primary" />
          Referring Partner
        </h2>
        {value.partner_company_id && (
          <Button variant="ghost" size="sm" onClick={clear} className="text-muted-foreground">
            <X className="h-4 w-4 mr-1" /> Clear
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Optional. Tag this record to a partner company to track rev-share earnings.
      </p>

      <div>
        <Label className="text-xs text-muted-foreground">Partner company</Label>
        <Select
          value={value.partner_company_id || "none"}
          onValueChange={(v) => {
            if (v === "none") {
              clear();
            } else {
              onChange({
                partner_company_id: v,
                rev_share_type: null,
                rev_share_value: null,
              });
              setShowOverride(false);
            }
          }}
        >
          <SelectTrigger className="mt-1 h-11">
            <SelectValue placeholder="No partner" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">— No partner —</SelectItem>
            {partners.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name} (default:{" "}
                {p.default_rev_share_type === "percent"
                  ? `${p.default_rev_share_value}%`
                  : `$${Number(p.default_rev_share_value).toFixed(2)} flat`}
                )
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {value.partner_company_id && (
        <div className="space-y-3">
          {!showOverride ? (
            <Button variant="outline" size="sm" onClick={() => setShowOverride(true)}>
              Override default rev-share
            </Button>
          ) : (
            <div className="grid grid-cols-2 gap-3 items-end">
              <div>
                <Label className="text-xs text-muted-foreground">Type</Label>
                <Select
                  value={effectiveType}
                  onValueChange={(v: "percent" | "flat") =>
                    onChange({
                      ...value,
                      rev_share_type: v,
                      rev_share_value: effectiveValue,
                    })
                  }
                >
                  <SelectTrigger className="mt-1 h-11">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="percent">% of invoice paid</SelectItem>
                    <SelectItem value="flat">Flat $ per job</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs text-muted-foreground">
                  {effectiveType === "percent" ? "Percent" : "Dollar amount"}
                </Label>
                <Input
                  type="number"
                  step="0.01"
                  className="mt-1 h-11"
                  value={effectiveValue}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      rev_share_type: effectiveType,
                      rev_share_value: Number(e.target.value) || 0,
                    })
                  }
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
