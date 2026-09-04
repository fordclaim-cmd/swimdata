import { describe, it, expect, vi, beforeEach } from "vitest";

const native = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/native", () => ({ isNative: () => native.on, nativePlatform: () => (native.on ? "ios" : "web") }));
const browserOpen = vi.fn(async () => {});
vi.mock("@capacitor/browser", () => ({ Browser: { open: browserOpen } }));

import { openExternal } from "@/lib/open-external";

describe("openExternal", () => {
  beforeEach(() => { native.on = false; browserOpen.mockClear(); });

  it("opens a new tab on the web", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openExternal("https://example.com/receipt");
    expect(open).toHaveBeenCalledWith("https://example.com/receipt", "_blank", "noopener,noreferrer");
    expect(browserOpen).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("opens the in-app browser on native", async () => {
    native.on = true;
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openExternal("https://example.com/receipt");
    await new Promise((r) => setTimeout(r, 0));
    expect(browserOpen).toHaveBeenCalledWith({ url: "https://example.com/receipt" });
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("falls back to window.open when the in-app browser fails on native", async () => {
    native.on = true;
    browserOpen.mockRejectedValueOnce(new Error("plugin unavailable"));
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openExternal("https://example.com/receipt");
    await new Promise((r) => setTimeout(r, 0));
    expect(browserOpen).toHaveBeenCalledWith({ url: "https://example.com/receipt" });
    expect(open).toHaveBeenCalledWith("https://example.com/receipt", "_blank", "noopener,noreferrer");
    open.mockRestore();
  });
});
