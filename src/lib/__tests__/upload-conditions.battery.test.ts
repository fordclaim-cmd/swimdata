import { describe, it, expect, vi, beforeEach } from "vitest";

const device = vi.hoisted(() => ({ level: -1 as number, charging: false }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios" } }));
vi.mock("@capacitor/device", () => ({
  Device: { getBatteryInfo: async () => ({ batteryLevel: device.level, isCharging: device.charging }) },
}));
vi.mock("@capacitor/network", () => ({
  Network: {
    getStatus: async () => ({ connected: true, connectionType: "wifi" }),
    addListener: async () => ({ remove: () => {} }),
  },
}));

import { refreshUploadConditions, setUploadPrefs } from "@/lib/upload-conditions";

describe("upload conditions and the battery gate", () => {
  beforeEach(() => {
    setUploadPrefs({ pauseOnLowPower: true, wifiOnly: false });
    device.charging = false;
  });

  it("does not pause when the battery level is unknown (-1)", async () => {
    device.level = -1;
    const c = await refreshUploadConditions();
    expect(c.batteryLevel).toBeNull();
    expect(c.lowPower).toBe(false);
    expect(c.reason).toBeNull();
    expect(c.allowed).toBe(true);
  });

  it("still pauses on a genuinely low, unplugged battery", async () => {
    device.level = 0.1;
    const c = await refreshUploadConditions();
    expect(c.lowPower).toBe(true);
    expect(c.reason).toBe("low-power");
    expect(c.allowed).toBe(false);
  });
});
