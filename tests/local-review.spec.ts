import { expect, test as base, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { Transaction } from "@stellar/stellar-sdk";
import { verifySigned } from "../lib/auth.ts";
import { verifySaved } from "../lib/receipts.ts";
import { NETWORK } from "../lib/terms.ts";
import rfq from "../records/receipts/rfq.json" with { type: "json" };
import wallet from "../records/receipts/stage3-wallet.json" with { type: "json" };
import tight from "../records/sandbox/tight.json" with { type: "json" };
import original from "../evidence/stage3-freighter-settlement.json" with { type: "json" };
import archives from "../review/archives.json" with { type: "json" };
import { groups, route, walkthrough, reviewScene, sandboxHash, rfqHash, directHash } from "../review/scenes.ts";

const { archive, direct } = archives;

// Restrict the browser to the local UI. Even a regression in the review
// adapter cannot start a real run, access an extension or submit anything.
const test = base.extend({
  page: async ({ page, context, baseURL }, use) => {
    const issues: string[] = [];
    await context.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      const saved = url.pathname.startsWith("/api/receipts/") && url.search === "?source=saved_archive";
      const liveReceipt = url.pathname.startsWith("/receipt/") && url.searchParams.get("source") !== "saved_archive";
      if (url.origin === baseURL && req.method() === "GET" && !liveReceipt && (!url.pathname.startsWith("/api/") || saved))
        return route.continue();
      issues.push("Unexpected request " + req.method() + " " + url.pathname);
      return route.abort();
    });
    page.on("pageerror", e => issues.push(e.message));
    page.on("console", m => { if (m.type() === "error") issues.push(m.text()); });
    page.on("response", r => { if (r.status() >= 400) issues.push(r.status() + " " + r.url()); });
    page.on("worker", () => issues.push("Unexpected worker"));
    await page.exposeFunction("walletPrompt", () => issues.push("Unexpected wallet request"));
    await page.addInitScript(() => {
      window.addEventListener("message", e => {
        if (e.data?.source === "FREIGHTER_EXTERNAL_MSG_REQUEST") Reflect.get(window, "walletPrompt")();
      });
    });
    await use(page);
    expect(issues).toEqual([]);
  },
});

test("demo results match their public archives", () => {
  expect([sandboxHash, rfqHash, directHash]).toEqual([tight.after.txHash, rfq.txHash, wallet.txHash]);
  expect(verifySaved(rfqHash, rfq)).toMatchObject(archive);
  const { networkFee, collateral } = verifySaved(directHash, wallet);
  const { terms, createdLedger, unsignedEntry, signedEntry, signedAt, before, proof } = original.quote;
  const maxFee = new Transaction(wallet.envelopeXdr, NETWORK).fee;
  expect(direct).toEqual({ terms, createdLedger, unsignedEntry, signedEntry, signedAt, before, maxFee,
    proof: { ...proof, networkFee, collateral } });
  verifySigned({ id: "preview-direct", state: "DEALER_SIGNED", terms, createdLedger, unsignedEntry, signedEntry });
});

test("unrelated URLs never install the local desk", () => {
  for (const url of ["https://example.org/?screen=07a", "https://example.org/?screen=close-active", "http://localhost/sandbox", "http://localhost/sandbox?screen=07a",
    "http://localhost/?screen=02a&screen=03a", "http://localhost/quote/real?screen=10e",
    "http://localhost/sandbox?preview=review&tx=" + sandboxHash,
    "http://localhost/request/" + "b".repeat(48) + "?screen=06d"])
    expect(reviewScene(new URL(url))).toBeUndefined();
});

const text: Record<string, string> = {
  "01a": "Find your loan", "02a": "Your position", "02b": "Position details", "03a": "Est. remaining collateral",
  "04a": "Continue demo", "04b": "Open request", "04c": "Disconnect",
  "05a": "Connect wallet to quote", "05b": "USDC issuer", "05c": "Funding ready",
  "06a": "XLM/USDC", "06b": "Simulation passed", "06c": "XLM/USDC", "06d": "Simulation passed",
  "07a": "2 responses", "07b": "Waiting for accrual", "07c": "Best terms", "08a": "Review close",
  "08b": "Quote nonce", "09a": "View verified receipt", "09b": "Before at ledger", "09c": "Selected",
  "09d": "Archive verified", "09e": "Raw debt shares", "09f": "Verification",
  "10a": "Issue a quote", "10b": "Create quote", "10c": "Sign quote", "10d": "Dealer signed",
  "10e": "Check debt and simulate", "10f": "Settled quote", "10g": "Archive verified",
  partial: "Est. remaining collateral", stale: "Position is stale", expired: "Snapshot expired",
  "close-active": "Sign and submit close",
  blocked: "Dealer funds repayment", dealer: "Dealer invitations", direct: "Issue a quote",
  "direct-borrower": "Set up a test loan", "direct-connected": "Open Test Loan", "direct-faucet": "Faucet assets",
  decline: "Decline request?", "decline-recorded": "Decline recorded", recorded: "Offer recorded",
  short: "Insufficient USDC balance", "no-line": "No authorized USDC trustline", denied: "Pricing unavailable",
  "dealer-unknown": "Check response", none: "Refresh comparison", unknown: "Status unknown",
  pending: "Check settlement", failed: "Failed request", mixed: "Waiting for accrual",
  unavailable: "unavailable", "over-limit": "No match", declined: "declined",
};

async function checkScene(page: Page, scene: string) {
  await expect(page.locator("#review-screen")).toHaveValue(scene);
  if (scene === "01b") {
    const dialog = page.getByRole("dialog", { name: "Connect Wallet" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  } else {
    const scope = page.locator(scene === "04a" ? "#local-review" : scene === "04c" ? "header" : "main");
    await expect(scope.getByText(text[scene]).filter({ visible: true }).first(), scene).toBeVisible();
    if (scene === "02b") await expect(page.locator("details[open] > summary").first()).toBeVisible();
    if (scene === "03a") await expect(page.locator("#exit-payout")).toHaveValue("25.2000000");
    if (scene === "04a") {
      await expect(page.locator("#exit-status")).toBeEmpty();
      const pending = page.getByRole("button", { name: "Confirm in wallet" });
      await expect(pending).toBeDisabled();
      await expect(pending).toHaveAttribute("aria-busy", "true");
      await expect(pending.locator("[data-confirming]")).toBeVisible();
    }
    if (scene === "05c") {
      const validity = scope.locator("form [role=status]");
      await expect(validity).toContainText("Offer validity");
      await expect(validity.locator("p")).toHaveCount(0);
      await expect(validity.locator("dt")).toHaveText(["Current ledger", "Est. last ledger"]);
      await expect(scope.getByRole("button", { name: "Enter payout amount" })).toBeDisabled();
    }
    if (scene === "partial") await expect(page.locator("#exit-fee")).toHaveValue("");
    if (scene === "10b") await expect(page.locator("#other")).toHaveValue(direct.terms.borrower);
    if (scene === "unavailable") {
      const comparison = scope.getByRole("region", { name: "Dealer comparison" });
      await expect(comparison.locator("article")).toContainText("unavailable");
      await scope.getByRole("button", { name: "Refresh comparison" }).click();
      await expect(comparison.locator("article")).toContainText("unavailable");
      await expect(comparison).not.toContainText(/Some offers couldn.t be checked|No match/);
      await expect(comparison.getByRole("button", { name: /^Select offer/ })).toHaveCount(0);
    }
    if (["08a", "08b"].includes(scene)) {
      const selected = scope.getByRole("region", { name: "Selected offer" });
      await expect(selected).not.toContainText("You pay the Stellar Testnet fee. The earlier cutoff applies.");
      await expect(selected.locator("dt")).toContainText(["Your max gross fee", "Last ledger", "Last valid time"]);
      await expect(selected.getByText("Live settlement is disabled on this preview", { exact: true }))
        .toHaveCSS("text-align", "center");
      await expect(scope.getByRole("button", { name: "Sign and submit close" })).toHaveCount(0);
    }
  }
  await expect(page.locator("#review-options [role=alert]")).toHaveCount(0);
}

async function connectDemo(page: Page) {
  await expect(page.locator("#local-review")).toHaveAttribute("data-mode", "demo");
  await page.locator("main button.primary[aria-haspopup=dialog]").click();
  await page.getByRole("dialog").getByRole("button", { name: /^Varial/ }).click();
}

async function checkSettledQuote(page: Page) {
  const main = page.locator("main");
  await expect(main.getByRole("heading", { name: "Settled quote" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Stellar Expert", exact: true })).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Copy receipt link" })).toBeVisible();
  await expect(main.getByRole("link", { name: "Receipt", exact: true })).toBeVisible();
}

async function checkReceipt(page: Page, hash: string) {
  const main = page.locator("main");
  await expect(page.locator("#review-screen")).toHaveValue(hash === directHash ? "10g" : "09d");
  await expect(main).toContainText("Archive verified");
  expect(new URL(page.url()).searchParams.get("source")).toBe("saved_archive");
  await main.getByRole("button", { name: /^Transaction details/ }).click();
  await expect(main.getByRole("heading", { name: "Verification" })).toBeVisible();
  await main.locator(".accordion .fold").evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
  const [file] = await Promise.all([page.waitForEvent("download"),
    main.getByRole("link", { name: "Download JSON" }).click()]);
  expect(file.suggestedFilename()).toBe("close-quote-" + hash + ".json");
  const saved = JSON.parse(await readFile(await file.path(), "utf8"));
  expect(saved).toMatchObject({ verificationSource: "saved_archive", txHash: hash });
}

for (const theme of ["light", "dark"]) test.describe(theme, () => {
  test.beforeEach(async ({ baseURL, context }) => {
    await context.addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
  });
  test("the local directory contains all original links and opens the requested theme", async ({ page }) => {
    expect((await page.goto("/review/index.html?group=Direct%20quote"))?.status()).toBe(200);
    const links = page.locator("main a:visible");
    await expect(links).toHaveCount(7);
    await page.locator("#group").selectOption("");
    await expect(links).toHaveCount(54);
    const originals = { proofs: "/proofs", ice: "/proofs/on-ice", sandbox: "/sandbox",
      "sb-offers": "/sandbox?preview=review", "sb-settled": "/sandbox?preview=settled" };
    const entries = await links.evaluateAll(list => list.map(a =>
      [a.querySelector("small")!.textContent!, a.getAttribute("href")!]));
    expect(new Set(entries.map(([id]) => id)).size).toBe(54);
    for (const [id, href] of entries)
      expect(href).toBe(Object.hasOwn(originals, id) ? originals[id as keyof typeof originals] : route(id));
    await page.locator(`button[value="${theme === "light" ? "dark" : "light"}"]`).click();
    await page.locator(`button[value="${theme}"]`).click();
    await page.locator('a[href="/sandbox?preview=review"]').click();
    await expect(page.locator("#review-screen")).toHaveValue("/sandbox?preview=review");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.getByRole("button", { name: "Local fixtures" }).click();
    await page.locator("#review-screen").selectOption("07c");
    await checkScene(page, "07c");
  });

  test("the theme is set on first paint even before React hydration", async ({ page }) => {
    await page.route("**/_next/static/**/*.js*", route => route.fulfill({ contentType: "application/javascript", body: "" }));
    await page.addInitScript(() => {
      function record() {
        if (!document.body) return void requestAnimationFrame(record);
        document.documentElement.dataset.firstTheme = document.documentElement.dataset.theme;
      }
      requestAnimationFrame(record);
    });
    await page.goto("/sandbox?preview=review");
    await expect(page.locator("html")).toHaveAttribute("data-first-theme", theme);
    await expect(page.getByRole("group", { name: "Dealer offers" })).toBeVisible();
  });
  test("transaction details still expand on saved examples and archived receipts", async ({ page }) => {
    const main = page.locator("main");
    for (const path of ["/proofs/example", route("09d"), route("10g")]) {
      expect((await page.goto(path))?.status()).toBe(200);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(main).toContainText("Archive verified");
      await expect(main).not.toContainText("Repayment, fees & verification");
      const details = main.getByRole("button", { name: /^Transaction details/ });
      await details.click();
      await expect(main.getByText("Verification", { exact: true })).toBeVisible();
      await details.click();
      await expect(main.getByText("Verification", { exact: true })).toBeHidden();
    }
  });
  test("normal Sandbox, reload, all preview phases and archive links", async ({ page }) => {
    const main = page.locator("main");
    const open = async (path: string) => {
      expect((await page.goto(path))?.status()).toBe(200);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(await page.evaluate(() => [...document.head.querySelectorAll("script")]
        .filter(el => el.textContent?.includes("cq_theme=light")).length)).toBe(1);
    };
    await open("/sandbox");
    await expect(main.getByRole("button", { name: "Get quotes" })).toBeEnabled();
    await expect(page.locator("#local-review")).toHaveCount(0);
    const dealers = main.getByRole("button", { name: "Two demo dealers" });
    const example = page.getByText("Example terms", { exact: true });
    await expect(example).toBeHidden();
    await expect(dealers).toHaveCSS("text-decoration-style", "dotted");
    if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await dealers.tap();
    else await dealers.hover();
    await expect(example).toBeVisible();
    await expect(dealers).toHaveAccessibleDescription("Example terms");
    await page.keyboard.press("Escape");
    await expect(example).toBeHidden();
    await main.getByRole("button", { name: "Technical details" }).click();
    await expect(main).toContainText("Opening deposit");
    await open("/sandbox?preview=review");
    expect((await page.reload())?.status()).toBe(200);
    await expect(main).toContainText("Read-only fixture");
    const offers = main.getByRole("group", { name: "Dealer offers" });
    await expect(offers.getByRole("button")).toHaveCount(2);
    await expect(offers).toContainText("32.8772332");
    await expect(offers).toContainText("34.8772331");
    await expect(page.locator("#review-screen")).toHaveValue("/sandbox?preview=review");
    for (const offer of await offers.getByRole("button").all()) {
      await offer.click();
      await expect(offer).toHaveAttribute("aria-pressed", "true");
      await expect(offers.getByRole("button", { pressed: true })).toHaveCount(1);
      await expect(main.getByRole("button", { name: "Confirm settlement" })).toBeDisabled();
    }
    for (const [phase, step] of Object.entries({ running: "sign", confirming: "checking", pending: "pending",
      verifying: "receipt", settled: "done" })) {
      await open("/sandbox?preview=" + phase);
      await expect(main.locator("[data-step]")).toHaveAttribute("data-step", step);
      await expect(page.locator("#review-screen")).toHaveValue("/sandbox?preview=" + phase);
    }
    await main.getByRole("link", { name: "Receipt", exact: true }).click();
    await expect(main).toContainText("Archive verified");
    await open("/quote/preview-ready");
    await expect(main.getByRole("button", { name: "Sign and submit" })).toBeDisabled();
    await open("/quote/preview-settled");
    await checkSettledQuote(page);
    await expect(page.locator("#review-screen")).toHaveValue("/quote/preview-settled");
    await main.getByRole("link", { name: "Receipt", exact: true }).click();
    await expect(main).toContainText("Archive verified");
    await expect(page.locator("#review-screen")).toHaveValue("/receipt/" + sandboxHash + "?source=saved_archive&from=preview");
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    if (await menu.isVisible()) {
      await expect(page.locator('dialog[aria-label="Menu"]')).toBeAttached();
      await menu.click();
    }
    await page.getByRole("link", { name: "Sandbox", exact: true }).first().click();
    await expect(main.getByRole("button", { name: "Get quotes" })).toBeEnabled();
    await expect(page.locator("#local-review")).toHaveCount(0);
  });

  test("RFQ actions show the first unmet limit without moving the button", async ({ page }) => {
    const button = page.locator("main form button.primary[type=submit]");
    const bounds = () => button.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y + scrollY, width, height].map(Math.round);
    });
    await page.goto(route("02a"));
    await expect(page.locator("[data-covered]")).toHaveText("Dealer funds repayment");
    await expect(page.locator("[data-covered] svg")).toHaveCount(0);
    await expect(button).toHaveText("Enter payout limit");
    await expect(button).toBeDisabled();
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("[data-moving]")).toHaveCount(0);
    const start = await bounds();
    for (const [field, value, label] of [
      ["payout", "0", "Invalid payout limit"], ["payout", "999", "Payout too high"],
      ["payout", "25.2", "Enter repayment cap"], ["cap", "1", "Cap too low"],
      ["cap", "10.05", "Enter fee limit"], ["fee", "abc", "Invalid fee limit"],
      ["fee", "0.0000001", "Fee too low"], ["fee", "999", "Fee too high"],
      ["fee", "0.5", "Request quotes"], ["payout", "", "Enter payout limit"],
    ]) {
      await page.locator("#exit-" + field).fill(value);
      await expect(button).toHaveText(label);
      await expect(button).toBeEnabled({ enabled: label === "Request quotes" });
      expect(await bounds()).toEqual(start);
    }
    await page.goto(route("04a"));
    await checkScene(page, "04a");
    await expect(page.locator("[data-moving]")).toHaveCount(0);
    expect(await bounds()).toEqual(start);

    await page.goto(route("05c"));
    await checkScene(page, "05c");
    await page.evaluate(() => document.fonts.ready);
    const pricing = await bounds();
    for (const [value, label] of [["0", "Invalid payout"], ["999", "Payout too high"], ["25.2", "Preview offer"]]) {
      await page.locator("#dealer-payout").fill(value);
      await expect(button).toHaveText(label);
      await expect(button).toBeEnabled({ enabled: label === "Preview offer" });
      expect(await bounds()).toEqual(pricing);
    }
    await page.goto(route("short"));
    await checkScene(page, "short");
  });

  test("compact RFQ cards fit below the header on short laptops", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "The mobile layout stacks the cards");
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const scene of ["02a", "04a", "05c", "07c", "08a", "close-active", "09a"]) {
      await page.goto(route(scene));
      await checkScene(page, scene);
      await page.evaluate(() => document.fonts.ready);
      for (const [width, height] of [[1512, 752], [1280, 660], [1366, 720], [1024, 768], [1440, 851]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => document.getElementById("quote-desk")?.scrollIntoView({ behavior: "instant" }));
        const cards = page.locator("main [data-desk-card]");
        await expect(cards).toHaveCount(2);
        const fits = await cards.evaluateAll(items => items.every(card => {
          const { top, bottom } = card.getBoundingClientRect();
          return top >= document.querySelector("header")!.getBoundingClientRect().bottom && bottom <= innerHeight;
        }));
        expect(fits, scene + " at " + width + "×" + height).toBe(true);
      }
    }
  });

  test("close action is visual only in its own local fixture", async ({ page }) => {
    await page.goto(route("close-active"));
    const selected = page.getByRole("region", { name: "Selected offer" });
    const button = selected.getByRole("button", { name: "Sign and submit close" });
    await expect(button).toBeVisible();
    await expect(button).toBeDisabled();
    await expect(button).toHaveCSS("opacity", "1");
    await button.evaluate(el => (el as HTMLButtonElement).click());
    await selected.locator("summary").click();
    await expect(selected.locator("details")).toHaveAttribute("open", "");
    await expect(button).toBeDisabled();
    await expect(selected.locator("dt")).toContainText(["Your max gross fee", "Last ledger", "Last valid time"]);
    for (const scene of ["08a", "08b"]) {
      await page.goto(route(scene));
      await checkScene(page, scene);
    }
  });

  test("next walks the full desk, dealer, comparison, settlement and receipt sequence", async ({ page }) => {
    await page.goto(route(walkthrough[0]));
    for (const [index, scene] of walkthrough.entries()) {
      if (index) {
        const panel = page.locator("#local-review");
        await panel.getByRole("button", { name: "Local fixtures" }).click();
        await panel.getByRole("button", { name: "Next " + scene, exact: true }).click();
      }
      await checkScene(page, scene);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    }
  });

  test("alternative states open directly", async ({ page }) => {
    for (const [, scenes] of groups) for (const scene of Object.keys(scenes)) {
      if (scene.startsWith("/") || walkthrough.includes(scene)) continue;
      await page.goto(route(scene));
      await checkScene(page, scene);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    }
  });

  test("demo borrower, both dealer responses, comparison and archived settlement are interactive", async ({ page }) => {
    const main = page.locator("main");
    const click = (name: string) => main.getByRole("button", { name, exact: true }).click();
    await page.goto(route("03a"));
    await checkScene(page, "03a");
    await click("Request quotes");
    await page.getByRole("button", { name: "Continue demo" }).click();
    await expect(main).toContainText("Open request");

    await page.goto(route("05a"));
    await connectDemo(page);
    await expect(main).toContainText("Funding ready");
    const payout = page.locator("#dealer-payout");
    const actions = main.locator("form button[type=submit]");
    await page.evaluate(() => document.fonts.ready);
    const position = () => actions.evaluate(el => el.getBoundingClientRect().top + scrollY);
    const baseline = await position();
    await payout.fill("0");
    await expect(main.getByRole("alert")).toContainText("Enter a positive amount");
    await payout.fill("25.2");
    expect(await position()).toBeCloseTo(baseline, 0);
    await click("Preview offer");
    await expect(main).toContainText("Simulation passed");
    await expect(page.locator("#signing-note")).toBeVisible();
    expect(await position()).toBeCloseTo(baseline, 0);
    await click("Sign offer");
    await expect(main).toContainText("Offer recorded");
    await click("Replace response");
    await click("Decline");
    await click("Go back");
    await click("Decline");
    await click("Sign decline");
    await expect(main).toContainText("Decline recorded");

    await page.goto(route("07a"));
    await click("Compare offers");
    await expect(main).toContainText("Waiting for accrual");
    await click("Refresh comparison");
    await expect(main).toContainText("Best terms");
    const select = main.getByRole("button", { name: /^Select offer from/ });
    await expect(select).toHaveCount(2);
    await select.first().click();
    await expect(main).toContainText("Live settlement is disabled");
    await main.getByText("Transaction details", { exact: true }).click();
    await expect(main).toContainText("Quote nonce");
    await expect(main.getByRole("button", { name: "Copy transaction hash" })).toHaveCount(0);

    await page.goto(route("09a"));
    await main.getByText("Dealer balance observations", { exact: true }).click();
    await expect(main).toContainText("Before at ledger");
    await main.getByText("Private off-chain comparison", { exact: true }).click();
    await expect(main).toContainText("Selected");
    await main.getByRole("link", { name: "View verified receipt" }).click();
    await checkReceipt(page, rfqHash);
  });

  test("direct quote replays the archived dealer and borrower handoff", async ({ page }) => {
    const main = page.locator("main");
    await page.goto(route("10a"));
    await connectDemo(page);
    await expect(page.locator("#other")).toHaveValue(direct.terms.borrower);
    await main.getByRole("button", { name: "Create quote" }).click();
    await main.getByRole("button", { name: "Sign quote", exact: true }).click();
    await main.getByRole("link", { name: "Open quote" }).click();
    await expect(main).toContainText("Dealer signed");
    await connectDemo(page);
    await main.getByRole("button", { name: "Check debt and simulate" }).click();
    await expect(main).toContainText("Signing and submission are disabled");
    await main.getByRole("link", { name: "View archived settlement" }).click();
    await checkSettledQuote(page);
    await main.getByRole("link", { name: "Receipt", exact: true }).click();
    await checkReceipt(page, directHash);
  });

  test("proofs and the On Ice screen remain available", async ({ page }) => {
    const main = page.locator("main");
    await page.goto("/proofs");
    await expect(main).toContainText("Guard checks");
    await main.locator('a[href="/proofs/on-ice"]').first().click();
    await expect(main).toContainText("Close a loan in an On Ice pool");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  });
});
