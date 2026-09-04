import { describe, it, expect, afterEach } from "vitest";
import { render } from "@testing-library/react";
import TopBannerSlot from "@/components/TopBannerSlot";

const HEIGHT = "offsetHeight";
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, HEIGHT);

function stubHeight(px: number) {
  Object.defineProperty(HTMLElement.prototype, HEIGHT, { configurable: true, get: () => px });
}

describe("TopBannerSlot", () => {
  afterEach(() => {
    if (original) Object.defineProperty(HTMLElement.prototype, HEIGHT, original);
    document.documentElement.style.removeProperty("--top-banner-h");
  });

  it("publishes the slot height as --top-banner-h and clears it on unmount", () => {
    stubHeight(28);
    const { unmount, getByText } = render(<TopBannerSlot><p>banner</p></TopBannerSlot>);
    expect(getByText("banner")).toBeInTheDocument();
    expect(document.documentElement.style.getPropertyValue("--top-banner-h")).toBe("28px");
    unmount();
    expect(document.documentElement.style.getPropertyValue("--top-banner-h")).toBe("");
  });

  it("publishes 0px when nothing renders inside it", () => {
    stubHeight(0);
    render(<TopBannerSlot>{null}</TopBannerSlot>);
    expect(document.documentElement.style.getPropertyValue("--top-banner-h")).toBe("0px");
  });
});
