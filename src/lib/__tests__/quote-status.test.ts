import { describe, expect, it } from "vitest";
import { Constants } from "@/integrations/supabase/types";
import { QUOTE_STATUS_DISPLAY, quoteStatusDisplay } from "@/lib/quote-status";

/**
 * QT-12. The quote page kept its own status map, which had no `viewed` or
 * `declined` and fell back to Draft, so a quote the homeowner had opened or
 * turned down was badged as never sent. The list page had already fixed the
 * same fallback on its own copy. Both pages now read one map keyed on the enum.
 */
describe("quoteStatusDisplay", () => {
  it("gives every quote_status value its own label", () => {
    const labels = Constants.public.Enums.quote_status.map((s) => quoteStatusDisplay(s).label);
    expect(labels.every((l) => l.length > 0)).toBe(true);
    expect(Object.keys(QUOTE_STATUS_DISPLAY).sort()).toEqual([...Constants.public.Enums.quote_status].sort());
  });

  it("labels a viewed quote Viewed and a declined one Declined", () => {
    expect(quoteStatusDisplay("viewed")).toEqual({ label: "Viewed", tone: "info" });
    expect(quoteStatusDisplay("declined")).toEqual({ label: "Declined", tone: "destructive" });
    expect(quoteStatusDisplay("sent").label).toBe("Awaiting response");
    expect(quoteStatusDisplay("expired").label).toBe("Archived");
  });

  it("calls only a draft a Draft", () => {
    const drafts = Constants.public.Enums.quote_status.filter((s) => quoteStatusDisplay(s).label === "Draft");
    expect(drafts).toEqual(["draft"]);
  });

  it("does not badge a status it does not know as Draft", () => {
    expect(quoteStatusDisplay("changes_requested")).toEqual({ label: "Changes requested", tone: "neutral" });
    expect(quoteStatusDisplay(null)).toEqual({ label: "Unknown", tone: "neutral" });
    expect(quoteStatusDisplay(undefined).label).not.toBe("Draft");
    // An inherited property name is not a status either.
    expect(quoteStatusDisplay("toString")).toEqual({ label: "ToString", tone: "neutral" });
  });
});
