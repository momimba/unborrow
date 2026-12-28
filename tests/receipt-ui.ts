import { expect, type Page } from "@playwright/test";
import { amount } from "../lib/terms.ts";

export async function checkReceipt(page: Page, expected: { fee: string; remaining: string }) {
  // The only controls on a signed-out receipt are disclosures, explanations and copying.
  await expect(page.locator("main button:not(.copy, .term, h1 + .help-trigger, .accordion > button), main form")).toHaveCount(0);
  const summary = page.locator('dl[aria-label="Settlement summary"]');
  await expect(summary.locator("dd")).toHaveCount(3);
  await expect(summary.locator('dt:has-text("Remaining collateral") + dd')).toHaveText(amount(expected.remaining).replace(/\.?0+$/, "") + " XLM");
  await expect(summary.locator('dt:has-text("Residual debt") + dd')).toHaveText("0 USDC");
  await expect(summary).not.toContainText("Debt shares: 0");
  const details = page.getByRole("button", { name: /^Transaction details/ });
  await expect(page.locator("main .accordion")).toHaveCount(1);
  if (await details.getAttribute("aria-expanded") === "false") await details.click();
  await expect(page.getByRole("row", { name: /Raw debt shares/ }).getByRole("cell").last()).toHaveText("0");
  await expect(page.locator('dt:has-text("Network fee") + dd')).toHaveText(amount(expected.fee) + " XLM");
}
