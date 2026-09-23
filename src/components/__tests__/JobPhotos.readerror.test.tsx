/**
 * JB-24. The job gallery bound only `data` from its read, so a failed read
 * rendered "No photos yet." and staff concluded no photos had been taken. A
 * failed read now says so and offers Retry; an empty read still says there
 * are no photos.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const state = vi.hoisted(() => ({
  result: { data: [] as unknown[] | null, error: null as { message: string } | null },
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "order"]) builder[m] = () => builder;
  builder.then = (onFulfilled: (r: unknown) => unknown) => Promise.resolve(state.result).then(onFulfilled);
  return { supabase: { from: () => builder } };
});
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "user-1" }, companyId: "co-1" }) }));
vi.mock("@/lib/storage-utils", () => ({ getSignedUrl: async () => null }));
vi.mock("@/lib/upload-location-photo", () => ({ uploadLocationPhoto: vi.fn() }));
vi.mock("@/lib/photo-outbox", () => ({ uploadPhotoWithOutbox: vi.fn() }));
vi.mock("@/lib/image-compress", () => ({ captureGeotag: async () => null }));
vi.mock("@/lib/db-errors", () => ({ reportDbError: () => "Something went wrong." }));

import { JobPhotos } from "@/components/JobPhotos";

function renderPhotos() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <JobPhotos jobId="job-1" locationId={null} />
    </QueryClientProvider>,
  );
}

describe("JobPhotos gallery read", () => {
  beforeEach(() => {
    state.result = { data: [], error: null };
  });

  it("a failed read says it could not load, with Retry, and never 'No photos yet.'", async () => {
    state.result = { data: null, error: { message: "boom" } };
    renderPhotos();
    await waitFor(() => expect(screen.getByText("Couldn't load photos")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText("No photos yet.")).toBeNull();
  });

  it("an empty read still says there are no photos", async () => {
    renderPhotos();
    await waitFor(() => expect(screen.getByText("No photos yet.")).toBeInTheDocument());
    expect(screen.queryByText("Couldn't load photos")).toBeNull();
  });
});
