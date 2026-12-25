import { expect, test } from "@playwright/test";
import { after, balances, before, checking, hash, result } from "./sandbox-replay";
import { checkLayout } from "./check-layout";
import { checkAmounts, checkSettlementSizes } from "./amounts-ui";
import { amount } from "../lib/terms.ts";
import cancellation from "../evidence/stage3-freighter-cancellation.json" with { type: "json" };

// Public, signed Testnet fixtures. Block every outbound request and every write.
const settled = { ...checking.quote, state: "SETTLED", proof: balances.proof, sandbox: { before, after } };
test.beforeEach(async ({ context }) => {
  await context.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    return url.hostname === "127.0.0.1" && req.method() === "GET" && !url.pathname.startsWith("/api/") ?
      route.continue() : route.abort();
  });
});

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) {
  for (const theme of ["light", "dark"]) {
    test(`quote fixtures · ${width} · ${theme}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height });
      await context.addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      let fixture: object = checking.quote;
      let ledger = checking.quote.simulationLedger;
      const calls: string[] = [];
      await page.route("**/api/quotes/**", route => {
        calls.push(route.request().method());
        return route.fulfill({ json: { quote: fixture, ledger } });
      });
      const main = page.locator("main");
      const action = main.locator(".button.primary");
      const view = main.getByRole("link", { name: "Receipt", exact: true });
      const details = main.getByRole("button", { name: "Quote details" });
      async function screen(state: string) {
        await expect(main.locator("[data-state]")).toHaveAttribute("data-state", state);
        await expect(main.getByRole("list", { name: /Settlement|How settlement/ })).toHaveCount(0);
        await expect(details).toHaveAttribute("aria-expanded", "false");
        await expect(main.locator("[role=dialog]")).toHaveCount(0);
        await checkLayout(page, state);
        if (await action.count()) {
          await expect(action).toBeInViewport({ ratio: 1 });
          if (theme === "dark") {
            await page.mouse.move(0, 0);
            await expect(action).toHaveCSS("background-color", "rgb(234, 241, 252)");
            await expect(action).toHaveCSS("color", "rgb(11, 13, 17)");
            await action.hover();
            await expect(action).toHaveCSS("background-color", "rgb(255, 255, 255)");
          }
        }
      }
      await page.goto("/quote/local");
      await screen("DEALER_SIGNED");
      await expect(action).toHaveText("Connect Wallet");
      await expect(main.getByText("Stellar Testnet", { exact: true })).toHaveCount(0);
      await expect(main.getByLabel("Quote terms", { exact: true })).not.toContainText("Debt shares (raw)");
      await expect(main).not.toContainText("Residual debt");
      await expect(view).toHaveCount(0);
      for (const term of ["250.1234567 XLM", "34.8772331 XLM", "100.5000000 USDC",
        "L6351780", "Borrower network fee"]) {
        await expect(main.getByText(term, { exact: true }).filter({ visible: true })).toHaveCount(1);
      }
      await expect(main).not.toContainText("Dealer supplies the USDC");
      const capInfo = main.getByRole("button", { name: "Dealer repayment cap" });
      await expect(capInfo).toHaveText("!");
      const walletBox = await action.boundingBox();
      await capInfo.focus();
      await expect(page.getByRole("tooltip")).toContainText("Dealer supplies the USDC");
      expect(await action.boundingBox()).toEqual(walletBox);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("tooltip")).toBeHidden();
      await details.click();
      for (const party of ["borrower", "dealer"] as const) {
        await expect(main.getByRole("button", { name: "Copy " + party + " address" })).toBeVisible();
        await expect(main.locator('.parties code[aria-label="' + result.terms[party] + '"]')).toBeVisible();
      }
      await main.getByRole("button", { name: /Terms and contracts/ }).click();
      const shares = main.locator('.quote-details dt:text-is("Debt shares (raw)") + dd');
      await expect(shares).toBeVisible();
      await expect(shares).toHaveText(result.terms.debtShares);
      await page.goto("/quote/local?tx=" + hash);
      await screen("PENDING");
      await expect(main.getByRole("link", { name: "Stellar Expert", exact: true })).toHaveAttribute("href", result.stellarExpertTxUrl);
      await expect(main).not.toContainText("Residual debt");
      await expect(action).toHaveText("Re-check status");
      await action.click();
      await expect(action).toHaveText("Re-check status");
      await page.reload();
      await screen("PENDING");
      fixture = settled;
      await action.click();
      await screen("SETTLED");
      await expect(main.getByRole("heading", { name: "Settled quote" })).toBeVisible();
      await expect(main).not.toContainText(/Refresh quote|Expiry ledger|Quote expiry/);
      await expect(main.getByText("Residual debt")).toBeVisible();
      await checkSettlementSizes(main.getByLabel("Loan position", { exact: true }));
      const bounds = main.getByLabel("Settlement terms");
      await expect(bounds).toBeVisible();
      await expect(bounds.locator("dd").first()).toHaveText(amount(result.terms.cap) + " USDC");
      await expect(bounds.locator('dt:text-is("Initial fee debit") + dd')).toHaveText(amount(result.networkFee.debitStroops) + " XLM");
      await expect(bounds.locator('dt:text-is("Signed through") + dd')).toHaveText("L" + result.terms.expiryLedger);
      await expect(main).not.toContainText("Debt shares: 0");
      await expect(main).toContainText(amount(result.collateral.remaining));
      await expect(view).toHaveAttribute("href", "/receipt/" + hash);
      await page.reload();
      await screen("SETTLED");
      await details.focus();
      await expect(details).toHaveCSS("outline-width", "2px");
      await page.keyboard.press("Enter");
      for (const button of await main.locator(".quote-details .accordion > button").all()) await button.click();
      await checkLayout(page, "expanded quote");
      await checkAmounts(page);
      fixture = { ...checking.quote, state: "EXPIRED" };
      await page.goto("/quote/local");
      await screen("EXPIRED");
      await expect(main.getByText("New quote required")).toBeVisible();
      await expect(action).toHaveCount(0);
      fixture = cancellation.quote;
      await page.goto("/quote/" + cancellation.quote.id);
      await screen("CANCELLED");
      await expect(main.getByText("New quote required")).toBeVisible();
      await expect(main.getByText("Quoted payout")).toBeVisible();
      await expect(main.getByText("Loan open")).toBeVisible();
      await expect(main.getByText(/RPC simulation /)).toBeVisible();
      await main.getByRole("button", { name: "Blocked #8" }).click();
      await expect(page.getByRole("tooltip")).toContainText(cancellation.quote.rejection.error);
      await page.keyboard.press("Escape");
      await expect(view).toHaveCount(0);
      fixture = checking.quote;
      ledger = checking.quote.signedAt.ledger;
      await page.goto("/quote/local");
      await expect(main.getByRole("timer")).toContainText("Next check");
      await expect(main.getByText("Awaiting accrual")).toBeVisible();
      await checkLayout(page, "waiting for accrual");
      expect(new Set(calls)).toEqual(new Set(["GET"]));
      expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
    });
  }
}

test("unverified settlement fixtures never display Residual debt or a receipt link", async ({ page }) => {
  const { proof } = settled;
  let fixture: object;
  await page.route("**/api/quotes/local", r => r.fulfill({ json: { quote: fixture } }));
  for (const bad of [undefined, { ...proof, txHash: "a".repeat(64) }, { ...proof, payout: "1" },
    { ...proof, collateral: { ...proof.collateral, remaining: "348765433" } },
    { ...proof, collateral: { ...proof.collateral, sharesBurned: "1" } },
    { ...proof, after: { ...proof.after, debt: "1" } }, { ...proof, after: { ...proof.after, debtShares: "1" } }]) {
    fixture = { ...settled, proof: bad };
    await page.goto("/quote/local");
    await expect(page.getByRole("heading", { name: "Quote unavailable" })).toBeVisible();
    await expect(page.locator("main")).not.toContainText(/Residual debt|Receipt/);
  }
});

test("ambiguous pending quote links cannot open a new signing path", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/quotes/**", route => {
    requests++;
    return route.fulfill({ json: { quote: checking.quote } });
  });
  for (const pointer of ["", "invalid", hash + "&tx=" + hash]) {
    await page.goto("/quote/local?tx=" + pointer);
    await expect(page.locator("main").getByRole("alert")).toHaveText("Invalid transaction hash");
    await expect(page.locator("main .button, main .explorer")).toHaveCount(0);
  }
  expect(requests).toBe(0);
});
