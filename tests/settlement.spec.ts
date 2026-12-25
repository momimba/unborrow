import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { build } from "esbuild";
import { amount } from "../lib/terms.ts";
import { checkReceipt } from "./receipt-ui";

async function monitor(ctx: BrowserContext) {
  await ctx.addInitScript(() => {
    // Count writes without retaining the keys or their contents.
    let writes = 0;
    addEventListener("storage", event => { if (event.storageArea === localStorage) writes++; });
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (this === localStorage) writes++;
      return set.call(this, k, v);
    };
    Object.defineProperty(window, "localWrites", { get: () => writes });
  });
}

async function clean(page: Page) {
  expect(await page.evaluate(() => ({
    writes: Reflect.get(window, "localWrites"), keys: localStorage.length,
  }))).toEqual({ writes: 0, keys: 0 });
}

test("two isolated signers settle accrued debt, verify a signed-out receipt and cancel the next quote", async ({ browser, baseURL }) => {
  const bundle = await build({
    entryPoints: ["tests/browser.ts"], bundle: true, write: false, platform: "browser", target: "es2022",
  });
  const a = await browser.newContext({ baseURL });
  const b = await browser.newContext({ baseURL });
  try {
    await Promise.all([monitor(a), monitor(b)]);
    const [dealer, borrower] = await Promise.all([a.newPage(), b.newPage()]);
    for (const page of [dealer, borrower]) {
      await page.goto("/");
      await expect(page.locator("header").getByRole("button", { name: "Connect Wallet", exact: true })).toBeVisible();
      await clean(page);
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
    }
    const dealerId = await dealer.evaluate(() => window.testAccount.address);
    const borrowerId = await borrower.evaluate(() => window.testAccount.address);
    expect(dealerId).not.toEqual(borrowerId);
    await Promise.all([
      dealer.evaluate(() => window.testAccount.setup("dealer")),
      borrower.evaluate(() => window.testAccount.setup("borrower")),
    ]);
    const loan = await borrower.evaluate(d => window.testAccount.open(d), dealerId);
    const id = await dealer.evaluate(b => window.testAccount.quote(b), borrowerId);
    await Promise.all([clean(dealer), clean(borrower)]);
    const shared = await b.newPage();
    await shared.goto("/quote/" + id);
    await expect(shared.locator('[data-state="DEALER_SIGNED"]')).toBeVisible({ timeout: 30000 });
    await shared.getByRole("button", { name: "Quote details" }).click();
    await expect(shared.getByText(dealerId, { exact: true })).toBeVisible();
    await expect(shared.getByText(borrowerId, { exact: true })).toBeVisible();
    const result = await borrower.evaluate(q => window.testAccount.settle(q), id);
    expect(result.status).toBe("SETTLED");
    expect(result.before.ledger - result.start.ledger).toBeGreaterThanOrEqual(5);
    expect(BigInt(result.before.debt)).toBeGreaterThan(BigInt(result.start.debt));
    expect(result.proof.after.debtShares).toBe("0");
    expect(result.proof.after.debt).toBe("0");
    expect(result.proof.payout).toBe("2501234567");
    expect(result.proof.after.borrower.usdc).toBe("0");
    await shared.getByRole("button", { name: "Refresh quote" }).click();
    await expect(shared.locator('[data-state="SETTLED"]')).toContainText("Residual debt", { timeout: 30000 });
    const transaction = shared.getByRole("region", { name: "Settlement review" })
      .getByRole("link", { name: "Stellar Expert", exact: true });
    await expect(transaction).toBeVisible();
    await expect(transaction).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + result.proof.txHash);
    console.log("Public Testnet settlement", id, result.proof.txHash, result.proof.ledger, "loan", loan);

    // This tab has no injected signer, wallet connection, or coordinator access.
    const receipt = await b.newPage();
    const coordinatorRequests: string[] = [];
    receipt.on("request", r => {
      if (r.url().includes("/api/quotes")) coordinatorRequests.push(r.url());
    });
    await receipt.goto("/receipt/" + result.proof.txHash);
    await expect(receipt.getByRole("heading", { name: "Settlement receipt" })).toBeVisible({ timeout: 30000 });
    await expect(receipt.getByText("Live RPC verified")).toBeVisible();
    expect(await receipt.evaluate(() => typeof window.testAccount)).toBe("undefined");
    const fee = result.proof.networkFee;
    expect(result.proof.collateral?.sharesLeft).toBe(result.proof.after.collateralShares);
    await checkReceipt(receipt, { remaining: result.proof.collateral!.remaining, fee: fee.stroops });
    expect(fee.payer).toBe(borrowerId);
    expect(fee.feeBump).toBe(false);
    expect(BigInt(fee.debitStroops) - BigInt(fee.refundStroops)).toBe(BigInt(fee.stroops));
    await expect(receipt.locator('dt:text-is("Settlement ledger") + dd')).toHaveText("L" + result.proof.ledger);
    await expect(receipt.getByText(result.proof.txHash, { exact: true })).toBeVisible();
    const facts = receipt.locator("main dd");
    for (const value of [
      result.proof.quoteHash, dealerId, borrowerId,
      amount(result.proof.debtSpent) + " USDC", amount(result.proof.refund) + " USDC",
      amount(result.proof.payout) + " XLM", "0 USDC",
    ]) expect(await facts.allTextContents()).toContain(value);
    expect(coordinatorRequests).toEqual([]);
    await Promise.all([clean(dealer), clean(borrower), clean(shared), clean(receipt)]);

    const nextLoan = await borrower.evaluate(d => window.testAccount.open(d), dealerId);
    const second = await dealer.evaluate(b => window.testAccount.quote(b), borrowerId);
    expect(second).not.toEqual(id);
    const cancelTab = await b.newPage();
    await cancelTab.goto("/quote/" + second);
    await expect(cancelTab.locator('[data-state="DEALER_SIGNED"]')).toBeVisible({ timeout: 30000 });
    await borrower.evaluate(q => window.testAccount.holdReview(q), second);
    const cancellation = await dealer.evaluate(q => window.testAccount.cancel(q), second);
    await cancelTab.getByRole("button", { name: "Refresh quote" }).click();
    await expect(cancelTab.locator('[data-state="CANCELLED"]')).toContainText("Cancelled", { timeout: 30000 });
    await expect(cancelTab.getByRole("link", { name: "Stellar Expert transaction " + cancellation.txHash })).toBeVisible();
    const rejection = await borrower.evaluate(q => window.testAccount.attempt(q), second);
    expect(rejection.error).toContain("Error(Contract, #8)");
    expect(rejection.before.positionXdr).toBe(rejection.after.positionXdr);
    expect(rejection.before.borrower).toEqual(rejection.after.borrower);
    expect(rejection.before.dealer).toEqual(rejection.after.dealer);
    await cancelTab.reload();
    await expect(cancelTab.getByText(/RPC simulation ·/)).toBeVisible();
    await expect(cancelTab.getByRole("button", { name: "Blocked #8" })).toBeVisible();
    await receipt.reload();
    await checkReceipt(receipt, { remaining: result.proof.collateral!.remaining, fee: fee.stroops });
    const invalid = await a.newPage();
    await invalid.goto("/receipt/" + cancellation.txHash);
    await expect(invalid.getByRole("heading", { name: "Receipt unavailable" })).toBeVisible();
    await expect(invalid.locator("[data-verification-source]")).toHaveCount(0);
    await Promise.all([dealer, borrower, shared, receipt, cancelTab, invalid].map(clean));
    console.log("Public Testnet cancellation", second, cancellation.txHash, cancellation.ledger, "loan", nextLoan);
    console.log("RPC simulation rejected execution (#8). Verified one-unit mismatch, signed-out receipt and six clean tabs.");
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});
