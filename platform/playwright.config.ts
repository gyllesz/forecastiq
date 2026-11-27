import { defineConfig, devices } from "@playwright/test";

// Adapted from dashboard-next: production server on 3211, plus the contract-shaped fixture
// engine on 8211 so every test sees the same real-data responses.
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90000,
  expect: { timeout: 20000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3211",
    trace: "retain-on-failure",
    reducedMotion: "reduce",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "phone", use: { ...devices["Desktop Chrome"], viewport: { width: 393, height: 852 }, hasTouch: true } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 393, height: 852 } } },
  ],
  webServer: [
    {
      command: "npx tsx tests/fixture-engine.ts 8211",
      url: "http://127.0.0.1:8211/health",
      reuseExistingServer: false,
      timeout: 30000,
    },
    {
      command: "npm run start -- --port 3211",
      url: "http://127.0.0.1:3211",
      reuseExistingServer: false,
      timeout: 60000,
      env: { ENGINE_URL: "http://127.0.0.1:8211" },
    },
  ],
});
