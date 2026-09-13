import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";

// Credentials live in .env.local, which is gitignored. They are never committed
// and never appear in test output — see e2e/fixtures/auth.ts.
loadEnv({ path: ".env.local" });

const PORT = 8080;

export default defineConfig({
  testDir: "./e2e",
  // These tests hit a real Supabase project, so they are not hermetic. Running
  // them serially keeps one spec's fixtures from colliding with another's.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  timeout: 45_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`,
    // Artifacts only for failures — a green run should leave nothing behind.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    actionTimeout: 10_000,
  },

  projects: [
    { name: "chromium", testIgnore: /ios-shell\.spec\.ts/, use: { ...devices["Desktop Chrome"] } },
    // A tech's actual device. Route and visit screens are phone-first, so
    // desktop-only coverage would miss the layout they really use.
    { name: "mobile", testIgnore: /ios-shell\.spec\.ts/, use: { ...devices["Pixel 7"] } },
    // The iOS app shell: WebKit on an iPhone profile, with Capacitor told it is
    // running on iOS (see e2e/ios-shell.spec.ts). Only that spec runs here.
    // One-time setup: `npx playwright install webkit`.
    { name: "ios", testMatch: /ios-shell\.spec\.ts/, use: { ...devices["iPhone 15"] } },
  ],

  // Reuse a dev server if one is already up; otherwise start one.
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "npm run dev",
        url: `http://localhost:${PORT}`,
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
