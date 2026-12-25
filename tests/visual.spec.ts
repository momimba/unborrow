import { expect, test, type Page } from "@playwright/test";
import { capture } from "./check-layout";
import { checkReceipt } from "./receipt-ui";
import { deploymentEntries } from "./deployment-fixture";
import { NETWORK, RPC_URL } from "../lib/terms.ts";
import sample from "../evidence/stage3-freighter-settlement.json" with { type: "json" };
import cancelled from "../evidence/stage3-freighter-cancellation.json" with { type: "json" };
import tight from "../records/receipts/run1-tight.json" with { type: "json" };

const hosted = !!process.env.CLOSE_QUOTE_PUBLIC_URL;
const txHash = process.env.CLOSE_QUOTE_RECEIPT ?? (hosted ? undefined : tight.txHash);
const quoteId = process.env.CLOSE_QUOTE_ID;

async function openQuoteDetails(page: Page) {
  await page.getByRole("button", { name: "Quote details" }).click();
  const toggles = page.locator(".quote-details .accordion > button");
  await expect(toggles).toHaveCount(3);
  for (const toggle of await toggles.all()) await toggle.click();
  await page.evaluate(() => window.scrollTo(0, 0));
}

for (const width of [1440, 390, 360]) {
  test("settlement screens at " + width + "px", async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      baseURL, viewport: { width, height: width === 1440 ? 900 : width === 360 ? 800 : 844 },
      isMobile: width < 600, hasTouch: width < 600, locale: "en-US", colorScheme: "light",
    });
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto("/quote/direct");
      const connect = page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet", exact: true });
      await expect(connect).toBeEnabled();
      await capture(page, "dealer");
      await page.getByRole("tab", { name: "Borrower", exact: true }).click();
      await page.getByLabel("Dealer public address").fill(sample.quote.terms.dealer);
      await capture(page, "borrower");
      await connect.click();
      const missing = page.getByRole("dialog", { name: "Connect Wallet" });
      await expect(missing).toContainText("Install Varial for desktop", { timeout: 15000 });
      await capture(page, "wallet-missing");

      await missing.getByRole("link", { name: "Try Sandbox" }).click();
      const start = page.getByRole("button", { name: "Get quotes" });
      await expect(start).toBeEnabled();
      expect(page.workers()).toHaveLength(0);
      await capture(page, "sandbox");
      if (!hosted) {
        // Exercise the real worker up to, but never through, the funding request.
        const entries = deploymentEntries();
        await context.route("**/*", route => {
          const req = route.request();
          const url = new URL(req.url());
          if (url.origin === RPC_URL) {
            const { id, method, params } = req.postDataJSON();
            const result = method === "getNetwork" ? { passphrase: NETWORK } :
              method === "getLedgerEntries" ? { latestLedger: sample.quote.simulationLedger,
                entries: entries.filter(e => params.keys.includes(e.key)) } : null;
            if (!result) return route.abort();
            return route.fulfill({ json: { jsonrpc: "2.0", id, result }, headers: { "Access-Control-Allow-Origin": "*" } });
          }
          return url.origin === baseURL && req.method() === "GET" ? route.continue() : route.abort();
        });
        const addresses: string[] = [];
        let release!: () => void;
        const allAccounts = new Promise<void>(resolve => { release = resolve; });
        await context.route("**/api/sandbox", async route => {
          if (route.request().method() === "GET") return route.fulfill({ json: { resume: false } });
          const { action, address } = route.request().postDataJSON();
          if (action === "session") return route.fulfill({ json: { kind: "session" } });
          if (action === "reserve") return route.fulfill({ json: { kind: "cold" } });
          expect(action).toBe("fund");
          if (action === "fund") addresses.push(address);
          if (addresses.length === 3) release();
          await allAccounts;
          await route.fulfill({ status: 503, json: { error: "Faucet unavailable" } });
        });
        await start.click();
        await expect(page.locator("main").getByRole("alert")).toContainText("Account setup stopped", { timeout: 45000 });
        expect(addresses).toHaveLength(3);
        expect(new Set(addresses).size).toBe(3);
        await expect.poll(() => page.workers().length).toBe(0);
        await expect(page.getByRole("button", { name: "Start a fresh run" })).toBeEnabled();
        await capture(page, "sandbox-interruption");
      }

      await page.goto("/proofs");
      await page.getByRole("button", { name: "Guard checks" }).click();
      await expect(page.getByRole("table", { name: "Finalized on-chain rejections" }).locator("tbody tr")).toHaveCount(5);
      await expect(page.getByText(/RPC simulation /)).toBeVisible();
      await expect(page.getByText("Blocked #8")).toBeVisible();
      await expect(page.getByText("No fee")).toBeVisible();
      await capture(page, "guard-proofs");
      if (!hosted) {
        const disabled = await context.request.get("/api/quotes/" + sample.quote.id);
        expect(disabled.status()).toBe(400);
        expect((await disabled.json()).error).toBe("Quote storage is not configured.");
        // Archived signed authorizations exercise rendering only. Never count
        // these intercepted fixtures as a public or real-wallet result.
        for (const state of ["DEALER_SIGNED", "CANCELLED", "EXPIRED"] as const) {
          const quote = state === "CANCELLED" ? cancelled.quote :
            { ...sample.quote, state, proof: undefined, before: undefined, pendingHash: undefined };
          await page.route("**/api/quotes/" + quote.id, route => route.fulfill({
            json: { quote, ledger: quote.signedAt.ledger + 5 },
          }), { times: 1 });
          await page.goto("/quote/" + quote.id);
          await expect(page.locator("[data-state=" + state + "]")).toBeVisible();
          await openQuoteDetails(page);
          await capture(page, "fixture-" + state.toLowerCase());
        }
      }
      if (quoteId || !hosted) {
        if (!hosted) {
          await page.route("**/api/quotes/" + sample.quote.id, route => route.fulfill({
            json: { quote: sample.quote },
          }), { times: 1 });
        }
        await page.goto("/quote/" + (hosted ? quoteId : sample.quote.id));
        await expect(page.locator('[data-state="SETTLED"]')).toBeVisible({ timeout: 20000 });
        const link = page.getByRole("link", { name: "Receipt", exact: true });
        const expectedHash = hosted ? txHash : sample.quote.proof.txHash;
        if (expectedHash) await expect(link).toHaveAttribute("href", "/receipt/" + expectedHash);
        if (!hosted) {
          // The original stored quote predates the fee-payer and bRate fields.
          await expect(page.locator('dt:has-text("Network fee") + dd:visible')).toHaveText("0.2419736 XLM");
          await expect(page.getByText("Borrower network fee")).toHaveCount(0);
        }
        await expect(page.locator(".debt-row .amount").last()).toHaveText("0 USDC");
        await expect(page.locator("main")).not.toContainText("Debt shares: 0");
        // Check the exact shared URL without touching the system clipboard.
        await page.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", { value: {
            writeText: async (value: string) => { Reflect.set(window, "copiedLink", value); },
          } });
        });
        await page.getByRole("button", { name: "Copy receipt link" }).click();
        await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
        expect(await page.evaluate(() => Reflect.get(window, "copiedLink")))
          .toBe(await link.evaluate(a => (a as HTMLAnchorElement).href));
        await openQuoteDetails(page);
        await capture(page, hosted ? "settled" : "fixture-settled");
      }

      const signedOut = await browser.newContext({ baseURL, viewport: page.viewportSize()! });
      try {
        const receipt = await signedOut.newPage();
        const blocked: string[] = [];
        await receipt.route("**/api/**", route => { blocked.push(route.request().url()); return route.abort(); });
        await receipt.goto("/proofs/example");
        await expect(receipt.getByRole("heading", { name: "Saved settlement example" })).toBeVisible();
        await expect(receipt.getByText("Live RPC verified")).toHaveCount(0);
        await expect(receipt.getByText("Archive verified")).toBeVisible();
        await checkReceipt(receipt, { remaining: "17498830013", fee: "2419736" });
        await capture(receipt, "saved");
        if (txHash) {
          await receipt.goto("/receipt/" + txHash);
          await expect(receipt.getByRole("heading", { name: "Settlement receipt" })).toBeVisible();
          await expect(receipt.getByText("Live RPC verified")).toBeVisible();
          await expect(receipt.getByText(txHash, { exact: true })).toBeHidden();
          await receipt.getByRole("button", { name: /^Transaction details/ }).click();
          await expect(receipt.getByText(txHash, { exact: true })).toBeVisible();
          await expect(receipt.locator("main button:not(.copy, .term, .accordion > button), main form")).toHaveCount(0);
          await expect(receipt.getByRole("row", { name: /Raw debt shares/ }).getByRole("cell").last()).toHaveText("0");
          await expect(receipt.locator('dt:has-text("Residual Debt") + dd')).toHaveText("0 USDC");
          await capture(receipt, "live-receipt");
        }
        await receipt.goto("/receipt/invalid");
        await expect(receipt.getByRole("heading", { name: "Receipt unavailable" })).toBeVisible();
        await expect(receipt.getByText("Live RPC verified")).toHaveCount(0);
        await capture(receipt, "unverified");
        expect(await receipt.evaluate(() => localStorage.length)).toBe(0);
        expect(blocked).toEqual([]);
      } finally { await signedOut.close(); }
      expect(errors).toEqual([]);
    } finally { await context.close(); }
  });
}
