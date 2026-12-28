import { expect, test, type Page } from "@playwright/test";
import { Transaction, xdr } from "@stellar/stellar-sdk";
import { join } from "node:path";
import sample from "../evidence/stage3-freighter-settlement.json" with { type: "json" };
import cancelled from "../evidence/stage3-freighter-cancellation.json" with { type: "json" };
import { deploymentEntries } from "./deployment-fixture";
import deployment from "../evidence/stage2-deployment.json" with { type: "json" };
import { NETWORK, RPC_URL } from "../lib/terms.ts";
import { v2 } from "../lib/exit/market.ts";
import { demo } from "../app/sandbox/demo.ts";

const { quote } = sample;
const { borrower, dealer } = quote.terms;
const short = (who: string) => who.slice(0, 4) + "…" + who.slice(-4);
const header = (page: Page) => page.locator("header .connect");
const picker = (page: Page) => page.getByRole("dialog", { name: "Connect Wallet", exact: true });
const varial = (page: Page) => picker(page).getByRole("button", { name: /^Varial/ });

type Extension = {
  network: string;
  address: string;
  grant: string;
  access: "approve" | "hold" | "deny" | "locked" | "unavailable";
  calls: string[];
  signedFixture?: string;
  afterSign?: string;
  release?: () => void;
};

declare global {
  interface Window { testVarial: Extension }
}

// Exercise the installed Kit + Varial adapter at the extension message boundary.
// No keys, RPC, transaction submissions or production test hooks are involved.
async function extension(page: Page, address = dealer) {
  await page.addInitScript(({ address, network }) => {
    const wallet: Extension = window.testVarial = { network, address, grant: address, access: "approve", calls: [] };
    addEventListener("message", event => {
      const m = event.data;
      if (event.source !== window || m?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      wallet.calls.push(m.type);
      const reply = (data: object) => window.postMessage({
        source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: m.messageId, ...data,
      }, location.origin);
      switch (m.type) {
        case "REQUEST_CONNECTION_STATUS": return reply({ isConnected: true });
        case "REQUEST_NETWORK_DETAILS":
          return reply({ networkDetails: { network: "TESTNET", networkPassphrase: wallet.network } });
        case "REQUEST_PUBLIC_KEY": return reply({ publicKey: wallet.address });
        case "REQUEST_ALLOWED_STATUS": return reply({ isAllowed: true });
        case "SUBMIT_TRANSACTION": {
          if (!wallet.signedFixture) return reply({ apiError: { code: -4, message: "The user rejected this request." } });
          const signerAddress = wallet.address;
          if (wallet.afterSign !== undefined) wallet.address = wallet.afterSign;
          return reply({ signedTransaction: wallet.signedFixture, signerAddress });
        }
        case "SUBMIT_AUTH_ENTRY":
          wallet.release = () => reply({ apiError: { code: -1, message: "Wallet locked." } });
          return;
        case "REQUEST_ACCESS":
          if (wallet.access === "hold") { wallet.release = () => reply({ publicKey: wallet.grant }); return; }
          if (wallet.access === "deny") return reply({ apiError: { code: -4, message: "The user rejected this request." } });
          if (wallet.access === "locked") return reply({ apiError: { code: -1, message: "The wallet is locked." } });
          if (wallet.access === "unavailable") return reply({ apiError: { code: -1, message: "Internal error." } });
          return reply({ publicKey: wallet.grant });
        default: return reply({ apiError: { code: -4, message: "Unexpected request" } });
      }
    });
  }, { address, network: NETWORK });
}

async function change(page: Page, update: Partial<Extension>) {
  await page.evaluate(update => {
    Object.assign(window.testVarial, update);
    window.dispatchEvent(new Event("focus"));
  }, update);
}

function prompts(page: Page) {
  return page.evaluate(() => window.testVarial.calls.filter(call => /REQUEST_ACCESS|SUBMIT/.test(call)));
}

async function connect(page: Page, address: string) {
  await header(page).click();
  await varial(page).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(header(page)).toHaveText(short(address));
}

async function capture(page: Page, name: string) {
  const dir = process.env.CLOSE_QUOTE_SCREENSHOT_DIR;
  if (!dir) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(dir, name + "-" + page.viewportSize()!.width + ".png"), animations: "disabled" });
}

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) {
  test.describe("wallet at " + width, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 600, isMobile: width < 600, colorScheme: "dark",
      reducedMotion: width === 360 ? "reduce" : "no-preference" });

    test("one themed picker, keyboard containment, dismissal and focus restoration", async ({ page, context, baseURL }) => {
      await context.addCookies([{ name: "cq_theme", value: "light", url: baseURL! }]);
      await extension(page);
      await page.goto("/quote/direct");
      const trigger = header(page);
      await expect(page.getByRole("tab", { name: "Dealer" })).toBeEnabled();
      await expect(trigger).toHaveText("Connect Wallet");
      expect(await page.evaluate(() => window.testVarial.calls)).toEqual([]);
      const dialog = picker(page);
      const close = dialog.getByRole("button", { name: "Close", exact: true });
      const sandbox = dialog.getByRole("link", { name: "Try Sandbox" });
      await trigger.click();
      await expect(varial(page)).toBeEnabled();
      await expect(dialog.getByRole("button")).toHaveCount(2);
      await expect(dialog.getByRole("heading")).toHaveCSS("font-size", "23px");
      await expect(dialog.getByText("Stellar Testnet", { exact: true })).toHaveCount(0);
      await expect(page.locator("header .network")).toBeInViewport({ ratio: 1 });
      await expect(varial(page).locator("small")).toHaveText("Formerly Freighter");
      await expect(varial(page).locator("img")).toHaveCSS("width", "24px");
      await expect(varial(page).locator("img")).toHaveCSS("height", "24px");
      await expect(varial(page).locator("img")).toHaveAttribute("src", "/varial-mark.svg");
      await expect.poll(() => varial(page).locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      for (const control of [trigger, close, sandbox, varial(page)]) {
        const bounds = await control.boundingBox();
        expect(bounds!.height).toBeGreaterThanOrEqual(44);
        expect(bounds!.width).toBeGreaterThanOrEqual(44);
      }
      const row = await varial(page).boundingBox();
      expect(row!.height).toBeGreaterThanOrEqual(72);
      expect(row!.height).toBeLessThanOrEqual(84);
      const panelWidth = Math.min(400, width - 32);
      await expect(dialog).toHaveCSS("background-color", "rgb(255, 255, 255)");
      expect(await dialog.boundingBox()).toMatchObject({ width: panelWidth, x: (width - panelWidth) / 2 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (width === 360) await expect(dialog).toHaveCSS("animation-name", "none");
      await expect(dialog).toHaveCSS("animation-duration", width === 360 ? "0s" : "0.24s");
      await expect(dialog).toHaveCSS("border-width", "0px");
      await expect(varial(page)).toHaveCSS("border-width", "0px");
      await capture(page, "light");

      // Simulate the app changing its resolved theme while the modal keeps the header inert.
      await page.locator(".theme-toggle").evaluate((button: HTMLButtonElement) => button.click());
      await expect(dialog).toHaveCSS("background-color", "rgb(25, 28, 33)");
      await expect(dialog).toHaveCSS("color", "rgb(243, 246, 252)");
      await expect(varial(page).locator("small")).toHaveCSS("color", "rgb(148, 160, 180)");
      await expect(varial(page).locator("img")).toHaveCSS("filter", "none");
      await capture(page, "dark");
      await expect(close).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(sandbox).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(varial(page)).toBeFocused();
      await expect(varial(page)).toHaveCSS("outline-style", "solid");
      await expect(varial(page)).toHaveCSS("outline-color", "rgb(59, 130, 246)");
      await capture(page, "focus");
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      await page.keyboard.press("Enter");
      await close.click();
      await expect(trigger).toBeFocused();
      const desk = page.locator("#quote-desk").getByRole("button", { name: "Connect Wallet", exact: true });
      await expect(page.locator("#quote-desk").getByRole("link", { name: "Try Sandbox" })).toHaveAttribute("href", "/sandbox");
      await desk.click();
      await expect(dialog).toBeVisible();
      await page.mouse.click(4, 4);
      await expect(desk).toBeFocused();
      expect(await prompts(page)).toEqual([]);
    });

    test("a missing extension offers the desktop install and no-install Sandbox", async ({ page }) => {
      await page.goto("/proofs");
      await header(page).click();
      const dialog = picker(page);
      const install = dialog.getByRole("link", { name: /Install Varial for desktop/ });
      await expect(install).toHaveAttribute("href", "https://chromewebstore.google.com/detail/freighter/bcacfldlkkdogcmkkibnjlakofdplcbk");
      await expect(install).toBeInViewport({ ratio: 1 });
      expect((await install.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await capture(page, "install");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(install).toBeFocused();
      await dialog.getByRole("link", { name: "Try Sandbox" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Get quotes" })).toBeEnabled();
      expect(page.workers()).toHaveLength(0);
    });

    test("a successful connection restores desk focus and the header disconnects cleanly", async ({ page }) => {
      await extension(page);
      await page.goto("/quote/direct");
      const borrowerTab = page.getByRole("tab", { name: "Borrower" });
      await borrowerTab.click();
      const desk = page.locator("#quote-desk");
      const connectDesk = desk.getByRole("button", { name: "Connect Wallet", exact: true });
      await connectDesk.click();
      await varial(page).click();
      await expect(desk.getByLabel("Dealer public address")).toBeFocused();
      await expect(desk.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
      const account = header(page);
      await expect(account).toHaveText(short(dealer));
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await expect(account).toBeInViewport({ ratio: 1 });
      await account.click();
      const popover = page.locator("header .connected");
      const disconnect = popover.getByRole("button", { name: "Disconnect" });
      await expect(disconnect).toBeInViewport({ ratio: 1 });
      expect((await disconnect.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(popover.locator("code")).toHaveText(short(dealer));
      await expect(popover.locator("strong")).toHaveText("Varial");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await capture(page, "connected");
      await disconnect.click();
      await expect(account).toBeFocused();
      await expect(account).toHaveText("Connect Wallet");
      await expect(borrowerTab).toHaveAttribute("aria-selected", "true");
      await connectDesk.click();
      await varial(page).click();
      await expect(account).toHaveAttribute("aria-expanded", "false");
      await expect(popover).toHaveCount(0);
    });

    test("wrong network, denied, locked, unavailable and mismatched grants never connect", async ({ page }) => {
      await checkFailedConnections(page);
    });
  });
}

test("both Desk roles explain counterparty errors on the field and block submission", async ({ page }) => {
  await extension(page);
  await page.goto("/quote/direct");
  await connect(page, dealer);
  const desk = page.locator("#quote-desk");
  const field = desk.locator("#other");
  const submit = desk.locator("button.primary");
  for (const role of ["Dealer", "Borrower"]) {
    await desk.getByRole("tab", { name: role }).click();
    await field.fill(dealer);
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription("Use a different wallet address.");
    await expect(submit).toBeDisabled();
    await field.fill("GA");
    await expect(field).toHaveAccessibleDescription("Enter a valid public Stellar G address.");
    await expect(submit).toBeDisabled();
    await field.fill(borrower);
    await expect(field).toHaveAttribute("aria-invalid", "false");
    await expect(field).not.toHaveAttribute("aria-describedby");
    await expect(submit).toBeEnabled();
  }
  expect(await prompts(page)).toEqual(["REQUEST_ACCESS"]);
});

test("the account popover copies the full address only after a successful write", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await extension(page);
  await page.goto("/quote/direct");
  await connect(page, dealer);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: {
    writeText: (text: string) => new Promise<void>((resolve, reject) => {
      Reflect.set(window, "clipboardWrite", { text, resolve, reject });
    }),
  } }));
  const trigger = header(page);
  await trigger.press("Enter");
  const copy = page.locator("header button.copy");
  await page.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  const bounds = await copy.boundingBox();
  for (const outcome of ["reject", "resolve"]) {
    await copy.press("Enter");
    await expect(copy).toHaveAccessibleName("Copy address");
    expect(await page.evaluate(() => Reflect.get(window, "clipboardWrite").text)).toBe(dealer);
    await page.evaluate(action => Reflect.get(window, "clipboardWrite")[action](), outcome);
    await expect(copy.locator('[aria-live="polite"]')).toHaveText(outcome === "reject" ? "Copy failed" : "Copied");
    expect(await copy.boundingBox()).toEqual(bounds);
  }
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(copy).toBeVisible();
  await page.mouse.click(4, 340);
  await expect(copy).toHaveCount(0);
});

async function checkFailedConnections(page: Page) {
  await extension(page);
  await page.goto("/");
  await header(page).click();
  const status = picker(page).getByRole("status");
  await change(page, { network: "Different network" });
  await varial(page).click();
  await expect(status).toContainText("Stellar Testnet");
  expect(await prompts(page)).toEqual([]);
  await capture(page, "network");
  await page.locator(".theme-toggle").evaluate((button: HTMLButtonElement) => button.click());
  for (const [access, message] of [["deny", "declined"], ["locked", "Unlock"], ["unavailable", "unavailable"]] as const) {
    await change(page, { network: NETWORK, access });
    await varial(page).click();
    await expect(status).toContainText(message);
    await expect(status).toBeInViewport({ ratio: 1 });
    if (access === "deny") await capture(page, "denied");
    await expect(header(page)).toHaveText("Connect Wallet");
  }
  for (const [grant, address] of [["", dealer], [dealer, ""], [dealer, "invalid"]]) {
    await change(page, { access: "approve", grant, address });
    await varial(page).click();
    await expect(status).toContainText("verify the Varial account");
    await expect(status).toBeInViewport({ ratio: 1 });
    await expect(header(page)).toHaveText("Connect Wallet");
  }
  await change(page, { address: borrower });
  await varial(page).click();
  await expect(status).toContainText("account changed");
  await expect(picker(page).getByRole("link", { name: "Try Sandbox" })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await header(page).click();
  await expect(status).toBeEmpty();
  await expect(header(page)).toHaveText("Connect Wallet");
  expect(await prompts(page)).toEqual(Array(7).fill("REQUEST_ACCESS"));
}

async function existingRequest(page: Page, baseURL: string) {
  // Read an existing fixture only. No request creation, offers, signatures or submissions.
  const now = Math.floor(Date.now() / 1000), id = "b".repeat(48);
  const request = { ...v2, id, borrower, version: 1, status: "open", ledger: 7000000, asOf: now,
    createdAt: now, expiresAt: now + 900, debt: "100070000", collateral: "400000000", repaymentCap: "100500000",
    debtShares: "90000000", collateralShares: "100000000", dRate: "1111888888889", bRate: "4000000000000" };
  const reads: string[] = [];
  await page.context().route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === baseURL) {
      if (req.method() === "GET" && !url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname === "/api/requests" && req.method() === "GET" && req.headers()["x-unborrow-borrower"] === borrower) {
        reads.push("owner");
        return route.fulfill({ json: { request: { ...request, maxFee: "5000000", maxPayout: "252000000", retained: "148000000" } } });
      }
      if (url.pathname === "/api/dealer/" + id) {
        if (req.method() === "GET") return route.fulfill({ json: request });
        const body = req.postDataJSON();
        if (body.action === "inspect" && [dealer, deployment.deployer].includes(body.dealer)) {
          // Strict Mode can repeat the same read on mount.
          const role = body.dealer === dealer ? "one" : "two";
          if (reads.at(-1) !== role) reads.push(role);
          return route.fulfill({ json: { ready: true, spendable: "110000000", room: request.collateral,
            debt: request.debt, bRate: request.bRate, asOf: now, ledger: request.ledger, expiryLedger: request.ledger + 90 } });
        }
      }
    }
    reads.push("unexpected");
    return route.abort();
  });
  return { path: "/request/" + id, reads };
}

for (const onReturn of ["empty", "dealer"]) {
  test("two dealers on one link, then Borrower on the home tab with " + onReturn + " address", async ({ page: home, context, baseURL }) => {
    const { path, reads } = await existingRequest(home, baseURL!);
    await extension(home, borrower);
    await home.goto("/");
    await connect(home, borrower);
    const link = home.getByRole("link", { name: "View dealer request" });
    await expect(link).toHaveAttribute("href", path);

    // Headless Chromium can leave background pages visible. Model tab visibility
    // independently of the extension account, which is shared by both pages.
    async function visible(tab: Page, show: boolean) {
      if (show) await tab.bringToFront();
      await tab.evaluate(show => {
        Object.defineProperty(document, "hidden", { configurable: true, value: !show });
        document.dispatchEvent(new Event("visibilitychange"));
        if (show) window.dispatchEvent(new Event("focus"));
      }, show);
    }
    await visible(home, false);
    const invite = await context.newPage();
    await extension(invite, borrower);
    await invite.goto(path);
    const payout = invite.getByLabel("Collateral payout to you");
    const select = (address: string) => Promise.all([home, invite].map(tab => change(tab, { address, grant: address })));
    await select(dealer);
    await connect(invite, dealer);
    await payout.fill("25.2");
    await select(deployment.deployer);
    await expect(header(invite)).toHaveText("Connect Wallet");
    await expect(invite.locator("main").getByRole("alert")).toContainText("Varial account changed");
    await expect(payout).toHaveCount(0);
    await connect(invite, deployment.deployer);
    await expect(payout).toHaveValue("");
    await payout.fill("25");

    await visible(invite, false);
    if (onReturn === "empty") await change(home, { address: "" });
    await expect(header(home)).toHaveText(short(borrower));
    await visible(home, true);
    const alert = home.locator("#quote-desk").getByRole("alert");
    await expect(header(home)).toHaveText("Connect Wallet");
    await expect(alert).toContainText(onReturn === "empty" ? "verify the Varial account" : "Varial account changed");
    await expect(link).toHaveCount(0);
    await select(borrower);
    await connect(home, borrower);
    await expect(link).toHaveAttribute("href", path);
    const checks = () => home.evaluate(() => window.testVarial.calls.filter(c => c === "REQUEST_PUBLIC_KEY").length);
    const before = await checks();
    await change(home, {});
    await expect.poll(checks).toBeGreaterThan(before);
    await expect(header(home)).toHaveText(short(borrower));
    await expect(alert).toHaveCount(0);
    expect(reads).toEqual(["owner", "one", "two", "owner"]);
    for (const tab of [home, invite]) expect(await prompts(tab)).toEqual(["REQUEST_ACCESS", "REQUEST_ACCESS"]);
  });
}

test("dismissing a pending grant ignores late approval and never duplicates prompts", async ({ page }) => {
  await extension(page);
  await page.goto("/quote/direct");
  await change(page, { access: "hold" });
  await header(page).click();
  await varial(page).click();
  await expect(picker(page).getByRole("status")).toHaveText("Approve connection in your wallet");
  await expect(varial(page)).toBeDisabled();
  await expect.poll(() => prompts(page)).toEqual(["REQUEST_ACCESS"]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(header(page)).toBeFocused();
  await header(page).click();
  await change(page, { address: borrower, grant: borrower, access: "approve" });
  await varial(page).click();
  await expect(header(page)).toHaveText(short(borrower));
  await page.evaluate(() => window.testVarial.release!());
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(header(page)).toHaveText(short(borrower));
  expect(await prompts(page)).toEqual(["REQUEST_ACCESS", "REQUEST_ACCESS"]);
});

test("one memory-only connection crosses routes and disconnect stops wallet checks", async ({ page }) => {
  await extension(page);
  await page.goto("/quote/direct");
  await connect(page, dealer);
  await expect(page.getByRole("button", { name: "Create quote" })).toBeVisible();
  await page.route("**/api/positions", r => r.fulfill({ json: { state: "no-debt", borrower: dealer } }));
  await page.locator(".wordmark").click();
  await page.locator("#overview").getByRole("link", { name: "Try Sandbox" }).click();
  await expect(page.getByRole("heading", { name: "Sandbox" })).toBeVisible();
  await expect(header(page)).toHaveText(short(dealer));
  await page.locator(".desktop-nav").getByText("Proofs").click();
  await expect(page.getByRole("heading", { name: "Proofs" })).toBeVisible();
  await page.getByRole("link", { name: "Example receipt" }).click();
  await expect(page).toHaveURL("/receipt/" + demo.txHash + "?source=saved_archive");
  await expect(page.getByRole("heading", { name: "Settlement receipt" })).toBeVisible();
  await expect(header(page)).toHaveText(short(dealer));
  await page.locator(".desktop-nav").getByText("Quote Desk").click();
  await page.getByRole("link", { name: "Direct quote" }).click();
  await expect(page.getByRole("button", { name: "Open Test Loan" })).toBeVisible();
  await page.getByRole("tab", { name: "Dealer" }).click();
  await expect(page.getByRole("button", { name: "Create quote" })).toBeVisible();
  await expect(header(page)).toHaveText(short(dealer));
  expect(await prompts(page)).toEqual(["REQUEST_ACCESS"]);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(header(page)).toBeInViewport({ ratio: 1 });
  await header(page).click();
  await page.locator("header").getByRole("button", { name: "Disconnect" }).click();
  await expect(header(page)).toHaveText("Connect Wallet");
  await expect(page.locator(".connected")).toHaveCount(0);
  await page.evaluate(() => { window.testVarial.calls = []; });
  await change(page, { address: borrower });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect(await page.evaluate(() => [window.testVarial.calls, localStorage.length, sessionStorage.length])).toEqual([[], 0, 0]);
});

test("reloading a connected page starts signed out without contacting Varial", async ({ page }) => {
  await extension(page);
  await page.goto("/quote/direct");
  await connect(page, dealer);
  await page.reload();
  await expect(page.getByRole("tab", { name: "Dealer" })).toBeEnabled();
  await expect(header(page)).toHaveText("Connect Wallet");
  expect(await page.evaluate(() => window.testVarial.calls)).toEqual([]);
});

async function createDraft(page: Page, atDraft?: typeof quote.signedAt) {
  await extension(page);
  const draft = { ...quote, state: "OPEN", proof: undefined, signedEntry: undefined, signedAt: undefined, atDraft };
  await page.route("**/api/quotes", route => route.fulfill({ json: { quote: draft } }));
  await page.goto("/quote/direct");
  await connect(page, dealer);
  await page.getByLabel("Borrower public address").fill(borrower);
  await page.getByRole("button", { name: "Create quote" }).click();
  await expect(page.getByRole("button", { name: "Sign quote", exact: true })).toBeVisible();
}

test("direct quote keeps terms aligned and the wallet-neutral action visible on small phones", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 751 });
  await createDraft(page, quote.signedAt);
  const main = page.locator("main");
  await expect(main.locator("[data-moving]")).toHaveCount(0);
  await expect(main).not.toContainText(/Unused USDC returns to you|Dealer supplies the USDC|in Varial/);
  const rows = main.getByLabel("Quote terms", { exact: true }).locator(":scope > div");
  const groups = main.locator(".quote-details > .accordion");
  await expect(rows).toHaveCount(3);
  await expect(groups).toHaveCount(3);
  for (let i = 0; i < 3; i++) {
    await expect(groups.nth(i)).toHaveCSS("border-top-width", "0px");
    const left = (await rows.nth(i).boundingBox())!;
    const right = (await groups.nth(i).locator("button").first().boundingBox())!;
    expect(left.y + left.height / 2).toBeCloseTo(right.y + right.height / 2, 0);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  const action = main.getByRole("button", { name: "Sign quote", exact: true });
  await expect(action).toBeInViewport({ ratio: 1 });
  const cap = main.getByRole("button", { name: "Dealer repayment cap", exact: true });
  await expect(cap).toHaveText("!");
  const original = await action.boundingBox();
  await cap.click();
  await expect(page.getByRole("tooltip")).toContainText("Dealer supplies the USDC");
  expect(await action.boundingBox()).toEqual(original);
  expect(await prompts(page)).toEqual(["REQUEST_ACCESS"]);
});

test("account change drops a dealer draft and never switches signers silently", async ({ page }) => {
  await createDraft(page);
  await change(page, { address: borrower });
  await expect(header(page)).toHaveText("Connect Wallet");
  await expect(page.locator("main").getByRole("alert")).toContainText("account changed");
  await expect(page.getByRole("button", { name: "Sign quote", exact: true })).toHaveCount(0);
  expect(await prompts(page)).toEqual(["REQUEST_ACCESS"]);
});

test("a late wallet error from a previous dealer does not disconnect a new grant", async ({ page }) => {
  await createDraft(page);
  await page.getByRole("button", { name: "Sign quote", exact: true }).click();
  await expect.poll(() => prompts(page)).toEqual(["REQUEST_ACCESS", "SUBMIT_AUTH_ENTRY"]);
  await expect(page.locator("main").getByRole("status")).toHaveText("Review the quote in your wallet");
  await change(page, { address: borrower, grant: borrower });
  await expect(header(page)).toHaveText("Connect Wallet");
  await page.locator("main").getByRole("button", { name: "Connect Wallet", exact: true }).click();
  await varial(page).click();
  await expect(header(page)).toHaveText(short(borrower));
  await page.evaluate(() => window.testVarial.release!());
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(header(page)).toHaveText(short(borrower));
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0);
});

for (const reason of ["disconnect", "network", "account"]) {
  test(reason + " invalidates a prepared borrower transaction, including after reconnect", async ({ page }) => {
    await extension(page, borrower);
    const tx = new Transaction(sample.transactions[1].envelopeXdr, NETWORK);
    tx.signatures.splice(0);
    const signed = { ...quote, state: "DEALER_SIGNED", proof: undefined };
    const prepared = { quote: signed, freshDealer: signed.freshDealer, transaction: tx.toXdr() };
    let simulations = 0;
    await page.route("**/api/quotes/" + quote.id, route => {
      if (route.request().method() === "GET") return route.fulfill({ json: { quote: signed, ledger: signed.before.ledger } });
      expect(route.request().postDataJSON()).toEqual({ action: "prepare" });
      simulations++;
      return route.fulfill({ json: prepared });
    });
    await page.goto("/quote/" + quote.id);
    await connect(page, borrower);
    const simulate = page.getByRole("button", { name: "Check debt and simulate" });
    const sign = page.getByRole("button", { name: "Sign and submit", exact: true });
    await simulate.click();
    await expect(sign).toBeEnabled();
    expect(await prompts(page)).toEqual(["REQUEST_ACCESS"]);
    if (reason === "disconnect") await page.locator("main").getByRole("button", { name: "Disconnect" }).click();
    else await change(page, reason === "network" ? { network: "Different network" } : { address: dealer });
    await expect(header(page)).toHaveText("Connect Wallet");
    await expect(sign).toHaveCount(0);
    await change(page, { network: NETWORK, address: borrower });
    await page.locator("main").getByRole("button", { name: "Connect Wallet", exact: true }).click();
    await varial(page).click();
    await expect(header(page)).toHaveText(short(borrower));
    await expect(simulate).toBeEnabled();
    await expect(sign).toHaveCount(0);
    expect(simulations).toBe(1);
    expect(await prompts(page)).toEqual(["REQUEST_ACCESS", "REQUEST_ACCESS"]);
  });
}

// Replay a previously signed envelope only inside an isolated browser context.
// The RPC is entirely synthetic, including deployment reads and a lost send response.
async function borrowerReplay(page: Page, capped = false) {
  await extension(page, borrower);
  const tx = new Transaction(sample.transactions[1].envelopeXdr, NETWORK);
  tx.signatures.splice(0);
  const signed = { ...quote, state: "DEALER_SIGNED", proof: undefined };
  const prepared = { quote: signed, freshDealer: signed.freshDealer, transaction: tx.toXdr() };
  const entries = deploymentEntries();
  const latestLedger = signed.simulationLedger;
  const methods: string[] = [];
  await page.context().route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === RPC_URL) {
      const { id, method } = req.postDataJSON();
      methods.push(method);
      const result = method === "getNetwork" ? { passphrase: NETWORK } :
        method === "getLedgerEntries" ? { latestLedger, entries } :
        method === "simulateTransaction" ? { latestLedger, minResourceFee: "100",
          results: [{ xdr: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Open")]).toXdr("base64") }] } : null;
      if (!result) return route.abort();
      return route.fulfill({ json: { jsonrpc: "2.0", id, result }, headers: { "Access-Control-Allow-Origin": "*" } });
    }
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (url.pathname === "/api/quotes/" + quote.id) {
      if (req.method() === "GET") return route.fulfill({ json: { quote: signed, ledger: latestLedger } });
      expect(req.postDataJSON()).toEqual({ action: "prepare" });
      return capped ? route.fulfill({ status: 400, json: { error: "Debt now exceeds the signed cap." } }) :
        route.fulfill({ json: prepared });
    }
    return req.method() === "GET" && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
  });
  const url = "/quote/" + quote.id;
  const main = page.locator("main");
  await page.goto(url);
  await connect(page, borrower);
  const check = main.getByRole("button", { name: "Check debt and simulate" });
  const sign = main.getByRole("button", { name: "Sign and submit", exact: true });
  return { check, sign, methods, main, signed, uncap: () => { capped = false; } };
}

for (const stage of ["before", "after"]) {
  for (const address of ["", dealer]) test((address ? "different" : "empty") + " Varial address " + stage +
    " signing blocks submission", async ({ page }) => {
    const { check, sign, methods, main } = await borrowerReplay(page);
    await check.click();
    await expect(sign).toBeEnabled();
    // No focus event here. Exercise the signer's own fresh reads.
    await page.evaluate(update => { Object.assign(window.testVarial, update); }, stage === "before" ?
      { address } : { afterSign: address, signedFixture: sample.transactions[1].envelopeXdr });
    await sign.click();
    await expect(main.getByRole("alert")).toContainText(address ? "account changed" : "verify the Varial account " + stage + " signing");
    await expect(header(page)).toHaveText("Connect Wallet");
    await expect(sign).toHaveCount(0);
    expect(await prompts(page)).toEqual(stage === "before" ? ["REQUEST_ACCESS"] : ["REQUEST_ACCESS", "SUBMIT_TRANSACTION"]);
    expect(methods).not.toContain("sendTransaction");
  });
}

test("borrower fixture distinguishes cap, refusal and an uncertain hash without resubmitting", async ({ page }) => {
  const { check, sign, methods, main, signed, uncap } = await borrowerReplay(page, true);
  await check.click();
  await expect(main.getByRole("alert")).toHaveText("Repayment cap exceeded. New quote required");
  await expect(sign).toHaveCount(0);
  uncap();
  await page.reload();
  await connect(page, borrower);
  await check.click();
  await expect(sign).toBeEnabled();
  await sign.click();
  await expect(main.getByRole("alert")).toHaveText("Signature declined");
  await expect(sign).toBeEnabled();
  expect(methods).not.toContain("sendTransaction");
  await change(page, { signedFixture: sample.transactions[1].envelopeXdr });
  await sign.click();
  const status = main.getByRole("button", { name: "Re-check status" });
  await expect(status).toBeEnabled();
  await expect(main.getByRole("link", { name: "Stellar Expert", exact: true }))
    .toHaveAttribute("href", "https://stellar.expert/explorer/testnet/tx/" + signed.pendingHash);
  await expect(sign).toHaveCount(0);
  await expect(check).toHaveCount(0);
  await status.click();
  await page.reload();
  await expect(status).toBeEnabled();
  await expect(main).not.toContainText("Residual debt");
  expect(methods.filter(m => m === "sendTransaction")).toHaveLength(1);
});

test("the original dealer can read a cancelled quote without a wrong-account alert", async ({ page }) => {
  const q = cancelled.quote;
  await extension(page, q.terms.dealer);
  await page.route("**/api/quotes/" + q.id, route => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { quote: q } });
  });
  await page.goto("/quote/" + q.id);
  await connect(page, q.terms.dealer);
  const panel = page.locator('[data-state="CANCELLED"]');
  await expect(panel.getByText("Loan open")).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /Cancel quote|Sign and submit|Simulate execution/ })).toHaveCount(0);
  expect(await prompts(page)).toEqual(["REQUEST_ACCESS"]);
});

test("wrong borrower fixture has no sign or simulate action", async ({ page }) => {
  const other = deployment.deployer;
  expect(other).not.toBe(dealer);
  expect(other).not.toBe(borrower);
  await extension(page, other);
  await page.route("**/api/quotes/" + quote.id, route => route.fulfill({
    json: { quote: { ...quote, state: "DEALER_SIGNED", proof: undefined }, ledger: quote.before.ledger },
  }));
  await page.goto("/quote/" + quote.id);
  await connect(page, other);
  await expect(page.locator("main").getByRole("alert")).toHaveText("Wrong borrower account");
  await expect(page.locator("main .button.primary")).toHaveText("Disconnect wallet");
  expect(await prompts(page)).toEqual(["REQUEST_ACCESS"]);
});
