import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

const publicURL = process.env.CLOSE_QUOTE_PUBLIC_URL;
const baseURL = publicURL || "http://127.0.0.1:3100";

export default defineConfig({
  ...config,
  testMatch: ["**/visual.spec.ts", "**/receipts.spec.ts"],
  outputDir: "test-results/visual",
  use: { ...config.use, baseURL },
  webServer: publicURL ? undefined : {
    command: "npm run start -- --port 3100", url: baseURL, reuseExistingServer: false,
    // The production receipt must still verify when quote storage is unavailable.
    env: {
      VERCEL: "1", VERCEL_PROJECT_PRODUCTION_URL: "127.0.0.1:3100",
      BLOB_READ_WRITE_TOKEN: "", BLOB_STORE_ID: "", VERCEL_OIDC_TOKEN: "",
    },
  },
});
