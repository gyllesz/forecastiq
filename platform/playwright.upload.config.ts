import { defineConfig, devices } from "@playwright/test";

// The Upload step against a real engine (default 8032) through a dev server on 3302.
export default defineConfig({
  testDir: "tests",
  testMatch: /upload\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  timeout: 180000,
  expect: { timeout: 60000 },
  reporter: [["list"]],
  use: { baseURL: "http://127.0.0.1:3302", reducedMotion: "reduce" },
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: "npx next dev --hostname 127.0.0.1 --port 3302",
    url: "http://127.0.0.1:3302/verify-upload",
    reuseExistingServer: true,
    timeout: 120000,
    env: { ENGINE_URL: process.env.ENGINE_URL ?? "http://127.0.0.1:8032" },
  },
});
