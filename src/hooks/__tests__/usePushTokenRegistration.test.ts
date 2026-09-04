import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";

const native = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/native", () => ({ isNative: () => native.on, nativePlatform: () => "ios" }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => native.on, getPlatform: () => "ios" } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn() } }));

const requestPermissions = vi.fn(async () => ({ receive: "granted" }));
vi.mock("@capacitor/push-notifications", () => ({
  PushNotifications: {
    requestPermissions,
    register: vi.fn(async () => {}),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}));

import { usePushTokenRegistration } from "@/hooks/usePushTokenRegistration";

describe("usePushTokenRegistration", () => {
  beforeEach(() => { requestPermissions.mockClear(); vi.unstubAllEnvs(); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("does nothing when VITE_PUSH_ENABLED is unset", async () => {
    renderHook(() => usePushTokenRegistration());
    await new Promise((r) => setTimeout(r, 0));
    expect(requestPermissions).not.toHaveBeenCalled();
  });

  it("asks for permission when VITE_PUSH_ENABLED is true", async () => {
    vi.stubEnv("VITE_PUSH_ENABLED", "true");
    renderHook(() => usePushTokenRegistration());
    await new Promise((r) => setTimeout(r, 0));
    expect(requestPermissions).toHaveBeenCalledTimes(1);
  });
});
