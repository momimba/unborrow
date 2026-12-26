import { expect, test } from "@playwright/test";
import { checkLayout } from "./check-layout";
import { checkAmounts } from "./amounts-ui";
import { amount } from "../lib/terms.ts";
import { balances, checking, closed, comparison, draft, hash, loan, replay, result, reviewing, verified } from "./sandbox-replay";

test("Sandbox keeps both dealers' XLM values beside their labels across the column break", async ({ page }) => {
  const send = await replay(page);
  await page.getByRole("button", { name: "Get quotes" }).click();
  await send(reviewing);
  const amounts = page.getByRole("group", { name: "Dealer offers" }).locator(".amount");
  await expect(amounts).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 680, 662, 652, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const rows = await amounts.evaluateAll(nodes => nodes.map(node => {
      const row = node.parentElement!;
      const text = document.createRange();
      text.selectNodeContents(row.firstChild!);
      const label = text.getBoundingClientRect();
      const value = node.getBoundingClientRect();
      return {
        lines: text.getClientRects().length,
        offset: Math.abs((label.top + label.bottom - value.top - value.bottom) / 2),
        gap: value.left - label.right,
        edge: row.getBoundingClientRect().right - value.right,
      };
    }));
    for (const row of rows) {
      expect(row.lines, String(width)).toBe(1);
      expect(row.offset, String(width)).toBeLessThan(2);
      expect(row.gap, String(width)).toBeGreaterThanOrEqual(5);
      expect(row.edge, String(width)).toBeCloseTo(0, 1);
    }
  }
});

// Fixture replay only. The worker is replaced and all external traffic is blocked.
for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) {
  for (const theme of ["light", "dark"]) {
    test(`Sandbox fixture review and confirmation · ${width} · ${theme}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: width === 360 ? "reduce" : "no-preference" });
      await context.addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
      const send = await replay(page, "/");
      const card = page.locator("main [data-step]");
      const button = card.locator(".button.primary");
      const strip = card.getByRole("list", { name: "Settlement steps" });
      const ink = theme === "dark" ? "rgb(243, 246, 252)" : "rgb(14, 19, 27)";
      const slot = await button.boundingBox();
      const bounds = await card.boundingBox();
      async function stable(step: string, running = false, comparing = false) {
        await expect(card).toHaveAttribute("data-step", step);
        await expect(strip).toHaveCount(running ? 1 : 0);
        const box = await card.boundingBox();
        if (step === "done") expect(box!.height).toBeLessThan(bounds!.height);
        else if (!comparing) expect(Math.abs(box!.height - bounds!.height)).toBeLessThan(2);
        if (running) {
          const rail = await strip.boundingBox();
          expect(rail!.width).toBeCloseTo(slot!.width, 0);
          expect(rail!.height).toBeGreaterThanOrEqual(4);
          expect(rail!.height).toBeLessThanOrEqual(5);
          await expect(strip.locator('[aria-current="step"]')).toHaveCount(1);
          await expect(card.getByRole("status")).toHaveCount(1);
        } else {
          await expect(button).toBeInViewport({ ratio: 1 });
          const current = (await button.boundingBox())!;
          expect(current.width).toBeCloseTo(slot!.width, 0);
          if (step === "done") expect(current.y).toBeLessThan(slot!.y);
          else if (!comparing) expect(current.y).toBeCloseTo(slot!.y, 0);
          if (theme === "dark") {
            await page.mouse.move(0, 0);
            await expect(button).toHaveCSS("background-color", "rgb(234, 241, 252)");
            await expect(button).toHaveCSS("color", "rgb(11, 13, 17)");
            await button.hover();
            await expect(button).toHaveCSS("background-color", "rgb(255, 255, 255)");
          }
        }
        const tickers = card.locator('[aria-label="Loan position"] .digits + .coin + .asset');
        await expect(tickers).toHaveText(comparing ? ["USDC"] : step === "done" ? ["USDC", "XLM", "XLM"] : ["XLM", "XLM", "USDC"]);
        if (comparing) await expect(card.locator('[aria-label="Dealer offers"] .digits + .coin + .asset'))
          .toHaveText(["XLM", "XLM", "XLM", "XLM"]);
        await expect(card.locator(".asset .coin, .unit-name")).toHaveCount(0);
        await expect(card.locator(".digits").first()).toHaveCSS("color", ink);
        await checkAmounts(page);
        await checkLayout(page, step);
      }
      await stable("ready");
      await expect(card).not.toContainText(/We’ll check|Keep this tab|Residual debt/);
      await button.click();
      await stable("fund", true);
      await send({ step: "loan" });
      await stable("loan", true);
      await send({ step: "sign", loan, quote: draft });
      await stable("sign", true);
      await expect(card.getByRole("status")).toHaveText("Authorizing quote");
      const blocked = card.getByText("Direct withdrawal blocked in simulation", { exact: true });
      await expect(blocked).toBeHidden();
      await send(reviewing);
      const offers = card.getByRole("group", { name: "Dealer offers" }).getByRole("button");
      await expect(offers).toHaveCount(2);
      await expect(button).toBeDisabled();
      await expect(offers.first()).toContainText("252.1234567 XLM");
      await expect(offers.last()).toContainText("Best terms");
      await expect(card.getByText("Best terms")).toHaveCount(1);
      await expect(card.locator(".debt-row")).toContainText("Debt at L" + comparison.ledger);
      await expect(card.locator('dt:text-is("Debt shares (raw)") + dd')).toHaveText(comparison.debtShares);
      await expect(card.locator('dt:text-is("Debt shares (raw)") + dd')).toBeVisible();
      await expect(card.getByRole("button", { pressed: true })).toHaveCount(0);
      await checkLayout(page, "two available offers");
      const [a, b] = await Promise.all([offers.first().boundingBox(), offers.last().boundingBox()]);
      if (width < 600) expect(b!.y).toBeGreaterThan(a!.y + a!.height);
      else expect(b!.x).toBeGreaterThan(a!.x + a!.width);
      const initial = await button.boundingBox();
      await offers.last().focus();
      await page.keyboard.press("Enter");
      await stable("selecting", true, true);
      await expect(card.getByRole("group", { name: "Dealer offers" })).toHaveAttribute("aria-busy", "true");
      await send({ ...reviewing, selected: checking.quote.id });
      await stable("review", false, true);
      expect(await button.boundingBox()).toEqual(initial);
      await expect(offers.last()).toHaveAttribute("aria-pressed", "true");
      for (const term of ["250.1234567 XLM", "34.8772331 XLM", "100.5000000 USDC",
        "0.2837308 XLM", "L6351780"]) {
        await expect(card.getByText(term, { exact: true }).filter({ visible: true })).toHaveCount(1);
      }
      await expect(card).not.toContainText("Dealer supplies the USDC");
      await expect(card.getByRole("button", { name: "Dealer repayment cap" })).toHaveText("!");
      await expect(card).not.toContainText("Residual debt");
      await expect(button).toHaveText("Confirm settlement");
      await button.click();
      await send(checking);
      await stable("checking", true);
      await expect(card.getByRole("link", { name: /Stellar Expert/ })).toHaveAttribute("href", result.stellarExpertTxUrl);
      await expect(card).not.toContainText("Residual debt");
      await send({ ...checking, step: "pending" });
      await stable("pending");
      await expect(button).toHaveText("Re-check status");
      await button.click();
      await send(closed);
      await stable("verify", true);
      await send(balances);
      await stable("receipt", true);
      await send(verified);
      await stable("done");
      await expect(button).toHaveText("Receipt");
      const position = card.locator('[aria-label="Loan position"]');
      await expect(position.locator("dt")).toHaveText(["Residual debt", "Paid to dealer", "Remaining collateral"],
        { useInnerText: true });
      await expect(position.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
      const terms = card.getByLabel("Settlement terms");
      await expect(terms).toBeVisible();
      await expect(terms.locator("dd")).toHaveText([
        amount(result.terms.cap) + " USDC", amount(result.networkFee.debitStroops) + " XLM", "L" + result.terms.expiryLedger,
      ]);
      await expect(position.locator("dd")).toHaveText(["0 USDC", "250.1234567 XLM", "34.8773483 XLM"]);
      await expect(position.locator(".debt-row dt")).toHaveCSS("color", ink);
      await expect(position.locator(".debt-row .amount .digits")).toHaveCSS("color", ink);
      const [label, value] = await position.locator(".debt-row dt > span:first-child, .debt-row .amount .digits").evaluateAll(nodes =>
        nodes.map(n => {
          const marker = document.createElement("span");
          marker.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline;";
          n.append(marker);
          const baseline = marker.getBoundingClientRect().top;
          marker.remove();
          return baseline;
        }));
      expect(label).toBeCloseTo(value, 0);
      await expect(blocked).toBeHidden();
      await card.getByRole("button", { name: "Technical details" }).click();
      await expect(blocked).toBeVisible();
      await expect(card.getByText("Debt shares: 0", { exact: true })).toHaveCount(0);
      await expect(card.locator('dt:text-is("Residual debt shares") + dd')).toHaveText("0");
      await expect(card.locator('dt:text-is("Residual debt") + dd')).toHaveText("0.0000000 USDC");
      await expect(page).toHaveURL(baseURL + "/sandbox?tx=" + hash);
      expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual(["run", "select local", "confirm local", hash]);
      await button.click();
      await expect(page).toHaveURL(baseURL + "/receipt/" + hash + "?from=sandbox");
      await expect(page.locator('[aria-label="Settlement summary"] .digits + .coin + .asset'))
        .toHaveText(["USDC", "XLM", "XLM"]);
      expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
    });
  }
}

test("the amount ends with a USDC logo and an accessible ticker for zero and one stroop", async ({ page }) => {
  const send = await replay(page);
  await page.getByRole("button", { name: "Get quotes" }).click();
  for (const [debt, expected] of [["0", "0 USDC"], ["1", "0.0000001 USDC"]]) {
    await send({ step: "sign", loan, quote: { ...draft, atDraft: { ...checking.quote.before, debt } } });
    const row = page.locator("main .debt-row");
    await expect(row.locator(".amount")).toHaveText(expected);
    await expect(row.locator(".digits + .coin")).toBeVisible();
    await expect(row.locator(".asset")).toHaveCSS("clip-path", "inset(50%)");
    expect(await row.locator(".amount").ariaSnapshot()).toContain(expected);
    await expect(row).not.toContainText("Residual debt");
  }
});

test("selection never survives a failed check, a lone offer has no ranking, and refresh is explicit", async ({ page }) => {
  const send = await replay(page);
  await page.getByRole("button", { name: "Get quotes" }).click();
  await send(reviewing);
  const a = page.getByRole("button", { name: /Dealer A / });
  const b = page.getByRole("button", { name: /Dealer B / });
  const confirm = page.getByRole("button", { name: "Confirm settlement" });
  await b.click();
  await send({ ...reviewing, selected: "local" });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  const invalid = { ...reviewing, comparison: { ...comparison, offers: [
    comparison.offers[0], { ...comparison.offers[1], issue: "funds" },
  ] } };
  await send(invalid);
  await expect(confirm).toBeDisabled();
  await expect(page.locator("main").getByRole("alert")).toHaveText("One offer available");
  await expect(b).toBeDisabled();
  await expect(b).toContainText("Insufficient USDC");
  await expect(page.getByText("Best terms")).toHaveCount(0);
  await expect(a).toHaveAttribute("aria-pressed", "false");
  await a.click();
  await send({ ...invalid, quote: { ...reviewing.quote, id: "other" }, selected: "other" });
  await expect(confirm).toBeEnabled();
  await expect(a).toHaveAttribute("aria-pressed", "true");
  await send({ ...reviewing, comparison: {
    ...comparison, offers: comparison.offers.map(o => ({ ...o, issue: "expired" })),
  } });
  await expect(confirm).toHaveCount(0);
  await expect(page.locator("main").getByRole("alert")).toHaveText("No offers available");
  await expect(a).toBeDisabled();
  await expect(b).toBeDisabled();
  await expect(page.getByText("Unavailable. Expired")).toHaveCount(2);
  await expect(page.getByText("Best terms")).toHaveCount(0);
  await page.getByRole("button", { name: "Request new quotes" }).click();
  await send(reviewing);
  await expect(confirm).toBeDisabled();
  await expect(page.locator("main [aria-pressed=true]")).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "commands")))
    .toEqual(["run", "select local", "confirm local", "select other", "refresh"]);
  expect(await page.evaluate(() => Reflect.get(window, "storageWrites"))).toBe(0);
});

for (const width of [1440, 360]) {
  test("a larger maximum fee debit needs a new review and explicit confirmation at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const send = await replay(page);
    await page.getByRole("button", { name: "Get quotes" }).click();
    const offer = page.getByRole("button", { name: /Dealer B / });
    const confirm = page.getByRole("button", { name: "Confirm settlement" });
    const terms = page.getByLabel("Quote terms");
    const approvals = () => page.evaluate(() => Reflect.get(window, "approvals"));
    const show = (maxFee: string, selected?: string) => send({ ...reviewing, selected,
      comparison: { ...comparison, offers: comparison.offers.map(o => ({ ...o, maxFee })) } });
    await show("176700000");
    await offer.click();
    await show("176700000", "local");
    await expect(terms).toContainText("Maximum fee debit");
    await expect(terms).toContainText("17.6700000 XLM");
    await checkLayout(page, "review gross fee");
    await confirm.click();
    expect(await approvals()).toEqual(["176700000"]);
    await send({ ...reviewing, comparison: { ...comparison,
      offers: [comparison.offers[0], { ...comparison.offers[1], issue: "fee" }] } });
    await expect(page.getByText("Fee increased. Review and confirm again.")).toBeVisible();
    await expect(offer).toBeDisabled();
    await expect(offer).toContainText("Fee limit exceeded");
    await expect(confirm).toBeDisabled();
    await checkLayout(page, "fee increase");
    await page.getByRole("button", { name: "Request new quotes" }).click();
    await show("192900000");
    await expect(confirm).toBeDisabled();
    await offer.click();
    await show("192900000", "local");
    await expect(terms).toContainText("19.2900000 XLM");
    expect(await approvals()).toEqual(["176700000"]);
    await confirm.click();
    expect(await approvals()).toEqual(["176700000", "192900000"]);
    expect(await page.evaluate(() => Reflect.get(window, "storageWrites"))).toBe(0);
  });

  test("different fee limits, tied offers and unavailability at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const send = await replay(page);
    await page.getByRole("button", { name: "Get quotes" }).click();
    const [a, b] = comparison.offers;
    const card = page.locator("main [data-step]");
    const offers = card.getByRole("group", { name: "Dealer offers" });
    const fee = BigInt(a.maxFee) + BigInt(b.remaining) - BigInt(a.remaining);
    const show = (second: typeof b | { id: string; dealer: string; payout: string; issue: string }) =>
      send({ ...reviewing, comparison: { ...comparison, offers: [a, second] } });
    await send({ ...reviewing, comparison: { ...comparison, offers: [
      { ...a, remaining: "300000000", maxFee: "1400000" },
      { ...b, remaining: "299900000", maxFee: "500000" },
    ] } });
    await expect(offers.getByRole("button").first()).toContainText("30.0000000 XLM");
    await expect(offers.getByRole("button").last()).toContainText("29.9900000 XLM");
    await expect(offers.getByRole("button").last()).toContainText("Best terms");
    await expect(offers.getByRole("button", { pressed: true })).toHaveCount(0);
    await show({ ...b, maxFee: String(fee) });
    await expect(offers.getByText(/^Max fee debit /)).toHaveCount(2);
    await expect(card.getByText("Maximum fee debit")).toHaveCount(0);
    await expect(offers.getByRole("button").first()).toContainText("Best terms");
    await expect(card.getByText("Best terms")).toHaveCount(1);
    await checkAmounts(page);
    await checkLayout(page, "separate fee limits");
    await show({ ...b, maxFee: String(fee - 1n) });
    await expect(offers.getByRole("button").last()).toContainText("Best terms");
    await show({ ...b, maxFee: String(fee + 1n) });
    await expect(offers.getByRole("button").first()).toContainText("Best terms");
    await show({ id: b.id, dealer: b.dealer, payout: b.payout, issue: "changed" });
    await expect(offers.getByRole("button").last()).toContainText("Unavailable. Terms or position changed");
    await expect(offers.getByRole("button").first()).toBeEnabled();
    await expect(card.getByText("Best terms")).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Confirm settlement" })).toBeDisabled();
    await checkLayout(page, "one available offer");
  });
}

test("lost confirmation and status responses leave only same-run recovery", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const send = await replay(page);
  await page.getByRole("button", { name: "Get quotes" }).click();
  await send(reviewing);
  await page.getByRole("button", { name: /Dealer B / }).click();
  await send({ ...reviewing, selected: "local" });
  await page.getByRole("button", { name: "Confirm settlement" }).click();
  await send({ step: "failed", reason: "recovery" });
  const retry = page.getByRole("button", { name: "Re-check status" });
  await expect(page.getByText("Settlement status unknown. Check this run again.")).toBeVisible();
  await expect(page.getByRole("group", { name: "Dealer offers" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Confirm settlement" })).toHaveCount(0);
  await checkLayout(page, "status unavailable");
  await retry.click();
  await send({ step: "failed", reason: "capacity" });
  await retry.click();
  await send({ ...checking, step: "pending" });
  await expect(retry).toBeVisible();
  await retry.click();
  expect(await page.evaluate(() => Reflect.get(window, "commands")))
    .toEqual(["run", "select local", "confirm local", "resume", "resume", hash]);
  expect(await page.evaluate(() => Reflect.get(window, "storageWrites"))).toBe(0);
});

test("exhausted or unavailable funding never presents offers or a successful close", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const send = await replay(page);
  await page.getByRole("button", { name: "Get quotes" }).click();
  for (const [reason, message] of [
    ["quota", "Daily Testnet funding limit reached. Try after 00:00 UTC."],
    ["limited", "Too many starts. Try again in 15 minutes."],
    ["capacity", "Sandbox temporarily unavailable. Try again later."],
  ]) {
    await send({ step: "failed", reason });
    await expect(page.locator("main [role=alert]")).toHaveText(message);
    await expect(page.locator("main")).not.toContainText(/Best terms|Confirm settlement|Residual debt/);
    await checkLayout(page, "funding " + reason);
    await page.getByRole("button", { name: "Check availability" }).click();
  }
  expect(await page.evaluate(() => Reflect.get(window, "commands"))).toEqual(["run", "run", "run", "run"]);
  expect(await page.evaluate(() => Reflect.get(window, "storageWrites"))).toBe(0);
});
