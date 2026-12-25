import { expect, test, type Locator } from "@playwright/test";
import { checkAmounts } from "./amounts-ui";
import { checkLayout } from "./check-layout";
import { hash, result } from "./sandbox-replay";

test("the outer edge of Show and Hide stays clickable throughout a press", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 692 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const [path, name] of [["/proofs/example", "Transaction details"], ["/proofs", "Guard checks"]]) {
    await page.goto(path);
    const control = page.getByRole("button", { name });
    await control.evaluate(async el => {
      await document.fonts.ready;
      el.scrollIntoView({ block: "center", behavior: "instant" });
    });
    const rect = (await control.boundingBox())!;
    const x = rect.x + rect.width - 1, y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    for (const expanded of [true, false]) {
      await expect(control).toHaveAttribute("aria-expanded", String(!expanded));
      await page.mouse.down();
      const hit = await control.evaluate(async (el, { x, y }) => {
        await Promise.allSettled(el.getAnimations().map(anim => anim.finished));
        return el.contains(document.elementFromPoint(x, y));
      }, { x, y });
      const pressed = await control.boundingBox();
      await page.mouse.up();
      expect(hit).toBe(true);
      expect(pressed).toEqual(rect);
      await expect(control).toHaveAttribute("aria-expanded", String(expanded));
      const fold = page.locator(".accordion .fold").first();
      await fold.evaluate(el => Promise.allSettled(el.getAnimations().map(anim => anim.finished)));
      await expect(fold).toHaveAttribute("aria-hidden", String(!expanded));
      expect(await control.boundingBox()).toEqual(rect);
    }
  }
});

async function address(field: Locator, value: string) {
  const control = field.locator("..");
  const paste = control.getByRole("button", { name: "Paste" });
  const clipboard = (text: string) => field.evaluate((_, contents) => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => contents } });
  }, text);
  expect(value).toHaveLength(56);
  await expect(field).toHaveCSS("resize", "none");
  await expect(field).toHaveCSS("border-width", "0px");
  const height = await field.evaluate(el => el.clientHeight);
  await field.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {} });
  });
  await paste.click();
  await expect(field.page().getByText("Paste the public address directly into the field.")).toBeVisible();
  await expect(field).toHaveValue("");
  await clipboard("unrelated clipboard text");
  await paste.click();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveValue("");
  await clipboard(value);
  await paste.focus();
  await paste.press("Enter");
  await expect(field).toHaveValue(value);
  await expect(field).toHaveAttribute("aria-invalid", "false");
  await field.focus();
  await expect(field).toBeFocused();
  await expect(control).toHaveCSS("outline-width", "2px");
  await field.press("ControlOrMeta+a");
  expect(await field.evaluate((el: HTMLTextAreaElement) => ({
    selected: el.value.slice(el.selectionStart, el.selectionEnd), height: el.clientHeight,
    fits: el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight && el.scrollTop === 0,
  }))).toEqual({ selected: value, height, fits: true });
  await field.fill(value + "A");
  await expect(field).toHaveValue(value + "A");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.fill(value);
  await expect(field).toHaveAttribute("aria-invalid", "false");
}

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) {
  for (const theme of ["light", "dark"]) {
    test(`signed-out proof, receipt and desk · ${width} · ${theme}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await context.addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
      const unexpected: string[] = [];
      await context.route("**/*", route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin === baseURL && req.method() === "GET" && !url.pathname.startsWith("/api/")) return route.continue();
        unexpected.push(req.method() + " " + url.pathname);
        return route.abort();
      });
      page.on("pageerror", e => unexpected.push(e.message));
      const main = page.locator("main");
      async function action(button: Locator, name: string) {
        await expect(button).toHaveAccessibleName(name);
        await expect(button).toBeInViewport({ ratio: 1 });
        await page.mouse.move(0, 0);
        const dark = theme === "dark";
        await expect(button).toHaveCSS("color", dark ? "rgb(11, 13, 17)" : "rgb(255, 255, 255)");
        await expect(button).toHaveCSS("background-color", dark ? "rgb(234, 241, 252)" : "rgb(37, 99, 235)");
        await button.hover();
        await expect(button).toHaveCSS("background-color", dark ? "rgb(255, 255, 255)" : "rgb(29, 78, 216)");
      }
      async function expand(control: Locator, scene: string) {
        await page.keyboard.press("Tab");
        await control.focus();
        await expect(control).toHaveCSS("outline-width", "2px");
        await page.keyboard.press("Enter");
        await page.evaluate(() => document.fonts.ready);
        await checkLayout(page, scene);
      }
      await page.goto("/#quote-desk");
      const desk = page.locator("#quote-desk");
      await expect(desk.locator(".primary")).toBeEnabled();
      await expect(desk.getByRole("tab")).toHaveText(["Borrower", "Dealer"]);
      await expect(desk.getByRole("button", { name: "Inspect" })).toBeDisabled();
      await address(desk.getByLabel("Public address", { exact: true }), result.terms.borrower);
      await expect(desk.getByRole("button", { name: "Inspect" })).toBeEnabled();
      await checkLayout(page, "Public address lookup");

      await page.goto("/quote/direct#quote-desk");
      await expect(desk.getByRole("tab", { name: "Dealer" })).toHaveAttribute("aria-selected", "true");
      await expect(desk).not.toContainText(/separate desktop profile|Choose Connect Wallet|tutorial/);
      await expect(desk.locator(".tabs")).toHaveCSS("box-shadow", "none");
      await expect(desk.locator(".tabs .indicator")).toHaveCSS("box-shadow", "none");
      await expect(desk.locator(".tabs .indicator")).toHaveCSS("border-width", "0px");
      await address(desk.getByLabel("Borrower public address"), result.terms.borrower);
      await action(desk.locator(".button.primary"), "Connect Wallet");
      await checkLayout(page, "Dealer desk");
      await expect(desk.locator(".digits + .coin + .asset")).toHaveText(["XLM", "USDC"]);
      await checkAmounts(page);
      await desk.getByRole("tab", { name: "Dealer" }).press("ArrowRight");
      await expect(desk.getByRole("tab", { name: "Borrower" })).toBeFocused();
      await expect(desk.getByRole("tab", { selected: true })).toHaveText("Borrower");
      await address(desk.getByLabel("Dealer public address"), result.terms.dealer);
      await action(desk.locator(".button.primary"), "Connect Wallet");
      await checkLayout(page, "Borrower desk");
      await expect(desk.locator(".digits + .coin + .asset")).toHaveText(["XLM", "USDC"]);
      await checkAmounts(page);

      await page.goto("/receipt/" + hash + "?source=saved_archive");
      const receipt = main.locator("article");
      const details = receipt.getByRole("button", { name: /^Transaction details/ });
      await expect(receipt.locator(".accordion")).toHaveCount(1);
      await expect(details).toHaveAttribute("aria-expanded", "false");
      await expect(receipt.getByRole("link")).toHaveCount(1);
      await expect(receipt.getByRole("link")).toHaveAttribute("href", result.stellarExpertTxUrl);
      await expect(receipt.locator('dl[aria-label="Settlement summary"] dd')).toHaveText([
        "0 USDC", "250.1234567 XLM", "34.8773483 XLM",
      ]);
      await expect(receipt.getByText(hash)).toBeHidden();
      await expect(receipt.getByText("L" + result.ledger)).toBeHidden();
      await action(receipt.locator(".button.primary"), "Transaction on Stellar Expert");
      await checkLayout(page, "Receipt");
      await expand(details, "Receipt accounting");
      await expect(receipt.getByText(hash)).toBeVisible();
      await expect(receipt.getByText("L" + result.ledger)).toBeVisible();
      await expect(receipt.getByText("907,147,543")).toBeVisible();
      await expect(receipt.getByRole("link", { name: "Raw JSON" })).toHaveAttribute("href", result.horizonTxUrl);
      await checkAmounts(page);

      await page.goto("/proofs");
      const guards = main.getByRole("button", { name: "Guard checks" });
      await expect(guards).toHaveAttribute("aria-expanded", "false");
      const onIce = main.getByRole("region", { name: "On Ice" });
      const guardCard = main.getByRole("region", { name: "Guard checks" });
      await expect(guardCard).toContainText("Blocked in simulation");
      await expect(guardCard).toContainText("5 on-chain rejections");
      await expect(onIce).not.toContainText("Debt shares: 0");
      await page.evaluate(() => document.fonts.ready);
      const geometry = (item: Locator) => item.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y: y + scrollY, width, height };
      });
      const left = await geometry(onIce), right = await geometry(guardCard);
      expect(left.width).toBe(right.width);
      expect(left.width).toBeLessThanOrEqual(548);
      if (width > 940) {
        expect(right.x - left.x - left.width).toBe(24);
        expect(left.y).toBe(right.y);
        expect(left.height).toBeCloseTo(right.height, 0);
        expect(left.height).toBeLessThan(380);
      } else {
        expect(left.x).toBe(right.x);
        expect(left.y + left.height).toBeLessThan(right.y);
      }
      await expect(main.getByRole("table", { name: "Raw shares" })).toBeHidden();
      await expect(main.getByRole("link", { name: "Settlement transaction" }))
        .toHaveAccessibleDescription("Opens in a new tab");
      for (const name of ["Settlement transaction", "Settlement receipt"]) {
        const action = onIce.getByRole("link", { name });
        await action.hover();
        await expect(action).toHaveCSS("text-decoration-line", "none");
      }
      const affordance = (control: Locator) => control.evaluate(el => getComputedStyle(el, "::after").content);
      expect(await affordance(guards)).toContain("Show");
      await checkLayout(page, "Proofs");
      if (width < 600) {
        const ice = await main.getByRole("link", { name: "On Ice", exact: true }).boundingBox();
        const transaction = await main.getByRole("link", { name: "Settlement transaction" }).boundingBox();
        expect(ice!.y + ice!.height).toBeLessThanOrEqual(transaction!.y);
        // A visually hidden table heading must stay inside the collapsed disclosure.
        expect(await page.evaluate(() => document.documentElement.scrollHeight -
          Math.max(innerHeight, Math.ceil(document.body.getBoundingClientRect().bottom + scrollY)))).toBeLessThanOrEqual(0);
      }
      await expand(guards, "Guard rejections");
      await expect(guards).toHaveAttribute("aria-expanded", "true");
      await guardCard.locator(".fold").evaluate(el => Promise.allSettled(el.getAnimations().map(anim => anim.finished)));
      expect(await geometry(onIce)).toEqual(left);
      expect(await geometry(guardCard)).toMatchObject({ x: right.x, y: right.y, width: right.width });
      expect(await affordance(guards)).toContain("Hide");
      await expect(main.locator(".digits + .coin + .asset")).toHaveText("USDC");
      await expect(main.locator(".fold .digits + .asset")).toHaveText("XLM");
      await checkAmounts(page);
      await expect(main.getByRole("table", { name: "Finalized on-chain rejections" }).locator("tbody tr")).toHaveCount(5);
      await guards.press("Space");
      await expect(guards).toHaveAttribute("aria-expanded", "false");
      await expect(guards).toBeFocused();
      await page.goto("/proofs/on-ice");
      await action(main.locator(".button.primary"), "Settlement transaction");
      const summary = page.locator("summary", { hasText: "Settlement details" });
      expect(await affordance(summary)).toContain("Show");
      await expand(summary, "On Ice verification");
      expect(await affordance(summary)).toContain("Hide");
      await expect(main.locator('[aria-label="Rehearsal result"] .digits + .coin + .asset')).toHaveText("USDC");
      await expect(main.locator('[aria-labelledby="settlement"] .digits + .asset')).toHaveText([
        "USDC", "USDC", "XLM", "XLM", "USDC", "USDC", "XLM", "USDC", "USDC", "XLM",
      ]);
      await checkAmounts(page);
      await expect(main.getByText("34.8765433 XLM", { exact: true })).toBeVisible();
      await expect(main).not.toContainText("34.8773483");
      expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
      expect(unexpected).toEqual([]);
    });
  }
}
