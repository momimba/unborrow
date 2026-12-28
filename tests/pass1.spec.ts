import { expect, test } from "@playwright/test";
import settlement from "../evidence/stage3-freighter-settlement.json" with { type: "json" };
import saved from "../records/receipts/blend-v21-rfq-6484338.json" with { type: "json" };
import { checkAmounts } from "./amounts-ui";
import { verifySaved } from "../lib/receipts.ts";

for (const width of [1440, 390, 360]) {
  test.describe("Quote UI at " + width, () => {
    test.use({
      viewport: { width, height: width === 1440 ? 900 : width === 360 ? 800 : 844 },
      hasTouch: width < 600, isMobile: width < 600, reducedMotion: width === 360 ? "reduce" : "no-preference",
    });

    test("local fonts, header direction, disclosure pinning and desk tabs", async ({ page }) => {
      await page.goto("/");
      await expect(page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet" })).toBeEnabled();
      const header = page.locator("header");
      const top = () => header.evaluate(node => node.getBoundingClientRect().top);
      await expect(header).toHaveCSS("height", "64px");
      await expect(header.getByRole("button", { name: width < 600 ? "Connect" : "Connect Wallet", exact: true }))
        .toBeInViewport();
      const fonts = (...selectors: string[]) => page.evaluate(async selectors => {
        await document.fonts.ready;
        const loaded = [...document.fonts].filter(face => face.status === "loaded");
        return selectors.map(selector => {
          const el = document.querySelector(selector)!;
          const { fontFamily, fontWeight, fontSize, fontStyle, fontSynthesis, letterSpacing } = getComputedStyle(el);
          const face = loaded.find(f => f.family === fontFamily && f.weight === fontWeight && f.style === fontStyle);
          if (!face || fontSynthesis !== "none" || fontStyle !== "normal" ||
            !document.fonts.check(fontWeight + " " + fontSize + " " + fontFamily, el.textContent)) {
            throw new Error("Missing or synthesized face for " + selector);
          }
          if (fontWeight === "300" && Math.abs((parseFloat(letterSpacing) || 0) / parseFloat(fontSize) + .033) > .0001) {
            throw new Error("Incorrect display tracking for " + selector);
          }
          return fontFamily + " " + fontWeight;
        });
      }, selectors);
      expect(await fonts("h1", ".network", "#overview .button.primary", "#overview button",
        "#overview p", ".wordmark")).toEqual([
        "OverusedGrotesk 300", "OverusedGrotesk 500", "OverusedGrotesk 500", "OverusedGrotesk 500",
        "OverusedGrotesk 400", "OverusedGrotesk 500",
      ]);
      const hero = page.locator("#overview");
      await expect(hero.getByRole("link")).toHaveText(["Try Sandbox"]);
      await expect(hero.getByRole("button", { name: "How it works" })).toHaveAttribute("aria-haspopup", "dialog");
      const sandbox = hero.getByRole("link", { name: "Try Sandbox" });
      await expect(sandbox).toHaveAttribute("href", "/sandbox");
      await expect(sandbox).toBeInViewport({ ratio: 1 });
      await expect(hero.getByRole("heading")).toHaveText("Close your loan in one transaction.", { useInnerText: true });
      const pitch = await hero.getByRole("heading").evaluate(el => ({
        size: parseFloat(getComputedStyle(el).fontSize),
        lines: el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
        body: parseFloat(getComputedStyle(el.nextElementSibling!).fontSize),
      }));
      expect(pitch.lines).toBeCloseTo(2, 2);
      expect(pitch.size).toBeLessThanOrEqual(width < 600 ? 42 : 60);
      expect(pitch.body).toBeGreaterThanOrEqual(18);
      expect(pitch.body).toBeLessThanOrEqual(20);
      await expect(hero.locator("canvas[data-ready]")).toBeVisible();
      await hero.getByRole("button", { name: "How it works" }).click();
      const replay = page.getByRole("dialog", { name: "How it works" });
      await replay.getByRole("tab", { name: "On Ice" }).click();
      await expect(replay.getByRole("region", { name: "Recorded On Ice position" })).toBeVisible();
      await expect(replay.getByText("Recorded example")).toHaveCount(0);
      await replay.getByRole("button", { name: "Replay withdrawal" }).click();
      await expect(replay.getByText("Withdrawal blocked")).toBeVisible();
      await expect(replay.getByText("Collateral requirement (simulation)")).toBeVisible();
      await replay.getByRole("button", { name: "Replay close" }).click();
      await expect(replay.getByText("Residual debt", { exact: true })).toBeVisible();
      await expect(replay.getByRole("link", { name: "Settlement transaction" }))
        .toHaveAttribute("href", /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[a-f0-9]{64}$/);
      await page.keyboard.press("Escape");
      await expect(replay).toBeHidden();
      await expect(hero.locator("aside, dl, table, .amount, .tag, .raw, code")).toHaveCount(0);
      const scroll = async (y: number) => page.evaluate(top => window.scrollTo(0, top), y);
      expect(await top()).toBe(0);
      await scroll(160);
      await expect.poll(top).toBe(-64);
      await scroll(153);
      await expect.poll(top).toBe(0);
      await scroll(0);
      if (width < 600) {
        await header.getByRole("button", { name: "Menu" }).tap();
        const panel = page.getByRole("dialog", { name: "Menu" });
        const close = panel.getByRole("button", { name: "Close", exact: true });
        const navigation = panel.getByRole("navigation", { name: "Mobile" });
        await expect(navigation).toBeInViewport({ ratio: 1 });
        await panel.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
        const pinned = await close.boundingBox();
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
        await scroll(120);
        await expect(header).toHaveAttribute("data-hidden", "true");
        // The mobile disclosure now lives in a top-layer dialog. Its controls
        // must stay pinned while the underlying header scrolls out of view.
        await expect.poll(top).toBe(-64);
        await expect(close).toBeInViewport({ ratio: 1 });
        await expect(navigation).toBeInViewport({ ratio: 1 });
        await expect.poll(() => close.boundingBox()).toEqual(pinned);
        await page.keyboard.press("Escape");
        await expect(panel).toBeHidden();
        await expect(header.getByRole("button", { name: "Menu" })).toBeFocused();
        await scroll(0);
      }
      await page.getByRole("link", { name: "Direct quote" }).click();
      await expect(page).toHaveURL(/\/quote\/direct$/);
      await expect(page.getByRole("tab", { name: "Borrower", selected: true })).toBeEnabled();
      await page.getByRole("tab", { name: "Dealer" }).click();
      await expect(page.getByRole("tab", { name: "Dealer", selected: true })).toBeEnabled();
      expect(await fonts(".amount .digits", "#other")).toEqual(["OverusedGrotesk 400", "SuperiorMono 400"]);
      await checkAmounts(page);
      await expect(page.locator("#quote-desk .digits + .coin + .asset")).toHaveText(["XLM", "USDC"]);
      await expect(page.locator("#other")).toHaveCSS("border-style", "none");
      await expect(page.locator("#other")).toHaveCSS("resize", "none");
      await page.getByRole("tab", { name: "Borrower" }).click();
      await expect(page.getByLabel("Dealer public address")).toBeVisible();
      await expect(page.locator("#quote-desk")).not.toContainText("Already have a quote?");
      await expect(page.locator("#quote-desk .amount")).toHaveText(["2,000 XLM", "100 USDC"]);
      await expect(page.locator("#quote-desk")).toContainText("Loan to dealer");
      await checkAmounts(page);
      await expect(page.locator("#quote-desk")).not.toContainText("285 XLM");
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

      // In-place mode changes no longer return to the top of the document.
      await scroll(0);
      await expect.poll(top).toBe(0);
      await page.locator(".wordmark").click();
      await sandbox.click();
      await expect(page.getByRole("heading", { name: "Sandbox" })).toBeVisible();
      expect(await fonts(".debt-row .digits")).toEqual(["OverusedGrotesk 400"]);
      const position = page.locator('dl[aria-label="Loan position"]');
      await expect(position.locator(".amount")).toHaveText(["260.9250000 XLM", "299.25 XLM", "105 USDC"]);
      await expect(position.locator(".digits + .coin + .asset")).toHaveText(["XLM", "XLM", "USDC"]);
      const cap = page.locator('dt:has-text("Dealer repayment cap") + dd');
      await expect(cap).toHaveText("105.5250000 USDC");
      const explanation = page.getByRole("button", { name: "Dealer repayment cap" });
      await expect(explanation).toHaveText("!");
      if (width < 600) await explanation.tap();
      else await explanation.hover();
      const tip = page.getByRole("tooltip");
      await expect(tip).toContainText("Dealer supplies the USDC up to this cap.");
      await expect(tip).toContainText("Any unused USDC returns to the dealer.");
      await expect(tip).toHaveCSS("font-size", "13px");
      await expect(tip).toBeInViewport({ ratio: 1 });
      expect((await tip.boundingBox())!.width).toBeLessThanOrEqual(248);
      await page.keyboard.press("Escape");
      await expect(tip).toBeHidden();
      await expect(cap.locator(".digits + .asset")).toHaveCSS("clip-path", "none");
      await expect(cap.locator(".coin")).toHaveCount(0);
      await expect(position.locator("dt").first()).toHaveCSS("color", "rgb(148, 160, 180)");
      await expect(position.locator(".digits").first()).toHaveCSS("color", "rgb(243, 246, 252)");
      await checkAmounts(page);
      await expect(page.getByRole("button", { name: "Get quotes" })).toBeEnabled();
      await expect(page.locator("main")).not.toContainText(/Saved simulation|InvalidHf|Withdrawal blocked|Residual debt/);
      const receipt = page.getByRole("link", { name: "Saved receipt" });
      await expect(receipt).toHaveAttribute("target", "_blank");
      await expect(receipt).toHaveAttribute("href", "/receipt/" + saved.txHash + "?source=saved_archive&from=sandbox");
      const [proof] = await Promise.all([page.waitForEvent("popup"), receipt.click()]);
      // The new tab can paint the disclosure before it is interactive.
      // Its tooltip portals are attached only after React has mounted.
      await expect(proof.locator("body > .tooltip").first()).toBeAttached();
      await proof.getByRole("button", { name: /^Transaction details/ }).click();
      await expect(proof.getByText(saved.txHash, { exact: true })).toBeVisible();
      await expect(proof.locator(".explorer code").first()).toHaveCSS("font-family", "SuperiorMono");
      await expect(proof.locator(".explorer code").first()).toHaveCSS("font-weight", "400");
      await proof.close();
      await expect(page.getByRole("button", { name: "Get quotes" })).toBeEnabled();
    });

    test("refresh keeps debt columns fixed and withholds actuals until confirmation", async ({ page }) => {
      // Read-only replay. A stored prepared hash is not a network confirmation.
      const { quote } = settlement;
      const ready = { ...quote, state: "DEALER_SIGNED", proof: undefined, before: undefined, pendingHash: undefined };
      const prepared = { ...ready, before: quote.before, pendingHash: quote.pendingHash };
      let response: object = ready;
      await page.route("**/api/quotes/" + quote.id, route => {
        expect(route.request().method()).toBe("GET");
        return route.fulfill({ json: { quote: response, ledger: quote.before.ledger } });
      });
      // This early signed quote predates the collateral index field.
      const legacy = { ...settlement.transactions[1], network: settlement.network };
      expect(legacy.txHash).toBe(quote.proof.txHash);
      await page.route("**/api/receipts/" + legacy.txHash, route =>
        route.fulfill({ json: verifySaved(legacy.txHash, legacy) }));
      await page.goto("/quote/" + quote.id);
      const review = page.getByRole("region", { name: "Settlement review" });
      const row = review.locator(".debt-row");
      const positions = () => row.locator(".amount").evaluateAll(nodes =>
        nodes.map(n => n.getBoundingClientRect().right));
      const refresh = page.getByRole("button", { name: "Refresh quote" });
      await expect(row).toContainText("100.0000036 USDC");
      await page.evaluate(() => document.fonts.ready);
      await expect(row.locator(".digits").first()).toHaveCSS("font-family", "OverusedGrotesk");
      await expect(row.locator(".digits").first()).toHaveCSS("font-weight", "400");
      await expect(row.locator(".digits").first()).toHaveCSS("font-variant-numeric", "lining-nums tabular-nums");
      await checkAmounts(page);
      const start = await positions();
      expect(start).toHaveLength(1);
      const y = await row.evaluate(n => n.getBoundingClientRect().y + scrollY);
      response = prepared;
      await refresh.click();
      await expect(row).toContainText("100.000021 USDC");
      expect(await positions()).toEqual(start);
      await expect(review).toHaveAttribute("data-state", "DEALER_SIGNED");
      await expect(review.locator(".tag")).toHaveText("Dealer signed");
      await expect(row.locator(".digits + .coin + .asset")).toHaveText("USDC");
      await expect(row).not.toContainText("Residual debt");
      await expect(review).not.toContainText("0.2419736 XLM");
      await expect(page.locator('a[href^="/receipt/"]')).toHaveCount(0);
      expect(await row.evaluate(n => n.getBoundingClientRect().y + scrollY)).toBe(y);
      await expect(page.getByRole("list", { name: "How settlement works" })).toHaveCount(0);
      await expect(page.getByText("Quote expiry", { exact: true })).toBeVisible();
      await expect(review.locator('[aria-label="Loan position"] .amount .coin')).toHaveCount(2);
      response = quote;
      await refresh.click();
      await expect(review).toHaveAttribute("data-state", "SETTLED");
      await expect(row).toContainText("0 USDC");
      await expect(review.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
      await checkAmounts(page);
      await expect(review).toContainText("0.2419736 XLM");
      await expect(review.getByRole("link", { name: "Receipt", exact: true }))
        .toHaveAttribute("href", "/receipt/" + quote.proof.txHash);
      expect((await positions()).at(-1)).toEqual(start.at(-1));
      expect(await row.evaluate(n => n.getBoundingClientRect().y + scrollY)).toBeLessThan(y);
      await expect(page.getByRole("heading", { name: "Settled quote" })).toBeVisible();
      await expect(review.locator('dt:text-is("Settlement ledger") + dd')).toHaveText("L" + quote.proof.ledger);
      await expect(page.getByRole("list", { name: "How settlement works" })).toHaveCount(0);
      await expect(refresh).toHaveCount(0);
      await expect(page.locator("main")).not.toContainText("Expiry ledger");
      await expect(review.locator('[aria-label="Loan position"] .amount .coin')).toHaveCount(3);
    });
  });
}
