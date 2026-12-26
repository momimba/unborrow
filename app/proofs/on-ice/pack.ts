// This summary has its own identity, separate from the historical rehearsal.
export const pack = {
  filename: "on-ice-summary-v1.zip",
  bytes: 18295,
  sha256: "13a73d30122b351365a776a12cfca57a05cef72e91453165c73a0ade33892ab8",
  commands: [
    "shasum -a 256 -c SHA256SUMS",
    "node --permission --allow-fs-read=. verify.mjs",
  ],
} as const;
