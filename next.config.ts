import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
  outputFileTracingExcludes: { "/*": ["./.local/**/*"] },
  serverExternalPackages: ["@stellar/stellar-sdk"],
  // Ship the existing styles with the document so a cold visit does not
  // wait on three separate stylesheets before the desk scripts can start.
  experimental: { serverComponentsHmrCache: false, inlineCss: true },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    }, ...["/request/:path*", "/api/dealer/:path*", "/wallet-check", "/api/wallet-check"].map(source => ({
      source,
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Cache-Control", value: "private, no-store" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
      ],
    }))];
  },
};
export default config;
