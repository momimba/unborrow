import { expect, test, type Page } from "@playwright/test";

type Paint = {
  turns: number; angle: number; trails: number; heroInk: string; footerInk: string;
  sweeps: number; x: number;
};

// Count actual drawing operations, including while the page is scrolled away.
// The native drawing methods still run. No image or video capture is needed.
async function observe(page: Page, baseURL: string) {
  await page.context().addCookies([{ name: "cq_theme", value: "light", url: baseURL }]);
  await page.addInitScript(() => {
    const paint: Paint = { turns: 0, angle: 0, trails: 0, heroInk: "", footerInk: "", sweeps: 0, x: 0 };
    Reflect.set(window, "fieldPaint", paint);
    const add = Path2D.prototype.addPath;
    Path2D.prototype.addPath = function (path, matrix) {
      if (matrix?.d && matrix.a !== undefined) {
        paint.turns++;
        paint.angle = matrix.a / matrix.d;
      }
      add.call(this, path, matrix);
    };
    const pattern = CanvasRenderingContext2D.prototype.createPattern;
    CanvasRenderingContext2D.prototype.createPattern = function (image, repeat) {
      if (this.canvas.closest("#overview")) paint.heroInk = String(this.fillStyle);
      if (this.canvas.closest("footer")) paint.footerInk = String(this.fillStyle);
      return pattern.call(this, image, repeat);
    };
    const save = CanvasRenderingContext2D.prototype.save;
    CanvasRenderingContext2D.prototype.save = function () {
      if (this.canvas.closest("#overview") && this.canvas.hasAttribute("data-ready")) paint.trails++;
      save.call(this);
    };
    const set = SVGRectElement.prototype.setAttribute;
    SVGRectElement.prototype.setAttribute = function (key, value) {
      if (key === "x" && this.matches("#footer-pass rect:first-child")) {
        paint.sweeps++;
        paint.x = Number(value);
      }
      set.call(this, key, value);
    };
  });
  await page.goto("/");
  await page.locator("#overview canvas[data-ready]").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(async () => (await read(page)).footerInk).toBe("#102f55");
}

function read(page: Page, frames = 0): Promise<Paint> {
  return page.evaluate(async count => {
    for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
    return Reflect.get(window, "fieldPaint");
  }, frames);
}

async function hidden(page: Page, value: boolean) {
  // Headless Playwright forces every tab visible. Leave the browser's own
  // frame clock running so that an uncancelled callback will fail the test.
  await page.evaluate(hide => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hide });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
}

test("the first Hero paint reserves the U without flashing a different mark before hydration", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const field = page.locator("#overview canvas");
  const stencil = page.locator("#overview canvas + div svg");
  const title = page.locator("#headline");
  const scripts = Promise.withResolvers<void>();
  await page.route("**/*", async route => {
    if (route.request().resourceType() === "script") await scripts.promise;
    await route.continue();
  });
  let position;
  try {
    await page.goto("/", { waitUntil: "commit" });
    await expect(title).toBeVisible();
    await expect(stencil).toHaveCSS("visibility", "hidden");
    await expect(field).toBeHidden();
    await expect(field).toHaveCSS("filter", /^blur\(/);
    await expect(title).toHaveCSS("transition-property", "opacity, filter");
    await expect(title).toHaveCSS("filter", "none");
    await expect(page.locator("#overview p")).toHaveCSS("filter", "none");
    await expect(page.locator("#overview p + div")).toHaveCSS("filter", "none");
    await page.evaluate(() => document.fonts.ready);
    position = await title.boundingBox();
  } finally {
    scripts.resolve();
  }
  await expect(field).toBeVisible();
  await expect(field).toHaveCSS("transition-property", "opacity, filter");
  await expect(field).toHaveCSS("opacity", "1");
  await expect(field).toHaveCSS("filter", "none");
  await expect(stencil).toBeHidden();
  expect(await title.boundingBox()).toEqual(position);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(field).toHaveCSS("transition-property", "opacity");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(field).toHaveCSS("transition-duration", "0s");
  await expect(title).toHaveCSS("transition-duration", "0s");
  await field.dispatchEvent("contextlost");
  await expect(stencil).toBeVisible();
  await field.dispatchEvent("contextrestored");
  await expect(field).toBeVisible();
  await expect(stencil).toBeHidden();
});

test("the Quote Desk raster stays outside the form and rests offscreen, on focus and in the background", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const path of ["/", "/quote/direct"]) {
    await page.goto(path);
    const sheet = page.locator("#quote-desk .sheet");
    const raster = sheet.locator(":scope > div[aria-hidden=true]");
    const state = () => raster.evaluate(el => getComputedStyle(el.firstElementChild!, "::after").animationPlayState);
    await expect(sheet.locator(".primary")).toBeEnabled();
    await expect(raster).toHaveCSS("pointer-events", "none");
    await expect(raster).toHaveCSS("mask-composite", /^exclude(, exclude)?$/);
    if (path === "/") {
      await expect(raster).not.toBeInViewport();
      await expect.poll(state).toBe("paused");
    }
    await sheet.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect.poll(state).toBe("running");
    const bounds = await raster.evaluate(el => {
      const { width, height } = el.getBoundingClientRect();
      const panel = el.parentElement!.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(el).paddingTop);
      return [width - panel.width - 2 * padding, height - panel.height - 2 * padding];
    });
    expect(Math.min(...bounds)).toBeGreaterThan(0);
    await hidden(page, true);
    await expect.poll(state).toBe("paused");
    await hidden(page, false);
    await expect.poll(state).toBe("running");
    await sheet.locator("textarea").focus();
    await expect.poll(state).toBe("paused");
    await sheet.locator("textarea").blur();
    await expect.poll(state).toBe("running");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await raster.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});

test("desktop U and footer pause independently, redraw while paused and respond to the pointer", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await observe(page, baseURL!);
  const first = await read(page, 4);
  await page.mouse.move(130, 180);
  await page.mouse.move(320, 220, { steps: 4 });
  const moving = await read(page, 5);
  expect(moving.turns).toBeGreaterThan(first.turns);
  expect(moving.trails).toBeGreaterThan(first.trails);
  expect(moving.angle).not.toBe(first.angle);
  expect(moving.sweeps).toBe(first.sweeps);
  await hidden(page, true);
  const stopped = await read(page);
  expect(await read(page, 12)).toEqual(stopped);
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  const dark = await read(page);
  expect(dark.angle).toBe(stopped.angle);
  expect(dark.turns).toBeGreaterThan(stopped.turns);
  expect(dark.sweeps).toBeGreaterThan(stopped.sweeps);
  expect([dark.heroInk, dark.footerInk]).toEqual(["#d8dfe8", "#d8dfe8"]);
  await page.setViewportSize({ width: 1440, height: 900 });
  const resized = await read(page, 4);
  expect(resized.turns).toBeGreaterThan(dark.turns);
  expect(resized.sweeps).toBeGreaterThan(dark.sweeps);
  expect(resized.angle).toBeCloseTo(dark.angle, 7);
  expect(await read(page, 6)).toEqual(resized);
  await hidden(page, false);
  expect((await read(page, 4)).turns).toBeGreaterThan(resized.turns);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const bottom = await read(page, 4);
  const later = await read(page, 8);
  expect(later.turns).toBe(bottom.turns);
  expect(later.sweeps).toBeGreaterThan(bottom.sweeps);
  await hidden(page, true);
  const paused = await read(page);
  expect(await read(page, 10)).toEqual(paused);
  await hidden(page, false);
  const resumed = await read(page, 2);
  expect(Math.abs(resumed.x - paused.x)).toBeLessThan(42);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const calm = await read(page, 4);
  expect(calm.angle).toBeGreaterThan(.8);
  expect(calm.angle).toBeLessThan(.95);
  expect(await read(page, 6)).toEqual(calm);
  await page.evaluate(() => scrollTo(0, 0));
  await page.mouse.move(126, 202);
  expect(await read(page, 6)).toEqual(calm);
});

for (const width of [390, 360]) {
  test.describe("touch footer at " + width, () => {
    test.use({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "no-preference" });
    test("one wide light moves without touch, holds off screen and keeps its phase across theme changes", async ({ page, baseURL }) => {
      await observe(page, baseURL!);
      const beams = page.locator("#footer-pass rect");
      await expect(beams).toHaveCount(2);
      await expect(beams.first()).toHaveAttribute("width", "620");
      await expect(beams.last()).toHaveAttribute("opacity", "0");
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      const start = await read(page, 4);
      await expect.poll(async () => (await read(page)).x).toBeGreaterThan(start.x + 120);
      await expect(beams.last()).toHaveAttribute("opacity", "0");
      await page.evaluate(() => scrollTo(0, 0));
      const away = await read(page, 4);
      expect((await read(page, 15)).sweeps).toBe(away.sweeps);
      const color = () => page.locator("#footer-accent stop").first().evaluate(s => getComputedStyle(s).stopColor);
      const light = await color();
      await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
      expect(await color()).not.toBe(light);
      expect((await read(page)).x).toBe(away.x);
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      const back = await read(page, 4);
      expect(Math.abs(back.x - away.x)).toBeLessThan(70);
      await expect.poll(async () => (await read(page)).x).toBeGreaterThan(back.x + 100);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(page.locator('footer rect[mask="url(#footer-pass)"]')).toHaveCSS("opacity", "0.64");
      const center = 1106 * .49 - 620 / 2;
      await expect.poll(async () => (await read(page)).x).toBeCloseTo(center, 1);
      const still = await read(page, 4);
      expect(still.x).toBeCloseTo(center, 1);
      expect(still.x + 620).toBeLessThan(1106);
      expect(await read(page, 9)).toEqual(still);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await expect.poll(async () => (await read(page)).sweeps).toBeGreaterThan(still.sweeps + 4);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect.poll(async () => (await read(page)).x).toBeCloseTo(center, 1);
      const resting = await read(page, 3);
      expect(await read(page, 6)).toEqual(resting);
    });
  });
}
