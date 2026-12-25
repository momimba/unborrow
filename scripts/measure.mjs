// Explicit opt-in. Starts one browser-only Testnet settlement on a local
// production server. Only timing data, public ledger numbers and hashes leave it.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { snapshot } from "../lib/chain.ts";
import { verifySigned } from "../lib/auth.ts";
import { RPC_URL } from "../lib/terms.ts";
import { observeStages, stageDurations } from "./testnet/timing.ts";
import open from "../evidence/stage3-freighter-cancellation.json" with { type: "json" };
import sample from "../records/receipts/run1-tight.json" with { type: "json" };

const baseURL = "http://127.0.0.1:3101";
const { borrower, dealer } = open.quote.terms;
const clock = () => Math.round(performance.now());
async function get(path) {
  const response = await fetch(baseURL + path, { redirect: "error", cache: "no-store" });
  assert.equal(response.status, 200);
  return response.json();
}

async function timed(fn) {
  const start = clock();
  await fn();
  return clock() - start;
}

async function readSamples(fn) {
  await fn(); // warm connection and code
  const samples = [];
  for (let i = 0; i < 7; i++) samples.push(await timed(fn));
  return samples;
}

const position = await readSamples(async () => {
  const state = await snapshot(borrower, dealer);
  assert(BigInt(state.debtShares) > 0n && state.borrower.usdc === "0");
});
const receipt = await readSamples(async () => {
  const r = await get("/api/receipts/" + sample.txHash);
  assert.equal(r.verificationSource, "saved_archive");
  assert.equal(r.txHash, sample.txHash);
});

const browser = await chromium.launch({ args: ["--disable-breakpad", "--disable-crash-reporter"] });
try {
  const context = await browser.newContext({ baseURL, serviceWorkers: "block" });
  await context.addInitScript(observeStages);
  const page = await context.newPage();
  await page.goto("/sandbox");
  const button = page.getByRole("button", { name: "Get quotes" });
  await button.waitFor();
  await page.waitForFunction(() => !!document.querySelector("button.primary:enabled"));
  const events = [];
  const start = clock();
  const elapsed = () => clock() - start;
  const requests = new Map();
  const activeReads = [];
  context.on("request", r => {
    if (r.method() !== "POST") return;
    if (r.url().startsWith(baseURL + "/api/")) {
      const row = { action: r.postDataJSON().action ?? "draft", start: elapsed() };
      requests.set(r, row);
      events.push(row);
    } else if (r.url().startsWith(RPC_URL) && r.postDataJSON()?.method === "sendTransaction") {
      events.push({ action: "send", start: elapsed() });
    }
  });
  context.on("response", r => {
    const row = requests.get(r.request());
    if (!row) return;
    row.end = elapsed();
    row.status = r.status();
    if (!r.ok()) void r.json().then(({ error }) => {
      row.failure = String(error).match(/HTTP \d{3}|fetch failed|timeout|Invalid Blend faucet|Unexpected Blend faucet/i)?.[0]
        ?? "Request rejected";
    }).catch(() => {});
    if (row.action === "sign" && r.ok()) {
      // Read once from another client while this quote is active. No writes.
      const activeRead = timed(async () => {
        const { quote } = await get(new URL(r.url()).pathname);
        assert.equal(quote.state, "DEALER_SIGNED");
        verifySigned(quote);
      });
      activeRead.catch(() => {}); // collect the result only after the browser finishes
      activeReads.push(activeRead);
    }
  });
  await button.click();
  await page.getByRole("group", { name: "Dealer offers" })
    .getByRole("button", { name: /Best terms/ }).click({ timeout: 170000 });
  await page.getByRole("button", { name: "Confirm settlement" }).click({ timeout: 60000 });
  const result = page.locator("main [data-step=done], main [data-step=failed]");
  await result.waitFor({ timeout: 260000 });
  const sandbox = elapsed();
  assert.equal(await result.getAttribute("data-step"), "done", JSON.stringify(events));
  await page.getByRole("button", { name: /Technical details/ }).click();
  const path = await page.getByRole("link", { name: "Settled quote" }).getAttribute("href");
  const { quote: q } = await get("/api/quotes/" + path.split("/").at(-1));
  assert(q.sandbox.after && q.sandbox.before.market.status === "EXECUTABLE");
  assert.equal(q.sandbox.before.payout.error?.name, "InvalidHf");
  assert.equal(q.proof.after.debtShares, "0");
  assert.equal((await get("/api/receipts/" + q.proof.txHash + "?source=saved_archive")).verificationSource, "saved_archive");
  const row = name => events.find(e => e.action === name);
  const review = row("prepare");
  const send = events.filter(e => e.action === "send").at(-1);
  const quoteLoad = await Promise.all(activeReads);
  assert(quoteLoad.length === 2 && quoteLoad.every(ms => ms > 0));
  const stages = stageDurations(await page.evaluate(() => Reflect.get(window, "sandboxStages")));
  console.log(JSON.stringify({
    txHash: q.proof.txHash, ledger: q.proof.ledger, signedLedger: q.signedAt.ledger, reviewLedger: q.before.ledger,
    ms: { position, receipt, quoteLoad, prepare: review.end - review.start, reviewToSend: send.start - review.start,
      ...stages, setupAndLoan: row("draft").start, draft: row("draft").end - row("draft").start,
      confirm: row("confirm").end - row("confirm").start, sandbox },
  }));
} finally {
  await browser.close();
}
