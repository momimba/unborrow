import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

// Local only, with no live funding or settlement entry points. The existing
// layout helpers also consult this switch outside Playwright's own settings.
process.env.CLOSE_QUOTE_SCREENSHOT_DIR = "";
const baseURL = "http://127.0.0.1:3219";
export default defineConfig({
  ...config,
  testIgnore: ["**/settlement.spec.ts", "**/sandbox.spec.ts", "**/visual.spec.ts"],
  outputDir: "test-results/exit",
  use: { ...config.use, baseURL },
  webServer: {
    command: "npm run dev -- --port 3219", url: baseURL, reuseExistingServer: false, timeout: 90000,
    env: { NEXT_TELEMETRY_DISABLED: "1", SANDBOX_WORKER_REPLAY: "1",
      EXIT_TESTNET_SUBMISSION: "disabled", SANDBOX_GLOBAL_DAILY_LIMIT: "0", SANDBOX_WARM_DAILY_LIMIT: "0",
      SANDBOX_POOL_AFTER: "0", NEXT_PUBLIC_UNBORROW_VM: "0",
      BLOB_READ_WRITE_TOKEN: "", BLOB_STORE_ID: "", VERCEL_OIDC_TOKEN: "" },
  },
});
