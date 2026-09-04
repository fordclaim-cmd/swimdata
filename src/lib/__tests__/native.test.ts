import { describe, it, expect, vi, beforeEach } from "vitest";

const cap = vi.hoisted(() => ({ native: false, platform: "web" }));
vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: () => cap.native,
    getPlatform: () => cap.platform,
  },
}));

import { isNative, nativePlatform } from "@/lib/native";

describe("native helpers", () => {
  beforeEach(() => { cap.native = false; cap.platform = "web"; });

  it("reports web when Capacitor is not native", () => {
    expect(isNative()).toBe(false);
    expect(nativePlatform()).toBe("web");
  });

  it("reports ios when Capacitor says native ios", () => {
    cap.native = true; cap.platform = "ios";
    expect(isNative()).toBe(true);
    expect(nativePlatform()).toBe("ios");
  });
});
