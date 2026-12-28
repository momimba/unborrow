import { expect, test, type Page } from "@playwright/test";
import { capture } from "./check-layout";
import { checkReceipt } from "./receipt-ui";
import { bundledReceipts } from "../lib/receipts.ts";
import sample from "../evidence/stage3-freighter-settlement.json" with { type: "json" };
import cancelled from "../evidence/stage3-freighter-cancellation.json" with { type: "json" };
import tight from "../records/receipts/run1-tight.json" with { type: "json" };
import rfqs from "../docs/evidence/rfq-v21.json" with { type: "json" };

const hosted = !!process.env.CLOSE_QUOTE_PUBLIC_URL;
const txHash = process.env.CLOSE_QUOTE_RECEIPT ?? (hosted ? undefined : tight.txHash);
const quoteId = process.env.CLOSE_QUOTE_ID;

test("public Sandbox compares both demo offers without a worker, wallet or API", async ({ page, context, baseURL }) => {
  const unexpected: string[] = [];
  page.on("worker", () => unexpected.push("worker"));
  page.on("pageerror", e => unexpected.push(e.message));
  await context.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === new URL(baseURL!).origin && request.method() === "GET" && !url.pathname.startsWith("/api/"))
      return route.continue();
    unexpected.push(request.method() + " " + url.pathname);
    return route.abort();
  });
  await page.goto("/");
  await page.locator("#overview").getByRole("link", { name: "Try Sandbox" }).click();
  const main = page.locator("main");
  const start = main.getByRole("button", { name: "Get quotes" });
  await expect(start).toBeEnabled();
  await expect(main).toContainText("Interactive demo");
  const round = rfqs.rounds.find(r => r.settlementLedger === 6484338)!;
  const saved = main.getByRole("link", { name: "Saved receipt" });
  await expect(saved).toHaveAttribute("href", "/receipt/" + round.settlementHash + "?source=saved_archive&from=sandbox");
  await expect(main.getByLabel("Loan position").locator("dd")).toHaveText([
    round.payoutXLM + " XLM", "299.25 XLM", "105 USDC",
  ]);
  await expect(main.getByLabel("Quote terms")).toContainText("105.5250000 USDC");
  await main.getByRole("button", { name: "Technical details" }).click();
  await expect(main).toContainText("299.2500000 XLM");
  await expect(main).toContainText(round.loanUSDC + " USDC");
  await expect(main.locator('a[href*="' + rfqs.guard + '"]')).toHaveCount(1);
  const [receipt] = await Promise.all([page.waitForEvent("popup"), saved.click()]);
  const version = receipt.getByRole("button", { name: "Blend version" });
  await expect(version).toHaveText("!");
  await expect(version).toHaveAccessibleDescription("Blend V2.1");
  await expect(receipt.getByText("Blend V2.1", { exact: true })).toBeHidden();
  await version.hover();
  await expect(receipt.getByRole("tooltip")).toHaveText("Blend V2.1");
  await receipt.keyboard.press("Escape");
  await expect(receipt.getByRole("tooltip")).toHaveCount(0);
  await expect(receipt.getByText("Archive verified")).toBeVisible();
  await expect(receipt.getByLabel("Settlement summary").locator("dd")).toHaveText([
    "0 USDC", round.payoutXLM + " XLM", round.residualCollateralXLM + " XLM",
  ]);
  await receipt.getByRole("button", { name: /^Transaction details/ }).click();
  for (const value of [round.settlementHash, round.quoteHash, round.repaidUSDC + " USDC", round.refundUSDC + " USDC"])
    await expect(receipt.locator("main")).toContainText(value);
  await receipt.close();
  await start.click();
  const offers = main.getByRole("group", { name: "Dealer offers" });
  const dealers = offers.getByRole("button");
  await expect(dealers).toHaveCount(2);
  await expect(main.getByLabel("Loan position")).toContainText("105.0000329 USDC");
  await expect(dealers.first()).toContainText(round.otherAskXLM + " XLM");
  await expect(dealers.last()).toContainText(round.payoutXLM + " XLM");
  await expect(dealers.last()).toContainText("Best terms");
  await expect(main).toContainText("2.625 XLM less");
  await expect(offers.getByRole("button", { pressed: true })).toHaveCount(0);
  await capture(page, "demo-offers");
  for (const [i, remaining] of ["35.7009022", "38.3259022"].entries()) {
    await dealers.nth(i).press(i ? "Enter" : "Space");
    await expect(dealers.nth(i)).toHaveAttribute("aria-pressed", "true");
    await expect(offers.getByRole("button", { pressed: true })).toHaveCount(1);
    const result = main.getByLabel("Demo result");
    await expect(result).toContainText(i ? "Dealer B" : "Dealer A");
    await expect(result).toContainText((i ? round.payoutXLM : round.otherAskXLM) + " XLM");
    await expect(result).toContainText(remaining + " XLM");
    await expect(result).toContainText("0 USDC");
    await expect(main).not.toContainText(/Confirm settlement|Archive verified|Settlement hash|temporarily unavailable/);
    await expect(page).toHaveURL(baseURL + "/sandbox");
  }
  await capture(page, "demo-selected");
  await main.getByRole("button", { name: "Start over" }).click();
  await expect(start).toBeEnabled();
  await expect(offers).toHaveCount(0);
  await start.click();
  await expect(dealers).toHaveCount(2);
  await expect(offers.getByRole("button", { pressed: true })).toHaveCount(0);
  await dealers.last().click();
  await main.getByRole("link", { name: "View verified proofs" }).click();
  await expect(page).toHaveURL(baseURL + "/proofs");
  await expect(page.getByRole("heading", { name: "Guard checks" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Two controlled dealers");
  await page.getByRole("button", { name: /18 archived Testnet receipts/i }).click();
  const receipts = page.getByRole("navigation", { name: "Archived receipts" }).getByRole("link");
  await expect(receipts).toHaveCount(18);
  await expect(receipts.first()).toContainText("L6484338");
  await expect(receipts.filter({ hasText: "Blend V2.1" })).toHaveCount(16);
  await expect(receipts.filter({ hasText: "RFQ" })).toHaveCount(0);
  await expect(receipts.filter({ hasText: "Legacy" })).toHaveCount(1);
  await expect(receipts.last()).toContainText("Blend V2 Legacy");
  await expect(receipts.last()).toContainText("L6351607");
  expect((await receipts.evaluateAll(links => links.map(a => a.getAttribute("href")))).sort())
    .toEqual(bundledReceipts.map(r => "/receipt/" + r.txHash + "?source=saved_archive").sort());
  expect((await context.cookies()).some(c => c.name === "cq_sandbox")).toBe(false);
  expect(unexpected).toEqual([]);
});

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
      await expect(page.locator("main")).toContainText("Interactive demo");
      await start.click();
      const offers = page.getByRole("group", { name: "Dealer offers" }).getByRole("button");
      await expect(offers).toHaveCount(2);
      await capture(page, "sandbox-compare");
      await offers.last().click();
      await expect(page.getByLabel("Demo result")).toContainText("38.3259022 XLM");
      await capture(page, "sandbox-choice");
      await page.getByRole("link", { name: "View verified proofs" }).click();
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
        await checkReceipt(receipt, { remaining: "348776371", fee: "511073" });
        await capture(receipt, "saved");
        if (txHash) {
          await receipt.goto("/receipt/" + txHash);
          await expect(receipt.getByRole("heading", { name: "Settlement receipt" })).toBeVisible();
          const archived = bundledReceipts.some(r => r.txHash === txHash);
          await expect(receipt.getByText(archived ? "Archive verified" : "Live RPC verified")).toBeVisible();
          await expect(receipt.getByText(txHash, { exact: true })).toBeHidden();
          await receipt.getByRole("button", { name: /^Transaction details/ }).click();
          await expect(receipt.getByText(txHash, { exact: true })).toBeVisible();
          await expect(receipt.locator("main button:not(.copy, .term, h1 + .help-trigger, .accordion > button), main form")).toHaveCount(0);
          await expect(receipt.getByRole("row", { name: /Raw debt shares/ }).getByRole("cell").last()).toHaveText("0");
          await expect(receipt.locator('dt:has-text("Residual Debt") + dd')).toHaveText("0 USDC");
          await capture(receipt, archived ? "archived-receipt-details" : "live-receipt");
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
