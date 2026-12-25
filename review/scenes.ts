// A screen is valid only on its own demo route. Never reinterpret an arbitrary
// request, transaction pointer or real quote URL as a local fixture.
export const requestId = "a".repeat(48);
export const dealerPath = "/request/" + requestId;
export const rfqHash = "ad5f8a27b491e7f57be2982df263696c842fc1f3abddfe50cd807e3e632a2914";
export const directHash = "03f59e78e2e0d2eb71a72dd8f60dd016de95e5c539d4dbcef2fc9bb0a14fb150";
export const sandboxHash = "cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df";

export const desk = {
  "01a": "Disconnected", "01b": "Wallet picker", "02a": "Your position", "02b": "Position details",
  "03a": "Filled limits", "04a": "Signing preview", "04b": "Open request", "04c": "Wallet menu",
  partial: "Missing fee", stale: "Stale snapshot", expired: "Expired snapshot", blocked: "Withdrawal blocked",
  dealer: "Dealer invitations", direct: "Direct quote", "direct-borrower": "Direct borrower",
  "direct-connected": "Direct borrower connected", "direct-faucet": "Direct dealer connected",
};
export const dealer = {
  "05a": "Open invitation", "05b": "Request details", "05c": "Your offer",
  "06a": "First offer", "06b": "First simulation", "06c": "Second offer", "06d": "Second simulation",
  decline: "Decline request", "decline-recorded": "Decline recorded", recorded: "Offer recorded",
  short: "Insufficient balance", "no-line": "No USDC trustline", denied: "Permissions unavailable",
  "dealer-unknown": "Response unconfirmed",
};
export const owner = {
  "07a": "Responses received", "07b": "Waiting for accrual", "07c": "Compare offers",
  "08a": "Review close", "08b": "Transaction details", "09a": "Archived result with demo details",
  "09b": "Demo balance observations", "09c": "Demo comparison",
  "close-active": "Sign and submit close",
  pending: "Submission pending", unknown: "Status unknown", failed: "Close failed",
  mixed: "One offer waiting", unavailable: "Could not verify offer",
  "over-limit": "Over budget", declined: "Only declines", none: "No responses",
};
export const receipt = { "09d": "Saved RFQ receipt", "09e": "Before and after", "09f": "Verification" };
export const direct = {
  "10a": "Direct desk", "10b": "Sample borrower", "10c": "Dealer draft", "10d": "Review quote",
  "10e": "Check debt", "10f": "Settled quote", "10g": "Direct receipt",
};
export const previews = {
  "/sandbox?preview=running": "Sandbox running",
  "/sandbox?preview=review": "Sandbox offers",
  "/sandbox?preview=confirming": "Sandbox confirming",
  "/sandbox?preview=pending": "Sandbox pending",
  "/sandbox?preview=verifying": "Sandbox verifying",
  "/sandbox?preview=settled": "Sandbox result",
  "/quote/preview-ready": "Quote review", "/quote/preview-settled": "Settled quote",
  ["/receipt/" + sandboxHash + "?source=saved_archive&from=preview"]: "Sandbox receipt",
};
export const groups = [
  ["Quote Desk", desk], ["Dealer", dealer], ["Borrower", owner],
  ["RFQ archive", receipt], ["Direct quote", direct], ["Read-only previews", previews],
] as const;
export const walkthrough = groups.flatMap(([, screens]) => Object.keys(screens)).filter(key => /^\d/.test(key));

export function route(key: string) {
  if (Object.hasOwn(previews, key)) return key;
  if (Object.hasOwn(dealer, key)) return dealerPath + "?screen=" + key;
  if (Object.hasOwn(receipt, key) || key === "10g") {
    return "/receipt/" + (key === "10g" ? directHash : rfqHash) + "?source=saved_archive&screen=" + key;
  }
  if (Object.hasOwn(direct, key) || key.startsWith("direct")) {
    const id = key === "10f" ? "preview-direct-settled" : ["10d", "10e"].includes(key) ? "preview-direct" : "direct";
    return "/quote/" + id + "?screen=" + key;
  }
  return "/?screen=" + key + "#quote-desk";
}

export function reviewScene({ hostname, pathname, search }: Location | URL) {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) return;
  if (Object.hasOwn(previews, pathname + search)) return pathname + search;
  if (!search && pathname === "/quote/preview-direct") return "10d";
  if (!search && pathname === "/quote/preview-direct-settled") return "10f";
  if (!search && pathname === dealerPath) return "05a";
  const params = new URLSearchParams(search);
  const screens = params.getAll("screen");
  if (screens.length !== 1 || params.has("tx")) return;
  const key = screens[0];
  if (!groups.some(([, screens]) => Object.hasOwn(screens, key)) || key.startsWith("/")) return;
  const target = new URL(route(key), "http://localhost");
  if (pathname === target.pathname && params.get("source") === target.searchParams.get("source")) return key;
}
