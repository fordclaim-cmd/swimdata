import "@testing-library/jest-dom";
import { vi } from "vitest";

// The app's Supabase client (src/integrations/supabase/client.ts) is constructed
// at IMPORT time from VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY. Locally
// .env.local supplies them; CI has no env file, so every unit test that
// transitively imports the client -- four pure-helper suites do -- died at
// module load with "supabaseUrl is required", on every push since 2026-08-28,
// while the same suites were green on every developer machine.
//
// Unit tests must never reach a real project. When the URL is unset it is
// stubbed to a CLOSED local port, not to the real one: a test that forgets to
// mock the client then fails with a refused connection instead of touching
// data. A developer machine with .env.local is left exactly as it was.
if (!import.meta.env.VITE_SUPABASE_URL) vi.stubEnv("VITE_SUPABASE_URL", "http://127.0.0.1:54329");
if (!import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "test-publishable-key");

// Radix / cmdk need these APIs that jsdom does not implement.
if (!(globalThis as any).ResizeObserver) {
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
if (!(Element.prototype as any).hasPointerCapture) {
  (Element.prototype as any).hasPointerCapture = () => false;
  (Element.prototype as any).setPointerCapture = () => {};
  (Element.prototype as any).releasePointerCapture = () => {};
}
if (!(globalThis as any).requestAnimationFrame) {
  (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) =>
    setTimeout(() => cb(Date.now()), 0) as unknown as number;
  (globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
}

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});
