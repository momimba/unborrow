import { expect, test } from "@playwright/test";

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) {
  for (const theme of ["light", "dark"]) {
    test(`Home footer and scroll direction · ${width} · ${theme}`, async ({ page, context, baseURL }) => {
      await context.addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      const header = page.locator("header");
      const footer = page.getByRole("contentinfo");
      const ink = theme === "dark" ? "rgb(243, 246, 252)" : "rgb(14, 19, 27)";
      const secondary = theme === "dark" ? "rgb(148, 160, 180)" : "rgb(75, 88, 107)";
      const mark = footer.getByRole("img", { name: "Unborrow" });
      await page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet", disabled: false }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const hero = page.locator("#overview");
      await expect(hero).toHaveCSS("border-bottom-width", "0px");
      const field = hero.locator("canvas[data-ready]");
      await expect(field).toHaveCSS("mask-image", /linear-gradient\(to top/);
      const edge = await field.evaluate(el => ({
        fade: parseFloat(getComputedStyle(el).getPropertyValue("--field-fade")),
        belowMark: el.getBoundingClientRect().bottom - el.nextElementSibling!.getBoundingClientRect().bottom,
        deskGap: document.getElementById("quote-desk")!.getBoundingClientRect().top - el.getBoundingClientRect().bottom,
      }));
      expect(edge.deskGap).toBe(0);
      expect(edge.fade).toBeGreaterThan(0);
      expect(edge.fade).toBeLessThanOrEqual(edge.belowMark + .01);
      if (width < 600) await header.getByRole("button", { name: "Menu" }).click();
      await header.getByRole("link", { name: "Quote Desk" }).click();
      await expect(page).toHaveURL(baseURL + "/#quote-desk");
      await expect(header.locator(".network")).toBeInViewport({ ratio: 1 });
      await expect(header.locator(".network")).toHaveText("Testnet");
      await expect(header.locator(".network")).toHaveCSS("color", ink);
      await expect(header.locator(".network")).toHaveCSS("border-width", "1px");
      await expect(header.locator(".network")).toHaveCSS("border-radius", "100px");
      const connect = header.locator(".connect");
      await expect(connect).toBeInViewport({ ratio: 1 });
      await expect(connect).toHaveCSS("color", theme === "dark" ? ink : "rgb(29, 78, 216)");
      await expect(connect).toHaveCSS("background-color", theme === "dark" ? "rgb(18, 21, 27)" : "rgb(232, 240, 254)");
      if (theme === "dark") await expect(connect).toHaveCSS("border-color", "rgba(255, 255, 255, 0.18)");
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await expect(header).not.toBeInViewport();
      await expect(mark).toBeInViewport({ ratio: 1 });
      await expect(mark.locator("text")).toHaveText("UNBORROW");
      expect((await mark.boundingBox())!.width).toBeGreaterThan(width * .94);
      expect(await mark.evaluate(svg => svg.getAnimations({ subtree: true }).length)).toBe(0);
      await expect(footer).toHaveCSS("border-top-width", "0px");
      await expect(footer.getByRole("link")).toHaveCount(3);
      const stellar = footer.getByRole("link", { name: "Stellar" });
      const blend = footer.getByRole("link", { name: "Blend" });
      const proofs = footer.getByRole("link", { name: "Proofs" });
      const github = footer.getByRole("link", { name: "GitHub" });
      await expect(stellar).toHaveAttribute("href", "https://stellar.org/");
      await expect(blend).toHaveCount(0);
      await expect(footer.locator('img[alt="Blend"]')).toHaveCount(0);
      await expect(stellar).toHaveAttribute("target", "_blank");
      await expect(stellar).toHaveAccessibleDescription("Opens in a new tab");
      const stellarLogo = stellar.getByRole("img");
      await expect(stellarLogo).toHaveCSS("mask-image", /stellar-black\.png/);
      await expect(stellarLogo).toHaveCSS("mask-size", "contain");
      await expect(stellarLogo).toHaveCSS("background-color", secondary);
      await expect(stellar).toHaveCSS("opacity", "1");
      await expect(proofs).toHaveAttribute("href", "/proofs");
      await expect(proofs).toHaveText("Proofs");
      const icon = proofs.locator('svg[aria-hidden="true"]');
      await expect(icon).toBeVisible();
      await expect(icon).toHaveCSS("width", "19px");
      await expect(icon).toHaveCSS("height", "19px");
      await expect(proofs).toHaveAccessibleName("Proofs");
      await expect(proofs).toHaveCSS("color", secondary);
      await expect(icon).toHaveCSS("stroke", secondary);
      await expect(github).toHaveAttribute("href", "https://github.com/momimba/unborrow");
      await expect(github).toHaveAttribute("target", "_blank");
      await expect(github).toHaveAttribute("rel", "noopener noreferrer");
      await expect(github).toHaveAccessibleDescription("Opens in a new tab");
      await expect(github).toHaveText("GitHub");
      const markGitHub = github.locator('svg[aria-hidden="true"]');
      await expect(markGitHub).toBeVisible();
      await expect(markGitHub).toHaveCSS("fill", secondary);
      await expect(github).toHaveCSS("color", secondary);
      for (const prop of ["font-size", "font-weight", "gap"]) {
        await expect(github).toHaveCSS(prop, await proofs.evaluate((a, k) => getComputedStyle(a).getPropertyValue(k), prop));
      }

      const [logo, documentIcon, gitIcon] = await Promise.all(
        [stellar.getByRole("img"), icon, markGitHub].map(el => el.boundingBox()),
      );
      expect(gitIcon!.width).toBe(documentIcon!.width);
      expect([logo!.height, gitIcon!.height]).toEqual([19, 19]);
      expect([logo!.y, gitIcon!.y]).toEqual([documentIcon!.y, documentIcon!.y]);
      const a = (await stellar.boundingBox())!, b = (await proofs.boundingBox())!, c = (await github.boundingBox())!;
      const gap = b.x - a.x - a.width;
      expect(gap).toBeGreaterThanOrEqual(19);
      expect(gap).toBeLessThanOrEqual(37);
      expect(c.x - b.x - b.width).toBeCloseTo(gap, 0);
      expect((a.x + c.x + c.width) / 2).toBeCloseTo(width / 2, 0);
      const separation = (await mark.boundingBox())!.y - b.y - b.height;
      expect(separation).toBeGreaterThanOrEqual(4);
      expect(separation).toBeLessThanOrEqual(12);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      for (const link of [stellar, proofs, github]) {
        await link.hover();
        await expect(link).toHaveCSS("text-decoration-line", "none");
        await expect(link).toHaveCSS("color", ink);
        if (link === stellar) await expect(stellarLogo).toHaveCSS("background-color", ink);
      }
      await expect(markGitHub).toHaveCSS("fill", ink);
      await page.mouse.move(0, 0);
      await page.evaluate(() => scrollBy(0, -40));
      await expect(header).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Tab");
      await stellar.focus();
      for (const link of [stellar, proofs, github]) {
        if (link !== stellar) await page.keyboard.press("Tab");
        await expect(link).toBeFocused();
        await expect(link).toHaveCSS("outline-width", "2px");
        await expect(link).toHaveCSS("text-decoration-line", "none");
        await expect(link).toBeInViewport({ ratio: 1 });
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await expect(github).toHaveCSS("color", ink);
      await expect(markGitHub).toHaveCSS("fill", ink);
      await page.keyboard.press("Shift+Tab");
      await expect(proofs).toBeFocused();
      await expect(proofs).toHaveCSS("color", ink);
      await expect(icon).toHaveCSS("stroke", ink);
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(baseURL + "/proofs");
      await expect(footer).toHaveCount(0);
      await expect(mark).toHaveCount(0);
    });
  }
}

test("the wordmark catches the light once and tracks only a deliberate pointer", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet", disabled: false }).waitFor();
  const mark = page.locator('footer svg[role="img"]');
  // The wordmark now paints two light masks with requestAnimationFrame.
  // Their positions and opacity are observable without recording any media.
  const beams = mark.locator("#footer-pass rect");
  const x = () => beams.first().evaluate(r => Number(r.getAttribute("x")));
  await expect(beams).toHaveCount(2);
  await expect(beams.first()).toHaveAttribute("x", "-212");
  await mark.scrollIntoViewIfNeeded();
  await expect.poll(x).toBeGreaterThan(-200);
  await expect(beams.last()).toHaveAttribute("opacity", "0");
  await expect(beams.first()).toHaveAttribute("opacity", "0.76");
  await page.evaluate(() => scrollTo(0, 0));
  await expect(mark).not.toBeInViewport();
  await mark.scrollIntoViewIfNeeded();
  await expect(mark).toBeInViewport({ ratio: 1 });
  await expect(beams.last()).toHaveAttribute("opacity", "0");
  const box = (await mark.boundingBox())!;
  await mark.hover({ position: { x: 80, y: 30 } });
  await expect.poll(x).toBeLessThan(140);
  await mark.hover({ position: { x: box.width - 80, y: 30 } });
  await expect.poll(x).toBeGreaterThan(720);
  await page.mouse.move(0, 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(mark.locator('rect[mask="url(#footer-pass)"]')).toBeVisible();
  await expect(beams.last()).toHaveAttribute("opacity", "0");
  await expect(beams.first()).toHaveAttribute("width", "620");
  const stopped = await x();
  await mark.hover({ position: { x: 80, y: 30 } });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await x()).toBe(stopped);
  expect(await mark.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
});
