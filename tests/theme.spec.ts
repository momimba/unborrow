import { expect, test, type Page } from "@playwright/test";
import tight from "../records/sandbox/tight.json" with { type: "json" };

const transparent = "rgba(0, 0, 0, 0)";
const graphite = "rgb(17, 19, 23)";
const ink = "rgb(243, 246, 252)";

async function checkStorage(page: Page) {
  expect(await page.evaluate(() => [Reflect.get(window, "writes"), localStorage.length, sessionStorage.length]))
    .toEqual([0, 0, 0]);
}

test("first visit starts dark even on a light OS, explicit choices survive navigation without web storage", async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await context.addInitScript(() => {
    let writes = 0;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { writes++; return set.call(this, key, value); };
    addEventListener("storage", () => { writes++; });
    Object.defineProperty(window, "writes", { get: () => writes });
  });
  await page.goto("/");
  await expect(page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet" })).toBeEnabled();
  const root = page.locator("html");
  const toggle = page.locator("header .theme-toggle");
  const halo = () => toggle.evaluate(el => getComputedStyle(el, "::before").backgroundColor);
  const cookie = async () => (await context.cookies()).find(c => c.name === "cq_theme");
  await expect(root).toHaveCSS("background-color", graphite);
  await expect(root).toHaveCSS("color-scheme", "dark");
  expect(await cookie()).toBeUndefined();
  await expect(toggle).toHaveAccessibleName("Switch to light mode");
  await expect(toggle).toHaveCSS("background-color", transparent);
  await expect(toggle).toHaveCSS("box-shadow", "none");
  expect(await halo()).toBe(transparent);
  await toggle.hover();
  await expect.poll(halo).toBe("rgba(255, 255, 255, 0.08)");
  await toggle.click();
  await expect(toggle).toHaveAccessibleName("Switch to dark mode");
  await expect(root).toHaveCSS("background-color", "rgb(245, 248, 253)");
  await expect.poll(halo).toBe("rgba(14, 19, 27, 0.06)");
  await page.mouse.move(0, 0);
  await expect.poll(halo).toBe(transparent);
  expect(await cookie()).toMatchObject({ value: "light", path: "/", sameSite: "Lax" });
  await checkStorage(page);
  await page.reload();
  await expect(root).toHaveCSS("color-scheme", "light");
  await page.goto("/sandbox");
  await expect(toggle).toHaveAccessibleName("Switch to dark mode");
  await expect(page.locator("main")).not.toContainText("Withdrawal blocked");
  await expect(page.getByRole("link", { name: "Saved receipt" })).toHaveCSS("color", "rgb(37, 99, 235)");
  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  expect(await cookie()).toMatchObject({ value: "dark", path: "/", sameSite: "Lax" });
  await checkStorage(page);
  await page.reload();
  await expect(root).toHaveCSS("color-scheme", "dark");
  await checkStorage(page);
});

test("the same opaque viewport reveal runs in both directions with the new palette already resolved", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet" })).toBeEnabled();
  test.skip(!await page.evaluate(() => typeof document.startViewTransition === "function" &&
    typeof CSS.registerProperty === "function"), "No native reveal support");
  const toggle = page.locator(".theme-toggle");
  await toggle.hover();
  await expect.poll(() => toggle.evaluate(el => getComputedStyle(el, "::before").backgroundColor))
    .toBe("rgba(255, 255, 255, 0.08)");
  for (const dark of [false, true]) {
    const { frame, layers, progress } = await toggle.evaluate(async (button: HTMLButtonElement) => {
      button.click();
      const reveal = () => document.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === "theme-reveal");
      for (let i = 0; i < 30 && !reveal(); i++) await new Promise(requestAnimationFrame);
      const animation = reveal();
      if (!animation) throw new Error("Missing viewport reveal");
      animation.currentTime = 100;
      const root = document.documentElement;
      const old = getComputedStyle(root, "::view-transition-old(root)");
      const next = getComputedStyle(root, "::view-transition-new(root)");
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      const frame = {
        canvas: style("html").backgroundColor, title: style("h1").color, amount: style("#quote-desk dd").color,
        cta: style("#overview .primary").backgroundColor, card: style(".sheet").backgroundColor,
        moon: style(".moon").animationName, sun: style(".sun").animationName,
        hover: getComputedStyle(button, "::before").backgroundColor,
        field: style("#overview canvas[data-ready]").visibility, mark: style("#overview canvas + div").color,
        fallback: style("#overview canvas + div svg").visibility,
      };
      const progress = parseFloat(next.getPropertyValue("--theme-edge")) / parseFloat(root.style.getPropertyValue("--theme-radius"));
      return { frame, progress, layers: [
        old.animationName, old.opacity, old.mixBlendMode, next.animationName, next.opacity, next.mixBlendMode,
        next.animationDuration, next.clipPath,
      ] };
    });
    expect(progress).toBeGreaterThan(0);
    expect(progress).toBeLessThan(1);
    expect(layers).toEqual(["none", "1", "normal", "theme-reveal", "1", "normal", "0.3s", expect.stringContaining("circle(")]);
    expect(frame).toEqual(dark ? {
      canvas: graphite, title: ink, amount: ink, cta: "rgb(234, 241, 252)", card: "rgb(25, 28, 33)",
      moon: "icon-out", sun: "icon-in", field: "visible", mark: "rgb(148, 160, 180)", fallback: "hidden",
      hover: "rgba(255, 255, 255, 0.08)",
    } : {
      canvas: "rgb(245, 248, 253)", title: "rgb(14, 19, 27)", amount: "rgb(14, 19, 27)",
      cta: "rgb(37, 99, 235)", card: "rgb(255, 255, 255)", moon: "icon-in", sun: "icon-out",
      field: "visible", mark: "rgb(75, 88, 107)", fallback: "hidden",
      hover: "rgba(14, 19, 27, 0.06)",
    });
    await expect(page.locator("html")).not.toHaveAttribute("data-switching", /.+/);
  }
});

test("a scrolled draft and the open wallet dialog keep their state and focus", async ({ page }) => {
  await page.goto("/");
  const field = page.locator("textarea");
  await expect(field).toBeEnabled();
  await field.fill("G-EXAMPLE");
  const y = await field.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(2, 5);
    window.scrollTo(0, document.documentElement.scrollHeight);
    return scrollY;
  });
  expect(y).toBeGreaterThan(0);
  const toggle = page.locator(".theme-toggle");
  const change = async (theme: string) => {
    // Activate without moving focus, including while showModal makes the header inert.
    await toggle.evaluate((button: HTMLButtonElement) => button.click());
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator("html")).not.toHaveAttribute("data-switching", /.+/);
  };
  await change("light");
  await expect(field).toBeFocused();
  expect(await field.evaluate((el: HTMLTextAreaElement) =>
    [scrollY, el.value, el.selectionStart, el.selectionEnd])).toEqual([y, "G-EXAMPLE", 2, 5]);
  await page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet" }).click();
  const dialog = page.getByRole("dialog");
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeFocused();
  await change("dark");
  await expect(dialog).toHaveCSS("background-color", "rgb(25, 28, 33)");
  await expect(close).toBeFocused();
  await expect(field).toHaveValue("G-EXAMPLE");
});

test("unavailable and failed captures apply the latest choice without leaving a layer", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("textarea")).toBeEnabled();
  const themes = await page.locator(".theme-toggle").evaluate(async (button: HTMLButtonElement) => {
    const root = document.documentElement;
    const seen = [];
    for (const start of [
      undefined,
      () => { throw new Error("Cannot capture"); },
      (update: () => void) => ({
        ready: Promise.reject(new Error("Skipped")), finished: new Promise(resolve => {
          requestAnimationFrame(() => { update(); resolve(undefined); });
        }),
      }),
    ]) {
      Object.defineProperty(document, "startViewTransition", { configurable: true, value: start });
      button.click();
      await new Promise(requestAnimationFrame);
      seen.push([root.dataset.theme, !!root.dataset.switching, root.style.getPropertyValue("--theme-origin")]);
    }
    return seen;
  });
  expect(themes).toEqual([["light", false, ""], ["dark", false, ""], ["light", false, ""]]);
  await expect(page.locator(".theme-toggle")).toHaveAccessibleName("Switch to dark mode");
});

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) {
  test.describe("theme at " + width, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 600, isMobile: width < 600 });

    test("a signed-out receipt defaults to graphite before hydration", async ({ page }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      // Only the inline bootstrap can run. A post-hydration effect would be too late.
      await page.route("**/_next/static/**/*.js*", route => route.abort());
      await page.addInitScript(() => {
        function firstFrame() {
          if (!document.body) return requestAnimationFrame(firstFrame);
          const html = document.documentElement;
          const style = getComputedStyle(html);
          Reflect.set(window, "firstTheme", [html.dataset.theme, style.colorScheme, style.backgroundColor]);
        }
        requestAnimationFrame(firstFrame);
      });
      await page.goto("/receipt/" + tight.after.txHash + "?source=saved_archive");
      await expect(page.getByRole("heading", { name: "Settlement receipt" })).toBeVisible();
      await expect.poll(() => page.evaluate(() => Reflect.get(window, "firstTheme"))).toEqual(["dark", "dark", graphite]);
      const debt = page.locator('dt:has-text("Residual Debt") + dd .digits');
      await expect(debt).toHaveText("0");
      await expect(debt).toHaveCSS("color", ink);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });

    test("rapid presses before and during capture keep the final choice", async ({ page, context, baseURL }) => {
      await context.addCookies([{ name: "cq_theme", value: "light", url: baseURL! }]);
      await page.goto("/");
      await expect(page.locator("textarea")).toBeEnabled();
      if (width < 600) {
        await page.getByRole("button", { name: "Menu" }).tap();
        await page.locator("dialog.menu-panel[open]").evaluate(async el => {
          await Promise.all(el.getAnimations().map(a => a.finished));
        });
      }
      const toggle = page.locator(".theme-toggle");
      const root = page.locator("html");
      await toggle.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
      await expect(root).toHaveAttribute("data-theme", "light");
      const box = (await toggle.boundingBox())!;
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const press = () => width < 600 ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
      await press();
      await expect(root).toHaveAttribute("data-theme", "dark");
      if (width === 1440) {
        // A press on the snapshot can finish after the live header returns.
        await page.mouse.down();
        await expect(root).not.toHaveAttribute("data-switching", /.+/);
        await page.mouse.up();
      } else await press();
      await expect(root).toHaveAttribute("data-theme", "light");
      await expect(root).not.toHaveAttribute("data-switching", /.+/);
      await expect(toggle).toHaveAccessibleName("Switch to dark mode");
      expect((await context.cookies()).find(c => c.name === "cq_theme")?.value).toBe("light");
      expect(await page.evaluate(() => document.getAnimations().some(a =>
        a instanceof CSSAnimation && a.animationName === "theme-reveal"))).toBe(false);
    });

    test("reduced motion is immediate, with an unobstructed touch target", async ({ page, browserName, context, baseURL }) => {
      await context.addCookies([{ name: "cq_theme", value: "light", url: baseURL! }]);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      await expect(page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet" })).toBeEnabled();
      if (width < 600) await page.getByRole("button", { name: "Menu" }).tap();
      const toggle = page.locator("header .theme-toggle");
      const box = await toggle.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      if (width < 600) {
        await toggle.tap();
        expect(await toggle.evaluate(el => getComputedStyle(el, "::before").backgroundColor)).toBe(transparent);
      } else {
        await page.locator(".desktop-nav a").last().focus();
        await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
        await expect(toggle).toHaveCSS("outline-width", "2px");
        await expect(toggle).toHaveCSS("outline-style", "solid");
        await expect(toggle).toHaveCSS("outline-color", "rgb(59, 130, 246)");
        await page.keyboard.press("Enter");
      }
      await expect(page.locator("html")).toHaveCSS("background-color", graphite);
      await expect(page.locator(".address-field")).toHaveCSS("background-color", "rgb(18, 21, 27)");
      await expect(page.locator("textarea")).toHaveCSS("border-width", "0px");
      await expect(page.locator("textarea")).toHaveCSS("color", "rgb(243, 246, 252)");
      await expect(toggle.locator(".sun")).toHaveCSS("opacity", "1");
      await expect(toggle.locator(".moon")).toHaveCSS("opacity", "0");
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
  });
}
