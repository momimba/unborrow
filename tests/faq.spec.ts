import { expect, test, type Page } from "@playwright/test";

async function followFaq(page: Page) {
  const header = page.locator("header");
  if (page.viewportSize()!.width <= 860) await header.getByRole("button", { name: "Menu" }).tap();
  const link = header.getByRole("link").last();
  await expect(link).toHaveText("FAQ");
  await expect(link).toHaveAttribute("href", "/#faq");
  await link.click();
  await expect(page.getByRole("dialog", { name: "Menu" })).not.toBeVisible();
  await expect(page).toHaveURL(/\/#faq$/);
  const title = page.getByRole("heading", { name: "FAQ", exact: true });
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(header.locator(".desktop-nav [aria-current]")).toHaveText("FAQ");
  await expect(header).toBeInViewport({ ratio: 1 });
}

for (const [width, height] of [[1440, 900], [390, 844], [320, 568]]) {
  const mobile = width < 600;
  test.describe("Home FAQ at " + width, () => {
    test.use({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile });

    for (const theme of ["light", "dark"]) {
      test("navigation and exclusive answers in " + theme, async ({ page, context, baseURL }) => {
        await context.addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
        await page.goto("/");
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.locator("#quote-desk .primary")).toBeEnabled();
        await followFaq(page);
        const faq = page.getByRole("region", { name: "FAQ", exact: true });
        const questions = faq.getByRole("button");
        await expect(questions).toHaveText([
          "Why can't I repay using my own collateral?",
          "How does the dealer get paid?",
          "How does Unborrow differ from a flash loan?",
          "Does Unborrow hold my funds?",
          "Which markets and networks are supported today?",
        ]);
        await expect(faq.getByRole("button", { expanded: false })).toHaveCount(5);
        const mark = questions.first().locator("svg");
        const vertical = mark.locator("g circle").first();
        await expect(vertical).toHaveCSS("opacity", "1");
        await page.keyboard.press("Tab");
        await expect(questions.first()).toBeFocused();
        await expect(questions.first()).toHaveCSS("outline-style", "solid");
        await page.keyboard.press("Enter");
        const first = page.locator("#" + await questions.first().getAttribute("aria-controls"));
        await expect(first).toContainText("transaction — you still need XLM for network fees.");
        await expect(first).toHaveCSS("opacity", "1");
        await expect(vertical).toHaveCSS("opacity", "0");
        await expect(mark.locator(":scope > circle").first()).toHaveCSS("opacity", "1");
        await questions.nth(1).click();
        await expect(first).toBeHidden();
        await expect(vertical).toHaveCSS("opacity", "1");
        await expect(faq.getByRole("button", { expanded: true })).toHaveText("How does the dealer get paid?");
        await questions.nth(1).press("Space");
        await expect(faq.getByRole("button", { expanded: true })).toHaveCount(0);
        await questions.last().locator("svg").click();
        const last = page.locator("#" + await questions.last().getAttribute("aria-controls"));
        await expect(last).toHaveCSS("opacity", "1");
        await expect(last).toContainText("Mainnet is not live yet.");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      });
    }

    test("cross-page entry and reduced motion", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/proofs");
      await followFaq(page);
      const faq = page.locator("#faq");
      const question = faq.getByRole("button").nth(2);
      await question.click();
      await expect(question).toHaveAttribute("aria-expanded", "true");
      await expect(faq.getByText(/rejected its own flash loan route/)).toBeVisible();
      expect(await faq.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    });
  });
}
