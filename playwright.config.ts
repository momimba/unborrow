import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:3000";
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 300_000,
  reporter: "line",
  use: {
    baseURL, browserName: "chromium", headless: true,
    video: "off", trace: "off", screenshot: "off",
    launchOptions: {
      ...(process.env.CLOSE_QUOTE_CHROMIUM ? { executablePath: process.env.CLOSE_QUOTE_CHROMIUM } : {}),
      args: ["--disable-breakpad", "--disable-crash-reporter"],
    },
  },
  webServer: {
    command: "npm run dev",
    url: baseURL,
    reuseExistingServer: true,
    timeout: 90000,
  },
});
