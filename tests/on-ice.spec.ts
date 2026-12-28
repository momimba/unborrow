import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import proof from "../evidence/on-ice-rehearsal.json" with { type: "json" };
import { pack } from "../app/proofs/on-ice/pack";
import { checkLayout } from "./check-layout";
import { balances, checking, closed, replay, verified } from "./sandbox-replay";

const path = "/proofs/on-ice";
const { mainnet, provenance, settlement, simulations, testnet } = proof;
const settlementURL = "https://stellar.expert/explorer/testnet/tx/94a516bde21ac5945f799d6462b294a2886beca18d1bbfb214542c286cd8a930";
const rect = (locator: Locator) => locator.evaluate(el => el.getBoundingClientRect().toJSON());

async function layout(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await checkLayout(page, new URL(page.url()).pathname);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
}

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) {
  const mobile = width < 600;
  test.describe("On Ice at " + width, () => {
    test.use({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce" });

    for (const theme of ["light", "dark"]) {
      test("signed-out proof and all entry points in " + theme, async ({ page, context, baseURL }) => {
        const issues: string[] = [];
        await context.route("**/*", route => {
          const req = route.request(), url = new URL(req.url());
          if (url.origin === baseURL && req.method() === "GET" && !url.pathname.startsWith("/api/")) return route.continue();
          issues.push(req.method() + " " + url.pathname);
          return route.abort();
        });
        page.on("pageerror", error => issues.push(error.message));
        page.on("response", res => { if (res.status() >= 400) issues.push(res.url()); });
        await context.exposeFunction("recordStorageWrite", () => issues.push("Web Storage write"));
        await context.addInitScript(() => {
          const set = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            Reflect.get(window, "recordStorageWrite")();
            return set.call(this, key, value);
          };
        });
        await context.addCookies([{ url: baseURL!, name: "cq_theme", value: theme }]);
        await page.goto("/");
        await expect(page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet" })).toBeEnabled();
        await layout(page);
        const link = page.locator('main a[href="' + path + '"]');
        const hero = page.locator("#overview");
        await expect(hero.locator(".button.primary")).toHaveText(["Try Sandbox"]);
        const replayButton = hero.getByRole("button", { name: "How it works" });
        await expect(replayButton).toHaveCSS("color", theme === "light" ? "rgb(37, 99, 235)" : "rgb(96, 165, 250)");
        await expect(replayButton).toBeInViewport({ ratio: 1 });
        const start = await rect(hero.getByRole("link", { name: "Try Sandbox" }));
        const entry = await rect(replayButton);
        const field = hero.locator('canvas[aria-hidden="true"]');
        await expect(field).toHaveAttribute("data-ready", "");
        const seal = await rect(field.locator('+ div[aria-hidden="true"]:has(svg)'));
        expect(entry.left).toBeGreaterThan(start.right);
        expect(entry.top + entry.height / 2).toBeCloseTo(start.top + start.height / 2);
        if (mobile) {
          expect(Math.max(start.bottom, entry.bottom)).toBeLessThan(seal.top);
        } else {
          expect(entry.right).toBeLessThan(seal.left);
        }

        await replayButton.click();
        await expect(page.getByRole("dialog", { name: "How it works" })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(replayButton).toBeFocused();
        await page.goto(path);
        await expect(page).toHaveURL(baseURL + path);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.locator("header .connect")).toHaveText("Connect Wallet");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await layout(page);
        const result = page.getByRole("region", { name: "Rehearsal result" });
        const tx = result.getByRole("link", { name: "Settlement transaction" });
        await expect(tx).toHaveAttribute("href", settlementURL);
        await expect(tx).toHaveAttribute("target", "_blank");
        await expect(tx.locator("svg")).toHaveCount(0);
        for (const text of ["Dealer-funded close", "Simulated", "Confirmed",
          "Pool flash loan blocked", "Close a loan in an On Ice pool"]) {
          await expect(page.getByText(text, { exact: true }).first()).toBeInViewport({ ratio: 1 });
        }
        await expect(result.locator(".amount")).toHaveText("0 USDC");
        await expect(result.locator(".digits + .coin + .asset")).toHaveText("USDC");
        await expect(result).not.toContainText("Debt shares: " + settlement.debtShares);
        await expect(result).toContainText("#1206");
        await expect(result).toContainText("Test pool only. External liquidity wasn’t tested.");
        await expect(page.locator("summary")).toHaveText(["Simulation comparison", "Settlement details", "Offline verification"]);
        await expect(page.locator("article details:not([open])")).toHaveCount(3);
        await expect(page.locator("#comparison")).toBeHidden();
        await expect(result).toContainText("L" + proof.close.ledger);
        await expect(tx).toBeInViewport({ ratio: 1 });
        const rows = await result.locator("dl > div").evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
        for (const [i, row] of rows.entries()) {
          if (i) expect(row.top).toBeGreaterThanOrEqual(rows[i - 1].bottom);
        }
        const gap = (await rect(tx)).top - (await rect(result.locator("dl"))).bottom;
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThan(20);
        if (mobile) await page.getByRole("button", { name: "Menu" }).click();
        const nav = page.getByRole("navigation", { name: mobile ? "Mobile" : "Main" });
        await expect(nav.getByRole("link")).toHaveText(["Sandbox", "Quote Desk", "Proofs", "FAQ"]);
        await expect(nav.locator("[aria-current=page]")).toHaveText(["Proofs"]);
        if (mobile) await page.keyboard.press("Escape");

        const replay = page.getByRole("region", { name: "Recorded On Ice position" });
        const withdraw = page.getByRole("button", { name: "Replay withdrawal" });
        const cards = page.locator("main [data-desk-card]");
        await expect(cards).toHaveCount(3);
        const [outcomeBox, replayBox, detailsBox] = await cards.evaluateAll(items =>
          items.map(item => item.getBoundingClientRect().toJSON()));
        expect(outcomeBox.width).toBe(replayBox.width);
        expect(outcomeBox.height).toBe(replayBox.height);
        if (mobile) {
          expect(outcomeBox.x).toBe(replayBox.x);
          expect(outcomeBox.bottom).toBeLessThan(replayBox.top);
        } else {
          expect(outcomeBox.top).toBe(replayBox.top);
          expect(outcomeBox.right).toBeLessThan(replayBox.left);
          expect((await rect(tx)).top).toBe((await rect(withdraw)).top);
          await expect(withdraw).toBeInViewport({ ratio: 1 });
        }
        expect(detailsBox.left).toBe(outcomeBox.left);
        expect(detailsBox.right).toBe(replayBox.right);
        expect(detailsBox.top).toBeGreaterThan(replayBox.bottom);
        await withdraw.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
        const scroll = await page.evaluate(() => scrollY);
        const initial = await rect(replay);
        await expect(replay.locator(".amount")).toHaveText(["285 XLM", "100.0000003 USDC", "0 USDC"]);
        await withdraw.press("Enter");
        await expect(replay.getByText("Withdrawal blocked")).toBeVisible();
        await expect(replay.locator(".amount")).toHaveText(["285 XLM", "100.0000003 USDC", "0 USDC"]);
        const close = page.getByRole("button", { name: "Replay close" });
        await expect(close).toBeFocused();
        await close.press("Space");
        await expect(replay.getByText("Confirmed at L" + proof.close.ledger)).toBeVisible();
        await expect(replay).not.toContainText("Debt shares: 0");
        await expect(replay.locator("strong svg[shape-rendering=crispEdges] rect")).toHaveCount(14);
        await expect(replay.locator("h3 svg path").first()).toHaveAttribute("d", "M6 9V6a4 4 0 0 1 8 0v3");
        await expect(replay.getByText("Residual debt")).toBeVisible();
        await expect(replay.locator(".amount")).toHaveText([
          settlement.spentUSDC + " USDC", settlement.dealerPayoutXLM + " XLM", "0 USDC", settlement.leftInBlendXLM + " XLM",
        ]);
        await expect(replay.locator(".coin")).toHaveCount(4);
        await expect(tx).toHaveAttribute("href", settlementURL);
        expect(await rect(replay)).toEqual(initial);
        expect(await page.evaluate(() => scrollY)).toBe(scroll);
        await page.getByRole("button", { name: "Reset replay" }).press("Enter");
        await expect(withdraw).toBeFocused();
        await expect(replay).toHaveAttribute("data-stage", "opening");
        expect(await rect(replay)).toEqual(initial);

        await page.locator("summary", { hasText: "Settlement details" }).click();
        expect(await page.evaluate(() => visualViewport?.scale)).toBe(1);
        const finalized = page.getByRole("region", { name: "Finalized settlement" });
        await expect(finalized.locator('dt:text-is("Raw debt shares") + dd')).toHaveText(settlement.debtShares);
        await expect(finalized.locator(".amount > .digits + .asset")).toHaveCount(10);
        await expect(finalized.locator(".coin")).toHaveCount(0);
        const walletRows = page.locator("dt", { hasText: /^Borrower wallet (before|after)$/ });
        await expect(walletRows).toHaveCount(2);
        for (const label of await walletRows.all()) {
          const value = label.locator("+ dd .amount");
          await expect(value).toHaveText("0.0000000 USDC");
          await expect(value.locator(".asset")).toHaveCSS("clip-path", "none");
          await value.scrollIntoViewIfNeeded();
          await expect(value).toBeInViewport({ ratio: 1 });
          expect((await rect(value)).left).toBeGreaterThan((await rect(label)).right);
          expect(await value.evaluate(n => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
        }
        await page.locator("summary", { hasText: "Simulation comparison" }).click();
        await page.locator("summary", { hasText: "Offline verification" }).press("Enter");
        const download = page.getByRole("link", { name: "Download summary" });
        await expect(download).toHaveAttribute("href", "/" + pack.filename);
        await expect(download).toBeVisible();
        await expect(page.locator("#comparison")).toBeVisible();
        await layout(page);
        const copy = page.locator("#offline button.copy");
        await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: {
          writeText: () => new Promise<void>(resolve => { Reflect.set(window, "finishCopy", resolve); }),
        } }));
        await copy.scrollIntoViewIfNeeded();
        await copy.focus();
        const bounds = await rect(copy);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        expect(await copy.evaluate(el => getComputedStyle(el, "::before").content)).toBe("none");
        await copy.press("Enter");
        await expect(copy).toHaveAccessibleName("Copy verification commands");
        await page.evaluate(() => Reflect.get(window, "finishCopy")());
        await expect(copy.locator('[aria-live="polite"]')).toHaveText("Copied");
        await expect(copy).toHaveCSS("color", theme === "light" ? "rgb(4, 120, 87)" : "rgb(52, 211, 153)");
        expect(await rect(copy)).toEqual(bounds);
        const colors = await page.locator("article").evaluate(root => {
          const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          const colors = new Set<string>();
          for (let n = nodes.nextNode(); n; n = nodes.nextNode()) {
            if (/\d/.test(n.textContent!)) colors.add(getComputedStyle(n.parentElement!).color);
          }
          return [...colors];
        });
        expect(colors).toEqual([theme === "light" ? "rgb(14, 19, 27)" : "rgb(243, 246, 252)"]);
        await page.getByRole("link", { name: "All proofs" }).click();
        await expect(page).toHaveURL(baseURL + "/proofs");
        await layout(page);
        const first = page.locator("main .sheet").first();
        await expect(first.locator("h2 a")).toHaveAttribute("href", path);
        await expect(link).toHaveText("On Ice");
        await expect(first.getByRole("link")).toHaveCount(3);
        await expect(first.getByRole("link", { name: "Settlement transaction" })).toHaveAttribute("href", settlementURL);
        await expect(first.getByRole("link", { name: "Settlement receipt" }))
          .toHaveAttribute("href", "/receipt/" + testnet.transactions.close.txHash + "?source=saved_archive");
        await expect(first).toContainText("Blocked in simulation");
        await expect(first).toContainText("Confirmed");
        for (const status of ["Confirmed", "Finalized"]) {
          const check = page.locator("main dl dd").filter({ hasText: new RegExp("^" + status + "$") })
            .locator('svg[shape-rendering="crispEdges"]');
          await expect(check).toHaveAttribute("viewBox", "0 0 20 17");
          await expect(check.locator("rect")).toHaveCount(14);
          expect(await check.evaluate(icon => {
            const box = icon.getBoundingClientRect();
            return box.height > 0 && box.width <= parseFloat(getComputedStyle(icon.parentElement!).fontSize);
          })).toBe(true);
          await expect(check).toHaveCSS("color", theme === "light" ? "rgb(4, 120, 87)" : "rgb(52, 211, 153)");
        }
        await expect(first.locator(".amount")).toHaveText("0 USDC");
        await link.click();
        await expect(page).toHaveURL(baseURL + path);
        await page.goto("/sandbox");
        await expect(page.getByRole("button", { name: "Get quotes" })).toBeEnabled();
        await layout(page);
        const saved = page.getByRole("link", { name: "Saved receipt" });
        await expect(saved.locator("+ a")).toHaveAttribute("href", path);
        await expect(page.locator("[data-step] a[href='" + path + "']")).toHaveCount(0);
        const left = await rect(saved), right = await rect(link);
        expect(left.right).toBeLessThan(right.left);
        expect(left.top + left.height / 2).toBeCloseTo(right.top + right.height / 2, 0);
        await link.click();
        await expect(page).toHaveURL(baseURL + path);
        await layout(page);
        expect(issues).toEqual([]);
      });
    }
  });
}

test("the comparison, settlement, contracts and offline commands match the archived evidence", async ({ page, baseURL }) => {
  await page.goto(path);
  for (const summary of await page.locator("summary").all()) await summary.click();
  const table = page.locator("tbody tr");
  await expect(table).toHaveCount(4);
  const { flashLoan, borrow, withdrawCollateral } = simulations;
  for (const [index, call] of [flashLoan, borrow, withdrawCollateral].entries()) {
    const row = table.nth(index);
    await expect(row.locator("th .amount")).toHaveText(call.amount + " " + call.asset);
    await expect(row.locator("td").first()).toContainText(call.active.result);
    await expect(row.locator("td").nth(1)).toContainText(call.onIce.result + " #" + call.onIce.code);
    await expect(row.locator("td").last()).toHaveText(simulations.evidence);
  }
  await expect(table.first()).toContainText(flashLoan.active.events + " events");
  await expect(table.first()).toContainText(flashLoan.onIce.innerCalls + " inner calls");
  await expect(table.nth(2).locator("td").first()).toHaveText("InvalidHf #" + withdrawCollateral.active.code);
  await expect(table.last().locator("td").last()).toHaveText("Confirmed");
  await expect(table.last()).toContainText("L" + proof.close.ledger);
  const section = page.getByRole("region", { name: "Finalized settlement" });
  const s = settlement;
  await expect(section.locator(".amount")).toHaveText([
    s.preFundedUSDC + " USDC", s.maxUSDC + " USDC", s.agreedXLM + " XLM", s.dealerPayoutXLM + " XLM",
    s.refundUSDC + " USDC", s.spentUSDC + " USDC", s.leftInBlendXLM + " XLM", s.borrowerWalletBeforeUSDC + " USDC",
    s.borrowerWalletAfterUSDC + " USDC", s.borrowerFeeXLM + " XLM",
  ]);
  await expect(section).toContainText(BigInt(s.collateralShares).toLocaleString("en-US"));
  for (const tx of Object.values(testnet.transactions)) {
    expect(tx.expert).toBe("https://stellar.expert/explorer/testnet/tx/" + tx.txHash);
    const link = page.locator('article a[href="' + tx.expert + '"]');
    await expect(link).toHaveCount(1);
    await expect(link).toContainText(tx.expert === settlementURL ? "Settlement transaction" : "L" + tx.ledger);
  }
  await expect(page.locator('section[aria-labelledby="parity"] dd')).toHaveText([testnet.pool, testnet.guard, provenance.publicPool, provenance.publicGuard,
    mainnet.pool, provenance.blendRelease, provenance.blendCommit, provenance.blendWasmSha256, provenance.guardWasmSha256,
    flashLoan.invocationSha256]);
  await expect(page.locator("time")).toHaveAttribute("datetime", mainnet.timestamp);
  await expect(page.locator("article")).toContainText("L" + mainnet.ledger);
  await expect(page.locator("article")).toContainText(mainnet.statusName + " (" + mainnet.status + ")");
  const offline = page.locator("#offline");
  // The section has its full layout while the opening disclosure still clips
  // it. Wait until it can actually be scrolled into the viewport.
  await expect.poll(() => offline.evaluate(el =>
    el.getBoundingClientRect().bottom - el.closest("details")!.getBoundingClientRect().bottom
  )).toBeLessThanOrEqual(1);
  await offline.scrollIntoViewIfNeeded();
  await expect(offline).toBeInViewport();
  expect((await page.request.get("/" + proof.archive.filename)).status()).toBe(404);
  expect(await page.content()).not.toContain(proof.archive.filename);
  await expect(offline).not.toContainText(proof.archive.sha256);
  await expect(offline).not.toContainText(proof.archive.commands[1]);
  await expect(offline).toContainText("settlement arithmetic");
  await expect(offline).toContainText("does not verify signatures");
  await expect(offline).toContainText(pack.filename);
  await expect(offline).toContainText(pack.bytes.toLocaleString("en-US"));
  await expect(offline).toContainText(pack.sha256);
  await expect(offline.getByRole("link", { name: "saved receipt" }))
    .toHaveAttribute("href", "/receipt/" + testnet.transactions.close.txHash + "?source=saved_archive");
  await expect(offline.locator("pre")).toHaveText(pack.commands.join("\n"), { useInnerText: true });
  const link = offline.getByRole("link", { name: "Download summary" });
  await expect(link).toHaveAttribute("href", "/on-ice-summary-v1.zip");
  const started = page.waitForEvent("download");
  await link.press("Enter");
  const download = await started;
  expect(download.suggestedFilename()).toBe(pack.filename);
  const bytes = await readFile(await download.path());
  expect(bytes.length).toBe(pack.bytes);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(pack.sha256);
  await expect(page).toHaveURL(baseURL + path);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: {
    writeText: async (text: string) => { Reflect.set(window, "copied", text); },
  } }));
  await page.getByRole("button", { name: "Copy verification commands" }).click();
  expect(await page.evaluate(() => Reflect.get(window, "copied"))).toBe(pack.commands.join("\n"));
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("Denied"); }; });
  await offline.getByRole("button", { name: "Copied" }).click();
  await expect(offline.getByRole("button", { name: "Copy failed" })).toHaveAttribute("data-copied", "false");
  const links = await page.locator("a[href]").evaluateAll(nodes => nodes.map(a => (a as HTMLAnchorElement).href));
  for (const href of new Set(links)) {
    const url = new URL(href);
    if (url.origin !== baseURL) continue;
    const res = await page.request.get(url.pathname + url.search);
    expect(res.status(), href).toBe(200);
    if (url.hash) expect(await res.text()).toContain('id="' + url.hash.slice(1) + '"');
  }
});

test("opening the proof during a replay preserves the run and never puts the link inside its result", async ({ page }) => {
  const send = await replay(page);
  const actionPositions = async () => {
    const positions = [];
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      positions.push(await page.locator("[data-step] .button.primary").evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return [x, y + scrollY, width, height];
      }));
    }
    return positions;
  };
  const ready = await actionPositions();
  await page.getByRole("button", { name: "Get quotes" }).click();
  const link = page.getByRole("link", { name: "On Ice proof" });
  const popup = page.waitForEvent("popup");
  await link.click();
  const proofPage = await popup;
  await expect(proofPage.getByRole("link", { name: "Settlement transaction" })).toHaveAttribute("href", settlementURL);
  await proofPage.close();
  for (const step of [checking, closed, balances, verified]) await send(step);
  await expect(page.getByRole("link", { name: "Receipt", exact: true })).toBeVisible();
  await expect(link).toBeVisible();
  for (const [i, [x, y, width, height]] of (await actionPositions()).entries()) {
    expect([x, width, height]).toEqual([ready[i][0], ready[i][2], ready[i][3]]);
    expect(y).toBeLessThan(ready[i][1]);
  }
  expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual(["run"]);
});
