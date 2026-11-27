import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

// The same flow against a real engine started from this worktree on 8031 (see README).
export default defineConfig({
  ...base,
  testMatch: /flow\.spec\.ts/,
  projects: [{ name: "live-desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: "npm run start -- --port 3211",
    url: "http://127.0.0.1:3211",
    reuseExistingServer: false,
    timeout: 60000,
    env: { ENGINE_URL: "http://127.0.0.1:8031" },
  },
});
