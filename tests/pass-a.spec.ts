import { expect, test, type Page } from "@playwright/test";
import { checkLayout } from "./check-layout";
import { checkSettlementSizes } from "./amounts-ui";
import rejections from "../evidence/stage2-verification.json" with { type: "json" };
import finalized from "../records/receipts/run1-tight.json" with { type: "json" };
import savedDemo from "../records/receipts/blend-v21-rfq-6484338.json" with { type: "json" };
import unrelated from "../records/receipts/blend-v21-6425671.json" with { type: "json" };
import { after, balances, checking, closed, draft, hash, loan, replay, replayRpc, result, signed, verified } from "./sandbox-replay";

const start = (page: Page) => page.getByRole("button", { name: "Get quotes" });
const receipt = (page: Page) => page.getByRole("link", { name: "Receipt", exact: true });
const transaction = (page: Page) => page.getByRole("link", { name: "Stellar Expert", exact: true });
const path = "/receipt/" + hash;

async function clean(page: Page) {
  expect(await page.evaluate(() => [Reflect.get(window, "storageWrites"), localStorage.length, sessionStorage.length]))
    .toEqual([0, 0, 0]);
}

async function layout(page: Page) {
  await checkLayout(page, "Sandbox and receipt proof flow");
  await expect(page.locator("main .asset .coin, main .unit-name")).toHaveCount(0);
  await expect(page.locator('dl:is([aria-label="Loan position"], [aria-label="Settlement summary"]) .digits + .coin + .asset'))
    .toHaveCount(3);
}

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) {
  test.describe("Proof flow at " + width, () => {
    const mobile = width < 600;
    const reduced = width === 360;
    test.use({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile, reducedMotion: reduced ? "reduce" : "no-preference" });

    test("frameless progress, stable evidence, verified receipt and clean contextual navigation", async ({ page, baseURL }) => {
      await page.context().addCookies([{ name: "cq_theme", value: "light", url: baseURL! }]);
      const send = await replay(page);
      const main = page.locator("main");
      const status = main.getByRole("status");
      const slot = await start(page).boundingBox();
      const payout = page.locator('dt:text-is("To dealer") + dd .amount');
      const agreed = await payout.boundingBox();
      await start(page).click();
      const track = main.getByRole("list", { name: "Settlement steps" });
      await expect(track.locator("li")).toHaveCount(5);
      expect(await track.locator("..").boundingBox()).toEqual(slot);
      await expect(status).toHaveAttribute("aria-live", "polite");
      await expect(status).toHaveText("Funding accounts");
      await expect(status).not.toContainText(/\d+s|%/);
      await expect(main).not.toContainText(/We’ll check|Keep this tab/);
      await expect(main).not.toContainText(/Saved simulation|Withdrawal blocked|In progress|InvalidHf/);
      const active = track.locator('[aria-current="step"]');
      const completed = track.locator("[data-complete=true]");
      await expect(completed).toHaveCount(0);
      const glint = await active.evaluate(el => getComputedStyle(el, "::before").animationName);
      expect(glint === "none").toBe(reduced);
      await send({ step: "loan" });
      await expect(completed).toHaveCount(1);
      await expect(active).toHaveAttribute("aria-label", "Opening loan");
      await send({ step: "sign", loan });
      await expect(completed).toHaveCount(2);
      await expect(active).toHaveAttribute("aria-label", "Checking withdrawal");
      await send({ step: "sign", loan, quote: draft });
      await expect(completed).toHaveCount(2);
      await expect(active).toHaveAttribute("aria-label", "Authorizing quote");
      await expect(status).toHaveText("Authorizing quote");
      await expect(main.getByText("Direct withdrawal blocked in simulation")).toBeHidden();
      await expect(main.getByRole("button", { name: "Technical details" })).toHaveAttribute("aria-expanded", "false");
      await send({ step: "wait", loan, quote: signed, ledger: after.signedLedger });
      await expect(status).toHaveText("Waiting for accrual");
      await send(checking);
      await expect(status).toHaveText("Checking transaction");
      await expect(main).not.toContainText("Submitted");
      const link = transaction(page);
      await expect(link).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + hash);
      await expect(link).toHaveText("Stellar Expert");
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(main.getByRole("link", { name: "Stellar Expert transaction " + loan })).toHaveCount(0);
      await send({ ...checking, submitted: true });
      await expect(status).toHaveText("Checking transaction");
      await expect(main).not.toContainText("Submitted");
      await expect(receipt(page)).toHaveCount(0);
      await expect(completed).toHaveCount(3);
      await layout(page);

      // Deliberately bring the link into view. Updates should never move the reader.
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeInViewport({ ratio: 1 });
      const evidence = () => link.evaluate(a => {
        const { x, top, width, height } = a.getBoundingClientRect();
        return [scrollY, x, top + scrollY, width, height];
      });
      const positions = await evidence();
      await send(closed);
      await expect(main.locator(".debt-row").getByText("Residual debt", { exact: true })).toHaveCount(0);
      await expect(completed).toHaveCount(4);
      await expect(active).toHaveAttribute("aria-label", "Verifying balances");
      await expect(status).toHaveText("Verifying balances");
      await expect(receipt(page)).toHaveCount(0);
      expect(await evidence()).toEqual(positions);
      const duration = await main.locator(".debt-row").evaluate(el => getComputedStyle(el).animationDuration);
      expect(parseFloat(duration)).toBe(0);
      await send(balances);
      await expect(status).toHaveText("Verifying receipt");
      await expect(receipt(page)).toHaveCount(0);
      await send(verified);
      await expect(track).toHaveCount(0);
      await expect(main.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
      await expect(main.locator(".debt-row .amount")).toHaveText("0 USDC");
      await expect(main.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
      await expect(receipt(page)).toHaveAttribute("href", path + "?from=sandbox");
      await expect(link).toHaveCount(0);
      const offset = await page.evaluate(() => scrollY);
      const paid = await page.locator('dt:text-is("Paid to dealer") + dd .amount').boundingBox();
      expect(paid!.x + paid!.width).toBeCloseTo(agreed!.x + agreed!.width, 0);
      const open = await receipt(page).boundingBox();
      expect(open).toMatchObject({ x: slot!.x, width: slot!.width, height: slot!.height });
      expect(open!.y + offset).toBeLessThan(slot!.y);
      await clean(page);
      await layout(page);

      await receipt(page).click();
      await expect(page).toHaveURL(baseURL + path + "?from=sandbox", { timeout: 20000 });
      await expect(page.locator("header nav [aria-current], header .indicator")).toHaveCount(0);
      const back = page.getByRole("link", { name: "Back to Sandbox" });
      await expect(back).toHaveAttribute("href", "/sandbox?tx=" + hash);
      if (mobile) {
        const menu = page.getByRole("button", { name: "Menu" });
        await menu.click();
        const mobileNav = page.getByRole("navigation", { name: "Mobile" });
        await expect(mobileNav).toBeVisible();
        await expect(mobileNav.locator("[aria-current]")).toHaveCount(0);
        await page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: "Close", exact: true }).click();
        await expect(mobileNav).toBeHidden();
        await expect(menu).toBeFocused();
      }
      const summary = page.locator('dl[aria-label="Settlement summary"]');
      await expect(summary).not.toContainText("Debt shares: 0");
      await checkSettlementSizes(summary);
      await expect(page.getByRole("link", { name: "Transaction on Stellar Expert" }))
        .toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + hash);
      for (const dark of [false, true]) {
        if (dark) {
          if (mobile) await page.getByRole("button", { name: "Menu" }).click();
          await page.getByRole("button", { name: "Switch to dark mode" }).click();
          if (mobile) {
            await page.keyboard.press("Escape");
            await expect(page.getByRole("dialog", { name: "Menu" })).toBeHidden();
          }
        }
        await expect(page.locator("html")).toHaveAttribute("data-theme", dark ? "dark" : "light");
        const label = dark ? "rgb(148, 160, 180)" : "rgb(82, 96, 117)";
        const details = main.getByRole("button", { name: /^Transaction details/ });
        await expect(details).toHaveAttribute("aria-expanded", "false");
        await expect(main.locator(".raw")).toBeHidden();
        await details.click();
        await expect(main.locator(".raw")).toBeVisible();
        await expect(main.locator(".raw")).toHaveCSS("color", label);
        await expect(page.getByRole("button", { name: /^Network fee/ })).toHaveCSS("color", label);
        await expect(summary.locator(".digits").first()).toHaveCSS("color", dark ? "rgb(243, 246, 252)" : "rgb(14, 19, 27)");
        const copy = main.locator("button.copy:not(.icon-only)");
        await expect(copy).toHaveAccessibleName("Copy link");
        await expect(page.locator("html[data-switching]")).toHaveCount(0);
        // The reveal can make the link visible before its grid row and the
        // newly visible mono face have reached their final dimensions.
        await main.locator(".fold").evaluate(async panel => {
          await document.fonts.ready;
          await Promise.all(panel.getAnimations().map(animation => animation.finished));
        });
        const controls = () => main.locator("button.copy, a[download]").evaluateAll(nodes => nodes.map(n => {
          const box = n.getBoundingClientRect();
          return [box.x, box.y + scrollY, box.width, box.height];
        }));
        const original = await controls();
        await copy.click();
        await expect(copy).toHaveAccessibleName("Copied");
        await expect(copy).toHaveCSS("color", dark ? "rgb(52, 211, 153)" : "rgb(4, 120, 87)");
        expect(await page.evaluate(() => Reflect.get(window, "copiedLink"))).toBe(baseURL + path);
        expect(await controls()).toEqual(original);
        await layout(page);
        await clean(page);
        if (!dark) await page.reload();
      }
      await page.context().route("**/api/receipts/" + hash, route => route.fulfill({ json: result }));
      await back.click();
      await expect(receipt(page)).toHaveAttribute("href", path + "?from=sandbox");
      await expect(start(page)).toHaveCount(0);
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "Settlement receipt" })).toBeVisible();
      await expect(back).toHaveCount(0);
      await expect(page.locator("header nav [aria-current], header .indicator")).toHaveCount(0);
      await clean(page);
    });
  });
}

test("the saved receipt stays still during setup and opens separately without interrupting the run", async ({ page }) => {
  await page.clock.install();
  const send = await replay(page);
  await start(page).click();
  const example = page.getByRole("link", { name: "Saved receipt" });
  await expect(example).toHaveAttribute("target", "_blank");
  await expect(example).toHaveAttribute("rel", "noopener noreferrer");
  const original = await example.boundingBox();
  await page.clock.fastForward(15500);
  await expect(page.getByRole("status")).toHaveText("Funding accounts");
  await expect(example).not.toHaveAttribute("data-slow");
  expect(await example.boundingBox()).toEqual(original);
  const popup = page.context().waitForEvent("page");
  await example.click();
  const saved = await popup;
  await expect(saved.getByText("Archive verified")).toBeVisible();
  await expect(saved.getByRole("link", { name: "Back to Sandbox" })).toHaveAttribute("href", "/sandbox?tx=" + savedDemo.txHash);
  await saved.close();
  await send({ step: "loan" });
  await expect(page.getByRole("status")).toHaveText("Opening loan");
  await expect(page.getByRole("status")).not.toContainText(/\d+s|%/);
  expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual(["run"]);
});

test("a balance timeout and page interruption keep the close, hash and read-only action", async ({ page }) => {
  await page.clock.install();
  const send = await replay(page);
  await start(page).click();
  await send(checking);
  await send(closed);
  await page.clock.fastForward(46000);
  const retry = page.getByRole("button", { name: "Re-check status" });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(page.getByRole("status")).toHaveText("Verifying balances");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(retry).toBeEnabled();
  await expect(page.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
  await expect(page.locator(".debt-row .amount").last()).toHaveText("0 USDC");
  await expect(transaction(page)).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + hash);
  await expect(receipt(page)).toHaveCount(0);
  await expect(start(page)).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual(["run", hash]);
  await clean(page);
});

test("ambiguous send, timeout, NOT_FOUND and finalized failure read only the original hash", async ({ page }) => {
  await page.clock.install();
  const send = await replay(page);
  const failure = rejections.transactions.find(tx => tx.status === "FAILED")!;
  const id = failure.txHash;
  await start(page).click();
  await send({ ...checking, hash: id, quote: { ...checking.quote, pendingHash: id } });
  const main = page.locator("main");
  const retry = page.getByRole("button", { name: "Re-check status" });
  await page.clock.fastForward(79000);
  await expect(retry).toHaveCount(0);
  await expect(main).not.toContainText(/Submitted|failed|Failure|fresh run/);
  await page.clock.fastForward(2000);
  await expect(retry).toBeEnabled();
  await expect(transaction(page)).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + id);
  let release!: () => void;
  const firstRead = new Promise<void>(resolve => { release = resolve; });
  let lookups = 0;
  const reads = await replayRpc(page, async () => {
    if (++lookups > 1) return failure;
    await firstRead;
    return { status: "NOT_FOUND" };
  });
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(start(page)).toHaveCount(0);
  await expect(main.getByRole("status")).toHaveText("Checking transaction");
  release();
  await expect(retry).toBeEnabled();
  await expect(transaction(page)).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + id);
  await expect(main.getByRole("alert")).toHaveCount(0);
  await expect(main).not.toContainText(/Submitted|failed|Failure|fresh run/);
  await retry.click();
  await expect(main.getByRole("status")).toHaveText("Settlement failed");
  await expect(main).toContainText("L" + failure.ledger);
  await expect(main).not.toContainText(/Residual debt|Receipt verified|Checking transaction/);
  await expect(transaction(page)).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + id);
  await expect(retry).toHaveCount(0);
  await expect(receipt(page)).toHaveCount(0);
  expect(reads).toEqual(Array(2).fill({ method: "getTransaction", hash: id }));
  expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual(["run"]);
  await clean(page);
});

test("a read-only re-check verifies actual settlement XDR before reporting a close with missing balances", async ({ page }) => {
  const send = await replay(page);
  await start(page).click();
  await send(checking);
  await send({ ...checking, step: "pending" });
  // An unrelated successful guard transaction must not close this loan.
  let matches = false;
  const calls: string[] = [];
  await page.context().route("**/api/**", route => {
    calls.push(route.request().url());
    return route.abort();
  });
  const reads = await replayRpc(page, () => matches ? finalized : unrelated);
  const recheck = page.getByRole("button", { name: "Re-check status" });
  await recheck.click();
  await expect(recheck).toBeEnabled();
  await expect(page.locator("main")).not.toContainText(/Residual debt|Receipt verified|Settlement failed/);
  matches = true;
  await recheck.click();
  const retry = page.getByRole("button", { name: "Re-check status" });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(page.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
  await expect(page.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
  await expect(transaction(page)).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + hash);
  await expect(receipt(page)).toHaveCount(0);
  expect(reads.filter(r => r.method === "getTransaction").map(r => r.hash)).toEqual(Array(4).fill(hash));
  expect(reads.every(r => ["getTransaction", "getLedgerEntries", "simulateTransaction"].includes(r.method))).toBe(true);
  expect(calls).toEqual([]);
  await clean(page);
});

test("unavailable evidence never undoes a close and the real retry worker only GETs the matching receipt", async ({ page }) => {
  const send = await replay(page);
  await start(page).click();
  await send(checking);
  await send(closed);
  await send(balances);
  await send({ step: "failed" });
  const retry = page.getByRole("button", { name: "Re-check status" });
  const requests: string[] = [];
  await page.context().route("**/api/**", route => {
    requests.push(route.request().method() + " " + new URL(route.request().url()).pathname);
    return route.fulfill(requests.length === 2 ? { json: result } : { status: 404, json: { error: "Not available" } });
  });
  const reads = await replayRpc(page, () => null);
  for (const count of [1, 2]) {
    await expect(retry).toBeEnabled();
    await expect(page.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
    await expect(page.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
    await expect(transaction(page)).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + hash);
    await expect(receipt(page)).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(/Receipt verified|Get quotes|fresh run/i);
    await retry.click();
    await expect.poll(() => requests.length).toBe(count);
  }
  await expect(receipt(page)).toHaveAttribute("href", path + "?from=sandbox");
  expect(requests).toEqual(Array(2).fill("GET /api/receipts/" + hash));
  expect(reads).toEqual([]);
  await clean(page);
});

test("a missing or mismatched proof cannot close a different run", async ({ page }) => {
  const send = await replay(page);
  await start(page).click();
  await send(checking);
  for (const bad of [verified, { ...closed, loan: "0".repeat(64) }, { ...closed, quote: { ...closed.quote, id: "another" } },
    { ...closed, result: { ...result, txHash: "0".repeat(64) } },
    { ...closed, result: { ...result, residualShares: "1" } }, { ...closed, result: { ...result, residualDebt: "1" } }]) {
    await send(bad);
    await expect(page.locator("main")).not.toContainText(/Residual debt|Receipt verified/);
    await expect(transaction(page)).toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + hash);
    await page.getByRole("button", { name: "Re-check status" }).click();
  }
  await send(closed);
  await send({ ...verified, linked: false, proof: undefined });
  await expect(page.getByRole("button", { name: "Re-check status" })).toBeEnabled();
  await expect(page.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
  await expect(receipt(page)).toHaveCount(0);
});

test("desktop underline tracks the current route only, including after hover and focus", async ({ page }) => {
  await page.goto("/sandbox");
  const nav = page.getByRole("navigation", { name: "Main" });
  const indicator = nav.locator(".indicator");
  const proofs = nav.getByRole("link", { name: "Proofs" });
  await expect(nav.getByRole("link", { name: "Sandbox" })).toHaveAttribute("aria-current", "page");
  const position = await indicator.boundingBox();
  const initial = await proofs.evaluate(el => getComputedStyle(el).color);
  await proofs.hover();
  await expect(proofs).not.toHaveCSS("color", initial);
  await proofs.focus();
  expect(await indicator.boundingBox()).toEqual(position);
  await page.goto(path + "?source=saved_archive");
  await proofs.hover();
  await expect(indicator).toHaveCount(0);
  await expect(nav.locator("[aria-current]")).toHaveCount(0);
  await proofs.click();
  await expect(proofs).toHaveAttribute("aria-current", "page");
  await expect(indicator).toBeVisible();
});
