import { expect, type Locator, type Page } from "@playwright/test";

export async function checkSettlementSizes(summary: Locator) {
  const rows = summary.locator("dd .amount");
  await expect(rows).toHaveCount(3);
  const sizes = await rows.evaluateAll(amounts => amounts.map(amount => {
    const coin = amount.querySelector(".coin")!.getBoundingClientRect();
    return { font: getComputedStyle(amount.querySelector(".digits")!).fontSize, width: coin.width, height: coin.height };
  }));
  expect(sizes[0]).toEqual(sizes[1]);
  expect(sizes[2]).toEqual(sizes[1]);
}

export async function checkAmounts(page: Page) {
  // Check collapsed content too. Only the main figures use marks. Limits,
  // supporting metrics and technical rows always spell out the unit.
  const missing = await page.locator("main .amount").evaluateAll(nodes => nodes.filter(n => {
    const ticker = n.querySelector(":scope > .asset")?.textContent;
    const src = ticker === "USDC" ? "/brands/usdc.png" : ticker === "XLM" ? "/brands/xlm.png" : null;
    const primary = n.closest('dl[data-primary], dl[aria-label="Position snapshot"], dl[aria-label="Loan position"], ' +
      'dl[aria-label="Settlement summary"], [aria-label="Dealer offers"], [aria-label="Rehearsal result"], ' +
      '[aria-label="Recorded On Ice position"], [aria-label="Recorded Sandbox settlement on Testnet"], [aria-labelledby="ice-title"]');
    if (!src || !primary || n.closest(".fold, details, table")) {
      return n.querySelector(".coin") || !n.querySelector(":scope > .digits + .asset");
    }
    const logo = n.querySelector(':scope > svg.coin[aria-hidden="true"]');
    return logo?.querySelector("image")?.getAttribute("href") !== src ||
      !n.querySelector(":scope > .digits + .coin + .asset");
  }).map(n => n.textContent));
  expect(missing).toEqual([]);
  await page.locator("main .fold:not([inert])").evaluateAll(async folds => {
    await Promise.all(folds.flatMap(fold => fold.getAnimations().map(animation => animation.finished)));
  });
  const amounts = await page.locator("main .amount").evaluateAll(nodes => nodes
    .filter(n => !n.closest("[inert], details:not([open])")).map(n => {
      const digits = n.querySelector(".digits")!;
      const unit = n.querySelector(":scope > .asset")!;
      const coin = n.querySelector(":scope > .coin");
      const style = getComputedStyle(digits);
      const row = n.closest("dd")?.parentElement;
      const rowStyle = row && getComputedStyle(row);
      const focal = !!n.closest('dl[aria-label="Loan position"], dl[aria-label="Settlement summary"]');
      const gap = unit.getBoundingClientRect().left - digits.getBoundingClientRect().right;
      return {
        text: n.textContent, pair: digits.textContent + " " + unit.textContent, gap, focal, table: !!n.closest("td"),
        font: style.fontFamily, weight: style.fontWeight, size: parseFloat(style.fontSize), color: style.color,
        tracking: style.letterSpacing, numeric: style.fontVariantNumeric, slots: digits.childElementCount,
        unit: parseFloat(getComputedStyle(unit).fontSize), nowrap: getComputedStyle(n).whiteSpace,
        icon: coin && { width: coin.getBoundingClientRect().width, hidden: coin.getAttribute("aria-hidden"),
          gap: coin.getBoundingClientRect().left - digits.getBoundingClientRect().right },
        tickerWidth: unit.getBoundingClientRect().width, tickerClip: getComputedStyle(unit).clipPath,
        title: unit.getAttribute("title"), token: unit.textContent,
        clipped: n.clientWidth && n.scrollWidth > n.clientWidth + 1,
        // Inset rows align the amount to the content edge inside their padding.
        rightGap: row && rowStyle?.display === "flex" && !n.nextElementSibling ?
          row.getBoundingClientRect().right - parseFloat(rowStyle.paddingRight) -
            parseFloat(rowStyle.borderRightWidth) - n.getBoundingClientRect().right : null,
      };
    }));
  const ink = await page.locator("html").getAttribute("data-theme") === "dark" ? "rgb(243, 246, 252)" : "rgb(14, 19, 27)";
  expect(amounts.length).toBeGreaterThan(0);
  for (const a of amounts) {
    expect(a, a.text!).toMatchObject({
      font: "OverusedGrotesk", weight: "400", tracking: "normal", numeric: "lining-nums tabular-nums",
      color: ink, nowrap: "nowrap",
    });
    expect(a.size).toBeGreaterThanOrEqual(a.focal ? 15 : a.table ? 13 : 14);
    expect(a.clipped).toBeFalsy();
    expect(a.text).toBe(a.pair);
    expect(a.text).not.toContain("…");
    expect(a.title).toBe(a.token);
    expect(a.tickerWidth).toBeGreaterThan(0);
    if (a.icon) {
      expect(a.token).toMatch(/^(XLM|USDC)$/);
      expect(a.tickerClip).toBe("inset(50%)");
      expect(a.icon.width).toBeGreaterThanOrEqual(18);
      expect(a.icon.hidden).toBe("true");
      expect(a.icon.gap).toBeGreaterThanOrEqual(4);
      expect(a.icon.gap).toBeLessThanOrEqual(10);
    } else {
      expect(a.tickerClip).toBe("none");
      expect(a.gap, a.text!).toBeGreaterThanOrEqual(4);
      expect(a.gap).toBeLessThanOrEqual(12);
      if (a.token === "XLM" || a.token === "USDC") expect(a.unit).toBe(a.size);
      else expect(a.unit).toBeLessThanOrEqual(a.size);
    }
    if (a.rightGap !== null) expect(a.rightGap, a.text!).toBeCloseTo(0, 1);
    expect(a.slots, a.text!).toBe(0);
  }
}
