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
    const { count, error } = await supabase
      .from("customer_report_sends")
      .select("id", { count: "exact", head: true })
      .eq("is_draft", true);
    // A failed count returns count:null, and `count || 0` turned that into a
    // zero -- which HIDES THE BADGE entirely. "No drafts waiting to be sent"
    // and "we could not find out" looked identical, and the one that is wrong
    // is the one that makes unsent reports invisible. Keep the last known count
    // on screen rather than replacing it with a fabricated zero.
    if (error) {
      console.error("CustomerReports: draft count failed", error);
      return;
    }
    setDraftCount(count || 0);
  };

  // customer_report_sends is not in the supabase_realtime publication, so the
  // postgres_changes subscription that used to sit here could never fire — the
  // badge only ever showed whatever the count was at mount. Drafts are created
  // and sent from this same screen, so re-counting when the tab regains focus
  // (and whenever the user switches tabs below) keeps it honest without
  // publishing another table.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") loadCount(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  // Covers the initial mount as well as every tab switch.
  useEffect(() => { loadCount(); }, [tab]);

  return (
    <div className="container w-full px-4 py-6">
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