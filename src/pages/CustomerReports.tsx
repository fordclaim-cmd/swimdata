import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import CustomerReportsTab from "@/components/reports/CustomerReportsTab";
import DraftReportsTab from "@/components/reports/DraftReportsTab";
import { supabase } from "@/integrations/supabase/client";

export default function CustomerReports() {
  const [tab, setTab] = useState<string>("settings");
  const [draftCount, setDraftCount] = useState<number>(0);

  const loadCount = async () => {
    const { count } = await supabase
      .from("customer_report_sends")
      .select("id", { count: "exact", head: true })
      .eq("is_draft", true);
    setDraftCount(count || 0);
  };

  useEffect(() => {
    loadCount();
    const channel = supabase
      .channel("customer_report_drafts")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "customer_report_sends" },
        () => loadCount()
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  return (
    <div className="container max-w-[1400px] mx-auto px-4 py-6">
      <div className="mb-4">
        <h1 className="text-2xl font-bold text-foreground">Customer Reports</h1>
        <p className="text-sm text-muted-foreground">
          Send branded post-visit reports to customers with photos and notes.
        </p>
      </div>
      <Tabs value={tab} onValueChange={setTab} className="w-full">
        <TabsList>
          <TabsTrigger value="settings">Settings & History</TabsTrigger>
          <TabsTrigger value="drafts" className="gap-2">
            Drafts
            {draftCount > 0 && (
              <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-4">
                {draftCount}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="settings" className="mt-4">
          <CustomerReportsTab />
        </TabsContent>
        <TabsContent value="drafts" className="mt-4">
          <DraftReportsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}