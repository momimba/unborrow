import { expect, test, type Page } from "@playwright/test";
import archiveB from "../records/receipts/blend-v21-6425671.json" with { type: "json" };
import { verifySaved, type Receipt } from "../lib/receipts.ts";
import { amount } from "../lib/terms.ts";
import { checkLayout } from "./check-layout";
import { after, balances, before, checking, closed, hash, loan, replay, result as a, verified } from "./sandbox-replay";

const b = verifySaved(archiveB.txHash, archiveB);
const api = "/api/receipts/";
const receipt = "/receipt/" + hash;
const pointer = "/sandbox?tx=" + hash;
const start = (page: Page) => page.getByRole("button", { name: "Get quotes" });
const open = (page: Page) => page.getByRole("link", { name: "Receipt", exact: true });
const explorer = (page: Page) => page.getByRole("link", { name: "Stellar Expert", exact: true });
const newRun = (page: Page) => page.getByRole("link", { name: "Start new run" });
const details = (page: Page) => page.getByRole("button", { name: /Technical details/ });

async function storage(page: Page) {
  expect(await page.evaluate(() => [Reflect.get(window, "storageWrites"), localStorage.length, sessionStorage.length]))
    .toEqual([0, 0, 0]);
  const state = await page.evaluate(() => JSON.stringify(history.state));
  expect(state).not.toMatch(/\bS[A-Z2-7]{55}\b|privateKey|secretKey|signedEntry|positionXdr|seed/);
}

async function expectRestored(page: Page, result: Receipt, withSimulation = false) {
  const panel = page.locator('[data-step="restored"]');
  await expect(panel).toBeVisible();
  await expect(panel.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
  const blocked = panel.getByText("Direct withdrawal blocked in simulation", { exact: true });
  await expect(blocked).toHaveCount(withSimulation ? 1 : 0);
  await expect(blocked).toBeHidden();
  await expect(panel.getByRole("list", { name: "Settlement steps" })).toHaveCount(0);
  await expect(panel.getByText("L" + result.ledger, { exact: true })).toBeHidden();
  await expect(panel.locator(".debt-row .amount")).toHaveText("0 USDC");
  await expect(panel.locator('[aria-label="Loan position"] .digits + .coin + .asset')).toHaveText(["USDC", "XLM", "XLM"]);
  await expect(details(page)).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
  await expect(panel.locator('dt:text-is("Residual debt") + dd')).toHaveText("0.0000000 USDC");
  await expect(panel.locator('dt:has-text("Remaining collateral") + dd .amount').last())
    .toHaveText(amount(result.collateral.remaining).replace(/\.?0+$/, "") + " XLM");
  await expect(panel.locator('dt:has-text("Paid to dealer") + dd .amount').last())
    .toHaveText(amount(result.payout) + " XLM");
  await expect(explorer(page)).toHaveCount(0);
  await expect(open(page)).toHaveAttribute("href", "/receipt/" + result.txHash + "?from=sandbox");
  await expect(start(page)).toHaveCount(0);
  await expect(newRun(page)).toHaveAttribute("href", "/sandbox");
  await storage(page);
}

for (const destination of ["settled quote", "receipt", "contextual Back", "reload"]) {
  test("completed A survives " + destination + " without a new run or a different receipt", async ({ page, baseURL }) => {
    const commands: string[] = [], requests: string[] = [];
    // The test-side observer outlives full reloads and discarded pages.
    await page.exposeFunction("observeCommand", (action: string) => commands.push(action));
    const send = await replay(page, "/sandbox?demo=1#main");
    const quote = { ...checking.quote, state: "SETTLED", proof: balances.proof, sandbox: { before, after } };
    let release!: () => void;
    const loading = new Promise<void>(resolve => { release = resolve; });
    await page.context().route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      requests.push(request.method() + " " + path);
      if (request.method() !== "GET") return route.abort();
      if (path === "/api/quotes/" + quote.id) {
        await loading;
        return route.fulfill({ json: { quote, ledger: a.ledger + 50 } });
      }
      return route.fulfill({ json: path === api + hash ? a : b });
    });
    const historyInfo = () => page.evaluate(() => [history.length, ...Object.keys(history.state || {}).sort()]);
    const initial = await historyInfo();
    const pinned = baseURL + "/sandbox?demo=1&tx=" + hash + "#main";
    await start(page).click();
    await send(checking);
    await expect(page).toHaveURL(pinned);
    await send(closed);
    await expect(page).toHaveURL(pinned);
    expect(await historyInfo()).toEqual(initial);
    await expect(open(page)).toHaveCount(0);
    await send(balances);
    await expect(open(page)).toHaveCount(0);
    await send(verified);
    await expect(open(page)).toBeVisible();
    await expect(page.getByRole("button", { name: /Copy receipt link|Copy link/ })).toHaveCount(0);
    expect(requests).toEqual([]);
    await storage(page);

    if (destination === "reload") {
      await page.reload();
    } else if (destination === "settled quote") {
      await details(page).click();
      await page.getByRole("link", { name: "Settled quote" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Loading quote" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Reading quote…" })).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator("main .sheet")).toHaveCount(0);
      const widths = [1440, 390, 360];
      for (const width of widths) {
        await page.setViewportSize({ width, height: 800 });
        await checkLayout(page, "Inline quote loader");
      }
      release();
      await expect(page.getByRole("heading", { name: "Settled quote" })).toBeVisible();
      await expect(page.locator('dt:text-is("Settlement ledger") + dd')).toHaveText("L" + a.ledger);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 800 });
        await checkLayout(page, "Settled quote");
        await expect(open(page)).toBeInViewport({ ratio: 1 });
      }
      await expect(page.locator("main")).not.toContainText(/Refresh quote|Expiry ledger/);
      await expect(page.locator('[aria-label="Loan position"] .digits + .coin + .asset')).toHaveText(["USDC", "XLM", "XLM"]);
      await page.getByRole("button", { name: "Copy receipt link" }).click();
      expect(await page.evaluate(() => Reflect.get(window, "copiedLink"))).toBe(baseURL + receipt);
      await page.goBack();
    } else {
      await open(page).click();
      await expect(page.getByRole("heading", { name: "Settlement receipt" })).toBeVisible({ timeout: 20_000 });
      await page.getByRole("button", { name: "Copy link" }).click();
      expect(await page.evaluate(() => Reflect.get(window, "copiedLink"))).toBe(baseURL + receipt);
      const back = page.getByRole("link", { name: "Back to Sandbox" });
      await expect(back).toHaveAttribute("href", pointer);
      if (destination === "contextual Back") await back.click();
      else await page.goBack();
    }
    await expect(page).toHaveURL(destination === "contextual Back" ? baseURL + pointer : pinned);
    await expectRestored(page, a, destination !== "reload");
    await expect(page.locator("main")).not.toContainText(amount(b.collateral.remaining));
    expect(requests).toContain("GET " + api + hash);
    expect(requests.every(path => path === "GET " + api + hash ||
      (destination === "settled quote" && path === "GET /api/quotes/" + quote.id))).toBe(true);
    await newRun(page).click();
    await expect(page).toHaveURL(baseURL + "/sandbox");
    await expect(start(page)).toBeEnabled();
    await expect(page.locator("main")).not.toContainText(/Withdrawal blocked|Residual debt/);
    await storage(page);
    expect(commands).toEqual(["run"]);
  });
}

test("direct A and B restore their own numbers without adopting the example simulation", async ({ page }) => {
  await replay(page);
  expect(a.txHash).not.toBe(b.txHash);
  expect(a.debtSpent).not.toBe(b.debtSpent);
  expect(a.collateral.remaining).not.toBe(b.collateral.remaining);
  const requests: string[] = [];
  await page.context().route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    requests.push(request.method() + " " + path);
    return route.fulfill({ json: path === api + hash ? a : b });
  });
  for (const result of [a, b]) {
    await page.goto("/sandbox?preview=settled&tx=" + result.txHash);
    await expectRestored(page, result);
    await expect(page.locator("main")).not.toContainText(/InvalidHf|Direct withdrawal blocked|Soroswap/);
    await expect(details(page)).toBeVisible();
    await details(page).click();
    await expect(page.getByText("Archived settlement")).toBeVisible();
    await expect(page.getByRole("link", { name: "Settled quote" })).toHaveCount(0);
    expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual([]);
  }
  expect(requests).toEqual(["GET " + api + hash, "GET " + api + b.txHash]);
});

for (const width of [1440, 390, 360]) {
  test("delayed, unavailable and mismatched proofs preserve the explorer at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 720 });
    await page.clock.install();
    await replay(page);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let response = { status: 200, json: a };
    const requests: string[] = [];
    await page.context().route("**/api/**", async route => {
      const r = route.request();
      requests.push(r.method() + " " + new URL(r.url()).pathname);
      await gate;
      return route.fulfill(response);
    });
    await page.goto(pointer);
    const status = page.locator("main").getByRole("status");
    const retry = page.getByRole("button", { name: "Re-check status" });
    await page.evaluate(() => document.fonts.ready);
    const position = () => explorer(page).evaluate(n => {
      const rect = n.getBoundingClientRect();
      return [rect.x, rect.y + scrollY, rect.width, rect.height];
    });
    const original = await position();
    async function unverified(text: string) {
      await expect(status).toHaveText(text);
      await expect(page.locator("main")).not.toContainText(/Residual debt|Receipt verified|Withdrawal blocked/);
      await expect(start(page)).toHaveCount(0);
      await expect(open(page)).toHaveCount(0);
      await expect(explorer(page)).toHaveAttribute("href", a.stellarExpertTxUrl);
      await expect(newRun(page)).toHaveCount(0);
      expect(await position()).toEqual(original);
      await checkLayout(page, text);
      await storage(page);
    }
    await unverified("Checking transaction");
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    await page.clock.fastForward(6_100);
    await unverified("Receipt lookup delayed");
    await expect(retry).toBeEnabled();
    response = { status: 404, json: a };
    release();
    await unverified("Receipt unavailable");
    for (const [code, data, message] of [
      [503, a, "Receipt lookup delayed"], [200, b, "Receipt unavailable"],
      [200, { ...a, residualShares: "1" }, "Receipt unavailable"],
      [200, { ...a, residualDebt: "1" }, "Receipt unavailable"],
      [200, { ...a, quoteHash: b.quoteHash }, "Receipt unavailable"],
    ] as const) {
      response = { status: code, json: data };
      const previous = requests.length;
      await retry.click();
      await expect.poll(() => requests.length).toBeGreaterThan(previous);
      await unverified(message);
    }
    response = { status: 200, json: a };
    await retry.click();
    await expectRestored(page, a);
    await expect(open(page)).toBeInViewport();
    await checkLayout(page, "After a read-only retry");
    expect(new Set(requests)).toEqual(new Set(["GET " + api + hash]));
    expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual([]);
  });
}

test("a verified close with an unrelated withdrawal observation never presents the simulation as evidence", async ({ page }) => {
  const send = await replay(page);
  await start(page).click();
  const quote = { ...checking.quote, sandbox: { before: { ...before, collateralShares: b.collateral.sharesBefore } } };
  for (const stage of [checking, closed, balances, verified]) await send({ ...stage, quote });
  await expect(open(page)).toBeVisible();
  await expect(page.locator(".debt-row").getByText("Residual debt", { exact: true })).toBeVisible();
  await details(page).click();
  await expect(page.locator("main")).not.toContainText(/Direct withdrawal blocked|InvalidHf|Withdrawal evidence|Settled quote/);
  await expect(explorer(page)).toHaveCount(0);
});

test("malformed and duplicate pointers never fetch or fall through to Ready", async ({ page }) => {
  await replay(page);
  const calls: string[] = [];
  await page.context().route("**/api/**", route => { calls.push(route.request().url()); return route.abort(); });
  for (const query of ["tx=", "tx=wrong", "tx=" + hash + "&tx=" + b.txHash]) {
    await page.goto("/sandbox?" + query);
    await expect(page.getByRole("status")).toHaveText("Invalid transaction hash");
    await expect(page.getByRole("link", { name: "Back to Sandbox" })).toBeVisible();
    await expect(start(page)).toHaveCount(0);
    await expect(open(page)).toHaveCount(0);
    await expect(explorer(page)).toHaveCount(0);
    await storage(page);
  }
  expect(calls).toEqual([]);
});

const palettes = {
  light: {
    track: "rgb(186, 203, 225)", active: "rgb(37, 99, 235)", completed: "rgb(117, 148, 188)",
    ink: "rgb(14, 19, 27)", link: "rgb(37, 99, 235)", focus: "rgb(37, 99, 235)",
  },
  dark: {
    track: "rgb(65, 79, 99)", active: "rgb(148, 189, 255)", completed: "rgb(106, 134, 172)",
    ink: "rgb(243, 246, 252)", link: "rgb(96, 165, 250)", focus: "rgb(59, 130, 246)",
  },
};

for (const theme of ["light", "dark"] as const) {
  for (const width of [1440, 390, 360]) {
    const mobile = width < 600;
    test.describe(theme + " Sandbox at " + width, () => {
      test.use({ viewport: { width, height: mobile ? 720 : 900 }, isMobile: mobile, hasTouch: mobile });
      for (const motion of ["no-preference", "reduce"] as const) {
        test("keyboard progress and proof handoff with motion " + motion, async ({ page, baseURL }) => {
          await page.context().addCookies([{ url: baseURL!, name: "cq_theme", value: theme }]);
          await page.emulateMedia({ reducedMotion: motion });
          const send = await replay(page);
          const colors = palettes[theme];
          const main = page.locator("main");
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          const strip = main.getByRole("list", { name: "Settlement steps" });
          const active = strip.locator("li[aria-current=step]");
          const status = main.getByRole("status");
          const rect = (node: ReturnType<typeof start>) => node.evaluate(n => {
            const box = n.getBoundingClientRect();
            return [box.x, box.y + scrollY, box.width, box.height];
          });
          const slot = await rect(start(page));
          await start(page).focus();
          await page.keyboard.press("Enter");
          await send({ step: "sign", loan });
          await expect(status).toHaveText("Checking withdrawal");
          await expect(strip.locator("li")).toHaveCount(5);
          expect(await rect(strip.locator(".."))).toEqual(slot);
          const frame = await rect(strip);
          expect(frame.slice(2)).toEqual([slot[2], 5]);
          await expect(strip).toHaveCSS("column-gap", "5px");
          await expect(strip.locator("..")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
          await expect(strip.locator("..")).toHaveCSS("border-top-width", "0px");
          await expect(strip.locator("li").first()).toHaveCSS("background-color", colors.completed);
          await expect(strip.locator("li").last()).toHaveCSS("background-color", colors.track);
          await expect(active).toHaveCSS("background-color", colors.active);
          const animated = await strip.locator("li").evaluateAll(segments =>
            segments.map(n => getComputedStyle(n, "::before").animationName !== "none"));
          expect(animated).toEqual([false, false, motion === "no-preference", false, false]);
          await expect(status).not.toContainText(/\d+s|%/);
          await checkLayout(page, "Checking withdrawal");
          await send(checking);
          const blocked = main.getByText("Direct withdrawal blocked in simulation", { exact: true });
          await expect(blocked).toBeHidden();
          await expect(explorer(page)).toHaveCSS("color", colors.link);
          const link = await rect(explorer(page));
          await explorer(page).scrollIntoViewIfNeeded();
          await expect(explorer(page)).toBeInViewport({ ratio: 1 });
          const scroll = await page.evaluate(() => scrollY);
          await send({ ...checking, step: "pending" });
          const recheck = page.getByRole("button", { name: "Re-check status" });
          await expect(recheck).toBeVisible();
          await expect(status).toHaveText("Status unknown");
          expect(await rect(explorer(page))).toEqual(link);
          await recheck.focus();
          await page.keyboard.press("Enter");
          await expect(active).toHaveAttribute("aria-label", "Checking transaction");
          await send(closed);
          await send(balances);
          const debt = main.locator(".debt-row").getByText("Residual debt", { exact: true });
          await expect(debt).toHaveCount(0);
          await expect(status).toHaveText("Verifying receipt");
          await expect(active).toHaveCSS("background-color", colors.active);
          await expect(strip.locator("li[data-complete=true]")).toHaveCount(4);
          await expect(open(page)).toHaveCount(0);
          expect(await rect(strip)).toEqual(frame);
          expect(await rect(explorer(page))).toEqual(link);
          await checkLayout(page, "Checking the receipt before the handoff");
          await send(verified);
          await expect(debt).toHaveCSS("color", colors.ink);
          await expect(main.locator(".debt-row dd .digits")).toHaveCSS("color", colors.ink);
          await expect(main.locator(".debt-row dt")).toHaveText("Residual debt");
          await expect(main.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
          await expect(blocked).toBeHidden();
          await expect(strip).toHaveCount(0);
          await expect(open(page)).toBeVisible();
          const [x, y, w, h] = await rect(open(page));
          expect([x, w, h]).toEqual([slot[0], slot[2], slot[3]]);
          expect(y).toBeLessThan(slot[1]);
          await expect(explorer(page)).toHaveCount(0);
          expect(await page.evaluate(() => scrollY)).toBe(scroll);
          await expect(open(page)).toBeInViewport({ ratio: 1 });
          await expect(main.locator(".button.primary")).toHaveCount(1);
          await checkLayout(page, "Verified receipt");
          await details(page).focus();
          await page.keyboard.press("Enter");
          await expect(details(page)).toHaveAttribute("aria-expanded", "true");
          await expect(main.getByRole("link", { name: "Settled quote" })).toBeVisible();
          await expect(blocked).toBeVisible();
          const loanLink = main.getByRole("link", { name: "Stellar Expert transaction " + loan });
          await expect(loanLink).toBeVisible();
          await loanLink.focus();
          await expect(loanLink).toHaveCSS("outline-color", colors.focus);
          await expect(loanLink).toHaveCSS("outline-width", "2px");
          await checkLayout(page, "Technical details");
          await storage(page);
          expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual(["run", hash]);
        });
      }
    });
  }
}
