import { expect, test, type Page } from "@playwright/test";

const link = (page: Page) => page.locator("header").getByRole("link", { name: "Quote Desk", exact: true });
const title = (page: Page) => page.locator("#overview ~ #quote-desk #desk-title");

async function landed(page: Page) {
  await expect(page).toHaveURL(/\/#quote-desk$/);
  const heading = title(page);
  await expect(heading).toBeInViewport({ ratio: 1 });
  const { width, height } = page.viewportSize()!;
  // Short laptop screens have a responsive anchor gap in addition to the 16px scroll padding.
  const gap = width <= 600 ? 24 : width >= 941 && height <= 850 ?
    Math.round(16 + Math.max(-8, Math.min(16, height / 8 - 90))) : 32;
  await expect.poll(() => heading.evaluate(h => {
    const bar = document.querySelector("header")!;
    return Math.round(h.getBoundingClientRect().top - bar.offsetHeight);
  })).toBe(gap);
  await expect(page.locator("header")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("header nav a[href='/#quote-desk']").first()).toHaveAttribute("aria-current", "page");
}

async function follow(page: Page, keyboard = false, reduced = false) {
  const mobile = page.viewportSize()!.width <= 860;
  if (mobile) {
    await page.getByRole("button", { name: "Menu" }).tap();
    await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden");
  }
  const target = link(page);
  await expect(target).toHaveAttribute("href", "/#quote-desk");
  // Observe real scroll events and the lock at the instant scrolling starts.
  await page.evaluate(() => {
    const samples = [scrollY], calls: unknown[] = [];
    const moved = () => samples.push(scrollY);
    addEventListener("scroll", moved);
    const native = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      if (this.id === "desk-title") calls.push({
        home: !!document.querySelector("#overview"), locked: getComputedStyle(document.documentElement).overflowY === "hidden",
        menu: !!document.querySelector(".menu-panel[open]"),
      });
      native.call(this, options);
    };
    Reflect.set(window, "readDeskScroll", () => {
      Element.prototype.scrollIntoView = native;
      removeEventListener("scroll", moved);
      return { samples: [...samples, scrollY].filter((y, i, all) => y !== all[i - 1]), calls };
    });
  });
  if (keyboard) await target.press("Enter");
  else if (mobile) await target.tap();
  else await target.click();
  await landed(page);
  await expect(title(page)).toBeFocused();
  const { samples, calls } = await page.evaluate(() => Reflect.get(window, "readDeskScroll")());
  expect(calls).toEqual([{ home: true, locked: false, menu: false }]);
  // Any reset to zero, overshoot, or second scroll would break this ordering.
  const sign = Math.sign(samples.at(-1) - samples[0]);
  expect(samples).toEqual([...samples].sort((a, b) => sign * (a - b)));
  if (reduced) expect(samples).toHaveLength(2);
  else expect(samples.length).toBeGreaterThan(3);
  return sign;
}

for (const [width, height] of [[1440, 900], [1280, 800], [768, 1024], [430, 932], [390, 844], [360, 800]]) {
  const mobile = width <= 860;
  test.describe("Quote Desk navigation at " + width, () => {
    test.use({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile, reducedMotion: "no-preference" });
    test.beforeEach(async ({ context, baseURL }) => {
      await context.route("**/*", route => {
        const r = route.request(), url = new URL(r.url());
        return r.method() === "GET" && url.origin === baseURL && !url.pathname.startsWith("/api/") ?
          route.continue() : route.abort();
      });
    });
    test("one click in both directions keeps the draft, focus and browser history", async ({ page, baseURL }) => {
      await page.goto("/");
      const field = page.locator("#public-address");
      await expect(page.locator("#quote-desk .primary")).toBeEnabled();
      expect(await follow(page)).toBe(1);
      await field.fill("G-UNFINISHED");
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await expect(page.locator("header")).not.toBeInViewport();
      await page.evaluate(() => scrollBy(0, -12));
      await expect(page.locator("header")).toBeInViewport({ ratio: 1 });
      expect(await follow(page, true)).toBe(-1);
      await expect(field).toHaveValue("G-UNFINISHED");
      await page.goBack();
      await expect(page).toHaveURL(baseURL + "/");
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
      await page.goForward();
      await landed(page);
      await expect(field).toHaveValue("G-UNFINISHED");
      await page.reload();
      await landed(page);
    });
    test("from a scrolled proof and from the legacy desk, then direct and reduced-motion entry", async ({ page, context, baseURL }) => {
      await context.addCookies([{ name: "cq_theme", value: "dark", url: baseURL! }]);
      await page.goto("/proofs");
      await page.getByRole("button", { name: "Guard checks" }).click();
      await page.getByRole("table", { name: "Raw shares" }).waitFor();
      await page.getByRole("region", { name: "Guard checks" }).locator(".fold")
        .evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
      await page.evaluate(() => scrollTo(0, 200));
      await expect(page.locator("header")).not.toBeInViewport();
      await page.evaluate(() => scrollBy(0, -36));
      await expect(page.locator("header")).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
      expect(await follow(page)).toBe(1);
      await page.goBack();
      await expect(page).toHaveURL(/\/proofs$/);
      await page.goForward();
      await landed(page);
      await page.goto("/quote/direct");
      await expect(page.getByRole("tab", { name: "Dealer" })).toBeEnabled();
      expect(await follow(page, true)).toBe(1);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/#quote-desk");
      await landed(page);
      await page.evaluate(() => scrollTo(0, 0));
      expect(await follow(page, false, true)).toBe(1);
    });
    if (width === 1440 || width === 360) test("the previous desk stays put while Home is still loading", async ({ page, baseURL }) => {
      await page.goto("/quote/direct");
      const dealer = page.getByRole("tab", { name: "Dealer" });
      await expect(dealer).toBeEnabled();
      await page.evaluate(() => document.fonts.ready);
      if (mobile) await page.getByRole("button", { name: "Menu" }).tap();
      const start = await page.evaluate(() => scrollY);
      let release!: () => void;
      const waiting = new Promise<void>(resolve => { release = resolve; });
      let requested = false;
      await page.route(url => url.origin === baseURL && url.pathname === "/", async route => {
        requested = true;
        await waiting;
        await route.fallback();
      });
      try {
        await link(page).press("Enter");
        await expect.poll(() => requested).toBe(true);
        await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden");
        await expect(dealer).toBeVisible();
        await expect(page.locator("#overview")).toHaveCount(0);
        expect(await page.evaluate(() => scrollY)).toBe(start);
      } finally { release(); }
      await landed(page);
      await expect(title(page)).toBeFocused();
    });
  });
}
