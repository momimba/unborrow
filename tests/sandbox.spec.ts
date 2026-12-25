import { expect, test, type Page } from "@playwright/test";
import { amount, GUARD, ISSUER, NETWORK, PAYOUT, payoff, POOL, PRINCIPAL, type Quote,
  SANDBOX_DEPOSIT, USDC, usd, XLM } from "../lib/terms.ts";
import { capture } from "./check-layout";
import { checkReceipt } from "./receipt-ui";
import { verifyClose, verifyOffers } from "../scripts/testnet/competition.ts";
import { observeStages, stageDurations } from "../scripts/testnet/timing.ts";

async function allWidths(page: Page, scene: string) {
  for (const width of [1440, 1366, 1280, 390, 360]) {
    await page.setViewportSize({ width, height: width >= 1366 ? 900 : width === 390 ? 844 : 800 });
    await capture(page, scene, process.env.CLOSE_QUOTE_PUBLIC_URL ? "public-sandbox" : "local-sandbox");
  }
}

// Explicit opt-in via the dedicated config. One choice, one network settlement,
// with no trace, video, storage state export or console transcript.
test("one tight Sandbox close, then wallet-free live and archived receipts", async ({ browser, baseURL }) => {
  test.skip(baseURL !== "http://127.0.0.1:3102" && baseURL !== "https://close-quote-testnet.vercel.app",
    "Use npm run test:sandbox explicitly.");
  const context = await browser.newContext({ baseURL, serviceWorkers: "block" });
  const clean = await browser.newContext({ baseURL, serviceWorkers: "block" });
  try {
    let workers = 0, errors = 0, sensitive = 0, funds = 0, signs = 0, confirms = 0;
    const signed: string[] = [], prepared: string[] = [];
    await context.addInitScript(observeStages);
    const secret = /\bS[A-Z2-7]{55}\b|"(?:secret|privateKey|secretKey|seed)"\s*:/i;
    await context.addInitScript(() => {
      let writes = 0;
      // The one-close wait can finish between two Playwright status polls.
      let sawWait = false;
      new MutationObserver(() => {
        if (document.querySelector("main [role=status]")?.textContent?.includes("Waiting for accrual"))
          sawWait = true;
      }).observe(document, { subtree: true, childList: true, characterData: true });
      Object.defineProperty(window, "sawWait", { get: () => sawWait });
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { writes++; return original.call(this, k, v); };
      Object.defineProperty(window, "storageWrites", { get: () => writes });
    });
    context.on("console", msg => { if (secret.test(msg.text())) sensitive++; });
    context.on("request", r => {
      if (secret.test(r.url()) || secret.test(r.postData() || "")) sensitive++;
      if (r.method() === "POST" && r.url().startsWith(baseURL + "/api/")) {
        const { action } = r.postDataJSON();
        if (action === "fund") funds++;
        if (action === "sign") {
          signs++;
          signed.push(new URL(r.url()).pathname);
        }
        if (action === "prepare") prepared.push(new URL(r.url()).pathname);
        if (action === "confirm") confirms++;
      }
    });
    context.on("response", async r => {
      if (r.ok() || !r.url().startsWith(baseURL + "/api/")) return;
      const { error } = await r.json().catch(() => ({}));
      const reason = String(error).match(/HTTP \d{3}|Error\(Contract, #\d+\)|fetch failed|timeout|Friendbot unavailable|Unexpected Blend [a-z ]+|Could not align [a-z ]+/i);
      console.log("API rejection", new URL(r.url()).pathname, r.status(), reason?.[0] ?? "Request rejected");
    });
    const page = await context.newPage();
    page.on("pageerror", () => { errors++; });
    page.on("worker", () => { workers++; });
    await page.goto("/sandbox");
    const start = page.getByRole("button", { name: "Get quotes" });
    await expect(start).toBeEnabled();
    expect(workers).toBe(0);
    await start.click();
    await expect(start).toHaveCount(0);
    await allWidths(page, "running");
    const interrupted = page.locator("main").getByRole("alert");
    const waiting = page.locator("main [role=status]").filter({ hasText: "Waiting for accrual" });
    await expect.poll(async () => await interrupted.isVisible() ||
      await page.evaluate(() => Reflect.get(window, "sawWait")), { timeout: 170000 }).toBe(true);
    expect(await page.evaluate(() => Reflect.get(window, "sawWait")),
      JSON.stringify(await page.evaluate(() => Reflect.get(window, "sandboxStages")))).toBe(true);
    if (await waiting.isVisible()) await allWidths(page, "accruing");

    const confirm = page.getByRole("button", { name: "Confirm settlement" });
    const offers = page.getByRole("group", { name: "Dealer offers" });
    await expect(offers).toBeVisible({ timeout: 90000 });
    await expect(offers.getByRole("button", { disabled: false })).toHaveCount(2);
    await expect(confirm).toBeDisabled();
    await allWidths(page, "competing-offers");
    expect(new Set(signed).size).toBe(2);
    const pair = await Promise.all(signed.map(async (url): Promise<Quote> => (await (await context.request.get(url)).json()).quote));
    const winner = pair.find(q => q.terms.payout === String(PAYOUT))!;
    const other = pair.find(q => q.id !== winner.id)!;
    console.log("Executable offers", JSON.stringify(await verifyOffers(other, winner)));
    await offers.getByRole("button", { name: /Dealer A / }).click();
    await expect(confirm).toBeEnabled({ timeout: 45000 });
    await expect(offers.getByRole("button", { pressed: true })).toContainText("Dealer A");
    expect(prepared).toEqual([]);
    await offers.getByRole("button", { name: /Dealer B / }).click();
    await expect(confirm).toBeEnabled({ timeout: 45000 });
    await expect(offers.getByRole("button", { pressed: true })).toContainText("Best terms");
    console.log("At selection", await page.locator("main .debt-row").innerText(), await offers.innerText(),
      await page.getByLabel("Quote terms", { exact: true }).innerText());
    await confirm.click({ timeout: 90000 });
    const finished = page.locator("main [data-step=done], main [data-step=failed], main [data-step=review], main [data-step=pending], main [data-step=unavailable], main [data-step=rejected], main [data-step=tx-failed]");
    await expect(finished).toBeVisible({ timeout: 110000 });
    await expect(finished).toHaveAttribute("data-step", "done");
    expect(prepared).toEqual(["/api/quotes/" + winner.id]);
    console.log("Milliseconds", stageDurations(await page.evaluate(() => Reflect.get(window, "sandboxStages"))));
    await expect(page.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
    await expect.poll(() => page.workers().length).toBe(0);
    await allWidths(page, "settled");
    const path = await page.getByRole("link", { name: "Receipt", exact: true }).getAttribute("href");
    expect(path).toMatch(/^\/receipt\/[a-f0-9]{64}\?from=sandbox$/);
    await page.getByRole("button", { name: /Technical details/ }).click();
    const quote = await page.getByRole("link", { name: "Settled quote" }).getAttribute("href");
    expect(quote).toMatch(/^\/quote\/[a-f0-9-]{36}$/);
    const record = await context.request.get("/api/quotes/" + quote!.split("/").at(-1));
    expect(record.ok()).toBe(true);
    const { quote: q }: { quote: Quote } = await record.json();
    expect(q.id).toBe(winner.id);
    expect(q.signedEntry === winner.signedEntry).toBe(true);
    const { quote: loser } = await (await context.request.get("/api/quotes/" + other.id)).json();
    expect(loser.signedEntry === other.signedEntry && !loser.pendingHash).toBe(true);
    console.log("Independent verification", JSON.stringify(await verifyClose(q, loser)));
    const proof = q.proof!;
    expect(q.state).toBe("SETTLED");
    expect(q.terms.dealer).not.toEqual(q.terms.borrower);
    const { before, after } = q.sandbox!;
    expect(before).toMatchObject({
      pool: POOL, borrower: q.terms.borrower, dealer: q.terms.dealer, walletUsdc: "0", debtShares: q.terms.debtShares,
      loan: { depositXlm: String(SANDBOX_DEPOSIT), principalUsdc: String(PRINCIPAL) },
      debtAsset: { reserveIndex: 3, contract: USDC, issuer: ISSUER }, collateralAsset: { contract: XLM, reserveIndex: 0 },
      request: "WithdrawCollateral", requestType: 3, authMode: "enforce",
      payout: { ledger: before.ledger, requestedXlm: String(PAYOUT), simulatedXlm: String(PAYOUT),
        status: "REJECTED", coverage: "WITHIN_TOTAL_COLLATERAL", error: { code: 1205, name: "InvalidHf", contract: POOL } },
    });
    expect(usd.contractId(NETWORK)).toBe(q.terms.debtAsset);
    expect(before.loan.txHash).toMatch(/^[a-f0-9]{64}$/);
    expect(before.loan.ledger).toBeLessThanOrEqual(before.ledger);
    expect(before.ledger).toBeLessThanOrEqual(q.signedAt!.ledger);
    expect(before.collateralShares).toBe(proof.collateral!.sharesBefore);
    expect(q.atDraft!.positionXdr).toBe(q.signedAt!.positionXdr);
    expect(q.signedAt!.positionXdr).toBe(q.before!.positionXdr);
    expect(before.accruedDebt).toBe(String(payoff(BigInt(before.debtShares), BigInt(before.dRate))));
    const { comparison, market } = before;
    expect(comparison.ledger).toBe(before.ledger);
    if (market.status === "EXECUTABLE") {
      expect(market).toMatchObject({
        path: [XLM, USDC], quoteLedger: before.ledger, simulationLedger: before.ledger,
        usdcOut: before.accruedDebt, xlmIn: comparison.requestedXlm,
      });
      expect(comparison.basis).toBe("EXACT_OUTPUT");
    } else {
      expect(market.status).toBe("UNKNOWN");
      expect(comparison.basis).toBe("ILLUSTRATIVE_ORACLE");
      expect(comparison.requestedXlm).toBe(before.metrics.illustrativeOracleXlm);
    }
    const total = before.metrics.totalCollateralXlm;
    const exceeds = BigInt(comparison.requestedXlm) > BigInt(total);
    expect(comparison.coverage).toBe(exceeds ? "EXCEEDS_TOTAL_COLLATERAL" : "WITHIN_TOTAL_COLLATERAL");
    expect(comparison.simulatedXlm).toBe(exceeds ? total : comparison.requestedXlm);
    if (comparison.status === "REJECTED")
      expect(comparison.error).toMatchObject({ contract: POOL, code: 1205, name: "InvalidHf" });
    else expect(comparison.error).toBeNull();
    await page.getByRole("button", { name: "Soroswap comparison" }).click();
    await expect(page.getByText("Amount vs. collateral", { exact: true })).toBeVisible();
    await expect(page.getByText(exceeds ? "Exceeds total collateral" : "Within total collateral")).toBeVisible();
    expect(q.before!.ledger).toBeGreaterThan(q.signedAt!.ledger);
    expect(BigInt(q.before!.debt)).toBeGreaterThan(BigInt(q.signedAt!.debt));
    expect(BigInt(proof.debtSpent)).toBeGreaterThanOrEqual(BigInt(q.before!.debt));
    expect(BigInt(proof.debtSpent)).toBeGreaterThan(BigInt(q.signedAt!.debt));
    expect(BigInt(proof.debtSpent) + BigInt(proof.refund)).toBe(BigInt(q.terms.cap));
    expect(BigInt(proof.payout)).toBe(PAYOUT);
    expect(proof.after.debtShares).toBe("0");
    expect(proof.after.borrower.usdc).toBe("0");
    expect(proof.collateral!.sharesLeft).toBe(proof.after.collateralShares);
    expect(proof.networkFee.payer).toBe(q.terms.borrower);
    expect(BigInt(proof.networkFee.debitStroops) - BigInt(proof.networkFee.refundStroops)).toBe(BigInt(proof.fee));
    expect(BigInt(q.before!.borrower.xlm) - BigInt(proof.after.borrower.xlm)).toBe(BigInt(proof.fee));
    expect(BigInt(proof.after.dealer.xlm) - BigInt(q.before!.dealer.xlm)).toBe(PAYOUT);
    expect(BigInt(q.before!.dealer.usdc) - BigInt(proof.after.dealer.usdc)).toBe(BigInt(proof.debtSpent));
    expect(after).toMatchObject({
      txHash: proof.txHash, ledger: proof.ledger, residualShares: "0", residualDebt: "0", walletUsdc: "0",
      debtAtSign: q.signedAt!.debt, debtAtReview: q.before!.debt, debtAtExecution: proof.debtSpent,
      dealerPayout: proof.payout, remainingCollateral: proof.collateral!.remaining, networkFee: proof.networkFee,
    });
    expect(path).toEqual("/receipt/" + proof.txHash + "?from=sandbox");
    console.log("Public settlement", path, quote, proof.ledger, "debt", amount(proof.debtSpent),
      "payout", amount(proof.payout), "remaining", amount(proof.collateral!.remaining), "fee", amount(proof.fee));
    console.log("Loan", before.loan.txHash, "probe ledger", before.ledger, "payout", before.payout.status,
      before.payout.error?.name, "comparison", comparison.basis, amount(comparison.requestedXlm), comparison.coverage,
      "checked by pool", amount(comparison.simulatedXlm), comparison.status, comparison.error?.name,
      "sign", after!.signedLedger, amount(after!.debtAtSign), "review", after!.reviewLedger, amount(after!.debtAtReview));

    const receipt = await clean.newPage();
    let api = 0;
    await clean.route("**/api/**", r => { api++; return r.abort(); });
    await receipt.goto(path!);
    await expect(receipt.getByText("Live RPC verified")).toBeVisible();
    await checkReceipt(receipt, { remaining: proof.collateral!.remaining, fee: proof.fee });
    await expect(receipt.getByText(proof.txHash, { exact: true })).toBeVisible();
    await allWidths(receipt, "receipt");
    await receipt.goto(path + "&source=saved_archive");
    await expect(receipt.getByText("Archive verified", { exact: true })).toBeVisible();
    await expect(receipt.getByText("Live RPC verified")).toHaveCount(0);
    await checkReceipt(receipt, { remaining: proof.collateral!.remaining, fee: proof.fee });
    await expect(receipt.getByText(proof.txHash, { exact: true })).toBeVisible();
    await allWidths(receipt, "archived-receipt");
    const apiPath = "/api/receipts/" + proof.txHash;
    const live = await (await clean.request.get(apiPath)).json();
    const archived = await (await clean.request.get(apiPath + "?source=saved_archive")).json();
    expect(live).toMatchObject({
      verificationSource: "live_rpc", txHash: proof.txHash, quoteHash: proof.quoteHash, networkFee: proof.networkFee,
      stellarExpertTxUrl: "https://stellar.expert/explorer/testnet/tx/" + proof.txHash,
      horizonTxUrl: "https://horizon-testnet.stellar.org/transactions/" + proof.txHash,
      stellarExpertContractUrl: "https://stellar.expert/explorer/testnet/contract/" + GUARD,
    });
    expect(archived).toEqual({ ...live, verificationSource: "saved_archive" });
    expect(await receipt.evaluate(() => [typeof window.testAccount, localStorage.length, sessionStorage.length]))
      .toEqual(["undefined", 0, 0]);
    expect(await page.evaluate(async () => ({
      writes: Reflect.get(window, "storageWrites"),
      local: localStorage.length, session: sessionStorage.length,
      dbs: (await indexedDB.databases()).length, caches: (await caches.keys()).length,
      bridge: typeof window.testAccount,
    }))).toEqual({ writes: 0, local: 0, session: 0, dbs: 0, caches: 0, bridge: "undefined" });
    expect({ workers, errors, sensitive, funds, signs, confirms, api })
      .toEqual({ workers: 1, errors: 0, sensitive: 0, funds: 3, signs: 2, confirms: 1, api: 0 });
  } finally { await Promise.all([context.close(), clean.close()]); }
});
