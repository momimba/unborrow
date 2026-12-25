import { expect, test, type Locator } from "@playwright/test";
import proof from "../evidence/on-ice-rehearsal.json" with { type: "json" };
import { checkAmounts } from "./amounts-ui";
import { checkLayout } from "./check-layout";

const transaction = "https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930";
const opening = ["285 XLM", "100.0000003 USDC", "0 USDC"];
const final = ["100.0000009 USDC", "250.1234567 XLM", "0 USDC", "34.8765433 XLM"];
const rfqLink = "/receipt/ad5f8a27b491e7f57be2982df263696c842fc1f3abddfe50cd807e3e632a2914?source=saved_archive";
const payouts = ["252.1234567 XLM", "250.1234567 XLM"];

async function geometry(dialog: Locator) {
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await checkLayout(dialog.page(), "Home replay");
  expect(await dialog.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
  const overlaps = await dialog.locator("button, a").evaluateAll(items => {
    const boxes = items.map(el => el.getBoundingClientRect());
    const name = (i: number) => items[i].getAttribute("aria-label") ?? items[i].textContent;
    return boxes.flatMap((a, i) => boxes.flatMap((b, j) =>
      j > i && a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top
        ? [[name(i), name(j)]] : []));
  });
  expect(overlaps).toEqual([]);
  return Promise.all([dialog, dialog.locator("section"), dialog.locator(".button.primary")].map(el => el.boundingBox()));
}

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800], [320, 568], [740, 360], [568, 320]]) {
  test.describe("Home replay at " + width, () => {
    const mobile = width < 600;
    test.use({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile });
    for (const theme of ["light", "dark"]) {
      test("one stationary position and a recorded close in " + theme, async ({ page, context, baseURL }) => {
        const reduced = width === 360 || width === 1280;
        await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
        await context.addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
        const issues: string[] = [];
        page.on("pageerror", e => issues.push(e.message));
        await context.route("**/*", route => {
          const req = route.request(), url = new URL(req.url());
          if (url.origin === baseURL && req.method() === "GET" && !url.pathname.startsWith("/api/")) return route.continue();
          issues.push(req.method() + " " + req.url());
          return route.abort();
        });
        await page.addInitScript(() => {
          let writes = 0, walletCalls = 0;
          const set = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (this === localStorage) writes++;
            return set.call(this, key, value);
          };
          addEventListener("message", e => {
            if (e.data?.source === "FREIGHTER_EXTERNAL_MSG_REQUEST") walletCalls++;
          });
          Object.defineProperty(window, "replayActivity", { get: () => [writes, localStorage.length, walletCalls] });
        });
        await page.goto("/");
        await expect(page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet" })).toBeEnabled();
        await page.evaluate(() => document.fonts.ready);
        const trigger = page.getByRole("button", { name: "How it works" });
        const dialog = page.getByRole("dialog", { name: "How it works" });
        const amounts = dialog.locator(".amount");
        const withdraw = dialog.getByRole("button", { name: "Replay withdrawal" });
        await trigger.click();
        await expect(dialog.getByRole("tab", { name: "Demo dealers" })).toHaveAttribute("aria-selected", "true");
        await expect(dialog.getByRole("region", { name: "Recorded Sandbox settlement on Testnet" })).toBeVisible();
        await expect(dialog.getByText("Sandbox · Testnet replay")).toHaveCount(0);
        await expect(dialog.getByRole("link", { name: "View receipt" })).toHaveAttribute("href", rfqLink);
        const offers = dialog.getByRole("group", { name: "Dealer payout quotes" });
        await expect(offers.locator(".amount")).toHaveText(payouts);
        await expect(offers.locator(".coin")).toHaveCount(2);
        const caption = dialog.getByText("XLM requested by each dealer");
        await expect(caption).toBeVisible();
        await expect(caption.locator("svg")).toHaveCount(0);
        await expect(offers.locator("svg.coin path").first()).toHaveCSS("stroke", "rgb(23, 41, 37)");
        await expect(amounts).toHaveText([...payouts, "100.0000098 USDC", "285.0003470 XLM"]);
        await expect(dialog.locator("dl dd").last()).toHaveText("906,368,177");
        await dialog.evaluate(el => Promise.allSettled(el.getAnimations({ subtree: true }).map(a => a.finished)));
        const first = await geometry(dialog);
        const quoteBoxes = () => offers.locator(":scope > div, :scope > div > span, .digits, .coin")
          .evaluateAll(items => items.map(el => el.getBoundingClientRect().toJSON()));
        const stationary = await quoteBoxes();
        const position = dialog.locator("dl");
        const original = await position.elementHandle();
        const location = await position.boundingBox();
        await checkAmounts(page);
        await dialog.getByRole("button", { name: "Select Dealer B" }).click();
        await expect(dialog.getByRole("status")).toContainText("Dealer B selected");
        await expect(offers.locator('[aria-current=true]')).toContainText("Dealer B");
        await expect(offers.locator(":scope > div > span:first-child")).toHaveText(["Dealer A", "Dealer B"]);
        expect(await quoteBoxes()).toEqual(stationary);
        await expect(dialog.locator("path[pathLength]")).toHaveCount(0);
        const comparison = dialog.getByText("B asks for less XLM");
        await expect(comparison).toBeVisible();
        await expect(comparison.locator("svg")).toHaveCount(0);
        await expect(offers.locator(".amount")).toHaveText(payouts);
        expect(await geometry(dialog)).toEqual(first);
        await dialog.getByRole("button", { name: "Replay settlement" }).click();
        const flow = dialog.getByRole("status");
        const pulse = flow.locator("path[pathLength]");
        const branch = await flow.locator(":scope > svg > path").nth(1).getAttribute("d");
        for (const [phase, label, amount, action] of [
          ["repayment", "B repays pool", "100.0000098 USDC", "Show payout"],
          ["payout", "B receives", "250.1234567 XLM", "Show result"],
        ]) {
          await expect(dialog.locator('[data-stage="transfer"]')).toHaveAttribute("data-phase", phase);
          await expect(flow.getByText(label)).toBeVisible();
          await expect(flow.locator(".amount")).toHaveText([amount]);
          await expect(flow.locator(".amount .coin")).toHaveCount(1);
          if (phase === "repayment") await expect(flow.locator(".amount .coin g path").first())
            .toHaveCSS("stroke", "rgb(255, 255, 255)");
          await expect(pulse).toHaveAttribute("d", branch!);
          await expect(pulse).toHaveCSS("animation-direction", reduced || phase === "repayment" ? "normal" : "reverse");
          expect(await quoteBoxes()).toEqual(stationary);
          expect(await position.boundingBox()).toEqual(location);
          const proceed = dialog.getByRole("button", { name: action });
          await expect(proceed).toBeVisible();
          if (reduced) {
            await expect(pulse).toHaveCSS("animation-name", "none");
            await proceed.press("Enter");
          }
        }
        await expect(dialog.getByRole("button", { name: "Start over" })).toBeVisible();
        expect(await quoteBoxes()).toEqual(stationary);
        expect(await original!.evaluate(el => el.isConnected)).toBe(true);
        expect(await position.boundingBox()).toEqual(location);
        await expect(dialog.locator("dl")).toHaveCount(1);
        await expect(dialog.locator("dl dt")).toHaveText(["Residual debt", "Remaining collateral", "Debt shares"]);
        await expect(dialog.locator("dl dd").last()).toHaveText("0");
        await expect(amounts).toHaveText([...payouts, "100.0000098 USDC", "0 USDC", "34.8768900 XLM"]);
        await checkAmounts(page);
        expect(await geometry(dialog)).toEqual(first);
        await dialog.getByRole("button", { name: "Start over" }).click();
        await expect(amounts).toHaveText([...payouts, "100.0000098 USDC", "285.0003470 XLM"]);
        await dialog.getByRole("tab", { name: "On Ice" }).click();
        await expect(dialog.getByText("Recorded example")).toHaveCount(0);
        await expect(dialog.getByRole("region", { name: "Recorded On Ice position" })).toBeVisible();
        await expect(dialog.getByText("On Ice pool")).toBeVisible();
        const lock = dialog.locator("h3 svg");
        const frozen = await lock.evaluate(icon => [icon.innerHTML, getComputedStyle(icon).color]);
        await expect(dialog.locator('svg[shape-rendering="crispEdges"]')).toHaveCount(0);
        await expect(dialog.getByText("Pool flash loan blocked in simulation")).toBeVisible();
        await expect(dialog.locator("dt")).toHaveText(["Collateral", "Debt", "Borrower wallet"]);
        await expect(amounts).toHaveText(opening);
        await expect(dialog.getByRole("link")).toHaveCount(0);
        await expect(dialog).toHaveCSS("animation-duration", reduced ? "0s" : "0.24s");
        await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
        const initial = await geometry(dialog);
        expect(initial).toEqual(first);
        const positions = () => amounts.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
        const before = await positions();
        await withdraw.click();
        await expect(dialog.getByText("Withdrawal blocked")).toBeVisible();
        expect(await lock.evaluate(icon => [icon.innerHTML, getComputedStyle(icon).color])).toEqual(frozen);
        await expect(dialog.getByText("Collateral requirement (simulation)")).toBeVisible();
        await expect(amounts).toHaveText(opening);
        expect(await positions()).toEqual(before);
        expect(await geometry(dialog)).toEqual(initial);

        await dialog.getByRole("button", { name: "Replay close" }).click();
        expect(await lock.evaluate(icon => [icon.innerHTML, getComputedStyle(icon).color])).toEqual(frozen);
        const check = dialog.getByText("Loan closed", { exact: true }).locator('svg[shape-rendering="crispEdges"]');
        await expect(check).toBeVisible();
        await expect(dialog).not.toContainText("Debt shares: 0");
        await expect(check.locator("rect")).toHaveCount(14);
        await expect(check.locator("g").first()).toHaveCSS("animation-duration", reduced ? "0s" : "0.11s");
        await expect(dialog.locator("dt")).toHaveText(["Dealer repays pool", "Dealer receives", "Residual debt", "Remaining collateral"]);
        await expect(amounts).toHaveText(final);
        const result = dialog.locator('[aria-live="polite"]');
        await expect(result).toHaveCSS("animation-duration", reduced ? "0s" : "0.45s");
        await expect(result.locator(".amount")).toHaveCount(4);
        const debt = dialog.getByText("Residual debt", { exact: true });
        await expect(debt).toHaveCSS("color", theme === "light" ? "rgb(14, 19, 27)" : "rgb(243, 246, 252)");
        await expect(debt.locator("..")).toHaveCSS("align-items", "baseline");
        expect(await geometry(dialog)).toEqual(initial);
        await checkAmounts(page);
        await expect(dialog.getByRole("link")).toHaveText(["Settlement transaction", "Try live Sandbox"]);
        await expect(dialog.getByRole("link", { name: "Settlement transaction" })).toHaveAttribute("href", transaction);
        await expect(dialog.locator("a.button.primary")).toHaveAttribute("href", "/sandbox");
        await expect(dialog.locator("a.button.primary")).toBeInViewport({ ratio: 1 });
        await expect(page).toHaveURL(baseURL + "/");
        await page.mouse.click(2, 2);
        await expect(trigger).toBeFocused();
        await trigger.click();
        await dialog.getByRole("tab", { name: "On Ice" }).click();
        await expect(withdraw).toBeVisible();
        await expect(amounts).toHaveText(opening);
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await expect(trigger).toBeFocused();
        expect(await page.evaluate(() => Reflect.get(window, "replayActivity"))).toEqual([0, 0, 0]);
        expect(page.workers()).toHaveLength(0);
        expect(issues).toEqual([]);
      });
    }
  });
}

test("turning motion back on does not replay a payment or a confirmed close", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.locator("#quote-desk .primary")).toBeEnabled();
  await page.getByRole("button", { name: "How it works" }).click();
  const dialog = page.getByRole("dialog");
  const scene = dialog.locator("section[data-stage]");
  const press = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  const still = async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(scene).not.toHaveAttribute("data-animate", "");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await scene.evaluate(el =>
      el.getAnimations({ subtree: true }).filter(a => a instanceof CSSAnimation).length)).toBe(0);
  };
  await press("Select Dealer B");
  await press("Replay settlement");
  await expect(scene).toHaveAttribute("data-phase", "repayment");
  await still();
  await expect(scene).toHaveAttribute("data-phase", "repayment");
  await press("Show payout");
  await expect(scene).toHaveAttribute("data-phase", "payout");
  await expect(scene).toHaveAttribute("data-stage", "closed");
  await dialog.getByRole("tab", { name: "On Ice" }).click();
  await press("Replay withdrawal");
  await press("Replay close");
  await still();
  await expect(scene.locator("dl dd")).toHaveText(final);
});

test("a cold receipt navigation keeps the recorded example in place until the receipt mounts", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route(url => url.pathname === rfqLink.split("?")[0], async route => {
    requested = true;
    await pending;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.locator("#quote-desk .primary")).toBeEnabled();
  await page.getByRole("button", { name: "How it works" }).click();
  const dialog = page.getByRole("dialog", { name: "How it works" });
  const frames = await page.evaluateHandle(() => {
    const seen = { exposed: 0 };
    const sample = () => {
      if (!document.querySelector("#overview")) return;
      if (!document.querySelector("dialog[open]")) seen.exposed++;
      requestAnimationFrame(sample);
    };
    sample();
    return seen;
  });
  try {
    await dialog.getByRole("link", { name: "View receipt" }).click({ noWaitAfter: true });
    await expect.poll(() => requested).toBe(true);
    await expect(dialog).toBeVisible();
    await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden");
  } finally {
    release();
  }
  await expect(page).toHaveURL(rfqLink);
  await expect(page.locator("main article")).toHaveAttribute("data-verification-source", "saved_archive");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden");
  expect(await frames.jsonValue()).toEqual({ exposed: 0 });
});

test("keyboard focus follows the replay and both final links work", async ({ page, context, baseURL }) => {
  expect(proof.start).toEqual({ collateralXLM: "285.0000000", debtUSDC: "100.0000003" });
  expect(proof.settlement).toMatchObject({ residualUSDC: "0.0000000", debtShares: "0", borrowerWalletBeforeUSDC: "0.0000000" });
  await context.route(transaction, route => route.fulfill({ contentType: "text/html", body: "" }));
  await page.goto("/");
  await expect(page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet" })).toBeEnabled();
  const trigger = page.getByRole("button", { name: "How it works" });
  const dialog = page.getByRole("dialog", { name: "How it works" });
  const dismiss = dialog.getByRole("button", { name: "Close", exact: true });
  const sandbox = dialog.getByRole("link", { name: "Try live Sandbox" });
  const press = (key: string) => page.keyboard.press(key);
  await trigger.press("Enter");
  await expect(dismiss).toBeFocused();
  await press("Tab");
  await expect(dialog.getByRole("tab", { name: "Demo dealers" })).toBeFocused();
  await press("ArrowRight");
  const ice = dialog.getByRole("tab", { name: "On Ice" });
  await expect(ice).toBeFocused();
  await expect(ice).toHaveAttribute("aria-selected", "true");
  await press("Shift+Tab");
  await expect(dismiss).toBeFocused();
  await press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Replay withdrawal" })).toBeFocused();
  await press("Space");
  await expect(dialog.getByRole("button", { name: "Replay close" })).toBeFocused();
  // An eventual match would also pass if only one leg appeared at first.
  const firstUpdate = await dialog.evaluateHandle(el => {
    const amounts: string[] = [];
    const observer = new MutationObserver(() => {
      observer.disconnect();
      amounts.push(...Array.from(el.querySelectorAll(".amount"), n => n.textContent!));
    });
    observer.observe(el, { subtree: true, childList: true, characterData: true });
    return amounts;
  });
  await press("Enter");
  await expect(sandbox).toBeFocused();
  expect(await firstUpdate.jsonValue()).toEqual(final);
  await expect(sandbox).toHaveAccessibleDescription("");
  await press("Tab");
  await expect(dismiss).toBeFocused();
  await press("Tab");
  await expect(ice).toBeFocused();
  await press("Tab");
  await expect(dialog.getByRole("link", { name: "Settlement transaction" })).toBeFocused();
  const popup = page.waitForEvent("popup");
  await press("Enter");
  const explorer = await popup;
  await expect(explorer).toHaveURL(transaction);
  await explorer.close();
  await sandbox.click();
  await expect(page).toHaveURL(baseURL + "/sandbox");
  await expect(page.getByRole("button", { name: "Get quotes" })).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
