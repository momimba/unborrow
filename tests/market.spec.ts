import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { buildAuthorizationEntryPreimage, hash, Keypair, Transaction } from "@stellar/stellar-sdk";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyDraft } from "../lib/auth.ts";
import { check, NETWORK, RATE, UNIT } from "../lib/terms.ts";
import { v2, v21, type BlendMarket } from "../lib/exit/market.ts";
import { checkSelection } from "../lib/exit/rules.ts";
import { reviewLoan, type LoanPreview } from "../lib/exit/test-loan.ts";
import type { Draft, OwnerRequest } from "../lib/exit/types.ts";
import { checkLayout } from "./check-layout";
import { checkAmounts, checkSettlementSizes } from "./amounts-ui";
import { actors, marketFixture } from "./market-fixture";

type Bridge = { type: string; accountToSign: string; networkPassphrase: string;
  blob: string; entryXdr: string; transactionXdr: string };
const desk = (p: Page) => p.locator("#quote-desk");
const b = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const dealerId = (value: string) => value.slice(0, 6) + "…" + value.slice(-6);
const selectOffer = (page: Page, address: string) => b(page, "Select offer from " + dealerId(address));
const capacity = "132.0500019";
const limits = ["345.1234567", "2.0135791"];
const chosen = "331.2345678", better = "320.0000001";

async function connect(p: Page) {
  // Mobile reloads can restore a scrolled position with the header hidden.
  // The desk and local compatibility page each have a visible wallet control.
  const path = new URL(p.url()).pathname;
  const button = path === "/" ? desk(p).getByRole("button", { name: "Connect Wallet" }) :
    path === "/wallet-check" ? p.locator("main").getByRole("button", { name: "Connect Wallet" }) :
      p.locator("header .connect");
  await button.click();
  await p.getByRole("dialog", { name: "Connect Wallet" }).getByRole("button", { name: /^Varial/ }).click();
  await expect(p.getByRole("dialog", { name: "Connect Wallet" })).toHaveCount(0);
}

async function start(p: Page, options?: Parameters<typeof requestQuotes>[1]) {
  await p.goto("/#quote-desk");
  await connect(p);
  return requestQuotes(p, options);
}

async function requestQuotes(p: Page, { payout = limits[0], cap = capacity, fee = limits[1], minutes = 10 } = {}) {
  await p.getByLabel("Maximum collateral payout").fill(payout);
  await p.getByLabel("Repayment cap").fill(cap);
  await p.getByLabel("Maximum gross network fee").fill(fee);
  if (minutes !== 10) {
    await p.getByRole("combobox", { name: "Request expiry" }).click();
    await p.getByRole("option", { name: minutes + " min", exact: true }).click();
  }
  await b(p, "Request quotes").click();
  await expect(desk(p)).toContainText("Open request");
  const path = await desk(p).getByRole("link", { name: "View dealer request" }).getAttribute("href");
  expect(path).toMatch(/^\/request\/[0-9a-f]{48}$/);
  return path!;
}

function scenario(browser: Browser, base: string, width: number, height: number, theme: string, dealerCount = 2, market: BlendMarket = v21) {
  const keys = actors(dealerCount);
  const directory = mkdtempSync(join(tmpdir(), "dealer-ui-"));
  const f = marketFixture(directory, keys.scenario, market);
  const contexts: BrowserContext[] = [], problems: string[] = [], actions: string[] = [];
  const controls = { storageWrites: 0, drop: "", missRead: false, reject: "", change: "", wrong: "" };
  const prompts: string[] = [];

  async function visit(actor: "owner" | "one" | "two" | "three") {
    const key = actor === "owner" ? keys.owner : keys.dealers[{ one: 0, two: 1, three: 2 }[actor]];
    const account = key.publicKey();
    let draft: Draft | undefined, review: OwnerRequest | undefined, loan: LoanPreview | undefined;
    const context = await browser.newContext({ baseURL: base, viewport: { width, height }, hasTouch: width < 600,
      isMobile: width < 600, locale: "en-US", reducedMotion: "reduce", serviceWorkers: "block" });
    contexts.push(context);
    await context.addCookies([{ name: "cq_theme", value: theme, url: base }]);
    await context.exposeFunction("observeWrite", () => { controls.storageWrites++; });
    await context.addInitScript(() => {
      for (const method of ["setItem", "removeItem", "clear"] as const) {
        const original = Storage.prototype[method];
        Object.defineProperty(Storage.prototype, method, { value: function (...args: string[]) {
          Reflect.get(window, "observeWrite")();
          return Reflect.apply(original, this, args);
        } });
      }
    });
    await context.route("**/*", async route => {
      const http = route.request(), url = new URL(http.url()), path = url.pathname;
      if (url.origin !== base) { problems.push("External request"); return route.abort(); }
      if (!path.startsWith("/api/") || path === "/api/wallet-check") return route.continue();
      const headers = await http.allHeaders();
      const req = new Request(url, { method: http.method(), headers: { ...headers, host: url.host }, body: http.postData() });
      const action = http.method() === "POST" ? http.postDataJSON().action : "get";
      actions.push(action);
      if (controls.missRead && action === "get" && path === "/api/requests") {
        controls.missRead = false;
        return route.abort("connectionreset");
      }
      let res: Response;
      if (path === "/api/positions") res = await f.api.discover(req);
      else if (path === "/api/test-loan") res = await f.api.loan(req);
      else if (path === "/api/requests") res = await f.api.owner(req);
      else if (path.startsWith("/api/dealer/")) {
        if (headers.cookie?.includes("cq_exit_") || headers.cookie?.includes("cq_restore_") || headers.cookie?.includes("cq_loan_") || url.search)
          problems.push("Private cookie or query sent to dealer");
        res = await f.api.dealer(req, path.split("/").at(-1)!);
      } else {
        problems.push("Unexpected API route");
        return route.abort();
      }
      const text = await res.text();
      const data = JSON.parse(text);
      if (res.ok && path === "/api/test-loan" && action === "prepare") loan = data;
      if (res.ok && action === "preview") draft = data;
      if (res.ok && data.request?.status === "reviewing") review = data.request;
      if (path.startsWith("/api/dealer/") && /"maxPayout"|"maxFee"|ownerHash|challengeHash|"signedEntry"|signature|outcome/.test(text))
        problems.push("Dealer redaction failure");
      if (res.ok && action === controls.drop) {
        controls.drop = "";
        return route.abort("connectionreset");
      }
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: text });
    });
    const page = await context.newPage();
    page.on("pageerror", () => problems.push("Uncaught page error"));
    // The browser receives a public address and individual responses only.
    // These private keys never leave the Playwright runner.
    await page.exposeFunction("testPrompt", (m: Bridge) => {
      prompts.push(actor + "/" + m.type);
      try {
        check(m.accountToSign === account && m.networkPassphrase === NETWORK, "Misbound signer.");
        if (controls.reject === actor) return { apiError: { code: -4, message: "Request declined" } };
        const signer = controls.wrong === actor ? Keypair.random() : key;
        const status = { signerAddress: account, switched: controls.change === actor };
        if (m.type === "SUBMIT_BLOB") {
          check(m.blob.includes("Origin " + base + "\n") && m.blob.includes(account) && m.blob.includes(NETWORK) &&
            (actor === "owner" ? /^Unborrow \/ (Create exit request|Recover exit request|Check wallet compatibility) v1/.test(m.blob) :
              m.blob.startsWith("Unborrow / Decline exit request v1")), "Unexpected wallet message.");
          return { ...status, signedBlob: Buffer.from(signer.signMessage(m.blob)).toString("base64") };
        }
        if (m.type === "SUBMIT_AUTH_ENTRY") {
          check(actor !== "owner" && draft && draft.quote.terms.dealer === account, "Unreviewed authorization.");
          const expected = buildAuthorizationEntryPreimage(verifyDraft(draft.quote), draft.quote.terms.expiryLedger, NETWORK);
          check(expected.toXdr("base64") === m.entryXdr, "Different preimage.");
          return { ...status, signedAuthEntry: Buffer.from(signer.sign(hash(expected.toXdr()))).toString("base64") };
        }
        check(m.type === "SUBMIT_TRANSACTION" && actor === "owner", "Unexpected signing request.");
        const tx = new Transaction(m.transactionXdr, NETWORK);
        if (review?.selection) checkSelection(tx, review, review.selection, f.state.time);
        else {
          check(loan?.enabled && !f.opening.record && loan.envelope === m.transactionXdr, "Unreviewed loan.");
          reviewLoan(loan, account, f.opening.recipient, f.state.time);
        }
        tx.sign(signer);
        return { ...status, signedTransaction: tx.toXdr() };
      } catch {
        problems.push("Unexpected test wallet payload " + m.type);
        return { apiError: { code: -4, message: "Declined" } };
      }
    });
    await page.addInitScript(({ account, network, other }) => {
      let active = account;
      addEventListener("message", async event => {
        const m = event.data;
        if (event.source !== window || m?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
        const reply = (data: object) => window.postMessage({
          source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: m.messageId, ...data,
        }, location.origin);
        switch (m.type) {
          case "REQUEST_CONNECTION_STATUS": return reply({ isConnected: true });
          case "REQUEST_NETWORK_DETAILS": return reply({ networkDetails: { networkPassphrase: network, network: "TESTNET" } });
          case "REQUEST_ALLOWED_STATUS": return reply({ isAllowed: true });
          case "REQUEST_ACCESS":
          case "REQUEST_PUBLIC_KEY": return reply({ publicKey: active });
          case "SUBMIT_BLOB":
          case "SUBMIT_AUTH_ENTRY":
          case "SUBMIT_TRANSACTION": {
            const response = await Reflect.get(window, "testPrompt")(m);
            if (response.switched) active = other;
            return reply(response);
          }
          default: return reply({ apiError: { code: -4, message: "Declined" } });
        }
      });
    }, { account, network: NETWORK, other: actor === "owner" ? f.dealers[0] : f.borrower });
    return page;
  }
  async function finish() {
    try {
      for (const context of contexts) for (const page of context.pages()) {
        if (page.url().startsWith(base)) expect.soft(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
      }
      expect.soft(controls.storageWrites).toBe(0);
      expect.soft(problems).toEqual([]);
    } finally {
      await Promise.all(contexts.map(c => c.close()));
      rmSync(directory, { recursive: true, force: true });
    }
  }
  return { ...f, controls, prompts, actions, visit, finish };
}

async function dealer(page: Page, path: string, theme: string) {
  const res = await page.goto(path);
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(res?.headers()["cache-control"]).toContain("no-store");
  expect(res?.headers()["x-robots-tag"]).toContain("noindex");
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator("main [role=status]")).toHaveText("Open");
  await expect(page.locator("main input, main form")).toHaveCount(0);
  const html = await page.content();
  for (const secret of [...limits, "maxPayout", "maxFee", "signedEntry", "ownerHash", "challengeHash"])
    expect(html.includes(secret)).toBe(false);
  await b(page, "Connect wallet to quote").click();
  await page.getByRole("dialog", { name: "Connect Wallet" }).getByRole("button", { name: /^Varial/ }).click();
  await expect(page.getByLabel("Collateral payout to you")).toHaveValue("");
  await expect(page.getByLabel("Collateral payout to you")).toHaveAttribute("placeholder", "Enter payout amount");
  await expect(page.getByText("Funding ready")).toBeVisible();
  await expect(page.getByText("Funding ready").locator('svg[shape-rendering="crispEdges"] rect')).toHaveCount(14);
  await expect(b(page, "Enter payout amount")).toBeDisabled();
  await expect(b(page, "Enter payout amount")).toHaveAccessibleDescription("Enter a payout to preview your offer");
}
async function priceOffer(page: Page, payout: string) {
  await page.getByLabel("Collateral payout to you").fill(payout);
  await b(page, "Preview offer").click();
  await expect(b(page, "Sign offer")).toBeEnabled();
  await expect(page.locator("main")).toContainText("Simulation passed");
  await expect(page.getByText("Simulation passed").locator('svg[shape-rendering="crispEdges"] rect')).toHaveCount(14);
  await expect(page.locator("main")).toContainText("XLM/USDC");
  await expect(page.locator("main")).toContainText("Est. remaining collateral");
  await expect(page.locator("main")).toContainText("Current ledger");
  await expect(page.locator("main")).toContainText("Last valid ledger");
  await expect(page.locator("#signing-note")).toBeVisible();
  await expect(b(page, "Sign offer")).toHaveAccessibleDescription(/Last valid ledger.*won’t revoke authorization before expiry/);
  const terms = page.getByRole("tooltip").filter({ hasText: "Funds stay in your wallet" });
  await expect(page.locator("main")).not.toContainText("Funds stay in your wallet");
  await expect(page.locator("main")).not.toContainText("Signing replaces your prior response");
  await b(page, "About funding and signing").click();
  await expect(terms).toBeVisible();
  await expect(terms).toContainText("can’t revoke an earlier spending authorization");
  await page.keyboard.press("Escape");
  await expect(terms).toBeHidden();
}

for (const [width, height, theme] of [[1440, 900, "light"], [390, 844, "dark"]] as const)
  test(width + "px V2.1 onboarding opens a constrained loan and settles exactly one of two offers",
    async ({ browser, baseURL }) => {
      const f = scenario(browser, baseURL!, width, height, theme);
      try {
        f.emptyPosition(Keypair.random().publicKey());
        const owner = await f.visit("owner");
        await owner.goto("/#quote-desk");
        await connect(owner);
        await expect(owner.locator("html")).toHaveAttribute("data-theme", theme);
        await b(owner, "Open Test Loan").press("Enter");
        const recipient = desk(owner).getByLabel("USDC recipient");
        await recipient.fill(f.borrower);
        await expect(b(owner, "Review test loan")).toBeDisabled();
        await expect(desk(owner)).toContainText("Use a separate Testnet account");
        await recipient.fill(f.opening.recipient);
        await b(owner, "Review test loan").press("Enter");
        await expect(desk(owner)).toContainText("Maximum fee");
        await expect(recipient).toBeDisabled();
        await checkLayout(owner, "V2.1 loan preview");
        expect(f.prompts).toEqual([]);
        f.controls.drop = "open";
        await b(owner, "Sign and open loan").press("Enter");
        await expect(desk(owner)).toContainText("Test loan confirmed at ledger");
        await expect(desk(owner)).toContainText("Dealer funds repayment");
        const details = desk(owner).getByText("Position details", { exact: true });
        await details.press("Enter");
        await expect(desk(owner).getByText("Simulation blocked", { exact: true })).toBeVisible();
        await expect(desk(owner).getByText("Backstop Active (1)", { exact: true })).toBeVisible();
        await details.press("Enter");
        const outline = await details.evaluate(el => {
          const style = getComputedStyle(el);
          return el.getBoundingClientRect().bottom + parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
        });
        const confirmation = desk(owner).getByRole("status").filter({ hasText: "Test loan confirmed" });
        expect(await confirmation.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThan(outline);
        await expect(b(owner, "Open Test Loan")).toHaveCount(0);
        await checkLayout(owner, "Discovered V2.1 loan");
        expect(f.actions.filter(a => a === "open")).toHaveLength(1);
        expect(f.actions).toContain("status");
        expect(f.opening.sends).toBe(1);
        expect(f.opening.rechecks).toBe(1);
        const path = await requestQuotes(owner, { payout: "252.1234567", cap: "100.5", fee: "0.5" });
        for (const [actor, price] of [["one", "252.1234567"], ["two", "250.1234567"]] as const) {
          const d = await f.visit(actor);
          await dealer(d, path, theme);
          await priceOffer(d, price);
          await b(d, "Sign offer").click();
          await expect(d.locator("main")).toContainText("Offer recorded");
        }
        f.advance();
        const enforces = f.state.enforces;
        await b(owner, "Compare offers").click();
        const region = desk(owner).getByLabel("Dealer comparison");
        await expect(region.getByRole("article", { name: "Dealer " + dealerId(f.dealers[1]) })).toContainText("Best terms");
        expect(f.state.enforces - enforces).toBe(2);
        expect(f.state.sends).toBe(0);
        await selectOffer(owner, f.dealers[1]).click();
        await b(owner, "Sign and submit close").click();
        await expect(desk(owner)).toContainText("Settled request");
        await expect(desk(owner).getByRole("link", { name: "View verified receipt" }))
          .toHaveAttribute("href", "/receipt/" + f.state.record!.txHash);
        expect(f.state.sends).toBe(1);
        expect(f.state.saves).toBe(1);
        expect(f.prompts).toEqual(["owner/SUBMIT_TRANSACTION", "owner/SUBMIT_BLOB",
          "one/SUBMIT_AUTH_ENTRY", "two/SUBMIT_AUTH_ENTRY", "owner/SUBMIT_TRANSACTION"]);
      } finally { await f.finish(); }
    });

test("a dropped test loan response survives reload and wallet reconnect without another signature or submission",
  async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, 390, 844, "dark");
    try {
      f.emptyPosition(Keypair.random().publicKey());
      const owner = await f.visit("owner");
      await owner.goto("/#quote-desk");
      await connect(owner);
      await b(owner, "Open Test Loan").click();
      await desk(owner).getByLabel("USDC recipient").fill(f.opening.recipient);
      await b(owner, "Review test loan").click();
      f.controls.drop = "open";
      f.state.miss = true;
      await b(owner, "Sign and open loan").click();
      await expect.poll(() => f.opening.lookups.length).toBeGreaterThan(0);
      const hash = f.opening.record!.txHash;
      const markers = async () => (await owner.context().cookies()).filter(c => c.name.startsWith("cq_loan_"));
      expect(await markers()).toMatchObject([{ httpOnly: true, path: "/api/requests", sameSite: "Strict" }]);
      await owner.reload();
      await connect(owner);
      const original = desk(owner).getByRole("link", { name: "Stellar Expert transaction " + hash });
      await expect(original).toBeVisible();
      await expect(b(owner, "Check loan")).toBeEnabled();
      await expect(b(owner, "Open Test Loan")).toHaveCount(0);
      await expect(desk(owner).getByLabel("Maximum collateral payout")).toHaveCount(0);
      await checkLayout(owner, "Recovered test loan");
      await owner.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await expect(owner.locator("header.site-header")).toHaveAttribute("data-hidden", "false");
      await owner.locator("header .connect").click();
      await owner.getByRole("button", { name: "Disconnect" }).click();
      await expect(original).toHaveCount(0);
      await connect(owner);
      await expect(original).toBeVisible();
      f.state.miss = false;
      await b(owner, "Check loan").click();
      await expect(desk(owner)).toContainText("Test loan confirmed at ledger");
      await expect(original).toBeVisible();
      await expect(desk(owner).getByLabel("Maximum collateral payout")).toBeVisible();
      expect(f.opening.lookups.length).toBeGreaterThanOrEqual(4);
      expect([...new Set(f.opening.lookups)]).toEqual([hash]);
      expect(f.actions.filter(a => a === "prepare" || a === "open")).toEqual(["prepare", "open"]);
      expect(f.prompts).toEqual(["owner/SUBMIT_TRANSACTION"]);
      expect(f.opening.sends).toBe(1);
      expect(await markers()).toEqual([]);
    } finally { await f.finish(); }
  });

test("V2.1 onboarding never signs a disabled preview or submits a rejected or mis-signed loan",
  async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, 360, 800, "light");
    try {
      f.emptyPosition(Keypair.random().publicKey());
      f.state.enabled = false;
      const owner = await f.visit("owner");
      await owner.goto("/#quote-desk");
      await connect(owner);
      await b(owner, "Open Test Loan").click();
      await desk(owner).getByLabel("USDC recipient").fill(f.opening.recipient);
      await b(owner, "Review test loan").click();
      await expect(desk(owner)).toContainText("Simulation only. Testnet submission is disabled.");
      await expect(b(owner, "Sign and open loan")).toHaveCount(0);
      await checkLayout(owner, "Read-only loan preview");
      expect(f.prompts).toEqual([]);
      await b(owner, "Back").click();
      f.state.enabled = true;
      await b(owner, "Review test loan").click();
      f.controls.reject = "owner";
      await b(owner, "Sign and open loan").click();
      await expect(owner.locator("main").getByRole("alert")).toContainText("declined");
      f.controls.reject = "";
      f.controls.wrong = "owner";
      await b(owner, "Sign and open loan").click();
      await expect.poll(() => f.prompts.length).toBe(2);
      await expect(b(owner, "Sign and open loan")).toBeEnabled();
      expect(f.actions).not.toContain("open");
      expect(f.opening.sends).toBe(0);
    } finally { await f.finish(); }
  });

// Compare document coordinates so browser scrolling on a small screen
// doesn't mask a layout shift between the editor and its confirmation.
function dealerGeometry(page: Page) {
  return page.getByLabel("Dealer pricing").evaluate(panel => {
    const rect = (node: Element) => node.getBoundingClientRect();
    const action = rect(panel.querySelector("button[type=submit], :scope > button.wide")!);
    const funding = rect(panel.querySelector("dl")!);
    return [
      ...Array.from(document.querySelectorAll("main [data-desk-card]"), card => rect(card).height),
      funding.top + scrollY, action.top + scrollY, action.bottom + scrollY
    ];
  });
}

test("the dealer can review the authorization deadline and sign without scrolling or shifting the form",
  async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, 1512, 751, "dark");
    try {
      const owner = await f.visit("owner");
      const path = await start(owner);
      const page = await f.visit("one");
      await dealer(page, path, "dark");
      await priceOffer(page, "40");
      const sign = b(page, "Sign offer");
      const note = page.locator("#signing-note");
      await expect(sign).toBeInViewport({ ratio: 1 });
      await expect(note).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => scrollY)).toBe(0);
      const position = await sign.boundingBox();
      const warning = await note.boundingBox();
      expect(warning!.y + warning!.height).toBeLessThanOrEqual(position!.y);
      const ledgers = await page.locator("#signing-ledgers dd").evaluateAll(items =>
        items.map(el => el.getBoundingClientRect().toJSON()));
      expect(ledgers).toHaveLength(2);
      expect(ledgers[0].right).toBe(ledgers[1].right);
      expect(ledgers[0].bottom).toBeLessThanOrEqual(ledgers[1].top);
      expect(ledgers[1].bottom).toBeLessThanOrEqual(warning!.y);
      const cards = page.locator("main [data-desk-card]");
      const bounds = await cards.evaluateAll(items => items.map(c => c.getBoundingClientRect().toJSON()));
      expect(bounds).toHaveLength(2);
      expect(bounds[0].top).toBe(bounds[1].top);
      expect(bounds[0].bottom).toBe(bounds[1].bottom);
      // Reproduce repeated decline / back / preview, including the intervening
      // frames. A clipped button can have a correct final bounding box.
      const measure = await page.evaluateHandle(() => {
        const samples: number[][] = [];
        let frame = 0;
        const sample = () => {
          const parts = document.querySelectorAll(
            "main [data-desk-card], main [data-desk-metrics], main summary, main h2, #dealer-payout, main form button"
          );
          samples.push([scrollY, ...Array.from(parts).flatMap(el => {
            const { x, y, width, height } = el.getBoundingClientRect();
            return [x, y, width, height];
          })]);
          frame = requestAnimationFrame(sample);
        };
        sample();
        return () => { cancelAnimationFrame(frame); return samples; };
      });
      await b(page, "Decline").click();
      await expect(b(page, "Sign offer")).toHaveCount(0);
      await expect(b(page, "Sign decline")).toBeVisible();
      await b(page, "Go back").click();
      await expect(b(page, "Sign offer")).toHaveCount(0);
      await expect(page.getByText("Simulation passed")).toHaveCount(0);
      await b(page, "Preview offer").click();
      await expect(sign).toBeEnabled();
      const frames = await measure.evaluate(done => done());
      await measure.dispose();
      expect(frames.length).toBeGreaterThan(1);
      for (const frame of frames) {
        expect(frame.length).toBe(frames[0].length);
        expect(Math.max(...frame.map((v, i) => Math.abs(v - frames[0][i])))).toBeLessThan(0.5);
      }
      await page.getByText("Request details").click();
      await expect(page.getByText("Snapshot ledger")).toBeVisible();
      expect(await sign.boundingBox()).toEqual(position);
      await page.getByText("Request details").click();
      await page.getByLabel("Collateral payout to you").fill("41");
      await expect(sign).toHaveCount(0);
      await expect(note).toHaveCount(0);
      expect(f.state.sends).toBe(0);
      expect(f.prompts).toEqual(["owner/SUBMIT_BLOB"]);
    } finally { await f.finish(); }
  });

for (const [width, height] of [[1440, 900], [1280, 800], [941, 751], [390, 844], [360, 800]]) {
  for (const theme of ["light", "dark"]) test(width + "px " + theme + " competing prices, recovery and verified close",
    async ({ browser, baseURL }) => {
      const f = scenario(browser, baseURL!, width, height, theme);
      try {
        const owner = await f.visit("owner");
        const path = await start(owner);
        const first = await f.visit("one"), second = await f.visit("two");
        await Promise.all([dealer(first, path, theme), dealer(second, path, theme)]);
        expect(f.state.writes).toBe(1);
        await first.getByText("Request details").click();
        await checkLayout(first, "Dealer pricing with market identifiers");
        await first.getByText("Request details").click();
        await Promise.all([priceOffer(first, chosen), priceOffer(second, better)]);
        await checkAmounts(first);
        await checkLayout(first, "Dealer simulation");
        expect(f.state.writes).toBe(1);
        expect(f.prompts).toEqual(["owner/SUBMIT_BLOB"]);
        const before = await Promise.all([dealerGeometry(first), dealerGeometry(second)]);
        if (theme === "dark") f.controls.drop = "offer";
        await Promise.all([b(first, "Sign offer").click(), b(second, "Sign offer").click()]);
        for (const [i, p] of [first, second].entries()) {
          const outcome = p.getByRole("heading", { name: "Offer recorded" });
          await expect(outcome).toBeVisible();
          await expect(outcome.locator('svg[shape-rendering="crispEdges"] rect')).toHaveCount(14);
          await expect(p.getByText("Offered payout")).toBeVisible();
          await expect(p.getByText("Last valid ledger")).toBeVisible();
          await expect(b(p, "Replace response")).toBeEnabled();
          await expect(p.getByText("Earlier authorizations", { exact: false })).toHaveCSS("text-align", "center");
          const after = await dealerGeometry(p);
          expect(Math.max(...after.map((v, j) => Math.abs(v - before[i][j])))).toBeLessThan(0.5);
        }
        expect(f.state.writes).toBe(3);
        expect(f.state.sends).toBe(0);
        await b(owner, "Refresh status").click();
        const responses = desk(owner).getByText("2 responses", { exact: true });
        await expect(responses).toBeVisible();
        await expect(b(owner, "Copy request ID")).toBeVisible();
        const snapshot = await desk(owner).getByLabel("Position snapshot").boundingBox();
        const invite = await responses.locator("..").boundingBox();
        if (width >= 1280) {
          expect(Math.abs(snapshot!.y - invite!.y)).toBeLessThan(1);
          expect(Math.abs(snapshot!.height - invite!.height)).toBeLessThan(1);
        }
        const view = await desk(owner).getByRole("link", { name: "View dealer request" }).boundingBox();
        const cancel = await b(owner, "Cancel request").boundingBox();
        expect(Math.abs(view!.y + view!.height / 2 - cancel!.y - cancel!.height / 2)).toBeLessThan(1);
        await b(owner, "Compare offers").click();
        await expect(desk(owner).getByText("2 offers", { exact: true })).toBeVisible();
        const cards = desk(owner).locator("[data-desk-card]");
        const heights = () => cards.evaluateAll(nodes => nodes.map(c => c.getBoundingClientRect().height));
        async function alignedCards() {
          if (width < 941) return;
          const [left, right] = await heights();
          expect(Math.abs(left - right)).toBeLessThan(1);
          const headings = await cards.locator("h3").evaluateAll(nodes => nodes.map(h => h.getBoundingClientRect().top));
          expect(Math.abs(headings[0] - headings[1])).toBeLessThan(1);
        }
        await alignedCards();
        await expect(desk(owner).getByRole("heading", { name: "No match" })).toHaveCount(0);
        await expect(desk(owner).getByRole("status").filter({ hasText: "Waiting for accrual" })).toBeVisible();
        await expect(desk(owner).getByText("Waiting for accrual", { exact: true })).toHaveCount(1);
        const heading = desk(owner).getByRole("heading", { name: "Comparison", exact: true });
        const ledger = desk(owner).getByRole("button", { name: /^Ledger \d+$/ });
        const comparison = desk(owner).getByLabel("Dealer comparison");
        await expect(comparison.locator("time")).toHaveCount(0);
        const titleBox = await heading.boundingBox(), ledgerBox = await ledger.boundingBox();
        expect(Math.abs(titleBox!.y + titleBox!.height / 2 - ledgerBox!.y - ledgerBox!.height / 2)).toBeLessThan(2);
        await ledger.click();
        await expect(owner.getByRole("tooltip")).toContainText("UTC");
        await owner.keyboard.press("Escape");
        for (const address of f.dealers) {
          const pending = owner.getByRole("article", { name: "Dealer " + dealerId(address) });
          await expect(pending).toContainText(/Refresh at ledger [0-9]+ or later/);
          await expect(pending.getByTitle(address)).toBeVisible();
          await expect(selectOffer(owner, address)).toHaveCount(0);
        }
        await desk(owner).getByRole("button", { name: /^Refresh at ledger/ }).first().click();
        await expect(owner.getByRole("tooltip")).toContainText("debt must also increase");
        await owner.keyboard.press("Escape");
        await checkLayout(owner, "Waiting for accrual");
        f.advance();
        await b(owner, "Refresh comparison").click();
        await expect(desk(owner).getByText("Best terms")).toHaveCount(1);
        await alignedCards();
        await expect(comparison).not.toContainText(/Selecting ends bidding|Review the exact fee before signing/);
        const offsets = await comparison.locator(":scope > dl > div").evaluateAll(rows => {
          const center = (el: Element) => {
            const box = el.getBoundingClientRect();
            return box.left + box.width / 2;
          };
          return rows.map(row => Math.abs(center(row.querySelector("dt")!) - center(row.querySelector(".amount")!)));
        });
        expect(offsets).toHaveLength(2);
        expect(Math.max(...offsets)).toBeLessThan(1);
        if (width >= 941) {
          const articles = comparison.getByRole("article");
          const badge = (await articles.getByText("Best terms").boundingBox())!;
          const address = (await articles.first().getByTitle(f.dealers[1]).boundingBox())!;
          expect(badge.x).toBeGreaterThan(address.x + address.width - 1);
          expect(Math.abs(badge.y + badge.height / 2 - address.y - address.height / 2)).toBeLessThan(1);
          for (const selector of ["dd .amount", "button.wide"]) {
            const tops = await articles.evaluateAll((nodes, sel) => nodes.map(n => n.querySelector(sel)!.getBoundingClientRect().top), selector);
            expect(Math.abs(tops[0] - tops[1])).toBeLessThan(1);
          }
          const [summaryHeight, offersHeight] = await heights();
          const details = desk(owner).getByText("Snapshot details", { exact: true });
          await details.click();
          const [expanded, fixed] = await heights();
          expect(expanded).toBeGreaterThan(summaryHeight);
          expect(fixed).toBe(offersHeight);
          await details.click();
          expect(await heights()).toEqual([summaryHeight, offersHeight]);
        }
        const top = desk(owner).getByLabel("Dealer comparison").getByRole("article").first();
        await expect(top).toHaveAccessibleName("Dealer " + dealerId(f.dealers[1]));
        await expect(top.getByTitle(f.dealers[1])).toBeVisible();
        await expect(top).toContainText("Best terms");
        await expect(top).toContainText("Est. remaining collateral");
        await expect(top).toContainText(better);
        await expect(top).toContainText("0.2751004 XLM");
        await checkLayout(owner, "Executable offers");
        await checkAmounts(owner);
        if (theme === "dark") f.controls.drop = "select";
        await selectOffer(owner, f.dealers[0]).click();
        await expect(desk(owner)).toContainText("Review close");
        await expect(desk(owner).getByRole("heading", { name: "Review close" })).toBeFocused();
        await expect(desk(owner)).toContainText("Last valid time");
        await expect(desk(owner)).toContainText(chosen);
        await expect(desk(owner)).toContainText("0.2751004 XLM");
        expect(f.state.sends).toBe(0);
        expect(f.prompts.filter(s => s.endsWith("TRANSACTION"))).toHaveLength(0);
        const selected = owner.getByRole("region", { name: "Selected offer" });
        await expect(selected.getByTitle(f.dealers[0])).toBeVisible();
        await expect(selected.getByText("Debt shares (raw)")).toBeHidden();
        await owner.getByText("Transaction details").click();
        await expect(selected.getByText("Debt shares (raw)")).toBeVisible();
        for (const label of ["Guard", "Pool", "quote nonce", "transaction hash"]) {
          await expect(selected.getByRole("button", { name: "Copy " + label, exact: true })).toBeVisible();
        }
        await checkLayout(owner, "Review original dealer authorization");
        await checkAmounts(owner);
        if (theme === "dark") {
          f.controls.drop = "submit";
          f.controls.missRead = width === 360 || width === 1440;
          f.state.loseSend = f.state.miss = true;
        }
        await b(owner, "Sign and submit close").click();
        if (theme === "dark") {
          if (width === 360 || width === 1440) {
            await expect(desk(owner).getByRole("heading", { name: "Status unknown" })).toBeVisible();
            await expect(b(owner, "Sign and submit close")).toHaveCount(0);
            await expect(desk(owner).getByText("Confirmed on Stellar Testnet")).toHaveCount(0);
            await expect(desk(owner).getByRole("link", { name: "View verified receipt" })).toHaveCount(0);
            await checkLayout(owner, "Unknown submission");
            await b(owner, "Refresh status").click();
          }
          await expect(desk(owner)).toContainText("Pending request");
          await expect(desk(owner).getByText("Confirmed on Stellar Testnet")).toHaveCount(0);
          await expect(desk(owner).getByRole("link", { name: "View verified receipt" })).toHaveCount(0);
          await checkLayout(owner, "Pending submission");
          f.state.miss = false;
          await b(owner, "Check settlement").click();
        }
        await expect(desk(owner)).toContainText("Confirmed on Stellar");
        await expect(desk(owner).getByText("Before close")).toBeVisible();
        await alignedCards();
        const initialSettlement = await heights();
        await expect(desk(owner).getByLabel("Position snapshot")).toHaveCount(0);
        await expect(desk(owner).getByLabel("Settlement summary").locator("dd").first()).toHaveText("0 USDC");
        await checkSettlementSizes(desk(owner).getByLabel("Settlement summary"));
        await expect(desk(owner).getByLabel("Dealer comparison")).toBeHidden();
        await owner.getByText("Private off-chain comparison").click();
        await expect(desk(owner).getByText("Unselected dealer balances were unchanged.")).toBeVisible();
        await expect(desk(owner).getByText(/^Only the selected dealer/)).toHaveCSS("text-align", "center");
        await expect(desk(owner).getByText(/^Unselected dealer balances/)).toHaveCSS("text-align", "center");
        await expect(owner.getByRole("article", { name: "Dealer " + dealerId(f.dealers[0]) })).toContainText("Selected");
        await expect(desk(owner).getByText("Best terms")).toHaveCount(0);
        await owner.getByText("Dealer balance observations").click();
        if (width >= 941) expect((await heights())[0]).toBe(initialSettlement[0]);
        const observations = desk(owner).locator("details").filter({ hasText: "Dealer balance observations" });
        await expect(observations.getByText("Selected", { exact: true }).locator("..").getByTitle(f.dealers[0])).toBeVisible();
        await expect(observations.getByText("Unchanged", { exact: true }).locator("..").getByTitle(f.dealers[1])).toBeVisible();
        await expect(desk(owner)).toContainText("200.0000001 USDC");
        await expect(desk(owner).getByRole("link", { name: "View verified receipt" }))
          .toHaveAttribute("href", "/receipt/" + f.state.saved!.txHash);
        expect(f.state.sends).toBe(1);
        expect(f.state.writes).toBe(7);
        expect(f.prompts.filter(s => s.endsWith("TRANSACTION"))).toEqual(["owner/SUBMIT_TRANSACTION"]);
        expect(f.prompts.filter(s => s.endsWith("AUTH_ENTRY")).sort()).toEqual(["one/SUBMIT_AUTH_ENTRY", "two/SUBMIT_AUTH_ENTRY"]);
        await checkLayout(owner, "Immediate comparison");
        await checkAmounts(owner);
        await first.reload();
        await expect(first.locator("main [role=status]")).toHaveText("Closed");
        // Production inlines the ::selection selector and --selection color.
        // Keep checking the entire HTML, including serialized server data.
        const visitor = (await first.content()).replace(/::selection(?=\s*\{)|--selection(?=[:)])/g, "");
        for (const secret of [...limits, f.dealers[0], f.dealers[1], chosen, better, "selection", "signedEntry"])
          expect(visitor.includes(secret)).toBe(false);
        const fresh = await f.visit("owner");
        await fresh.goto(path);
        await connect(fresh);
        await b(fresh, "Recover request").click();
        await expect(desk(fresh)).toContainText("Settled request");
        expect(f.state.writes).toBe(8);
        expect(f.state.sends).toBe(1);
        await fresh.getByText("Review comparison export").click();
        await b(fresh, "Prepare draft").click();
        await expect(desk(fresh).getByRole("alert")).toContainText("opens after ledger");
        f.state.input.ledger += 181;
        await b(fresh, "Prepare draft").click();
        await expect(desk(fresh)).toContainText("Download reviewed draft");
        const draft = await desk(fresh).locator("pre").textContent();
        for (const secret of [...limits, "maxPayout", "maxFee", f.dealers[1], "signedEntry"]) expect(draft!.includes(secret)).toBe(false);
        await checkLayout(fresh, "Reviewed evidence draft");
        expect(f.state.writes).toBe(8);
      } finally { await f.finish(); }
    });
}

for (const [width, height, theme, observation] of [[1440, 900, "light", "mismatch"], [390, 844, "dark", "unavailable"]] as const)
  test("reload preserves settlement and receipt with balance check " + observation, async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, width, height, theme, 1);
    try {
      const owner = await f.visit("owner"), path = await start(owner);
      const d = await f.visit("one");
      await dealer(d, path, theme);
      await priceOffer(d, chosen);
      await b(d, "Sign offer").click();
      await expect(d.locator("main")).toContainText("Offer recorded");
      f.advance();
      await b(owner, "Compare offers").click();
      await selectOffer(owner, f.dealers[0]).click();
      f.state.miss = true;
      await b(owner, "Sign and submit close").click();
      await expect(desk(owner)).toContainText("Pending request");
      await owner.reload();
      await connect(owner);
      const read = f.net.after;
      f.net.after = async (...args) => {
        if (observation === "unavailable") throw new Error("Offline");
        const after = await read(...args);
        after.ledger++;
        after.borrower!.xlm = String(BigInt(after.borrower!.xlm) + UNIT);
        return after;
      };
      f.state.miss = false;
      await b(owner, "Check settlement").click();
      await expect(desk(owner)).toContainText("Settled request");
      await owner.reload();
      await connect(owner);
      await expect(desk(owner)).toContainText("Confirmed on Stellar Testnet");
      await expect(desk(owner).getByRole("link", { name: "View verified receipt" }))
        .toHaveAttribute("href", "/receipt/" + f.state.record!.txHash);
      await desk(owner).getByText("Dealer balance observations").press("Enter");
      const note = desk(owner).getByText(/^Before at ledger/);
      await expect(note).toBeVisible();
      if (observation === "mismatch")
        await expect(note).toContainText(`After at ledger ${f.state.record!.ledger + 1}. Later balances differ`);
      else {
        await expect(note).toContainText("Balance check unavailable.");
        await expect(note).not.toContainText("After at ledger");
      }
      await expect(desk(owner)).not.toContainText(/Unchanged|Pending request|Sign and submit close/);
      await checkLayout(owner, "Reloaded settlement");
      expect(f.state.sends).toBe(1);
      expect(f.state.saves).toBe(1);
      expect(f.prompts.filter(s => s.endsWith("TRANSACTION"))).toEqual(["owner/SUBMIT_TRANSACTION"]);
    } finally { await f.finish(); }
  });

test("real loopback message endpoint with adapter fixture, rejection, wrong signature and no login", async ({ browser, baseURL }) => {
  const f = scenario(browser, baseURL!, 390, 844, "light");
  try {
    const owner = await f.visit("owner");
    await owner.goto("/wallet-check");
    await connect(owner);
    f.controls.reject = "owner";
    await b(owner, "Sign check message").click();
    await expect(owner.locator("main").getByRole("alert")).toContainText("declined");
    f.controls.reject = "";
    f.controls.wrong = "owner";
    await b(owner, "Sign check message").click();
    await expect(owner.locator("main").getByRole("alert")).toContainText("expected message signature");
    f.controls.wrong = "";
    await b(owner, "Sign check message").click();
    await expect(owner.locator("main")).toContainText("SEP-53 signature verified");
    await checkLayout(owner, "Isolated compatibility check");
    expect(f.prompts).toEqual(Array(3).fill("owner/SUBMIT_BLOB"));
    expect(f.actions).toEqual([]);
    expect((await owner.context().cookies()).some(c => c.name.startsWith("cq_exit_"))).toBe(false);
    expect(f.state.writes + f.state.rpc + f.state.sends).toBe(0);
  } finally { await f.finish(); }
});

test("ineligible funding, decline, over-budget replacement, no match and owner recovery from pasted link", async ({ browser, baseURL }) => {
  const f = scenario(browser, baseURL!, 360, 800, "dark");
  try {
    const p = await f.visit("owner");
    const path = await start(p);
    const d = await f.visit("one");
    f.state.accounts[f.dealers[0]].spendable = "1";
    await d.goto(path);
    await connect(d);
    await expect(d.locator("main").getByRole("alert")).toContainText("Insufficient USDC balance");
    await expect(d.locator("main input")).toHaveCount(0);
    f.state.accounts[f.dealers[0]].spendable = "2000000000";
    await b(d, "Refresh balance").click();
    await b(d, "Decline").click();
    await checkLayout(d, "Decline prompt");
    expect(f.state.writes).toBe(1);
    f.controls.reject = "one";
    await b(d, "Sign decline").click();
    await expect(d.locator("main").getByRole("alert")).toContainText("declined");
    expect(f.state.writes).toBe(1);
    f.controls.reject = "";
    await b(d, "Sign decline").click();
    await expect(d.locator("main")).toContainText("Decline recorded");
    expect(f.state.writes).toBe(2);
    await b(p, "Refresh status").click();
    await expect(desk(p).getByText("1 response", { exact: true })).toBeVisible();
    await expect(b(p, "Compare offers")).toHaveClass(/primary/);
    await b(p, "Compare offers").click();
    await expect(desk(p)).toContainText("declined");
    await expect(desk(p).getByText("0 offers", { exact: true })).toBeVisible();
    await expect(b(p, "Copy dealer link")).toHaveClass(/primary/);
    await expect(desk(p)).not.toContainText("No match");
    await b(d, "Replace response").click();
    await d.getByLabel("Collateral payout to you").fill("450.0");
    await expect(b(d, "Payout too high")).toBeDisabled();
    await priceOffer(d, "360.9999999");
    await b(d, "Sign offer").click();
    await expect(d.locator("main")).toContainText("Offer recorded");
    await expect(d.locator("main")).not.toContainText("budget");
    f.advance();
    await b(p, "Refresh comparison").click();
    await expect(desk(p)).toContainText("No match");
    await expect(desk(p)).toContainText("over budget");
    await expect(desk(p)).toContainText("360.9999999");
    await expect(desk(p).getByRole("button", { name: /Select offer/ })).toHaveCount(0);
    await b(p, "Cancel request").click();
    await b(p, "Confirm cancellation").click();
    await expect(desk(p)).toContainText("Cancelled request");
    const fresh = await f.visit("owner");
    await fresh.goto("/#quote-desk");
    await connect(fresh);
    await fresh.getByText("Recover a request").click();
    await fresh.getByLabel("Request ID or dealer link").fill(baseURL + path);
    await b(fresh, "Sign recovery message").click();
    await expect(desk(fresh)).toContainText("Cancelled request");
    expect(f.state.writes).toBe(5);
    expect(f.state.sends).toBe(0);
    expect(f.prompts.filter(s => s.endsWith("TRANSACTION"))).toHaveLength(0);
  } finally { await f.finish(); }
});

test("wrong, switched and rejected dealer signer cannot persist a response", async ({ browser, baseURL }) => {
  const f = scenario(browser, baseURL!, 1280, 800, "light");
  try {
    const owner = await f.visit("owner");
    const path = await start(owner);
    const d = await f.visit("one");
    await dealer(d, path, "light");
    await priceOffer(d, chosen);
    f.controls.reject = "one";
    await b(d, "Sign offer").click();
    await expect(d.locator("main").getByRole("alert")).toContainText("declined");
    f.controls.reject = "";
    f.controls.wrong = "one";
    await b(d, "Sign offer").click();
    await expect(d.locator("main").getByRole("alert")).toContainText(/invalid|signature/i);
    f.controls.wrong = "";
    f.controls.change = "one";
    await b(d, "Sign offer").click();
    await expect(d.locator("main").getByRole("alert")).toContainText("account changed");
    await expect(d.locator("main input")).toHaveCount(0);
    expect(f.actions.filter(a => a === "offer")).toHaveLength(0);
    expect(f.state.writes).toBe(1);
  } finally { await f.finish(); }
});

for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"])
  for (const market of [v2, v21]) test(width + "px " + theme + " " + market.name +
    " restores a confirmed pre-send refusal and starts a fresh V2.1 RFQ",
  async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, width, height, theme, 2, market);
    try {
      const owner = await f.visit("owner");
      let path: string;
      if (market === v2) {
        const prior = f.legacyRequest({ maxPayout: "3451234567", repaymentCap: "1320500019",
          maxFee: "20135791", expiresAt: f.state.time + 600 });
        expect(await prior.seed()).toBe(true);
        const [name, value] = prior.cookie.split("=");
        await owner.context().addCookies([{ name, value, domain: new URL(baseURL!).hostname,
          path: "/api/requests", httpOnly: true, sameSite: "Lax" }]);
        await owner.goto("/#quote-desk");
        await connect(owner);
        path = "/request/" + prior.challenge.id;
        await expect(desk(owner).getByRole("link", { name: "View dealer request" })).toHaveAttribute("href", path);
        expect(f.actions).not.toContain("challenge");
      } else {
        path = await start(owner);
      }
      const d = await f.visit("one");
      await dealer(d, path, theme);
      await priceOffer(d, chosen);
      const offer = d.waitForRequest(r => r.method() === "POST" && r.postDataJSON()?.action === "offer");
      await b(d, "Sign offer").click();
      await expect(d.locator("main")).toContainText("Offer recorded");
      const prior = (await offer).postDataJSON();
      f.advance();
      await b(owner, "Compare offers").click();
      await selectOffer(owner, f.dealers[0]).click();
      await expect(desk(owner)).toContainText("Review close");
      const hash = (await f.makeStore().read(path.split("/").at(-1)!))!.record.book!.selection!.txHash;
      f.state.beforeSwap = async () => { f.state.enabled = false; };
      f.controls.drop = "submit";
      await b(owner, "Sign and submit close").click();
      for (let i = 0; i < 2; i++) {
        if (i) await b(owner, "Refresh status").click();
        await expect(desk(owner).getByRole("heading", { name: "Not submitted" })).toBeVisible();
        await expect(desk(owner)).toContainText("Submission is disabled.");
        await expect(desk(owner).getByTitle(hash)).toBeVisible();
        await expect(desk(owner)).not.toContainText(/Pending request|Sign and submit|Check settlement|fee may have been charged/);
      }
      await checkLayout(owner, "Not submitted");
      f.state.beforeSwap = undefined;
      f.state.enabled = true;
      await owner.reload();
      await connect(owner);
      await expect(desk(owner).getByRole("heading", { name: "Not submitted" })).toBeVisible();
      await expect(desk(owner).getByTitle(hash)).toBeVisible();
      const other = market === v2 ? v21 : v2;
      f.state.alternative = { ...f.state.input, market: other, status: other.allowedStatus, positionHash: "b".repeat(64) };
      const current = market === v21 ? f.state.input : f.state.alternative;
      current.walletUsdc = 1n;
      await b(owner, "Review current position").click();
      await expect(desk(owner)).toContainText("Unsupported position");
      await expect(b(owner, "Request quotes")).toHaveCount(0);
      current.walletUsdc = 0n;
      await b(owner, "Refresh position").click();
      await expect(owner.getByLabel("Maximum collateral payout")).toHaveValue("");
      await expect(owner.getByLabel("Repayment cap")).toHaveValue("");
      await expect(owner.getByLabel("Maximum gross network fee")).toHaveValue("");
      const expiry = owner.getByRole("combobox", { name: "Request expiry" });
      await expect(expiry).toHaveText("Expiry: 10 min");
      await expiry.press("End");
      await expiry.press("Escape");
      await expect(expiry).toHaveText("Expiry: 10 min");
      await expect(owner.getByRole("combobox", { name: "Blend pool" })).toHaveCount(0);
      await expect(desk(owner)).toContainText("Dealer funds repayment");
      await expect(desk(owner).getByText("Blend V2", { exact: true })).toHaveCount(0);
      const details = desk(owner).locator("details").filter({ hasText: "Position details" });
      await details.locator("summary").click();
      await expect(details.getByText("Blend V2.1", { exact: true })).toBeVisible();
      for (const [name, id] of [["Pool", v21.pool], ["Guard", v21.guard]]) {
        const contract = details.locator('dt:text-is("' + name + '") + dd code');
        await expect(contract).toBeVisible();
        await expect(contract).toHaveText(id);
      }
      expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await details.locator("summary").click();
      const freshPath = await requestQuotes(owner);
      expect(freshPath).not.toBe(path);
      const id = freshPath.split("/").at(-1)!;
      const stored = (await f.makeStore().read(id))!.record;
      expect(stored.snapshot).toMatchObject({ guard: v21.guard, pool: v21.pool,
        positionHash: current.positionHash });
      expect(stored.book).toBeUndefined();
      const replay = await f.api.dealer(f.req(prior, "", "/api/dealer/" + id), id);
      expect(replay.status).toBe(403);
      expect((await f.makeStore().read(id))!.record.book).toBeUndefined();
      expect(f.state.sends).toBe(0);
      expect(f.actions.filter(a => a === "submit")).toHaveLength(1);
      expect(f.prompts.filter(s => s.endsWith("TRANSACTION"))).toHaveLength(1);
    } finally { await f.finish(); }
  });

test("a raised fee needs a new review, switched borrower cannot submit, cancellation wins before signing",
  async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, 390, 844, "light");
    try {
      const owner = await f.visit("owner");
      const path = await start(owner);
      const d = await f.visit("one");
      await dealer(d, path, "light");
      await priceOffer(d, chosen);
      await b(d, "Sign offer").click();
      await expect(d.locator("main")).toContainText("Offer recorded");
      f.advance();
      await b(owner, "Compare offers").click();
      await selectOffer(owner, f.dealers[0]).click();
      await expect(desk(owner)).toContainText("0.2751004 XLM");
      f.state.fee = 2750005;
      await b(owner, "Sign and submit close").click();
      await expect(desk(owner).getByRole("alert")).toContainText(/Recheck selected offer.*hash/);
      expect(f.prompts.filter(s => s.endsWith("TRANSACTION"))).toHaveLength(0);
      await b(owner, "Recheck selected offer").click();
      await expect(desk(owner)).toContainText("0.3026009 XLM");
      f.controls.change = "owner";
      await b(owner, "Sign and submit close").click();
      await expect(desk(owner).getByRole("alert")).toContainText("account changed");
      expect(f.actions.filter(a => a === "submit")).toHaveLength(0);
      f.controls.change = "";
      await owner.reload();
      await expect(desk(owner).getByRole("button", { name: "Connect Wallet" })).toBeEnabled();
      await owner.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await expect(owner.locator("header .connect")).toBeInViewport();
      await connect(owner);
      await expect(desk(owner)).toContainText("Review close");
      await b(owner, "Cancel request").click();
      await expect(desk(owner)).toContainText("can’t revoke");
      await b(owner, "Confirm cancellation").click();
      await expect(desk(owner)).toContainText("Cancelled request");
      expect(f.state.sends).toBe(0);
    } finally { await f.finish(); }
  });

for (const [width, height, theme] of [[1440, 900, "light"], [941, 800, "dark"], [390, 844, "dark"], [320, 800, "light"]] as const)
  test(width + "px 25.2 / 25 XLM: Ready to close becomes Best terms without moving cards or choosing",
    async ({ browser, baseURL }) => {
      const f = scenario(browser, baseURL!, width, height, theme);
      try {
        f.state.enabled = false;
        f.state.input.debtShares = 90_909_090n;
        f.state.input.collateralShares = 268_000_000n;
        const owner = await f.visit("owner");
        await owner.clock.install({ time: new Date(f.state.time * 1000) });
        const path = await start(owner, { payout: "25.2", cap: "10.05", fee: "0.5", minutes: 15 });
        for (const [actor, payout] of [["one", "25.2"], ["two", "25"]] as const) {
          const d = await f.visit(actor);
          await dealer(d, path, theme);
          await priceOffer(d, payout);
          await b(d, "Sign offer").click();
          await expect(d.locator("main")).toContainText("Offer recorded");
          if (actor === "one") f.advance();
        }
        await b(owner, "Compare offers").click();
        const region = desk(owner).getByLabel("Dealer comparison");
        const [first, second] = f.dealers.map(address => region.getByRole("article", { name: "Dealer " + dealerId(address) }));
        await expect(second).toContainText("Waiting for accrual");
        await expect(first).toContainText("25.2000000 XLM");
        await expect(first).toContainText("Ready to close");
        await expect(region).not.toContainText("Best terms");
        await expect(selectOffer(owner, f.dealers[1])).toHaveCount(0);
        const geometry = () => region.getByRole("article").evaluateAll(cards => {
          function box(element: Element) {
            const { left, top, width, height } = element.getBoundingClientRect();
            return [left + scrollX, top + scrollY, width, height];
          }
          return [cards.map(card => [card.getAttribute("aria-label"), ...box(card)]),
            box(cards[0].querySelector("button.wide")!)];
        });
        await owner.evaluate(() => document.fonts.ready);
        const before = await geometry();
        const ready = selectOffer(owner, f.dealers[0]);
        await ready.focus();
        const prompts = [...f.prompts], writes = f.state.writes;
        f.advance();
        await owner.clock.fastForward(7000);
        await expect(second).toContainText("25.0000000 XLM");
        await expect(second).toContainText("Best terms");
        await expect(region.getByText("Best terms")).toHaveCount(1);
        await expect(region).not.toContainText(/Ready to close|Waiting for accrual/);
        await expect(ready).toBeFocused();
        expect(await geometry()).toEqual(before);
        await checkLayout(owner, "Auto-refreshed comparison");
        const compares = () => f.actions.filter(a => a === "compare").length;
        expect(compares()).toBe(2);
        await owner.clock.fastForward(14000);
        expect(compares()).toBe(2);
        expect(f.actions).not.toContain("select");
        expect(f.prompts).toEqual(prompts);
        expect(f.state.writes).toBe(writes);
        expect(f.state.sends).toBe(0);
      } finally { await f.finish(); }
    });

for (const [width, theme] of [[1440, "light"], [390, "dark"]] as const)
  test(width + "px Best terms accounts for each wallet fee without reducing Blend collateral",
    async ({ browser, baseURL }) => {
      const f = scenario(browser, baseURL!, width, 900, theme);
      try {
        f.state.enabled = false;
        f.state.input.debtShares = 90_909_090n;
        f.state.input.collateralShares = 55n * UNIT;
        f.state.input.collateral.data.b_rate = RATE;
        // Including the V2.1 CPU reserve, 10% margin and inclusion bid, these total 0.14 and 0.05 XLM.
        f.state.dealerFees.set(f.dealers[0], 1_271_815);
        f.state.dealerFees.set(f.dealers[1], 453_633);
        const owner = await f.visit("owner");
        const path = await start(owner, { payout: "25.01", cap: "10.05", fee: "0.5" });
        for (const [actor, payout] of [["one", "25"], ["two", "25.01"]] as const) {
          const d = await f.visit(actor);
          await dealer(d, path, theme);
          await priceOffer(d, payout);
          await b(d, "Sign offer").click();
          await expect(d.locator("main")).toContainText("Offer recorded");
        }
        f.advance();
        await b(owner, "Compare offers").click();
        const region = desk(owner).getByLabel("Dealer comparison");
        const [a, best] = f.dealers.map(address => region.getByRole("article", { name: "Dealer " + dealerId(address) }));
        await expect(a).toContainText("30.0000000 XLM");
        await expect(a).toContainText("0.1400000 XLM");
        await expect(best).toContainText("29.9900000 XLM");
        await expect(best).toContainText("0.0500000 XLM");
        await expect(best).toContainText("Best terms");
        await expect(region.getByText("Best terms")).toHaveCount(1);
        await b(owner, "How offers are ranked").press("Enter");
        await expect(owner.getByRole("tooltip")).toContainText("Your wallet pays the fee");
        await owner.keyboard.press("Escape");
        await checkLayout(owner, "Net XLM comparison");
        expect(f.actions).not.toContain("select");
        expect(f.state.sends).toBe(0);
      } finally { await f.finish(); }
    });

test("two ready offers wait for a third check, survive an outage and stop polling at offer expiry",
  async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, 1280, 800, "dark", 3);
    try {
      const owner = await f.visit("owner");
      await owner.clock.install({ time: new Date(f.state.time * 1000) });
      const path = await start(owner);
      for (const [actor, payout] of [["one", chosen], ["two", better], ["three", "319"]] as const) {
        const d = await f.visit(actor);
        await dealer(d, path, "dark");
        await priceOffer(d, payout);
        await b(d, "Sign offer").click();
        await expect(d.locator("main")).toContainText("Offer recorded");
        if (actor === "two") f.advance();
      }
      await b(owner, "Compare offers").click();
      const region = desk(owner).getByLabel("Dealer comparison");
      await expect(region).toContainText("Waiting for accrual");
      await expect(region.getByRole("button", { name: /^Select offer/ })).toHaveCount(2);
      await expect(region).not.toContainText("Best terms");
      const lost = owner.waitForEvent("requestfailed", r => r.postDataJSON()?.action === "compare");
      f.controls.drop = "compare";
      await owner.clock.fastForward(6000);
      await lost;
      await expect(region).toContainText("Waiting for accrual");
      await expect(selectOffer(owner, f.dealers[0])).toBeEnabled();
      await expect(desk(owner).getByRole("alert")).toHaveCount(0);
      f.state.input.ledger += 200;
      await owner.clock.fastForward(6000);
      await expect(region.getByText("expired", { exact: true })).toHaveCount(3);
      await expect(region.getByRole("button", { name: /^Select offer/ })).toHaveCount(0);
      await owner.clock.fastForward(16000);
      expect(f.actions.filter(a => a === "compare")).toHaveLength(3);
      expect(f.state.sends).toBe(0);
    } finally { await f.finish(); }
  });

test("an outstanding accrual check cannot take over a manual selection or trigger another action",
  async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, 1280, 800, "light");
    try {
      f.state.enabled = false;
      const owner = await f.visit("owner");
      await owner.clock.install({ time: new Date(f.state.time * 1000) });
      const path = await start(owner);
      for (const [actor, payout] of [["one", chosen], ["two", better]] as const) {
        const d = await f.visit(actor);
        await dealer(d, path, "light");
        await priceOffer(d, payout);
        await b(d, "Sign offer").click();
        await expect(d.locator("main")).toContainText("Offer recorded");
        if (actor === "one") f.advance();
      }
      await b(owner, "Compare offers").click();
      await expect(desk(owner)).toContainText("Ready to close");
      let held = 0;
      const release = Promise.withResolvers<void>();
      await owner.route("**/api/requests", async route => {
        if (route.request().postDataJSON()?.action !== "compare") return route.fallback();
        held++;
        await release.promise;
        await route.abort().catch(() => {});
      });
      await owner.clock.fastForward(6000);
      await expect.poll(() => held).toBe(1);
      await owner.clock.fastForward(6000);
      await expect(selectOffer(owner, f.dealers[0])).toBeEnabled();
      await selectOffer(owner, f.dealers[0]).click();
      await expect(desk(owner)).toContainText("Review close");
      release.resolve();
      await owner.clock.fastForward(7000);
      await expect(desk(owner)).toContainText("Review close");
      expect(held).toBe(1);
      expect(f.actions.filter(a => a === "select")).toHaveLength(1);
      expect(f.state.sends).toBe(0);
    } finally { await f.finish(); }
  });

test("stale comparison loses its ranking and selection until refreshed, disabled preview never asks to submit",
  async ({ browser, baseURL }) => {
    const f = scenario(browser, baseURL!, 360, 800, "dark");
    try {
      f.state.enabled = false;
      const owner = await f.visit("owner");
      await owner.clock.install({ time: new Date(f.state.time * 1000) });
      const path = await start(owner);
      const d = await f.visit("one");
      await dealer(d, path, "dark");
      await priceOffer(d, chosen);
      await b(d, "Sign offer").click();
      await expect(d.locator("main")).toContainText("Offer recorded");
      f.advance();
      await b(owner, "Compare offers").click();
      await expect(selectOffer(owner, f.dealers[0])).toBeEnabled();
      await expect(desk(owner).getByLabel("Dealer comparison")).toContainText(capacity);
      await expect(desk(owner).getByLabel("Dealer comparison")).toContainText("Ready to close");
      await expect(desk(owner).getByText("Best terms")).toHaveCount(0);
      await owner.clock.fastForward(41000);
      await expect(desk(owner)).toContainText("Refresh the comparison to check current funding and fees");
      await expect(desk(owner).getByText("Ready to close")).toHaveCount(0);
      await expect(desk(owner).getByText("Best terms")).toHaveCount(0);
      await expect(selectOffer(owner, f.dealers[0])).toHaveCount(0);
      expect(f.state.writes).toBe(2);
      f.advance(40);
      await b(owner, "Refresh comparison").click();
      await selectOffer(owner, f.dealers[0]).click();
      await expect(desk(owner)).toContainText("Live settlement is disabled on this preview");
      await expect(b(owner, "Sign and submit close")).toHaveCount(0);
      expect(f.prompts.filter(s => s.endsWith("TRANSACTION"))).toHaveLength(0);
      expect(f.state.sends).toBe(0);
      expect(f.state.writes).toBe(3);
      await owner.clock.fastForward(600000);
      await expect(desk(owner)).toContainText("Expired request");
      await expect(b(owner, "Recheck selected offer")).toHaveCount(0);
      expect(f.state.writes).toBe(3);
    } finally { await f.finish(); }
  });
