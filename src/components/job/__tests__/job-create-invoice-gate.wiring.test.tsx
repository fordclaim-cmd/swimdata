import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import JobOverviewHeader from "@/components/job/JobOverviewHeader";

/**
 * JB-22. /invoices/new admits owners and dispatchers only, but the job page
 * offered Create Invoice to every role, so a technician who tapped it was
 * bounced to /home. Every entry point on the job page now follows
 * canCreateInvoice, which copies InvoiceCreate's rule.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.resolve(HERE, "../../../..", rel), "utf8");

function renderHeader(canCreateInvoice: boolean) {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <JobOverviewHeader
          jobId="job-1"
          jobNumber={12}
          title="Pump repair"
          status="scheduled"
          statusLabel="Scheduled"
          derivedStatusLabel={null}
          jobTypeLabel="One-off"
          endDate={null}
          completedAt={null}
          billingFrequencyLabel="On completion"
          client={{
            id: "c-1",
            name: "Pat Doe",
            businessName: null,
            isCommercial: false,
            status: "active",
            phone: null,
            email: null,
            autopayEnabled: null,
          }}
          property={{ id: null, name: null, address: null, city: null, state: null, zip: null }}
          salesperson={null}
          quote={null}
          canEdit={false}
          trashed={false}
          canCreateInvoice={canCreateInvoice}
          updating={false}
          savingTitle={false}
          railCollapsed={false}
          moreActions={[]}
          onStatusChange={() => {}}
          onTitleSave={() => {}}
          onToggleRail={() => {}}
          onOpenHistory={() => {}}
          onMoreAction={() => {}}
          onCreateInvoice={() => {}}
        />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

describe("Create Invoice on the job page", () => {
  it("the header withholds it from roles that cannot open /invoices/new", () => {
    renderHeader(false);
    expect(screen.queryByRole("button", { name: /create invoice/i })).toBeNull();
  });

  it("the header offers it to owners and dispatchers", () => {
    renderHeader(true);
    expect(screen.getByRole("button", { name: /create invoice/i })).toBeInTheDocument();
  });

  it("the Billing card's empty state only offers Create when allowed", () => {
    const src = read("src/components/job/JobScheduleBilling.tsx");
    expect(src).toMatch(/\{canCreateInvoice && \(\s*<Button size="sm" className="mt-3" onClick=\{onCreateInvoice\}>/);
  });

  it("the job page passes the rule to both cards and guards both bottom-bar entries", () => {
    const src = read("src/pages/JobDetail.tsx");
    expect(src).toContain("const canCreateInvoice = canManage;");
    expect(src.match(/canCreateInvoice=\{canCreateInvoice\}/g)?.length).toBe(2);
    expect(src).toMatch(/\) : canCreateInvoice \? \(\s*<Button[^>]*\s*className="flex-1 h-11 gap-2 text-sm font-semibold"\s*onClick=\{goToInvoiceCreate\}/);
    expect(src).toMatch(
      /\{!trashed && canCreateInvoice && \(\s*<DropdownMenuItem onClick=\{goToInvoiceCreate\}>Create Invoice<\/DropdownMenuItem>/,
    );
    expect(src).toMatch(/const goToInvoiceCreate = \(\) => \{[\s\S]{0,400}if \(!canCreateInvoice\)/);
  });
});
