import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkLayout } from "./check-layout";
import { checkAmounts } from "./amounts-ui";
import { exitFixture, inputs } from "./exit-fixture";
import { v2, v21 } from "../lib/exit/market.ts";
import { evaluatePosition } from "../lib/exit/position.ts";
import { repaymentWindow } from "../lib/exit/limits.ts";
import { amount } from "../lib/terms.ts";
import type { DealerRequest, Inspection } from "../lib/exit/types.ts";

const payout = "345.1234567", cap = "132.0500019", fee = "2.0135791";
const desk = (page: Page) => page.locator("#quote-desk");
const create = (page: Page) => desk(page).locator('form[aria-label="Close your loan"] button[type=submit]');
const connectButton = (page: Page) => desk(page).getByRole("button", { name: "Connect Wallet" });

type Fixture = ReturnType<typeof exitFixture>;
async function harness(context: BrowserContext, base: string, f: Fixture) {
  const calls: string[] = [], problems: string[] = [], messages: string[] = [];
  const controls = {
    storageWrites: 0, drop: false, reject: false, change: false, hold: false, wrongSigner: false,
    defer: false, commit: undefined as (() => Promise<Response>) | undefined,
    dealer: undefined as DealerRequest | undefined,
  };
  context.on("page", p => p.on("pageerror", e => problems.push(e.message)));
  await context.exposeFunction("observeStorageWrite", () => { controls.storageWrites++; });
  await context.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      Reflect.get(window, "observeStorageWrite")();
      return set.call(this, key, value);
    };
  });

  // Exercise the real Next UI, pinned SDK/adapter and production handlers.
  // Only test-side routes replace the RPC reader and storage directory.
  await context.route("**/*", async route => {
    const r = route.request(), url = new URL(r.url());
    if (url.origin !== base) { problems.push("Unexpected external request"); return route.abort(); }
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.continue();
    if (!["/api/positions", "/api/requests"].includes(path) && !path.startsWith("/api/dealer/")) {
      problems.push("Unexpected route " + path);
      return route.abort();
    }
    const headers = await r.allHeaders();
    const req = new Request(url, { method: r.method(), headers: { ...headers, host: url.host }, body: r.postData() });
    const kind = r.method() === "POST" && path === "/api/requests" ? r.postDataJSON().action : path;
    calls.push(kind);
    if (controls.defer && kind === "create") {
      controls.commit = () => f.api.owner(req);
      return route.abort("connectionreset");
    }
    const res = path === "/api/positions" ? await f.api.discover(req) :
      path === "/api/requests" ? await f.api.owner(req) : await f.api.dealer(req, path.split("/").at(-1)!);
    if (path.startsWith("/api/dealer/")) {
      if (headers.cookie?.includes("cq_exit_") || url.search) problems.push("Private cookie or query reached dealer endpoint");
      controls.dealer = await res.clone().json();
    }
    if (controls.drop && kind === "create" && res.status === 201) {
      controls.drop = false;
      return route.abort("connectionreset");
    }
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
  });
  return { calls, messages, problems, controls };
}

async function varial(page: Page, f: Fixture, h: Awaited<ReturnType<typeof harness>>) {
  // The key stays in the test runner. SUBMIT_BLOB is the actual message
  // bridge used by the installed Freighter 6.0.2 implementation of SEP-43.
  await page.exposeFunction("signTestMessage", (m: { blob: string; networkPassphrase: string; accountToSign: string }) => {
    const message = m.blob;
    if (!message.startsWith("Unborrow / Create exit request v1\nRequest authentication only.") ||
      !message.includes("Origin " + new URL(page.url()).origin + "\n") || m.networkPassphrase !== v21.network ||
      m.accountToSign !== f.borrower || !message.includes("Borrower " + f.borrower) || !message.includes("Guard " + v21.guard)) {
      h.problems.push("Unexpected signing payload");
      return { deny: true };
    }
    h.messages.push(message);
    const signer = h.controls.wrongSigner ? Keypair.random() : f.signer;
    return { signedBlob: Buffer.from(signer.signMessage(message)).toString("base64"),
      deny: h.controls.reject, change: h.controls.change, hold: h.controls.hold };
  });
  await page.addInitScript(({ address, network }) => {
    let active = address;
    const calls: string[] = [];
    Reflect.set(window, "extensionCalls", calls);
    Reflect.set(window, "changeFixtureAccount", (account: string) => {
      active = account;
      window.dispatchEvent(new Event("focus"));
    });
    addEventListener("message", async event => {
      const m = event.data;
      if (event.source !== window || m?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      calls.push(m.type);
      const reply = (data: object) => window.postMessage({
        source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: m.messageId, ...data,
      }, location.origin);
      switch (m.type) {
        case "REQUEST_CONNECTION_STATUS": return reply({ isConnected: true });
        case "REQUEST_NETWORK_DETAILS": return reply({ networkDetails: { network: "TESTNET", networkPassphrase: network } });
        case "REQUEST_ALLOWED_STATUS": return reply({ isAllowed: true });
        case "REQUEST_ACCESS":
        case "REQUEST_PUBLIC_KEY": return reply({ publicKey: active });
        case "SUBMIT_BLOB": {
          const result = await Reflect.get(window, "signTestMessage")(m);
          if (result.hold) {
            Reflect.set(window, "releaseFixtureMessage", () => reply({ signedBlob: result.signedBlob, signerAddress: address }));
            return;
          }
          if (result.change) active = "";
          if (!result.deny) return reply({ signedBlob: result.signedBlob, signerAddress: address });
        }
        default: return reply({ apiError: { code: -4, message: "Request declined" } });
      }
    });
  }, { address: f.borrower, network: v21.network });
}

async function connect(page: Page) {
  await connectButton(page).click();
  await page.getByRole("dialog", { name: "Connect Wallet" }).getByRole("button", { name: /^Varial/ }).click();
}

async function switchAccount(page: Page, address: string) {
  await page.evaluate(who => Reflect.get(window, "changeFixtureAccount")(who), address);
}

async function disconnect(page: Page) {
  // The header hides as the user scrolls down to the cancellation controls.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.locator("header.site-header")).toHaveAttribute("data-hidden", "false");
  await page.locator("header .connect").click();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(connectButton(page)).toBeEnabled();
}

async function fill(page: Page) {
  await page.getByLabel("Maximum collateral payout").fill(payout);
  await page.getByLabel("Repayment cap").fill(cap);
  await page.getByLabel("Maximum gross network fee").fill(fee);
  await expect(create(page)).toBeEnabled();
}

const testExit = test.extend<{ fixture: Fixture; h: Awaited<ReturnType<typeof harness>> }>({
  fixture: async ({}, use) => {
    const directory = mkdtempSync(join(tmpdir(), "exit-browser-"));
    try { await use(exitFixture(directory)); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  },
  h: async ({ context, baseURL, fixture }, use) => {
    const h = await harness(context, baseURL!, fixture);
    await use(h);
    expect(h.problems).toEqual([]);
    expect(h.controls.storageWrites).toBe(0);
  },
});

for (const [width, height] of [[1440, 900], [1280, 800], [390, 844], [360, 800]]) testExit.describe(width + "px", () => {
  testExit.use({ viewport: { width, height }, hasTouch: width < 600, isMobile: width < 600, locale: "en-US" });
  for (const theme of ["light", "dark"]) {
    testExit("borrower, recovery and private dealer projection " + theme,
      async ({ page, context, baseURL, fixture: f, h }) => {
        await context.addCookies([{ name: "cq_theme", value: theme, url: baseURL! }]);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await varial(page, f, h);
        await page.goto("/#quote-desk");
        await expect(connectButton(page)).toBeEnabled();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(desk(page).getByRole("tab")).toHaveText(["Borrower", "Dealer"]);
        await expect(desk(page).getByRole("tab", { selected: true })).toHaveText("Borrower");
        await expect(desk(page).getByRole("link", { name: "Direct quote" })).toHaveAttribute("href", "/quote/direct");
        await expect(desk(page).getByRole("heading", { level: 3 })).toHaveText(["Close your loan", "Find your loan"]);
        await expect(desk(page)).toContainText("Set limits, invite dealers and compare offers.");
        await expect(desk(page)).toContainText("Connect your wallet to view your position.");
        await expect(desk(page)).not.toContainText(/Prepare account|100\.5|Issue a quote|Open Test Loan/);
        await page.evaluate(() => document.fonts.ready);
        await checkLayout(page, "Borrower entry");
        const inspect = page.getByRole("button", { name: "Inspect", exact: true });
        const field = page.getByLabel("Public address", { exact: true });
        await expect(desk(page)).not.toContainText("Read-only access");
        await expect(field).not.toHaveAttribute("aria-describedby");
        await expect(inspect).toBeDisabled();
        await field.fill("G…");
        await expect(inspect).toBeDisabled();
        await expect(field).toHaveAttribute("aria-invalid", "true");
        await expect(field).toHaveAccessibleDescription("Enter a valid public Stellar G address.");
        await field.fill(f.borrower);
        await expect(field).not.toHaveAttribute("aria-describedby");
        await expect(inspect).toBeEnabled();
        await inspect.click();
        await expect(desk(page).getByText("Read-only position")).toBeVisible();
        await expect(desk(page).getByRole("heading", { name: "Quote Desk" })).toBeFocused();
        await expect(desk(page).getByRole("heading", { name: "Quote Desk" })).toBeInViewport({ ratio: 1 });
        await expect(desk(page)).toContainText("132.0000000 USDC");
        await expect(desk(page).getByText("Dealer funds repayment")).toBeVisible();
        await expect(desk(page)).not.toContainText(/Insufficient USDC balance|Direct withdrawal blocked/);
        await expect(desk(page).getByRole("combobox", { name: "Blend pool" })).toHaveCount(0);
        await expect(desk(page).getByText("Blend V2.1", { exact: true }).filter({ visible: true })).toHaveCount(1);
        await expect(desk(page)).toContainText("Simulation blocked");
        await expect(create(page)).toHaveCount(0);
        expect(h.calls).toEqual(["/api/positions"]);
        expect(await page.evaluate(() => Reflect.get(window, "extensionCalls"))).toEqual([]);
        expect(f.state.writes).toBe(0);
        await page.getByText("Position details").click();
        await expect(desk(page)).toContainText(v21.debtIssuer);
        await checkLayout(page, "Read-only details");
        await checkAmounts(page);
        await connect(page);
        await expect(create(page)).toBeDisabled();
        await expect(desk(page).locator("#exit-status")).toBeEmpty();
        await expect(desk(page)).not.toContainText(/Oracle reference only|Estimate only|Hard ceiling before refunds|Enter all three limits/);
        await expect(desk(page).getByRole("form")).toHaveCount(1);
        await expect(desk(page).getByText("Dealer funds repayment")).toBeVisible();
        await expect(desk(page)).not.toContainText("Direct withdrawal blocked");
        await expect(desk(page).getByLabel("Position snapshot").locator(".digits + .coin + .asset")).toHaveText(["USDC", "XLM"]);
        await expect(desk(page).locator("[data-desk-metrics] .digits + .asset")).toHaveText(["XLM", "USDC"]);
        await expect(desk(page).locator("[data-desk-metrics] .coin")).toHaveCount(0);
        await checkLayout(page, "Borrower limits");
        await fill(page);
        await page.getByLabel("Repayment cap").fill("132.0000001");
        await expect(create(page)).toBeDisabled();
        await expect(desk(page).getByRole("alert")).toContainText("below the buffered minimum");
        await page.getByRole("combobox", { name: "Request expiry" }).click();
        await page.getByRole("option", { name: "15 min" }).click();
        await expect(page.getByLabel("Repayment cap")).toHaveValue("132.0000001");
        await page.getByRole("button", { name: /^Use minimum cap/ }).click();
        await expect(create(page)).toBeEnabled();
        await page.getByLabel("Maximum gross network fee").fill("2.01357910");
        await expect(create(page)).toBeDisabled();
        await fill(page);
        await checkLayout(page, "Exact amounts and retained value");
        await checkAmounts(page);
        h.controls.drop = theme === "dark";
        await create(page).click();
        await expect(desk(page).getByText("Open request")).toBeVisible({ timeout: 10000 });
        await expect(desk(page).getByRole("button", { name: "Copy dealer link" })).toHaveClass(/primary/);
        await expect(desk(page).getByRole("button", { name: "Compare offers" })).toHaveClass(/secondary/);
        await expect(desk(page)).not.toContainText(f.borrower);
        expect(h.messages).toHaveLength(1);
        expect(h.calls.filter(c => c === "create")).toHaveLength(1);
        expect(f.state.writes).toBe(1);
        expect(await page.evaluate(() => Reflect.get(window, "extensionCalls").filter((k: string) => k.startsWith("SUBMIT"))))
          .toEqual(["SUBMIT_BLOB"]);
        expect(await page.evaluate(() => document.cookie.includes("cq_exit_"))).toBe(false);
        const ownerCookie = (await context.cookies()).find(c => c.name.startsWith("cq_exit_"));
        expect(ownerCookie && [ownerCookie.path, ownerCookie.sameSite, ownerCookie.httpOnly]).toEqual(["/api/requests", "Lax", true]);
        const path = await desk(page).getByRole("link", { name: "View dealer request" }).getAttribute("href");
        expect(path).toMatch(/^\/request\/[0-9a-f]{48}$/);
        await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: {
          writeText: async (value: string) => { Reflect.set(window, "copiedLink", value); },
        } }));
        await desk(page).getByRole("button", { name: "Copy dealer link" }).click();
        expect(await page.evaluate(() => Reflect.get(window, "copiedLink"))).toBe(baseURL! + path);
        await desk(page).getByRole("button", { name: "Refresh status" }).click();
        await expect(desk(page)).toContainText(payout);
        await expect(desk(page).getByLabel("Position snapshot").locator(".digits + .coin + .asset")).toHaveText(["USDC", "XLM"]);
        await expect(desk(page).locator("[data-desk-metrics] .digits + .asset")).toHaveText(["USDC", "XLM", "XLM", "XLM"]);
        await expect(desk(page).locator("[data-desk-metrics] .coin")).toHaveCount(0);
        await checkLayout(page, "Open exit request");
        await checkAmounts(page);
        await page.reload();
        await expect(connectButton(page)).toBeEnabled();
        await expect(desk(page)).not.toContainText(payout);
        await connect(page);
        await expect(desk(page)).toContainText(fee);
        await expect(desk(page).getByRole("link", { name: "View dealer request" })).toHaveAttribute("href", path!);
        expect(f.state.writes).toBe(1);
        const dealer = await context.newPage();
        await dealer.goto(path!);
        await expect(dealer.locator("main [role=status]")).toHaveText("Open");
        await expect(dealer.getByLabel("Position snapshot").locator(".digits + .coin + .asset")).toHaveText(["USDC", "XLM"]);
        await expect(dealer.locator("main")).toContainText(cap);
        await expect(dealer.locator("main form, main input")).toHaveCount(0);
        await expect(dealer.getByRole("button", { name: "Connect wallet to quote" })).toBeVisible();
        await expect(dealer.getByText("Debt shares (raw)")).toBeHidden();
        await dealer.getByText("Request details").click();
        await expect(dealer.getByText("Debt shares (raw)")).toBeVisible();
        await expect(dealer.locator("main")).not.toContainText(f.borrower);
        await dealer.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: {
          writeText: async (value: string) => { Reflect.set(window, "copied", value); },
        } }));
        for (const [label, value] of [["borrower address", f.borrower], ["request ID", path!.split("/").at(-1)],
          ["Guard", v21.guard], ["Pool", v21.pool], ["XLM contract", v21.collateralAsset], ["USDC contract", v21.debtAsset]]) {
          await dealer.getByRole("button", { name: "Copy " + label, exact: true }).click();
          expect(await dealer.evaluate(() => Reflect.get(window, "copied"))).toBe(value);
        }
        // Next includes CSS in both style tags and the serialized page (">" becomes \u003e).
        // Ignore only generated class selectors, never field names or the dealer response.
        const html = (await dealer.content()).replace(/\.[\w-]+_retained(?=[\s{,>.:]|\\u003e)/g, "");
        const source = html + JSON.stringify(h.controls.dealer);
        for (const secret of [fee, payout, "20135791", "3451234567", "maxPayout", "maxFee", "challengeHash",
          "ownerHash", "signature", "retained", ownerCookie!.value]) expect(source.includes(secret)).toBe(false);
        await checkLayout(dealer, "Dealer view");
        await checkAmounts(dealer);
        await desk(page).getByRole("button", { name: "Cancel request" }).click();
        await desk(page).getByRole("button", { name: "Confirm cancellation" }).click();
        await expect(desk(page)).toContainText("Cancelled request");
        await dealer.getByRole("button", { name: "Refresh status" }).click();
        await expect(dealer.locator("main [role=status]")).toHaveText("Cancelled");
        await expect(dealer.getByRole("button", { name: "Connect wallet to quote" })).toHaveCount(0);
        await checkLayout(page, "Cancelled");
        await checkLayout(dealer, "Dealer no-deal");
        expect(f.state.writes).toBe(2);
        await dealer.close();
        expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
      });
  }
});

testExit("connected public lookup cannot create and the wallet never signs on inspection", async ({ page, h, fixture: f }) => {
  await varial(page, f, h);
  await page.goto("/#quote-desk");
  await connect(page);
  await fill(page);
  await page.getByText("Inspect another address").click();
  const who = Keypair.random().publicKey();
  await page.getByLabel("Public address").fill(who);
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect(desk(page)).toContainText(who.slice(0, 4) + "…" + who.slice(-4));
  await expect(desk(page)).not.toContainText(who);
  await expect(desk(page).getByText("Dealer funds repayment")).toBeVisible();
  await expect(desk(page)).not.toContainText(/Insufficient USDC balance|Direct withdrawal blocked/);
  await expect(create(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Use connected wallet" }).click();
  await expect(desk(page).getByRole("heading", { name: "Your position" })).toBeVisible();
  await expect(create(page)).toBeDisabled();
  await expect(page.getByLabel("Maximum collateral payout")).toHaveValue("");
  await expect(desk(page)).not.toContainText(f.borrower);
  expect(h.messages).toHaveLength(0);
  expect(f.state.writes).toBe(0);
});

testExit("denial and an account change in the wallet prompt cannot post a valid request", async ({ page, h, fixture: f }) => {
  await varial(page, f, h);
  await page.goto("/#quote-desk");
  await connect(page);
  await fill(page);
  h.controls.reject = true;
  await create(page).click();
  await expect(desk(page).getByRole("alert")).toContainText("declined");
  await expect(create(page)).toHaveText("Request quotes");
  await expect(create(page)).toBeEnabled();
  h.controls.reject = false;
  h.controls.wrongSigner = true;
  await create(page).click();
  await expect(desk(page).getByRole("alert")).toContainText("expected message signature");
  await expect(create(page)).toHaveText("Request quotes");
  await expect(create(page)).toBeEnabled();
  h.controls.wrongSigner = false;
  h.controls.change = true;
  await create(page).click();
  await expect(connectButton(page)).toBeEnabled();
  expect(h.calls).not.toContain("create");
  expect(f.state.writes).toBe(0);
});

testExit("a wallet that never replies cannot hold a request open beyond the challenge",
  async ({ page, fixture: f, h }) => {
    await page.clock.install({ time: new Date(f.state.time * 1000) });
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    h.controls.hold = true;
    await create(page).click();
    await expect.poll(() => h.messages.length).toBe(1);
    await page.clock.fastForward(91_000);
    await expect(desk(page).getByRole("alert")).toContainText("authentication expired");
    await expect(create(page)).toHaveText("Request quotes");
    await expect(create(page)).toBeEnabled();
    expect(h.calls).not.toContain("create");
    expect(f.state.writes).toBe(0);
  });

testExit("a lost response before commit keeps the original session until a late confirmation",
  async ({ page, fixture: f, h }) => {
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    h.controls.defer = true;
    await create(page).click();
    await expect(desk(page)).toContainText("Confirmation is pending");
    await expect(create(page)).toHaveCount(0);
    await desk(page).getByText("Refresh status").click();
    await expect(desk(page)).toContainText("Confirmation is pending");
    await expect(desk(page).getByText("Refresh position")).toBeDisabled();
    await page.reload();
    await connect(page);
    await expect(desk(page)).toContainText("Confirmation is pending");
    await expect(create(page)).toHaveCount(0);
    expect(f.state.writes).toBe(0);
    const saved = await h.controls.commit!();
    expect(saved.status).toBe(201);
    const id = (await saved.json()).request.id;
    await desk(page).getByText("Refresh status").click();
    await expect(desk(page)).toContainText("Open request");
    await expect(desk(page).getByText("View dealer request")).toHaveAttribute("href", "/request/" + id);
    expect(h.calls.filter(c => c === "create")).toHaveLength(1);
    expect(h.messages).toHaveLength(1);
    expect(f.state.writes).toBe(1);
  });

testExit("a stale V2 discovery response cannot open the RFQ form or request a signature", async ({ page, h, fixture: f }) => {
  await varial(page, f, h);
  const legacy = evaluatePosition(inputs(f.borrower, f.state.time, v2));
  await page.route("**/api/positions", route => route.fulfill({ json: legacy }), { times: 1 });
  await page.goto("/#quote-desk");
  await connect(page);
  await expect(desk(page)).toContainText("Check request status");
  await expect(create(page)).toHaveCount(0);
  expect(h.calls).not.toContain("challenge");
  expect(h.messages).toEqual([]);
  await desk(page).getByRole("button", { name: "Refresh status" }).click();
  await expect(create(page)).toBeDisabled();
  await expect(desk(page)).toContainText("Blend V2.1");
  expect(f.state.writes).toBe(0);
});

testExit("only the connected borrower with no V2.1 debt can start Open Test Loan", async ({ page, h, fixture: f }) => {
  await varial(page, f, h);
  f.state.view = { borrower: f.borrower, state: "no-debt", poolStatus: v21.allowedStatus, ledger: 7000000, asOf: f.state.time };
  await page.goto("/#quote-desk");
  await connect(page);
  const open = desk(page).getByRole("button", { name: "Open Test Loan", exact: true });
  await expect(open).toBeEnabled({ timeout: 3000 });
  await open.press("Enter");
  await expect(desk(page).getByLabel("USDC recipient")).toBeVisible();
  await expect(desk(page)).toContainText("Blend V2.1");
  await page.getByText("Inspect another address").click();
  await page.getByLabel("Public address").fill(f.borrower);
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect(desk(page)).toContainText("No outstanding debt");
  await expect(open).toHaveCount(0);
  f.state.view.poolStatus = v2.allowedStatus;
  await desk(page).getByRole("button", { name: "Use connected wallet" }).click();
  await expect(desk(page)).toContainText("Pool status active (0)");
  await expect(open).toHaveCount(0);
  expect(h.messages).toEqual([]);
  expect(f.state.writes).toBe(0);
});

testExit("unsupported, no-debt, stale, unavailable and covered positions do not present invented data", async ({ page, h, fixture: f }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/#quote-desk");
  const eligible = structuredClone(f.state.view);
  for (const [state, title] of [
    ["unsupported", "Unsupported position"], ["no-debt", "No outstanding debt"],
    ["stale", "Position is stale"], ["unavailable", "Position unavailable"],
  ] as const) {
    const view: Inspection = { state, borrower: f.borrower, reason: "Test condition" };
    f.state.view = view;
    await page.getByLabel("Public address").fill(f.borrower);
    await page.getByRole("button", { name: "Inspect", exact: true }).click();
    await expect(desk(page).getByRole("heading", { name: title })).toBeVisible();
    await expect(desk(page).locator(".amount")).toHaveCount(0);
    await expect(create(page)).toHaveCount(0);
    await checkLayout(page, state);
    await page.getByText("Inspect another address").click();
  }
  f.state.view = { ...eligible, state: "unsupported", position: { ...eligible.position!, walletUsdc: "1320000000" } };
  await page.getByLabel("Public address").fill(f.borrower);
  await page.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect(desk(page)).toContainText("Wallet covers estimate");
  await expect(desk(page)).not.toContainText("Simulation blocked");
  f.state.view.position!.walletUsdc = "1";
  await desk(page).getByRole("button", { name: "Refresh position" }).click();
  await expect(desk(page).getByText("Insufficient USDC balance", { exact: true })).toBeVisible();
  await expect(desk(page)).not.toContainText("Wallet covers estimate");
  f.state.view.position!.walletUsdc = null;
  await desk(page).getByRole("button", { name: "Refresh position" }).click();
  await expect(desk(page)).toContainText("No authorized line");
  await expect(desk(page)).not.toContainText(/Insufficient USDC balance|Wallet covers estimate|Simulation blocked/);
  expect(h.calls.filter(c => c !== "/api/positions")).toEqual([]);
});

testExit("stale review, refreshed limits, local expiry and no deal never trigger another signature or write",
  async ({ page, context, fixture: f, h }) => {
    await page.clock.install({ time: new Date(f.state.time * 1000) });
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    await page.getByRole("combobox", { name: "Request expiry" }).click();
    await page.getByRole("option", { name: "5 min", exact: true }).click();
    await page.clock.fastForward(121_000);
    f.state.time += 121;
    await expect(create(page)).toBeDisabled();
    await expect(desk(page).getByRole("alert")).toContainText("stale");
    f.state.view.position!.asOf = f.state.time;
    f.state.view.position!.ledger += 24;
    await page.getByRole("button", { name: "Refresh position" }).click();
    await expect(create(page)).toBeEnabled();
    await expect(page.getByLabel("Maximum collateral payout")).toHaveValue(payout);
    await create(page).click();
    await expect(desk(page)).toContainText("Open request");
    const path = await desk(page).getByRole("link", { name: "View dealer request" }).getAttribute("href");
    const dealer = await context.newPage();
    await dealer.goto(path!);
    await expect(dealer.locator("main [role=status]")).toHaveText("Open");
    const count = h.calls.length;
    f.state.time += 301;
    await page.clock.fastForward(301_000);
    await expect(desk(page)).toContainText("Expired request");
    await expect(desk(page)).toContainText("No deal");
    await expect(desk(page).getByText("Cancel request")).toHaveCount(0);
    await expect(dealer.locator("main [role=status]")).toHaveText("Expired");
    expect(h.calls).toHaveLength(count);
    await dealer.reload();
    await expect(dealer.locator("main [role=status]")).toHaveText("Expired");
    await desk(page).getByText("Refresh status").click();
    await expect(desk(page)).toContainText("Expired request");
    expect(h.messages).toHaveLength(1);
    expect(f.state.writes).toBe(1);
  });

testExit("unknown link cannot enumerate requests or enable a dealer action", async ({ page, fixture: f, h }) => {
  await page.goto("/request/" + "c".repeat(48));
  await expect(page.locator("main [role=status]")).toContainText("unavailable");
  await expect(page.locator("main button")).toHaveText(["Refresh status"]);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.locator("main form, main input")).toHaveCount(0);
  expect(f.state.writes).toBe(0);
  expect(h.messages).toHaveLength(0);
});

testExit("large seven-decimal inputs retain every unit on the smallest viewport", async ({ page, fixture: f, h }) => {
  const raw = inputs(f.borrower, f.state.time, v21);
  raw.walletXlm = 8_000_000_000_000_000_000n;
  raw.collateralShares = 4_000_000_000_000_000_000n;
  raw.debtShares = 9_007_199_254_740_993n;
  raw.collateral.data.b_supply = 9_000_000_000_000_000_000n;
  raw.debt.data.d_supply = 30_000_000_000_000_000n;
  raw.debt.data.b_supply = 100_000_000_000_000_000n;
  raw.poolXlm = 8_000_000_000_000_000_000n;
  f.state.view = evaluatePosition(raw);
  await page.setViewportSize({ width: 360, height: 800 });
  await varial(page, f, h);
  await page.goto("/#quote-desk");
  await connect(page);
  await page.getByLabel("Maximum collateral payout").fill("599999999999.9999999");
  await page.getByLabel("Repayment cap").fill("922337203685.4775807");
  await page.getByLabel("Maximum gross network fee").fill("429.4967295");
  await expect(create(page)).toBeEnabled();
  await checkLayout(page, "Large input values");
  await create(page).click();
  await expect(desk(page)).toContainText("Open request");
  await checkLayout(page, "Large owner amounts");
  const path = await desk(page).getByRole("link", { name: "View dealer request" }).getAttribute("href");
  const row = await f.makeStore().read(path!.split("/").at(-1)!);
  expect(row!.record.limits).toMatchObject({
    maxPayout: "5999999999999999999", repaymentCap: "9223372036854775807", maxFee: "4294967295",
  });
  await page.goto(path!);
  await expect(page.locator("main")).toContainText("922337203685.4775807");
  await expect(page.locator("main")).not.toContainText("599999999999.9999999");
  await checkLayout(page, "Large dealer amounts");
  expect(f.state.writes).toBe(1);
});

testExit("position details and rapid reversals leave both card headers, summary and limit fields still",
  async ({ page, fixture: f, h }) => {
    await page.setViewportSize({ width: 1512, height: 751 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await page.locator("#exit-payout").fill(payout);
    await page.locator("#exit-cap").fill(cap);
    await expect(create(page)).toBeDisabled();
    await expect(page.locator("#exit-status")).toBeEmpty();
    const pair = desk(page).locator("[data-paired]");
    await expect(pair.locator(":scope > div > div[aria-hidden=true]")).toHaveCount(2);
    await pair.evaluate(async el => {
      await document.fonts.ready;
      await Promise.allSettled([...el.children].flatMap(card => card.getAnimations()).map(a => a.finished));
      window.scrollTo({ top: scrollY + el.getBoundingClientRect().top - 85, behavior: "instant" });
    });
    const changes = await pair.evaluate(async el => {
      const summary = el.querySelector("summary")!;
      const items = el.querySelectorAll("h3, dl + dl > div > dt, summary, .sheet, input, #exit-expiry, button[type=submit]");
      const fixed = Array.from(items).filter(item => item.getBoundingClientRect().height && !item.closest("details > :not(summary)"));
      const start = fixed.map(item => item.getBoundingClientRect());
      const moved = new Set<string>();
      const sample = () => fixed.forEach((item, index) => {
        const rect = item.getBoundingClientRect();
        if (Math.abs(rect.top - start[index].top) > .5 || Math.abs(rect.bottom - start[index].bottom) > .5)
          moved.add(item.id || item.textContent!.trim().slice(0, 30));
      });
      for (const ms of [380, 380, 70, 42, 110, 380]) {
        summary.click();
        const end = performance.now() + ms;
        do {
          await new Promise(requestAnimationFrame);
          sample();
        } while (performance.now() < end);
      }
      return [...moved];
    });
    expect(changes).toEqual([]);
    await expect(pair).not.toHaveAttribute("data-unfolding");
    await expect(page.locator("#exit-cap")).toHaveValue(cap);
    expect(h.messages).toEqual([]);
  });

testExit("mode changes keep the chosen role, card edges, scroll and independent drafts in place",
  async ({ page, fixture: f, h }) => {
    await page.setViewportSize({ width: 1512, height: 751 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    const root = desk(page);
    const mode = (name: string) => root.getByRole("link", { name, exact: true });
    const role = root.getByRole("tab", { selected: true });
    await page.evaluate(() => document.fonts.ready);
    await page.locator("#desk-title").evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await expect(root.locator("[data-moving]")).toHaveCount(0);
    await expect(root.getByRole("tabpanel")).toHaveCSS("border-top-width", "0px");
    const initial = await root.evaluate(el => {
      const read = () => [scrollY, ...["#desk-title", "nav", ".tabs", "[data-desk-card]"].map(selector =>
        el.querySelector(selector)!.getBoundingClientRect().top)];
      const first = read();
      let active = true;
      const drift = first.map(() => 0);
      const positions = new Map<string, number>();
      const moved = new Set<string>();
      function record() {
        if (!active) return;
        read().forEach((value, i) => { drift[i] = Math.max(drift[i], Math.abs(value - first[i])); });
        for (const card of el.querySelectorAll("[data-desk-card]")) {
          // A validation message on the right intentionally makes both cards taller.
          const scene = card.querySelector("h3")?.textContent + "/" + !!el.querySelector("#other-error");
          const top = card.getBoundingClientRect().top;
          for (const item of card.querySelectorAll("h3, dt, summary, input, textarea, .button")) {
            if (item.closest("details > :not(summary)")) continue;
            const name = scene + "/" + (item.id || item.textContent?.trim());
            const y = item.getBoundingClientRect().top - top;
            if (Math.abs((positions.get(name) ?? y) - y) > .5) moved.add(name);
            positions.set(name, y);
          }
          const viewport = card.querySelector("[data-card-viewport]");
          if (viewport && getComputedStyle(viewport).opacity !== "1") moved.add("dimmed form");
        }
        requestAnimationFrame(record);
      }
      record();
      Reflect.set(window, "stopDeskSamples", () => { active = false; return { drift, moved: [...moved] }; });
      return first;
    });
    expect(initial[0]).toBeGreaterThan(0);
    async function switchTo(name: string, selected: string) {
      await mode(name).click();
      await expect(mode(name)).toHaveAttribute("aria-current", "page");
      await expect(role).toHaveText(selected);
      const cards = root.locator("[data-desk-card]");
      await expect(cards).toHaveCount(2);
      await expect(root.locator("[data-moving]")).toHaveCount(0);
      for (const card of await cards.all()) {
        await expect(card).toHaveCSS("background-image", /radial-gradient/);
        await expect(card.locator(":scope > [aria-hidden=true]")).toHaveCSS("pointer-events", "none");
      }
    }
    await switchTo("Direct quote", "Borrower");
    await expect(root).not.toContainText(/Already have a quote|Test XLM and a zero-balance USDC trustline/);
    await page.getByLabel("Dealer public address").fill("G-DRAFT");
    await expect(root.locator("#exit-payout")).toHaveCount(0);
    await switchTo("Marketplace RFQ", "Borrower");
    await expect(root.locator("#exit-payout")).toHaveValue(payout);
    await expect(create(page)).toBeEnabled();
    await root.getByRole("tab", { name: "Dealer" }).click();
    await switchTo("Direct quote", "Dealer");
    await expect(page.getByLabel("Borrower public address")).toHaveValue("");
    await switchTo("Marketplace RFQ", "Dealer");
    await expect(page.getByLabel("Dealer link or request ID")).toHaveValue("");
    await page.goBack();
    await expect(page.getByLabel("Borrower public address")).toBeVisible();
    await root.getByRole("tab", { name: "Borrower" }).click();
    await expect(page.getByLabel("Dealer public address")).toHaveValue("G-DRAFT");
    await page.goForward();
    await expect(root.locator("#exit-cap")).toHaveValue(cap);
    await expect(root.locator("#exit-fee")).toHaveValue(fee);
    const { drift, moved } = await page.evaluate(() => Reflect.get(window, "stopDeskSamples")());
    expect(Math.max(...drift)).toBeLessThanOrEqual(.5);
    expect(moved).toEqual([]);
    expect(h.calls).toEqual(["/api/requests", "/api/positions"]);
    expect(h.messages).toEqual([]);
  });

for (const width of [1440, 390]) testExit(`first Marketplace read holds the Direct quote frames at ${width}px`,
  async ({ page, fixture: f, h }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await varial(page, f, h);
    await page.goto("/quote/direct");
    const root = desk(page);
    await root.getByRole("tab", { name: "Borrower" }).click();
    await connect(page);
    await expect(root.getByRole("button", { name: "Open Test Loan" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const cards = root.locator("[data-desk-card]");
    // On small screens Direct quote puts its action first. Measure both
    // visible frames in reading order, independent of the markup order.
    const frames = () => cards.evaluateAll(items => items.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    }).sort((a, b) => a.y - b.y || a.x - b.x));
    const initial = await frames();
    const gate = Promise.withResolvers<void>();
    await page.route("**/api/positions", async route => { await gate.promise; await route.fallback(); });
    try {
      await root.getByRole("link", { name: "Marketplace RFQ" }).click();
      await expect(root.getByRole("status")).toHaveText("Checking position");
      await expect(root.locator("h3")).toHaveText(["Your position", "Close your loan"]);
      await expect(root.locator("[data-moving]")).toHaveCount(0);
      expect(await frames()).toEqual(initial);
    } finally { gate.resolve(); }
    await expect(root.locator("#exit-payout")).toBeEnabled();
    await expect(root.locator("[data-moving]")).toHaveCount(0);
    expect((await frames())[0].height).toBeGreaterThan(initial[0].height);
    expect(h.calls).toEqual(["/api/requests", "/api/positions"]);
    expect(h.messages).toEqual([]);
  });

testExit("Direct quote keeps the Show and Hide control and dealer terms stable through rapid clicks",
  async ({ page, fixture: f, h }) => {
    await page.setViewportSize({ width: 1512, height: 751 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await varial(page, f, h);
    await page.goto("/quote/direct");
    await connect(page);
    const root = desk(page);
    const control = root.getByRole("button", { name: "Faucet assets" });
    await expect(control).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await control.scrollIntoViewIfNeeded();
    const box = (await control.boundingBox())!;
    const position = () => root.evaluate(el => Array.from(
      el.querySelectorAll("[data-desk-card=start] dl > div, .accordion > button, .button, #other"),
      item => { const r = item.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; },
    ));
    const initial = await position();
    for (const [i, delay] of [350, 350, 80, 60, 90, 350].entries()) {
      await page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
      await expect(control).toHaveAttribute("aria-expanded", String(i % 2 === 0));
      await page.waitForTimeout(delay);
      expect(await position()).toEqual(initial);
    }
    await expect(root.locator("[data-unfolding]")).toHaveCount(0);
    expect(h.calls).toEqual([]);
    expect(h.messages).toEqual([]);
  });

testExit.describe("touchscreen desk", () => {
  testExit.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  testExit("reversing a mode change holds both edges until the new scene arrives", async ({ page, fixture: f, h }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    const root = desk(page);
    await expect(root.locator("[data-moving]")).toHaveCount(0);
    const { initial, turning, min, final } = await root.evaluate(async el => {
      await document.fonts.ready;
      const frame = () => new Promise(requestAnimationFrame);
      const [market, direct] = el.querySelectorAll<HTMLAnchorElement>("nav a");
      const heights = () => [...el.querySelectorAll("[data-desk-card]")]
        .map(card => card.getBoundingClientRect()).sort((a, b) => a.top - b.top).map(box => box.height);
      const initial = heights();
      direct.click();
      while (!direct.hasAttribute("aria-current") || heights()[0] >= initial[0] - 1) await frame();
      const turning = heights(), min = [...turning];
      market.click();
      do {
        await frame();
        heights().forEach((value, i) => { min[i] = Math.min(min[i], value); });
      } while (!market.hasAttribute("aria-current") || el.querySelector("[data-moving]"));
      return { initial, turning, min, final: heights() };
    });
    expect(turning[0]).toBeLessThan(initial[0]);
    expect(min).toEqual(turning);
    expect(final).toEqual(initial);
    await expect(root.locator("#exit-payout")).toHaveValue(payout);
    expect(h.calls).toEqual(["/api/requests", "/api/positions"]);
    expect(h.messages).toEqual([]);
  });

  testExit("quick taps during a transition reach the chosen mode and role", async ({ page, fixture: f, h }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    const root = desk(page);
    await root.locator("#desk-title").evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await expect(root.locator("[data-moving]")).toHaveCount(0);
    for (const name of ["Direct quote", "Marketplace RFQ", "Dealer", "Direct quote", "Borrower", "Marketplace RFQ"]) {
      const box = (await root.getByText(name, { exact: true }).boundingBox())!;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(115);
      await expect(root.locator("nav [aria-current], [role=tab][aria-selected=true]").filter({ hasText: name })).toHaveCount(1);
    }
    await expect(root.locator("#exit-payout")).toHaveValue(payout);
    await expect(create(page)).toBeEnabled();
    expect(h.calls).toEqual(["/api/requests", "/api/positions"]);
    expect(h.messages).toEqual([]);
  });
});

testExit("the borrower draft and expiry survive both roles, with neutral labels and keyboard controls",
  async ({ page, fixture: f, h }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    const expiry = page.getByRole("combobox", { name: "Request expiry" });
    const minimum = page.getByRole("button", { name: /^Use minimum cap/ });
    const retained = desk(page).getByRole("button", { name: "Est. remaining collateral" });
    await expect(minimum).toBeEnabled();
    await expect(desk(page).locator("#exit-status")).toBeEmpty();
    for (const id of ["payout", "cap", "fee"]) await expect(page.locator("#exit-" + id)).toHaveValue("");
    await fill(page);
    await retained.hover();
    await expect(page.getByRole("tooltip")).toHaveText("Estimated collateral remaining in the lending pool at your payout limit.");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toBeHidden();
    await expiry.press("ArrowDown");
    await expect(page.getByRole("option", { selected: true })).toHaveText("10 min");
    await expiry.press("End");
    await expiry.press("Escape");
    await expect(expiry).toHaveText("Expiry: 10 min");
    await expect(expiry).toBeFocused();
    await expiry.press("Space");
    await expiry.press("ArrowDown");
    await expiry.press("Enter");
    await expect(expiry).toHaveText("Expiry: 15 min");
    await expect(minimum).toHaveText(amount(repaymentWindow(f.state.view.position!, f.state.time + 900).minimum) + " USDC");
    await expiry.click();
    await page.getByLabel("Repayment cap").click();
    await expect(expiry).toHaveAttribute("aria-expanded", "false");
    await page.getByText("Advanced settings").click();
    await expect(page.locator("form time").last()).toHaveAttribute("datetime", new Date((f.state.time + 900) * 1000).toISOString());
    await page.getByText("Advanced settings").click();
    const borrower = desk(page).getByRole("tab", { name: "Borrower" });
    const dealer = desk(page).getByRole("tab", { name: "Dealer" });
    await expect(desk(page).locator("[data-unfolding]")).toHaveCount(0);
    await page.locator("#desk-title").evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    await borrower.focus();
    const top = await page.evaluate(() => scrollY);
    await borrower.press("ArrowRight");
    await expect(dealer).toBeFocused();
    await expect(desk(page)).toContainText("Open an exit request to make an offer.");
    await expect(page.locator("#exit-payout")).toHaveCount(0);
    const invitation = page.getByLabel("Dealer link or request ID");
    await invitation.fill("https://example.invalid/request/" + "a".repeat(48));
    await expect(desk(page).getByRole("button", { name: "View dealer request" })).toBeDisabled();
    await invitation.fill("a".repeat(48));
    await expect(desk(page).getByRole("button", { name: "View dealer request" })).toBeEnabled();
    await dealer.press("ArrowLeft");
    await expect(borrower).toBeFocused();
    await expect(expiry).toHaveText("Expiry: 15 min");
    await expect(page.locator("#exit-payout")).toHaveValue(payout);
    await expect(page.locator("#exit-cap")).toHaveValue(cap);
    await expect(page.locator("#exit-fee")).toHaveValue(fee);
    await expect(create(page)).toBeEnabled();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(top);
    expect(h.calls).not.toContain("challenge");
    expect(h.messages).toEqual([]);
  });

testExit("after expiry, refresh recalculates the interest minimum and revalidates the draft before signing",
  async ({ page, fixture: f, h }) => {
    await page.clock.install({ time: new Date(f.state.time * 1000) });
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    const status = page.locator("#exit-status");
    const refresh = desk(page).getByRole("button", { name: "Refresh position" });
    const minimum = page.getByRole("button", { name: /^Use minimum cap/ });
    const anchor = (seconds: number) => amount(repaymentWindow(f.state.view.position!, f.state.time + seconds).minimum);
    await expect(minimum).toHaveText(anchor(600) + " USDC");
    await page.clock.fastForward(121_000);
    await expect(status).toContainText("stale");
    await expect(create(page)).toBeDisabled();
    await page.clock.fastForward(480_000);
    await expect(status).toContainText("Snapshot expired");
    await expect(create(page)).toBeDisabled();
    f.state.time += 601;
    const updated = inputs(f.borrower, f.state.time, v21);
    updated.ledger += 120;
    updated.debt.data.d_rate += 1_000_000_000n;
    f.state.view = evaluatePosition(updated);
    await refresh.click();
    await expect(minimum).toHaveText(anchor(600) + " USDC");
    await expect(status).toContainText("below the buffered minimum");
    await expect(page.locator("#exit-cap")).toHaveValue(cap);
    await expect(page.locator("#exit-fee")).toHaveValue(fee);
    await expect(page.locator("#exit-payout")).toHaveValue(payout);
    await expect(create(page)).toBeDisabled();
    await minimum.click();
    await expect(create(page)).toBeEnabled();
    f.state.view.position!.liveUntil = updated.ledger + 400;
    await refresh.click();
    await expect(status).toContainText("A required ledger entry expires too soon");
    await expect(create(page)).toBeDisabled();
    const expiry = page.getByRole("combobox", { name: "Request expiry" });
    await expiry.press("Home");
    await expiry.press("Enter");
    await expect(minimum).toHaveText(anchor(300) + " USDC");
    await expect(create(page)).toBeEnabled();
    f.state.view.position!.walletXlm = "15000000";
    await refresh.click();
    await expect(status).toHaveText("Fee limit exceeds spendable XLM");
    await expect(create(page)).toBeDisabled();
    f.state.view.position!.payoutRoom = "3000000000";
    await refresh.click();
    await expect(status).toContainText("Payout exceeds");
    await expect(create(page)).toBeDisabled();
    expect(h.calls).not.toContain("challenge");
    expect(h.messages).toEqual([]);
    expect(f.state.writes).toBe(0);
  });

testExit("disconnect preserves the owner session and isolates an intervening borrower on this origin",
  async ({ page, context, fixture: f, h }) => {
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    await create(page).click();
    const link = desk(page).getByRole("link", { name: "View dealer request" });
    await expect(link).toBeVisible();
    const original = await link.getAttribute("href");
    const session = async () => (await context.cookies()).find(c => c.name.startsWith("cq_exit_"))?.value;
    const saved = await session();
    expect(saved).toBeTruthy();
    await expect(desk(page).getByText("Blend", { exact: true })).toBeVisible();
    await expect(desk(page).getByText("Blend V2.1", { exact: true })).toBeHidden();
    await desk(page).getByText("Snapshot details").click();
    await expect(desk(page).getByText("Blend V2.1", { exact: true })).toBeVisible();
    await expect(desk(page).locator("details").getByTitle(v21.pool)).toBeVisible();
    await expect(desk(page).getByRole("button", { name: "Copy Pool" })).toBeVisible();
    await desk(page).getByRole("button", { name: "Cancel request" }).click();
    await disconnect(page);
    expect(await session()).toBe(saved);
    const other = Keypair.random().publicKey();
    await switchAccount(page, other);
    await connect(page);
    await expect(create(page)).toBeDisabled();
    await expect(page.locator("#exit-payout")).toHaveValue("");
    await expect(desk(page)).not.toContainText(payout);
    await expect(link).toHaveCount(0);
    await disconnect(page);
    expect(await session()).toBe(saved);
    await switchAccount(page, f.borrower);
    await connect(page);
    await expect(link).toHaveAttribute("href", original!);
    await expect(desk(page)).toContainText(fee);
    await expect(desk(page)).not.toContainText("Confirm cancellation");
    expect(h.messages).toHaveLength(1);
    expect(f.state.writes).toBe(1);
  });

testExit("switching wallets during a single signing prompt discards the old draft and ignores its late answer",
  async ({ page, fixture: f, h }) => {
    await varial(page, f, h);
    await page.goto("/#quote-desk");
    await connect(page);
    await fill(page);
    h.controls.hold = true;
    await expect(desk(page)).not.toContainText("Sign request");
    await create(page).click();
    await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, "releaseFixtureMessage"))).toBe("function");
    await expect(desk(page).locator("#exit-status")).toBeEmpty();
    await expect(create(page)).toHaveText("Confirm in wallet");
    await expect(create(page)).toHaveAttribute("aria-busy", "true");
    await expect(create(page)).toBeDisabled();
    await create(page).evaluate(button => (button as HTMLButtonElement).form!.requestSubmit());
    expect(h.calls.filter(action => action === "challenge")).toHaveLength(1);
    await switchAccount(page, Keypair.random().publicKey());
    await expect(connectButton(page)).toBeEnabled();
    await expect(desk(page)).not.toContainText("Sign request");
    await connect(page);
    await expect(create(page)).toBeDisabled();
    await page.evaluate(() => Reflect.get(window, "releaseFixtureMessage")());
    await expect(page.locator("#exit-payout")).toHaveValue("");
    await expect(page.locator("#exit-cap")).toHaveValue("");
    await expect(page.locator("#exit-fee")).toHaveValue("");
    await expect(desk(page).locator("#exit-status")).toBeEmpty();
    await expect(desk(page).getByRole("heading", { name: "Your position" })).toBeVisible();
    expect(h.messages).toHaveLength(1);
    expect(h.calls).not.toContain("create");
    expect(f.state.writes).toBe(0);
  });
