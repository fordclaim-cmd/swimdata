import { describe, it, expect } from "vitest";
import { isChunkLoadError } from "./error-reporting";

describe("isChunkLoadError", () => {
  it("detects vite dynamic import failures", () => {
    expect(isChunkLoadError(new Error("Failed to fetch dynamically imported module: /assets/x.js"))).toBe(true);
    expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
  });

  it("does not treat real app crashes as offline chunk failures", () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false);
    expect(isChunkLoadError(new Error("Rendered more hooks than during the previous render."))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});