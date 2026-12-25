import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

const baseURL = "http://localhost:3220";
export default defineConfig({
  ...base, testMatch: "**/local-review.spec.ts", outputDir: "test-results/local-review",
  use: { ...base.use, baseURL, serviceWorkers: "block", actionTimeout: 10000 },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
  webServer: {
    command: "npm run dev -- --port 3220", url: baseURL + "/sandbox",
    reuseExistingServer: true, timeout: 90000, env: { NEXT_TELEMETRY_DISABLED: "1" },
  },
});
