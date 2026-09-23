/**
 * The row uploadLocationPhoto writes to visit_photos.
 *
 * A photo taken from a work order's Photos card was stored with no work order
 * (UploadLocationPhotoOpts had no field for one) and, because RequestDetail
 * passed a property id it read from a column work_orders does not have, with no
 * property either. The card reads by work order, so it could never show a photo
 * it had just uploaded. These cases pin both ids onto the written row, and pin
 * that every other caller still writes an explicit null.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Array<{ table: string; row: Record<string, unknown> }>,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: async () => ({ error: null }),
        remove: async () => ({ error: null }),
      }),
    },
    from: (table: string) => ({
      upsert: (row: Record<string, unknown>) => {
        h.rows.push({ table, row });
        return {
          select: () => ({
            maybeSingle: async () => ({ data: { id: row.id }, error: null }),
          }),
        };
      },
    }),
  },
}));

vi.mock("@/lib/image-compress", () => ({
  compressImage: async (b: Blob) => b,
  captureGeotag: async () => null,
}));
vi.mock("@/lib/exif", () => ({ injectExif: async (b: Blob) => b }));
vi.mock("@/lib/photo-derivatives", () => ({ generateAndUploadDerivatives: async () => ({ ready: true }) }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("@/lib/upload-conditions", () => ({
  getUploadConditions: () => ({ allowed: true, online: true, reason: null }),
}));
vi.mock("@/lib/photo-hash", () => ({
  sha256Hex: async () => "h",
  findDuplicatePhoto: async () => null,
  isDuplicatePhotoError: () => false,
}));

import { uploadLocationPhoto } from "@/lib/upload-location-photo";

const photo = (): File => new File(["x"], "a.jpg", { type: "image/jpeg" });

beforeEach(() => {
  h.rows.length = 0;
});

describe("uploadLocationPhoto's visit_photos row", () => {
  it("records the work order and the property a work order photo was taken on", async () => {
    const result = await uploadLocationPhoto(photo(), {
      locationId: "prop-1",
      uploadedBy: "u-1",
      companyId: "co-1",
      workOrderId: "wo-1",
      photoId: "p-1",
      geo: null,
    });

    expect(result?.rowId).toBe("p-1");
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].table).toBe("visit_photos");
    expect(h.rows[0].row).toMatchObject({ id: "p-1", property_id: "prop-1", work_order_id: "wo-1" });
  });

  it("writes no work order for a photo taken anywhere else", async () => {
    await uploadLocationPhoto(photo(), {
      locationId: "prop-1",
      uploadedBy: "u-1",
      companyId: "co-1",
      photoId: "p-2",
      geo: null,
    });

    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].row.work_order_id).toBeNull();
    expect(h.rows[0].row.property_id).toBe("prop-1");
  });
});
