/**
 * The lightbox's whole toolbar used to sit behind `media_type === "photo"`,
 * and it is the only place Download and Delete are offered. A video on a job
 * could be watched but never saved or removed, although downloadPhoto already
 * had a video branch and the soft delete works for any media. Rotate and zoom
 * are image-only and stay that way.
 *
 * The inspector's "New Task" only showed a toast and wrote nothing, under a
 * fixed "No tasks attached to this photo." Nothing links a task to a photo,
 * so the placeholder section is gone.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/integrations/supabase/client", () => {
  const api: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "is", "order", "limit", "delete", "update", "insert"]) api[m] = () => api;
  api.then = (onFulfilled: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(onFulfilled);
  const channel = { on: () => channel, subscribe: () => channel };
  return {
    supabase: {
      from: () => api,
      channel: () => channel,
      removeChannel: () => {},
    },
  };
});

vi.mock("@/lib/storage-utils", () => ({
  getSignedUrl: vi.fn().mockResolvedValue(null),
  removeStoredPaths: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "U1" } }),
}));

import { PhotoLightbox, type LightboxPhoto } from "@/components/PhotoLightbox";

function item(media_type: "photo" | "video"): LightboxPhoto {
  return {
    id: `P-${media_type}`,
    photo_url: `company/job/${media_type === "video" ? "clip.mp4" : "shot.jpg"}`,
    caption: null,
    category: null,
    created_at: "2026-09-20T12:00:00.000Z",
    uploaded_by: "U1",
    media_type,
  };
}

function renderLightbox(media: "photo" | "video") {
  return render(
    <PhotoLightbox
      photos={[item(media)]}
      index={0}
      onIndexChange={() => {}}
      onClose={() => {}}
      uploaderName="Pat Tech"
      uploaderInitials="PT"
      videoUrl={media === "video" ? "https://example.test/clip.mp4" : undefined}
    />,
  );
}

describe("PhotoLightbox toolbar", () => {
  it("offers Download and Delete for a video, without the image-only rotate", async () => {
    renderLightbox("video");
    expect(await screen.findByRole("button", { name: "Download" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fullscreen" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rotate left" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
  });

  it("keeps rotate, Download and Delete for a photo", async () => {
    renderLightbox("photo");
    expect(await screen.findByRole("button", { name: "Rotate left" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
  });

  it("no longer offers a New Task that creates nothing", async () => {
    renderLightbox("photo");
    await screen.findByRole("button", { name: "Download" });
    expect(screen.queryByRole("button", { name: /New Task/ })).toBeNull();
    expect(screen.queryByText("No tasks attached to this photo.")).toBeNull();
  });
});
