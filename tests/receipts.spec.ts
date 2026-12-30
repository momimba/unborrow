import { expect, test } from "@playwright/test";
import { bundledReceipts, exampleReceipt, onboardingReceipt, verifySaved } from "../lib/receipts.ts";
import evidence from "../public/settlement-6524849.json" with { type: "json" };
import { amount } from "../lib/terms.ts";
import tight from "../records/receipts/run1-tight.json" with { type: "json" };
import originalV21 from "../records/receipts/blend-v21-6425671.json" with { type: "json" };
import { checkAmounts } from "./amounts-ui";
import { capture, checkLayout } from "./check-layout";
import { checkReceipt } from "./receipt-ui";

test("receipt summaries, balances and expanded fees retain exact compact values", async ({ page }) => {
  for (const [url, saved] of [
    ["/proofs/example", exampleReceipt],
    ["/receipt/" + tight.txHash + "?source=saved_archive", tight],
    ["/receipt/" + originalV21.txHash + "?source=saved_archive", originalV21],
  ] as const) {
    const receipt = verifySaved(saved.txHash, saved);
    await page.goto(url);
    const details = page.getByRole("button", { name: /^Transaction details/ });
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("Supply index", { exact: true })).toBeHidden();
    await expect(page.getByRole("link", { name: "Transaction on Stellar Expert" })).toHaveAttribute("href", receipt.stellarExpertTxUrl);
    await details.click();
    await expect(page.getByText("Supply index", { exact: true })).toBeVisible();
    await expect(page.getByText(receipt.txHash, { exact: true })).toBeVisible();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (value: string) => { Reflect.set(window, "copied", value); },
    } }));
    for (const [label, value] of [["transaction hash", receipt.txHash], ["quote hash", receipt.quoteHash],
      ["borrower", receipt.terms.borrower], ["dealer", receipt.terms.dealer], ["payer account", receipt.networkFee.payer],
      ["lending pool", receipt.terms.pool], ["Guard contract", receipt.terms.guard]]) {
      await page.getByRole("button", { name: "Copy " + label, exact: true }).click();
      expect(await page.evaluate(() => Reflect.get(window, "copied"))).toBe(value);
    }
    await expect(page.getByRole("link", { name: "Download JSON" })).toHaveAttribute("href",
      "/api/receipts/" + receipt.txHash + "?source=saved_archive");
    await page.evaluate(() => document.fonts.ready);
    const summary = page.locator('dl[aria-label="Settlement summary"] dd');
    await expect(summary).toHaveText([
      "0 USDC", amount(receipt.payout) + " XLM", amount(receipt.collateral.remaining).replace(/\.?0+$/, "") + " XLM",
    ]);
    await expect(page.locator('dt:has-text("USDC Repaid") + dd')).toHaveText(amount(receipt.debtSpent) + " USDC");
    await expect(page.locator("article [data-place]")).toHaveCount(0);
    for (const width of [1440, 390, 360]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : width === 360 ? 800 : 844 });
      await checkAmounts(page);
      await checkLayout(page, "Expanded archive");
      const details = page.locator('article .digits:not(.amount .digits, [aria-label="Settlement summary"] .digits), article tbody th');
      const styles = await details.evaluateAll(nodes => nodes.map(n => {
        const s = getComputedStyle(n);
        return [s.fontFamily, s.fontSize, s.lineHeight, s.fontWeight, s.letterSpacing].join(" ");
      }));
      expect(new Set(styles)).toEqual(new Set(width === 360 ? [
        "OverusedGrotesk 14px 18.9px 400 normal", "OverusedGrotesk 13px 17.55px 400 normal",
      ] : ["OverusedGrotesk 14px 18.9px 400 normal"]));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
  }
});

test("signed-out visitors can inspect Sandbox, Guard checks and On Ice without starting a run", async ({ page }) => {
  const writes: string[] = [];
  await page.route("**/api/**", route => {
    if (["GET", "HEAD"].includes(route.request().method())) return route.continue();
    writes.push(route.request().url());
    return route.abort();
  });
  expect(await page.context().cookies()).toEqual([]);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Proofs", exact: true }).first()).toBeVisible();
  await page.goto("/sandbox");
  await expect(page.getByRole("button", { name: "Get quotes" })).toBeVisible();
  await page.goto("/proofs");
  await expect(page.getByRole("heading", { name: "Guard checks" })).toBeVisible();
  await page.getByRole("button", { name: "guard checks", exact: true }).click();
  for (const name of ["Dealer cancellation", "Execution after cancellation"])
    await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.getByRole("link", { name: "On Ice", exact: true }).click();
  await expect(page).toHaveURL(/\/proofs\/on-ice$/);
  await expect(page.getByRole("heading", { name: "Close a loan in an On Ice pool" })).toBeVisible();
  expect(writes).toEqual([]);
});

test("Download JSON keeps its surface and keyboard focus inside the expanded receipt", async ({ page, baseURL }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["dark", "light"]) {
    await page.context().addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
    await page.goto("/receipt/" + bundledReceipts.at(-1)!.txHash + "?source=saved_archive");
    await page.getByRole("button", { name: /^Transaction details/ }).click();
    const download = page.getByRole("link", { name: "Download JSON" });
    await page.keyboard.press("Tab");
    await download.focus();
    for (const width of [1440, 390, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await download.scrollIntoViewIfNeeded();
      await expect(download).toBeInViewport({ ratio: 1 });
      await expect(download).toHaveCSS("outline-width", "2px");
      await expect(download).toHaveCSS("background-color", theme === "dark" ? "rgb(18, 21, 27)" : "rgb(238, 243, 251)");
      expect(await download.evaluate(el => {
        const style = getComputedStyle(el);
        const outer = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
        const clip = el.closest(".fold > div")!.getBoundingClientRect();
        return getComputedStyle(el, "::before").content === "none" &&
          el.getBoundingClientRect().right + outer <= clip.right;
      })).toBe(true);
    }
  }
});

test("the 30 December V2.1 proof links to its own receipt and the complete five-transaction record",
  async ({ page, baseURL }) => {
    for (const [width, theme] of [[1440, "light"], [360, "dark"]] as const) {
      await page.context().addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/proofs");
      const links = page.getByRole("navigation", { name: /30 December 2026/ });
      const link = links.getByRole("link", { name: /L6524849/ });
      const path = "/receipt/" + onboardingReceipt.txHash + "?source=saved_archive";
      await expect(link).toHaveAttribute("href", path);
      await expect(page.getByRole("button", { name: /18 archived Testnet receipts/i })).toBeVisible();
      const download = links.getByRole("link", { name: /Two offers and five transactions/ });
      await expect(download).toHaveAttribute("href", "/settlement-6524849.json");
      await expect(download).toHaveAttribute("download");
      await checkLayout(page, "Independent V2.1 proof links");
      await link.press("Enter");
      await expect(page).toHaveURL(baseURL + path);
      await expect(page.getByText("Archive verified")).toBeVisible();
      await expect(page.getByLabel("Settlement summary").locator("dd")).toHaveText([
        "0 USDC", "250.1234567 XLM", "34.8807232 XLM",
      ]);
    }
    const response = await page.request.get("/settlement-6524849.json");
    expect(await response.json()).toEqual(evidence);
  });

test("signed-out receipts match public XDR with no wallet or quote access", async ({ browser, baseURL }) => {
  const clean = await browser.newContext({ baseURL, serviceWorkers: "block" });
  try {
    let calls = 0;
    await clean.route("**/api/**", r => { calls++; return r.abort(); });
    const page = await clean.newPage();
    for (const saved of [...bundledReceipts, onboardingReceipt]) {
      const expected = verifySaved(saved.txHash, saved);
      const path = "/receipt/" + saved.txHash;
      const api = "/api/receipts/" + saved.txHash;
      const archive = path + "?source=saved_archive";
      await page.goto(archive);
      await expect(page.getByRole("heading", { name: "Settlement receipt" })).toBeVisible();
      await expect(page.getByText("Archive verified")).toBeVisible();
      await expect(page.locator('[data-verification-source="saved_archive"]')).toBeVisible();
      await expect(page.getByText("Live RPC verified")).toHaveCount(0);
      await expect(page.getByText(saved.txHash, { exact: true })).toBeHidden();
      const terms = page.getByLabel("Settlement terms");
      await expect(terms).toBeVisible();
      await expect(terms.locator("dd")).toHaveText([
        amount(expected.terms.cap) + " USDC", amount(expected.networkFee.debitStroops) + " XLM", "L" + expected.terms.expiryLedger,
      ]);
      await expect(terms.locator(".digits + .asset")).toHaveText(["USDC", "XLM"]);
      await expect(terms.locator(".coin")).toHaveCount(0);
      await expect(page.getByLabel("Settlement summary").locator(".coin")).toHaveCount(3);
      await checkReceipt(page, { fee: expected.fee, remaining: expected.collateral.remaining });
      await expect(page.getByText(saved.txHash, { exact: true })).toBeVisible();
      await expect(page.locator('dt:has-text("Storage rent included") + dd'))
        .toHaveText(amount(expected.networkFee.rentStroops!) + " XLM");
      await expect(page.locator('dt:text-is("Payer account") + dd .value-id')).toHaveAttribute("title", expected.networkFee.payer);
      await expect(page.locator('dt:text-is("Initial fee debit") + dd'))
        .toHaveText(amount(expected.networkFee.debitStroops) + " XLM");
      await expect(page.locator('dt:text-is("Fee refund") + dd'))
        .toHaveText(amount(expected.networkFee.refundStroops) + " XLM");
      for (const url of [expected.stellarExpertTxUrl, expected.stellarExpertContractUrl, expected.horizonTxUrl])
        await expect(page.locator('a[href="' + url + '"]')).toHaveCount(1);
      expect(await (await clean.request.get(api + "?source=saved_archive")).json()).toEqual(expected);
      for (const width of [1366, 390, 360, 320]) {
        await page.setViewportSize({ width, height: width === 1366 ? 900 : width === 390 ? 844 : 800 });
        if (saved === bundledReceipts.at(-1) && width !== 320) await capture(page, "archived-receipt");
        else await checkLayout(page, "Archived receipt " + saved.txHash);
      }
      await page.goto(path);
      const response = await clean.request.get(api);
      expect(response.status()).toBe(200);
      expect(await response.json()).toEqual(expected);
      await expect(page.locator("[data-verification-source]")).toHaveAttribute("data-verification-source", "saved_archive");
      await checkReceipt(page, { fee: expected.fee, remaining: expected.collateral.remaining });
      await checkAmounts(page);
      await expect(page.getByText(saved.txHash, { exact: true })).toBeVisible();
      console.log(saved.txHash, "signed out, default and explicit archive verified");
    }
    await page.goto("/receipt/" + "0".repeat(64) + "?source=saved_archive");
    await expect(page.getByRole("heading", { name: "Receipt unavailable" })).toBeVisible();
    expect((await clean.request.get("/api/receipts/invalid")).status()).toBe(404);
    expect(await page.evaluate(() => [typeof window.testAccount, localStorage.length, sessionStorage.length]))
      .toEqual(["undefined", 0, 0]);
    expect(calls).toBe(0);
  } finally { await clean.close(); }
});

test("Proofs folds reverse smoothly, keep keyboard focus and respect reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/proofs");
  for (const name of [/18 archived Testnet receipts/i, /^guard checks$/i]) {
    const trigger = page.getByRole("button", { name });
    await trigger.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    const panel = page.locator('[id="' + await trigger.getAttribute("aria-controls") + '"]');
    await expect(panel).toBeVisible();
    await trigger.press("Space");
    await expect(trigger).toBeFocused();
    await expect(panel).toBeHidden();
    await expect(panel).toHaveAttribute("inert", "");
    await expect.poll(() => panel.evaluate(el => el.clientHeight)).toBe(0);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  const button = page.getByRole("button", { name: /18 archived Testnet receipts/i });
  await button.press("Enter");
  await expect(page.getByRole("navigation", { name: "Archived receipts" })).toBeVisible();
  expect(await button.evaluate(el => el.nextElementSibling!.getAnimations().length)).toBe(0);
});
