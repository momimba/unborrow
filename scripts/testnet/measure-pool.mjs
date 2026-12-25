// Opt-in real Testnet settlement on loopback only. No traces, media, storage
// exports, cookie values, request bodies or raw RPC diagnostics in the output.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkReceipt } from "../../tests/receipt-ui.ts";
import { amount, RPC_URL } from "../../lib/terms.ts";
import { verifyClose, verifyOffers } from "./competition.ts";
import { observeStages, stageDurations } from "./timing.ts";

const [mode, dealer] = process.argv.slice(2);
assert(["warm", "recover", "cold"].includes(mode) && ["A", "B"].includes(dealer),
  "Use measure:pool -- warm|recover|cold A|B on a local Testnet preview.");
const warm = mode !== "cold";
const baseURL = "http://127.0.0.1:" + (warm ? "3118" : "3119");
const api = baseURL + "/api/sandbox";
const actions = [];
const reads = [];
const pairs = [];
const ids = [];
const secret = /\bS[A-Z2-7]{55}\b|"(?:borrowerKey|dealerKeys|secret|privateKey|secretKey|tokenHash|idempotency|seed)"\s*:/i;
let sensitive = false, writes = 0, pageErrors = 0, sends = 0;
let displayedLimit, confirmedLimit;
const failedReads = [];
const outcomes = [];
const browser = await chromium.launch({ args: ["--disable-breakpad", "--disable-crash-reporter"] });
const context = await browser.newContext({ baseURL, serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
const signedOut = await browser.newContext({ baseURL, serviceWorkers: "block" });
const page = await context.newPage();
const post = (r) => r.method() === "POST" && r.url().startsWith(baseURL + "/api/");
const watch = text => { if (secret.test(text)) sensitive = true; };
const stages = async () => stageDurations(await page.evaluate(() => Reflect.get(window, "sandboxStages")));
const browserWrites = async () => page.evaluate(() => Reflect.get(window, "writes") + localStorage.length + sessionStorage.length);
async function get(path) {
  const response = await signedOut.request.get(path, { maxRedirects: 0 });
  assert.equal(response.status(), 200);
  const text = await response.text();
  watch(text);
  return JSON.parse(text);
}
async function inspectLayout() {
  for (const width of [1440, 1280, 390, 360]) {
    await page.setViewportSize({ width, height: width > 400 ? 900 : 844 });
    assert(await page.evaluate(async () => {
      await document.fonts.ready;
      const root = document.documentElement;
      return root.scrollWidth === root.clientWidth &&
        [...document.querySelectorAll("main button, main .amount, main [role=group] code")].every(el => {
          const box = el.getBoundingClientRect();
          return !box.width || (box.left >= -1 && box.right <= root.clientWidth + 1 &&
            el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1);
        });
    }), "Overflow at " + width);
  }
}
try {
  await context.addInitScript(observeStages);
  await context.addInitScript(() => {
    let count = 0;
    Object.defineProperty(window, "writes", { get: () => count });
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (...args) { count++; return set.apply(this, args); };
  });
  page.on("pageerror", () => { pageErrors++; });
  context.on("console", msg => watch(msg.text()));
  context.on("request", r => {
    watch(r.url());
    watch(r.postData() || "");
    if (r.url().startsWith(RPC_URL) && r.postDataJSON()?.method === "sendTransaction") sends++;
    if (!post(r)) return;
    const { action } = r.postDataJSON();
    if (r.url() === api && action === "confirm") confirmedLimit = r.postDataJSON().approvedFee;
    actions.push(action ?? "draft");
    if (action === "sign") ids.push(new URL(r.url()).pathname);
  });
  context.on("response", r => {
    // The worker exits immediately after checking its receipt. Read that
    // public GET independently below, including in a cookie-free browser.
    if (!post(r.request())) return;
    reads.push((async () => {
      const text = await r.text();
      watch(text);
      if (r.url() === api && r.ok()) {
        const value = JSON.parse(text);
        outcomes.push(value.kind === "offers" ? {
          ledger: value.comparison.ledger, chosen: !!value.choice,
          issues: value.comparison.offers.map(o => o.issue ?? "ok"),
        } : value.issue ?? value.kind);
        if (value.kind === "offers") pairs.push(value.quotes);
      }
    })().catch(() => { failedReads.push([new URL(r.url()).pathname, r.status(), r.request().method()]); }));
  });
  let firstPair, droppedHash;
  if (mode === "recover") {
    await context.route(api, async route => {
      const r = route.request();
      const action = post(r) && r.postDataJSON().action;
      if ((action === "reserve" && !firstPair) || (action === "confirm" && !droppedHash)) {
        const response = await route.fetch({ maxRetries: 0 });
        const text = await response.text();
        watch(text);
        const value = JSON.parse(text);
        if (action === "reserve") firstPair = value.quotes;
        else if (value.hash) droppedHash = value.hash;
        else return route.fulfill({ response });
        await route.abort("connectionreset");
      } else await route.continue();
    });
  }

  await page.goto("/sandbox");
  const button = name => page.getByRole("button", { name, exact: true });
  const confirm = button("Confirm settlement");
  const offers = page.getByRole("group", { name: "Dealer offers" });
  const selected = offers.getByRole("button", { name: new RegExp("Dealer " + dealer + " ") });
  const review = async () => {
    await page.locator("main [data-step=review], main [data-step=failed]").waitFor({ timeout: 180_000 });
    assert(await offers.isVisible(), "No live offers");
    assert.equal(await offers.getByRole("button", { disabled: false }).count(), 2);
    assert(await confirm.isDisabled());
    await Promise.all(reads);
  };
  const select = async () => {
    await selected.click();
    await page.waitForFunction(() => {
      const state = document.querySelector("main [data-step=review]");
      return state?.querySelector("[aria-pressed=true], [role=alert]") || document.querySelector("main [data-step=failed]");
    }, null, { timeout: 45_000 });
    assert.equal(await selected.getAttribute("aria-pressed"), "true");
    assert(await confirm.isEnabled());
  };
  await button("Get quotes").click();
  await review();
  const firstView = await stages();
  const preparation = firstView.totalPreparation;
  assert(preparation > 0);
  assert.equal(warm, pairs.length > 0, "Unexpected fallback or pool configuration");
  const pair = warm ? pairs[0] : await Promise.all(ids.map(async path => (await get(path)).quote));
  assert.equal(pair.length, 2);
  assert(pair.every(q => !!q.sandbox.warm === warm && q.state === "DEALER_SIGNED" && !q.pendingHash));
  const ordered = pair.slice().sort((a, b) => Number(b.terms.payout) - Number(a.terms.payout));
  if (warm) {
    const cookies = await context.cookies(api);
    assert(cookies.some(c => c.name === "cq_sandbox" && c.httpOnly && c.sameSite === "Lax" && c.path === "/api/sandbox"));
    assert(!(await context.cookies(baseURL + "/sandbox")).some(c => c.name === "cq_sandbox"));
    assert(!actions.some(a => ["fund", "faucet", "sign", "prepare"].includes(a)) && !sends);
  }
  if (mode === "recover") {
    assert(firstPair && firstPair.every((q, i) => q.id === pair[i].id && q.signedEntry === pair[i].signedEntry));
    await select();
    writes += await browserWrites();
    await page.reload();
    await review();
    assert(pairs.length >= 3 && pairs.every(item => item.every((q, i) =>
      q.id === pair[i].id && q.signedEntry === pair[i].signedEntry)));
  }
  await inspectLayout();
  const offered = await verifyOffers(...ordered);
  console.log(JSON.stringify({ mode, dealer, preparation, offered }));
  await select();
  assert(!actions.includes("confirm"));
  const displayed = await page.locator('dl[aria-label="Quote terms"] > div, [aria-pressed=true] > span')
    .filter({ hasText: /^Max(imum)? fee debit/ }).locator(".digits").innerText();
  assert.match(displayed, /^[0-9]+\.[0-9]{7}$/);
  displayedLimit = String(BigInt(displayed.replace(".", "")));
  await confirm.click();
  await page.locator(["done", "failed", "review", "pending", "unavailable", "rejected", "tx-failed"]
    .map(step => "main [data-step=" + step + "]").join(",")).waitFor({ timeout: 130_000 });
  assert.equal(await page.locator("main [data-step]").getAttribute("data-step"), "done");
  const after = await stages();
  const ms = mode === "recover" ? {
    ...after, quotePreparation: firstView.quotePreparation, totalPreparation: preparation,
    resumeToOffers: after.totalPreparation, includingComparison: undefined,
  } : after;
  assert(ms.totalConfirmation > 0);
  await inspectLayout();
  const hash = new URL(page.url()).searchParams.get("tx");
  assert.match(hash, /^[a-f0-9]{64}$/);
  if (mode === "recover") assert(droppedHash === hash && actions.includes("status"));
  assert.equal(actions.filter(a => a === "confirm").length, 1);
  if (warm) assert.equal(sends, 0);
  const [winner, loser] = await Promise.all([dealer === "B" ? 1 : 0, dealer === "B" ? 0 : 1].map(async i => {
    const { quote } = await get("/api/quotes/" + ordered[i].id);
    assert(quote.signedEntry === ordered[i].signedEntry);
    return quote;
  }));
  const proof = await verifyClose(winner, loser);
  if (warm) assert.equal(confirmedLimit, displayedLimit);
  assert(BigInt(proof.bid) <= BigInt(displayedLimit));
  for (const suffix of ["", "?source=saved_archive"]) {
    const r = await get("/api/receipts/" + hash + suffix);
    assert(r.txHash === hash && r.terms.dealer === winner.terms.dealer && r.quoteHash === winner.proof.quoteHash &&
      r.residualShares === "0" && r.residualDebt === "0" && r.payout === winner.terms.payout &&
      r.verificationSource === (suffix ? "saved_archive" : "live_rpc"));
  }
  const cleanPage = await signedOut.newPage();
  await cleanPage.goto("/receipt/" + hash);
  await checkReceipt(cleanPage, { fee: winner.proof.fee, remaining: winner.proof.collateral.remaining });
  assert.equal((await signedOut.cookies()).length, 0);
  writes += await browserWrites();
  await page.reload();
  await page.locator("main [data-step=restored]").waitFor();
  writes += await browserWrites();
  await Promise.all(reads);
  assert.equal(writes + pageErrors + failedReads.length, 0);
  assert(!sensitive);
  console.log(JSON.stringify({ mode, dealer, ms, hash, actions, sends, writes, pageErrors,
    approvedMaximum: amount(displayedLimit), signedBid: amount(proof.bid), initialDebit: amount(proof.networkFee.debitStroops),
    feeRefund: amount(proof.networkFee.refundStroops), rent: amount(proof.networkFee.rentStroops),
    ledger: winner.proof.ledger, signedLedger: winner.signedAt.ledger, reviewLedger: winner.before.ledger,
    borrower: winner.terms.borrower, loan: winner.sandbox.before.loan.txHash, payout: amount(winner.terms.payout),
    spend: amount(winner.proof.debtSpent), refund: amount(winner.proof.refund), fee: amount(winner.proof.fee),
    collateral: amount(winner.proof.collateral.remaining), residualDebt: winner.proof.after.debt,
    residualShares: winner.proof.after.debtShares, proof }));
} catch (error) {
  console.error(JSON.stringify({ mode, dealer, actions, sends, pageErrors, failedReads, sensitive, outcomes,
    displayedLimit, confirmedLimit,
    stage: await page.locator("main [data-step]").first().getAttribute("data-step", { timeout: 1000 }).catch(() => "missing"),
    ms: await stages().catch(() => ({})),
    failure: error.name, line: error.stack?.match(/measure-pool\.mjs:(\d+)/)?.[1] }));
  process.exitCode = 1;
} finally {
  await browser.close();
}
