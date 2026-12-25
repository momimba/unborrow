import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { after, balances, before, checking, closed, draft, hash, loan, replay, result, signed, verified } from "./sandbox-replay";
import failures from "../evidence/stage2-verification.json" with { type: "json" };
import cancellation from "../evidence/stage3-freighter-cancellation.json" with { type: "json" };
import { amount, GUARD, RATE } from "../lib/terms.ts";
import { checkAmounts } from "./amounts-ui";
import { checkLayout } from "./check-layout";
import { checkReceipt } from "./receipt-ui";

const explorer = "https://stellar.expert/explorer/testnet/";

for (const width of [1440, 390, 360]) {
  test.describe("Sandbox " + width, () => {
    test.use({
      viewport: { width, height: width > 600 ? 900 : width === 360 ? 800 : 844 },
      hasTouch: width < 600, isMobile: width < 600, reducedMotion: width === 360 ? "reduce" : "no-preference",
    });

    test("measured debt stays aligned and clears only once on verification", async ({ page }) => {
      const send = await replay(page);
      const row = page.locator(".debt-row");
      const receipt = page.getByRole("link", { name: "Receipt", exact: true });
      const finished = page.locator("main [data-step=done], main [data-step=failed]");
      const position = () => row.evaluate(el => {
        const panel = el.parentElement!.getBoundingClientRect();
        const end = el.querySelector("dd")!.getBoundingClientRect().right;
        return [panel.top + scrollY, panel.height, end];
      });
      await expect(page.getByRole("list", { name: "Settlement steps" })).toHaveCount(0);
      await expect(page.locator("main")).not.toContainText(/Withdrawal blocked|InvalidHf|Residual debt/);
      await expect(page.locator("main")).not.toContainText("Keep this tab open");
      await expect(page.locator("main")).not.toContainText("No wallet needed");
      await expect(page.getByRole("heading", { name: "Sandbox", exact: true }).locator("..")).toHaveText("Sandbox");
      await checkAmounts(page);
      await page.getByRole("button", { name: "Get quotes" }).click();
      await expect(page.locator(".observation")).toHaveCount(0);
      await expect(page.locator("main")).not.toContainText("507.195");
      await send({ step: "sign", loan });
      await expect(page.locator("li[aria-current]")).toHaveAttribute("aria-label", "Checking withdrawal");
      await send({ step: "sign", loan, quote: draft });
      await expect(page.getByRole("status")).toHaveText("Authorizing quote");
      const blocked = page.getByText("Direct withdrawal blocked in simulation", { exact: true });
      await expect(blocked).toBeHidden();
      await expect(row).toContainText(amount(before.accruedDebt));
      await page.evaluate(() => document.fonts.ready);
      const start = await position();
      await expect(row.locator(".digits").first()).toHaveCSS("font-weight", "400");
      await expect(row.locator(".digits").first()).toHaveCSS("font-variant-numeric", "lining-nums tabular-nums");
      await send({ step: "wait", loan, quote: signed, ledger: after.signedLedger });
      await expect(page.getByRole("status")).toContainText("Waiting for accrual");
      await expect(row).toContainText(amount(after.debtAtSign));
      expect(await position()).toEqual(start);
      await send({ step: "close", loan, quote: signed, ledger: after.reviewLedger, accruedDebt: after.debtAtReview });
      await expect(row).toContainText(amount(after.debtAtReview));
      expect(await position()).toEqual(start);
      await send(checking);
      await expect(page.getByRole("status")).toHaveText("Checking transaction");
      const details = page.getByRole("button", { name: /Technical details/ });
      await expect(details).toHaveAttribute("aria-expanded", "false");
      await details.click();
      await expect(blocked).toBeVisible();
      await expect(page.locator("main")).toContainText(amount(checking.maxFee) + " XLM");
      await page.getByRole("button", { name: /Soroswap comparison/ }).click();
      await expect(page.getByText("507.195 XLM", { exact: true })).toHaveCount(0);
      await expect(page.getByText("507.1951200 XLM", { exact: true })).toBeVisible();
      await checkAmounts(page);
      await expect(receipt).toHaveCount(0);
      await expect(row.locator(".amount")).toHaveText(amount(after.debtAtReview) + " USDC");
      for (const id of [loan, hash]) await expect(page.locator('a[href="' + explorer + 'tx/' + id + '"]')).toBeVisible();
      await send(closed);
      await expect(row).not.toContainText("Debt shares: 0");
      await expect(page.locator(".debt-row").getByText("Residual debt", { exact: true })).toHaveCount(0);
      await expect(receipt).toHaveCount(0);
      await expect(finished).toHaveCount(0);
      expect(await position()).toEqual(start);
      await expect(page.getByRole("status")).toHaveText("Verifying balances");
      await send(balances);
      await expect(page.getByRole("status")).toHaveText("Verifying receipt");
      await expect(receipt).toHaveCount(0);
      await send(verified);
      await expect(details).toHaveAttribute("aria-expanded", "false");
      await expect(row.locator(".amount")).toHaveText("0 USDC");
      await expect(row.locator(".digits + .coin + .asset")).toHaveText("USDC");
      await expect(page.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
      await expect(receipt).toHaveAttribute("href", "/receipt/" + hash + "?from=sandbox");
      await expect(finished).toHaveAttribute("data-step", "done");
      await details.click();
      await expect(page.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
      await expect(page.locator('dt:text-is("Residual debt shares") + dd')).toHaveText("0");
      await expect(blocked).toBeVisible();
      await expect(page.getByRole("link", { name: "Settled quote" })).toHaveAttribute("href", "/quote/" + verified.quote.id);
      await expect(page.locator('dt:has-text("Remaining collateral") + dd .amount:last-child')).toHaveText(amount(after.remainingCollateral) + " XLM");
      await page.getByRole("button", { name: "Withdrawal evidence" }).click();
      await expect(page.getByText(before.payout.error.message, { exact: true })).toBeVisible();
      await expect(page.getByText(before.payout.withdrawalXdr, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: /Position snapshots/ }).click();
      await expect(page.locator(".observation code")).toHaveText([after.signedLedger, after.reviewLedger, after.ledger].map(n => "L" + n));
      await expect(page.locator(".observation [data-place]")).toHaveCount(0);
      await expect(row).toContainText("0 USDC");
      await checkAmounts(page);
      await checkLayout(page, "Expanded simulation and account evidence");
      expect((await position())[2]).toEqual(start[2]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      expect(page.workers()).toHaveLength(0);
    });
  });
}

test("a stopped setup clears all pending checks and can restart without showing saved results", async ({ page }) => {
  const send = await replay(page);
  await page.getByRole("button", { name: "Get quotes" }).click();
  await expect(page.getByRole("status")).toHaveText("Funding accounts");
  await send({ step: "failed" });
  const main = page.locator("main");
  await expect(page.locator("main [data-step=done], main [data-step=failed]")).toHaveAttribute("data-step", "failed");
  await expect(main.getByRole("alert")).toContainText("Account setup stopped");
  await expect(main).not.toContainText(/Pending|Awaiting check|Waiting for the withdrawal|507\.195|InvalidHf/);
  await expect(main.getByRole("list", { name: "Settlement steps" })).toHaveCount(0);
  await main.getByRole("button", { name: "Start a fresh run" }).click();
  await expect(main.getByRole("status")).toContainText("Funding accounts");
  await expect(main.locator("[aria-current=step]")).toHaveCount(1);
  await expect(main).not.toContainText(/507\.195|InvalidHf/);
});

test("an unknown route never borrows the example price and an uncertain submission preserves its hash", async ({ page }) => {
  const send = await replay(page);
  await page.getByRole("button", { name: "Get quotes" }).click();
  const probe = {
    ...before, market: { status: "UNKNOWN" }, payout: { ...before.payout, error: null, status: "ALLOWED" },
    comparison: { ...before.comparison, basis: "ILLUSTRATIVE_ORACLE", requestedXlm: before.metrics.illustrativeOracleXlm },
  };
  await send({ step: "sign", loan, quote: { ...draft, sandbox: { before: probe } } });
  await expect(page.getByRole("status")).toHaveText("Authorizing quote");
  await page.getByRole("button", { name: /Technical details/ }).click();
  await expect(page.getByText("Direct withdrawal blocked in simulation")).toHaveCount(0);
  await page.getByRole("button", { name: /Soroswap comparison/ }).click();
  await expect(page.getByText(/No verified Soroswap quote/)).toBeVisible();
  await expect(page.locator("main")).not.toContainText("507.195");
  await send({ ...checking, quote: { ...checking.quote, sandbox: { before: probe } } });
  await expect(page.getByRole("status")).toHaveText("Checking transaction");
  await send({ step: "failed" });
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Re-check status" })).toBeEnabled();
  await expect(page.getByRole("link", { name: "Stellar Expert", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a fresh run" })).toHaveCount(0);
  await expect(page.locator(".debt-row")).toContainText(amount(after.debtAtReview));
});

test("receipt actions copy the canonical URL and preserve exact balances and all contract links", async ({ page, baseURL }) => {
  const path = "/receipt/" + hash + "?source=saved_archive&from=sandbox#main";
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (url: string) => { Reflect.set(window, "copiedLink", url); },
    } });
  });
  await page.goto(path);
  await checkReceipt(page, { fee: result.fee, remaining: result.collateral.remaining });
  const position = page.getByRole("table", { name: "Loan position" });
  const c = result.collateral;
  const shares = (raw: string) => BigInt(raw).toLocaleString("en-US");
  await expect(position.getByRole("cell")).toHaveText([
    amount(result.debtSpent) + " USDC", amount(result.residualDebt) + " USDC",
    amount(BigInt(c.sharesBefore) * BigInt(c.bRate) / RATE) + " XLM", amount(c.remaining) + " XLM",
    shares(result.terms.debtShares), shares(result.residualShares), shares(c.sharesBefore), shares(c.sharesLeft),
  ]);
  await expect(position.locator(".digits + .asset")).toHaveText(["USDC", "USDC", "XLM", "XLM"]);
  await expect(position.locator(".coin")).toHaveCount(0);
  await expect(page.locator('dt:text-is("Raw collateral shares burned") + dd')).toHaveText(shares(c.sharesBurned));
  await expect(position.getByRole("rowheader", { name: "Raw debt shares" })).toBeVisible();
  await expect(position.getByRole("rowheader", { name: "Raw collateral shares" })).toBeVisible();
  await page.getByRole("button", { name: "Remaining collateral" }).click();
  await expect(page.getByRole("tooltip")).toContainText("remains in the borrower's position in the lending pool");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Archived XDR confirms both signatures, transfers and pool balances.")).toBeVisible();
  for (const id of [GUARD, result.terms.pool, result.terms.debtAsset, result.terms.collateralAsset]) {
    const link = page.getByRole("link", { name: "Stellar Expert contract " + id });
    await expect(link).toHaveAttribute("href", explorer + "contract/" + id);
    await expect(link).toHaveAttribute("target", "_blank");
  }
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "copiedLink"))).toBe(baseURL + "/receipt/" + hash);
  await expect(page.getByRole("link", { name: "Download JSON" })).toHaveAttribute("href", "/api/receipts/" + hash + "?source=saved_archive");
});

test("receipt JSON download retains archived provenance", async ({ page }) => {
  await page.goto("/receipt/" + hash + "?source=saved_archive");
  await page.getByRole("button", { name: /^Transaction details/ }).click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download JSON" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("close-quote-" + hash + ".json");
  expect(JSON.parse(await readFile(await download.path(), "utf8"))).toEqual(result);
});

test("a simulation has no execution transaction and all five finalized failures have their own ledger and link", async ({ page }) => {
  await page.goto("/proofs");
  const reveal = page.getByRole("button", { name: "Guard checks" });
  await expect(reveal).toHaveAttribute("aria-expanded", "false");
  await reveal.click();
  const section = page.locator("main .accordion");
  await checkAmounts(page);
  await expect(section.locator("[data-place]")).toHaveCount(0);
  for (const number of await section.locator(".digits").all()) {
    await expect(number).toHaveCSS("color", "rgb(243, 246, 252)");
    expect(await number.evaluate(n => parseFloat(getComputedStyle(n).fontSize))).toBeGreaterThanOrEqual(14);
    await expect(number).toHaveCSS("font-weight", "400");
  }
  await expect(section.locator(".explorer").first()).toHaveAttribute("href", explorer + "tx/" + cancellation.transactions[1].txHash);
  await expect(section.getByText(/Finalized /)).toBeVisible();
  await expect(section.getByText(/RPC simulation /)).toBeVisible();
  await expect(section.getByText("Blocked #8")).toBeVisible();
  await expect(section.getByText("No fee")).toBeVisible();
  const { before, after } = cancellation.quote.rejection;
  await expect(section.getByRole("table", { name: "Raw shares" }).getByRole("cell")).toHaveText([
    before.debtShares, after.debtShares, before.collateralShares, after.collateralShares,
  ].map(value => BigInt(value).toLocaleString("en-US")));
  const rows = page.getByRole("table", { name: "Finalized on-chain rejections" }).locator("tbody tr");
  await expect(rows).toHaveCount(5);
  for (const [i, failure] of failures.failures.entries()) {
    const row = rows.nth(i);
    await expect(row).toContainText("L" + failure.ledger);
    await expect(row).toContainText(failure.reason.match(/#\d+|InvalidAction/)![0]);
    await expect(row.locator(".explorer")).toHaveAttribute("href", explorer + "tx/" + failure.txHash);
    await expect(row.getByRole("link", { name: "Raw JSON" }))
      .toHaveAttribute("href", "https://horizon-testnet.stellar.org/transactions/" + failure.txHash);
  }
  await expect(page.locator("main")).not.toContainText(/Gate #|Run 1|≈/);
});
