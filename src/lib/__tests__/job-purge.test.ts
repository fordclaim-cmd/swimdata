import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/image-compress", () => ({ compressImage: vi.fn() }));

import { photoStorageObjects, photosOfDeletedJobs } from "../job-purge";
import { derivativePaths } from "@/lib/photo-derivatives";

/**
 * JB-11. Delete Forever on a job removed each photo's original file and left
 * its visit_photos row (visit_photos.job_id has no foreign key, so nothing
 * cascades) and both derivative files. The property gallery then showed a
 * broken photo. These pin which photos go with a deleted job, and every stored
 * object a photo has.
 */

describe("photosOfDeletedJobs", () => {
  it("keeps only photos whose job was actually deleted", () => {
    const photos = [
      { id: "p1", job_id: "gone" },
      { id: "p2", job_id: "refused" },
      { id: "p3", job_id: null },
      { id: "p4", job_id: "gone" },
    ];
    expect(photosOfDeletedJobs(photos, new Set(["gone"])).map((p) => p.id)).toEqual(["p1", "p4"]);
  });
});

describe("photoStorageObjects", () => {
  it("names the original and both derivatives, which hang off the first folder", () => {
    // The production shape: location-photos/<company>/<property>/<id>.jpg,
    // with the ladder at location-photos/<company>/d320|d1200/<id>.jpg.
    const objects = photoStorageObjects("location-photos/c1/p1/abc.jpg");
    expect(objects).toEqual([
      "location-photos/c1/p1/abc.jpg",
      "location-photos/c1/d320/abc.jpg",
      "location-photos/c1/d1200/abc.jpg",
    ]);
    expect(objects).not.toContain("location-photos/c1/p1/d320/abc.jpg");
  });

  it("handles a legacy row with one folder", () => {
    expect(photoStorageObjects("location-photos/p1/abc.jpg")).toEqual([
      "location-photos/p1/abc.jpg",
      "location-photos/p1/d320/abc.jpg",
      "location-photos/p1/d1200/abc.jpg",
    ]);
  });

  it("returns anything else as it is", () => {
    expect(photoStorageObjects("location-photos/abc.jpg")).toEqual(["location-photos/abc.jpg"]);
    const url = "https://x.supabase.co/storage/v1/object/public/location-photos/p1/abc.jpg";
    expect(photoStorageObjects(url)).toEqual([url]);
    expect(photoStorageObjects("quote-images/c1/x.png")).toEqual(["quote-images/c1/x.png"]);
  });

  it("addresses the derivatives exactly where the upload ladder puts them", () => {
    const ladder = derivativePaths("c1", "abc");
    const objects = photoStorageObjects("location-photos/c1/p1/abc.jpg");
    expect(objects).toContain(ladder.thumb);
    expect(objects).toContain(ladder.web);
  });
});
