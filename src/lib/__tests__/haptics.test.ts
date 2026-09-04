import { describe, it, expect, vi, beforeEach } from "vitest";

const native = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/native", () => ({ isNative: () => native.on, nativePlatform: () => (native.on ? "ios" : "web") }));
const impact = vi.fn(async () => {});
vi.mock("@capacitor/haptics", () => ({
  Haptics: { impact },
  ImpactStyle: { Light: "LIGHT", Medium: "MEDIUM" },
}));

import { hapticLight, hapticMedium } from "@/lib/haptics";

describe("haptics", () => {
  beforeEach(() => { native.on = false; impact.mockClear(); });

  it("is a no-op on the web", async () => {
    hapticLight(); hapticMedium();
    await Promise.resolve();
    expect(impact).not.toHaveBeenCalled();
  });

  it("fires light and medium impacts on native", async () => {
    native.on = true;
    hapticLight();
    hapticMedium();
    await new Promise((r) => setTimeout(r, 0));
    expect(impact).toHaveBeenCalledWith({ style: "LIGHT" });
    expect(impact).toHaveBeenCalledWith({ style: "MEDIUM" });
  });

  it("swallows plugin errors", async () => {
    native.on = true;
    impact.mockRejectedValueOnce(new Error("no haptics engine"));
    expect(() => hapticLight()).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });
});
