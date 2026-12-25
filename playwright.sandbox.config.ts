import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

const publicURL = process.env.CLOSE_QUOTE_PUBLIC_URL;
if (publicURL && publicURL !== "https://close-quote-testnet.vercel.app")
  throw new Error("Unrecognized public Testnet origin.");
const baseURL = publicURL || "http://127.0.0.1:3102";

export default defineConfig({
  ...config,
  testMatch: "**/sandbox.spec.ts",
  outputDir: "test-results/sandbox",
  use: { ...config.use, baseURL },
  webServer: publicURL ? undefined : {
    command: "npm run start -- --port 3102", url: baseURL, reuseExistingServer: false,
  },
});
