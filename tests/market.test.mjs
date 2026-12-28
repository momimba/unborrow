import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from "undici";
import { authorizeEntry, FeeBumpTransaction, SorobanDataBuilder, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { verifyDraft, verifySigned, checkCloseTx, checkSettlement } from "../lib/auth.ts";
import { archivedRecord } from "../lib/archive.ts";
import { accountKeys } from "../lib/chain.ts";
import { v2, v21 } from "../lib/exit/market.ts";
import { ice } from "../lib/on-ice.ts";
import { quoteHash } from "../lib/codec.ts";
import { decodeReceipt, txId } from "../lib/proof.ts";
import { saveFinalized } from "../lib/receipt-store.ts";
import { bundledReceipts, receipt } from "../lib/receipts.ts";
import { NETWORK, MIN_CLOSES, RATE, XLM_UNIT } from "../lib/terms.ts";
import { actionMessage, requestMessage } from "../lib/exit/message.ts";
import { reviewOf } from "../lib/exit/limits.ts";
import { rank } from "../lib/exit/comparison.ts";
import { requestStore } from "../lib/exit/store.ts";
import { checkBounds, lastLedger, price } from "../lib/exit/rules.ts";
import { checkFootprint } from "../lib/exit/resources.ts";
import { actors, marketFixture } from "./market-fixture.ts";
import { isolateReceiptStore } from "./receipt-fixture.mjs";

const time = 1797947000;
const terms = { maxPayout: "3451234567", repaymentCap: "1320500019", maxFee: "20135791", expiresAt: time + 600 };
const sign = (signer, message) => Buffer.from(signer.signMessage(message)).toString("base64");
const cookieOf = response => response.headers.get("set-cookie")?.split(";")[0];
async function ok(response, expected = 200) {
  const res = await response, data = await res.json();
  assert.equal(res.status, expected, data.error);
  assert.match(res.headers.get("cache-control"), /no-store/);
  return data;
}
async function status(response, ...allowed) {
  const res = await response;
  assert.ok(allowed.includes(res.status), "Unexpected HTTP status " + res.status);
  if (!res.ok) {
    const data = await res.json();
    assert.deepEqual(Object.keys(data), ["error"]);
    assert(!/XDR|sqlite|credentials|stack|secret|signature|wallet balance|payout ceiling/i.test(data.error));
  }
}

async function setup(t, count = 2, limits = terms) {
  const dir = mkdtempSync(join(tmpdir(), "request-market-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keys = actors(count, time);
  const f = marketFixture(dir, keys.scenario);
  const { api, borrower, origin, req, dealers, state } = f;
  async function create(lim = limits) {
    const response = await api.owner(req({ action: "challenge", review: reviewOf(f.position()), limits: lim }));
    const cookie = cookieOf(response);
    const { challenge } = await ok(response);
    const signature = sign(keys.owner, requestMessage(origin, challenge, lim));
    const create = { action: "create", challenge, limits: lim, signer: borrower, signature };
    await ok(api.owner(req(create, cookie)), 201);
    return { cookie, id: challenge.id, create };
  }
  const first = await create();
  const { id, cookie } = first;
  const ownerBody = (action, data = {}) => ({ action, id, borrower, ...data });
  const owner = (action, data = {}, token = cookie) => api.owner(req(action && ownerBody(action, data), token));
  const respond = (body, target = id) => api.dealer(req(body, "", "/api/dealer/" + target), target);
  const dealer = (i, action, data = {}, target) => respond({ action, dealer: dealers[i], ...data }, target);
  const preview = (i, payout, target) => ok(dealer(i, "preview", { payout }, target));
  async function offer(i, payout = "3200000001", target) {
    const draft = await preview(i, payout, target);
    const entry = await authorizeEntry(verifyDraft(draft.quote), keys.dealers[i], draft.quote.terms.expiryLedger, NETWORK);
    const signedEntry = entry.toXdr("base64");
    verifySigned({ ...draft.quote, signedEntry });
    return { action: "offer", dealer: dealers[i], draft, signedEntry };
  }
  async function decline(i, target) {
    const { ticket } = await ok(dealer(i, "declineChallenge", {}, target));
    return { action: "decline", dealer: dealers[i], ticket,
      signature: sign(keys.dealers[i], actionMessage(origin, ticket)) };
  }
  async function recovery(target = id) {
    const first = await api.owner(req({ action: "recoveryChallenge", id: target, signer: borrower }));
    const { ticket } = await ok(first);
    const restore = { action: "recover", id: target, signer: borrower, ticket,
      signature: sign(keys.owner, actionMessage(origin, ticket)) };
    const browser = cookieOf(first);
    return { restore, browser, run: (body = restore, token = browser) => api.owner(req(body, token)) };
  }
  const raw = async () => (await f.makeStore().read(id)).record;
  const compare = async () => (await ok(owner("compare"))).comparison;
  const select = async (c, i = 0) => {
    const { request } = await ok(owner("select", { revision: c.revision, hash: c.offers[i].hash }));
    const s = request.selection;
    assert.equal(request.status, "reviewing");
    return { request, attempt: s.id, txHash: s.txHash };
  };
  async function close(selected) {
    const { attempt, txHash } = selected;
    const { envelope } = await ok(owner("signing", { attempt, txHash }));
    const tx = new Transaction(envelope, NETWORK);
    assert.equal(txId(tx), txHash);
    tx.sign(keys.owner);
    return { attempt, txHash, envelope: tx.toXdr() };
  }
  async function compete() {
    const offers = await Promise.all([offer(0, "3312345678"), offer(1, "3200000001")]);
    for (const o of offers) await ok(respond(o));
    f.advance();
    return { offers, comparison: await compare() };
  }
  return { ...f, ...first, state, keys, dir, raw, owner, ownerBody, dealer, respond,
    createAnother: create, preview, offer, decline, recovery, compare, select, close, compete };
}

test("complete two-dealer XDR close, exact approval, immediate private summary, independent receipt and late export", async t => {
  const f = await setup(t);
  const { offers, comparison: c } = await f.compete();
  assert.deepEqual(c.offers.map(o => o.outcome), ["eligible", "eligible"]);
  assert.deepEqual(c.offers.map(o => o.dealer), [f.dealers[1], f.dealers[0]]);
  assert.equal(f.state.writes, 3);
  assert.equal(f.state.sends, 0);
  // Deliberately choose second in rank. The desk cannot pick a hardcoded winner.
  const selected = await f.select(c, 1);
  assert.equal(selected.request.selection.terms.dealer, f.dealers[0]);
  assert.equal(selected.request.selection.gross, "2751004");
  assert.equal(f.state.writes, 4);
  const close = await f.close(selected);
  const tx = new Transaction(close.envelope, NETWORK);
  checkCloseTx(tx, { ...offers[0].draft.quote, signedEntry: offers[0].signedEntry });
  checkBounds(tx, offers[0].draft.quote.terms, terms.expiresAt);
  assert.equal(tx.ledgerBounds.maxLedger, offers[0].draft.quote.terms.expiryLedger + 1);
  assert.equal(tx.timeBounds.maxTime, String(terms.expiresAt - 1));
  assert.equal(f.state.sends, 0);
  const { request } = await ok(f.owner("submit", close));
  assert.equal(request.status, "settled");
  assert.equal(request.settlement.balancesVerified, true);
  assert.equal(request.settlement.observations.status, "verified");
  const [paid, untouched] = request.settlement.observations.dealers;
  assert.equal(paid.address, f.dealers[0]);
  assert.equal(untouched.address, f.dealers[1]);
  assert.deepEqual(untouched.before, untouched.after);
  assert.equal(BigInt(paid.before.usdc) - BigInt(paid.after.usdc), BigInt(request.settlement.spent));
  assert.equal(BigInt(paid.after.xlm) - BigInt(paid.before.xlm), BigInt(request.settlement.payout));
  assert.equal(request.selection.comparison.offers.length, 2);
  assert.equal(f.state.sends, 1);
  assert.equal(f.state.saves, 1);
  assert.equal(f.state.writes, 7); // Claim, settlement and the later observation have separate writes.
  assert.equal(f.state.attempts, 7);
  isolateReceiptStore(t);
  const result = await receipt(close.txHash, false, f.net.lookup);
  assert.equal(result.terms.dealer, f.dealers[0]);
  assert.equal(result.collateral.remaining, request.settlement.retained);
  assert.equal(result.payout, "3312345678");
  assert.equal(result.residualDebt, "0");
  assert.equal(result.residualShares, "0");
  assert.equal(result.networkFee.debitStroops, "2751004");
  assert.equal(result.networkFee.refundStroops, "5000");
  assert.equal(result.fee, "2746004");
  assert.equal(BigInt(result.debtSpent) + BigInt(result.refund), BigInt(terms.repaymentCap));
  assert(BigInt(result.refund) > 0n);
  assert.throws(() => decodeReceipt(f.state.saved, undefined, [f.dealers[0]]));
  const row = await f.raw();
  const publicView = await ok(f.respond());
  assert.equal(publicView.status, "closed");
  for (const payload of [c, selected.request, request, row, result, publicView]) {
    const wire = JSON.stringify(payload);
    for (const o of offers) assert(!wire.includes(o.signedEntry));
    assert(!/signedEntry|unsignedEntry|positionXdr|envelopeXdr|signature/.test(wire));
  }
  for (const secret of [terms.maxPayout, terms.maxFee, f.dealers[1], "responses", "selection", "challengeHash"])
    assert(!JSON.stringify(publicView).includes(secret));
  assert(!JSON.stringify(result).includes(f.dealers[1]));
  assert(f.state.input.ledger < row.book.expiresThrough);
  await status(f.owner("evidence", { reviewed: true }), 409);
  f.state.input.ledger = row.book.expiresThrough;
  await status(f.owner("evidence", { reviewed: true }), 409);
  f.state.input.ledger++;
  const { artifact } = await ok(f.owner("evidence", { reviewed: true }));
  assert.equal(artifact.onChain.transaction, close.txHash);
  assert.equal(artifact.offChain.quotes.length, 2);
  f.state.miss = true;
  const archived = await ok(f.owner("evidence", { reviewed: true }));
  assert.match(archived.artifact.onChain.source, /^Saved archive/);
  f.state.miss = false;
  for (const secret of [terms.maxPayout, terms.maxFee, f.dealers[1], "outcome", f.id, "signedEntry"])
    assert(!JSON.stringify(artifact).includes(secret));
  const retried = await ok(f.owner("submit", close));
  assert.deepEqual(await ok(f.dealer(1, "outcome", { nonce: offers[1].draft.ticket.nonce })), { recorded: true });
  assert.deepEqual(retried.request, request);
  assert.equal(f.state.sends, 1);
  assert.equal(f.state.writes, 7);
  t.diagnostic("Normal flow " + JSON.stringify({ writes: f.state.writes, cas: f.state.attempts,
    archived: f.state.saves, sends: f.state.sends }));
});

for (const scenario of ["borrower +1 XLM", "dealer +1 XLM", "unavailable", "stale", "timeout", "write failure"]) {
  test("settled close survives reload after a later wallet read: " + scenario, async t => {
    const f = await setup(t, 1);
    await ok(f.respond(await f.offer(0)));
    f.advance();
    const close = await f.close(await f.select(await f.compare()));
    const read = f.net.after, atRead = [];
    if (scenario === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
    f.net.after = async (...args) => {
      const { request } = await ok(f.makeApi().owner(f.req(undefined, f.cookie)));
      atRead.push([f.state.saves, request.status, request.settlement?.balancesVerified]);
      if (scenario === "unavailable") throw new Error("Offline");
      if (scenario === "timeout") {
        setImmediate(() => t.mock.timers.tick(5_000));
        return new Promise(() => {});
      }
      const after = await read(...args);
      if (scenario === "stale") return { ...after, ledger: after.ledger - 1 };
      if (scenario === "write failure") {
        f.state.beforeSwap = async () => { throw new Error("Observation storage offline"); };
        return after;
      }
      after.ledger++;
      const wallet = scenario === "borrower +1 XLM" ? after.borrower : after.dealers[f.dealers[0]];
      wallet.xlm = String(BigInt(wallet.xlm) + XLM_UNIT);
      return after;
    };
    f.state.miss = true;
    assert.equal((await ok(f.owner("submit", close))).request.status, "pending");
    f.state.miss = false;
    const reconcile = () => ok(f.owner("reconcile", { attempt: close.attempt, txHash: close.txHash }));
    const { request } = await reconcile();
    assert.equal(request.status, "settled");
    const { observations, balancesVerified, ...result } = request.settlement;
    isolateReceiptStore(t);
    await saveFinalized(f.state.saved);
    const proof = await receipt(close.txHash, true);
    assert.equal(proof.verificationSource, "saved_archive");
    assert(!("observations" in proof || "balancesVerified" in proof));
    assert.deepEqual(result, { txHash: close.txHash, ledger: proof.ledger, quoteHash: proof.quoteHash,
      spent: proof.debtSpent, refund: proof.refund, payout: proof.payout, retained: proof.collateral.remaining,
      networkFee: proof.networkFee });
    assert.equal(balancesVerified, false);
    const moved = scenario.endsWith("+1 XLM");
    assert.equal(observations.status, moved ? "mismatch" : "unavailable");
    assert.equal(observations.afterLedger, moved ? proof.ledger + 1 : null);
    assert.equal(!!observations.dealers[0].after, moved);
    assert.deepEqual((await ok(f.makeApi().owner(f.req(undefined, f.cookie)))).request, request);
    assert.deepEqual((await reconcile()).request, request);
    assert.deepEqual(atRead, [[1, "settled", false]]);
    assert.equal(f.state.sends, 1);
    assert.equal(f.state.saves, 1);
  });
}

test("recovery requires a fresh origin, browser, purpose, borrower, request and live account proof", async t => {
  const f = await setup(t);
  const second = await f.createAnother();
  const prior = await f.raw();
  const { restore, run } = await f.recovery();
  assert.equal((await ok(f.owner(undefined, {}, ""))).request, null);
  const bad = sign(f.keys.dealers[0], actionMessage(f.origin, restore.ticket));
  const otherSite = "http://localhost:3219";
  for (const body of [
    { ...restore, signature: bad }, { ...restore, id: second.id }, { ...restore, signer: f.dealers[0] },
    { ...restore, signature: f.create.signature }, { ...restore, ticket: f.create.challenge },
    { ...restore, ticket: { ...restore.ticket, purpose: "decline" } },
    { ...restore, signature: sign(f.keys.owner, actionMessage(otherSite, restore.ticket)) },
    { ...restore, ticket: { ...restore.ticket, validUntil: time + 300 } },
  ]) await status(run(body), 403);
  await status(run(restore, ""), 403);
  const otherBrowser = await f.recovery();
  await status(run(restore, otherBrowser.browser), 403);
  await status(f.api.owner(f.req(restore, otherBrowser.browser, "/api/requests", otherSite)), 403);
  await status(f.api.owner(f.req({ action: "recoveryChallenge", id: f.id, signer: f.dealers[0] })), 403);
  f.state.active = false;
  await status(run(), 403);
  f.state.active = true;
  f.state.invalid = true;
  f.state.input.debtShares = 1n;
  const session = await run();
  assert.match(session.headers.get("set-cookie"), /Path=\/api\/requests; HttpOnly; SameSite=Lax/);
  const recovered = await ok(session);
  assert.equal(recovered.request.id, f.id);
  assert(!JSON.stringify(recovered).includes("ownerHash"));
  await status(f.owner(), 403);
  await status(run(), 429);
  f.state.time += 61;
  await status(run(), 403);
  await status(f.makeApi().owner(f.req(otherBrowser.restore, otherBrowser.browser)), 403);
  assert.equal((await ok(f.owner(undefined, {}, cookieOf(session)))).request.maxFee, terms.maxFee);
  const after = await f.raw();
  assert.notEqual(after.ownerHash, prior.ownerHash);
  assert.deepEqual({ ...after, ownerHash: prior.ownerHash }, prior);
  assert.equal(f.state.writes, 3);
  assert.equal(f.state.rpc, 0);
  assert.equal(f.state.sends, 0);
});

test("cancelled, expired, changed and settled owners recover after cookie loss, lost replies and replay", async t => {
  for (const target of ["cancelled", "expired", "open", "settled"]) {
    const f = await setup(t);
    if (target === "cancelled") await ok(f.owner("cancel"));
    if (target === "settled") {
      const { comparison } = await f.compete();
      const close = await f.close(await f.select(comparison));
      await ok(f.owner("submit", close));
    }
    const expired = await f.recovery();
    f.state.time += 91;
    await status(expired.run(), 403);
    if (target === "expired") f.state.time = terms.expiresAt;
    f.state.invalid = true;
    const before = f.state.writes;
    const dropped = await f.recovery();
    f.state.loseReply = true;
    const lost = await dropped.run();
    assert.equal(lost.status, 503);
    assert(!lost.headers.has("set-cookie"));
    await status(dropped.run(), 403);
    const fresh = await f.recovery();
    const [one, two] = await Promise.all([fresh.run(), fresh.run()]);
    assert.deepEqual([one.status, two.status].sort(), [200, 403]);
    const good = one.ok ? one : two;
    const { request } = await ok(good);
    assert.equal(request.status, target);
    const rebooted = f.makeApi();
    const response = await ok(rebooted.owner(f.req(undefined, cookieOf(good))));
    assert.deepEqual(request, response.request);
    assert.equal(f.state.writes, before + 2);
    assert.equal(f.state.sends, target === "settled" ? 1 : 0);
  }
});

test("loopback compatibility check accepts only fresh SEP-53 proof, never grants access or writes", async t => {
  const f = await setup(t);
  const call = (action, data = {}, origin = f.origin) =>
    f.api.walletCheck(f.req({ action, signer: f.borrower, ...data }, "", "/api/wallet-check", origin));
  const { ticket } = await ok(call("challenge"));
  const body = { ticket, signature: sign(f.keys.owner, actionMessage(f.origin, ticket)) };
  await status(call("verify", body, "http://localhost:3219"), 403);
  await status(call("verify", { ...body, signer: f.dealers[0] }), 403);
  await status(call("verify", { ...body, signature: f.create.signature }), 403);
  const verified = await call("verify", body);
  assert(!verified.headers.has("set-cookie"));
  assert.deepEqual(await ok(verified), { signer: f.borrower, verified: true });
  await status(call("verify", body), 403);
  const other = (await ok(call("challenge"))).ticket;
  f.state.time += 90;
  await status(call("verify", { ticket: other, signature: sign(f.keys.owner, actionMessage(f.origin, other)) }), 403);
  assert.equal(f.state.writes, 1);
  assert.equal(f.state.rpc, 0);
});

test("no durable writes from inspection, preview, rejection, simulation, status or invalid authorizations", async t => {
  const f = await setup(t);
  const second = await f.createAnother();
  const a = await f.offer(0), b = await f.offer(1);
  const { draft } = a;
  const foreign = { ...draft, quote: { ...draft.quote, terms: { ...draft.quote.terms, pool: "other" } } };
  for (const item of [
    { ...a, signedEntry: "" }, { ...a, signedEntry: a.signedEntry + "A" },
    { ...a, dealer: f.dealers[1] }, { ...a, signedEntry: b.signedEntry }, { ...a, draft: foreign },
    { ...a, draft: { ...draft, quote: { ...draft.quote, state: "DEALER_SIGNED" } } },
    { ...a, draft: { ...draft, ticket: b.draft.ticket } },
    { ...a, draft: { ...draft, quote: { ...draft.quote, terms: { ...draft.quote.terms, payout: "1" } } } },
    { ...a, signedEntry: draft.quote.unsignedEntry },
  ]) await status(f.respond(item), 403);
  await status(f.respond(a, second.id), 403);
  for (const field of ["payout", "cap", "debtShares", "nonce", "expiryLedger", "debtAsset", "collateralAsset",
    "borrower", "dealer", "guard", "pool"]) {
    const t = draft.quote.terms;
    const altered = { ...t, [field]: field === "expiryLedger" ? t[field] + 1 : t[field] + "1" };
    assert.throws(() => verifySigned({ ...draft.quote, terms: altered, signedEntry: a.signedEntry }));
  }
  for (let n = 0; n < 3; n++) {
    await ok(f.respond());
    await ok(f.dealer(0, "inspect"));
    await f.preview(0, "3150000000");
    assert.equal((await f.compare()).offers.length, 0);
  }
  await status(f.dealer(0, "preview", { payout: "0" }), 400);
  await status(f.dealer(0, "preview", { payout: "4200000001" }), 409);
  f.state.extraAuth = verifyDraft(a.draft.quote);
  await status(f.respond(a), 409);
  f.state.extraAuth = undefined;
  f.state.simulateFailure = true;
  await status(f.respond(a), 409);
  f.state.simulateFailure = false;
  f.state.time += 91;
  await status(f.respond(a), 403);
  assert.equal(f.state.attempts, 2);
});

test("a consumed quote or nonce and crossed read windows cannot even produce a signing draft", async t => {
  const f = await setup(t);
  const preview = () => f.dealer(0, "preview", { payout: "3300000001" });
  const ledger = f.state.input.ledger;
  f.net.availability = async () => ({ ledger, unused: false });
  await status(preview(), 409);
  assert.equal(f.state.records, 1);
  f.net.availability = async () => ({ ledger: ledger + 1, unused: true });
  await status(preview(), 409);
  assert.equal(f.state.records, 4);
  let count = 0;
  f.net.availability = async () => ({ ledger: ledger + (count++ === 0 ? 1 : 0), unused: true });
  const draft = await ok(preview());
  assert.equal(draft.funding.ledger, ledger);
  assert.equal(count, 2);
  assert.equal(f.state.writes, 1);
  assert.equal(f.state.attempts, 1);
  assert.equal(f.state.enforces + f.state.sends, 0);
});

test("a hot request stops after four definite CAS conflicts without re-running simulation or writing", async t => {
  const f = await setup(t);
  const a = await f.offer(0);
  f.state.conflicts = 10;
  await status(f.respond(a), 503);
  assert.equal(f.state.conflicts, 6);
  assert.equal(f.state.attempts, 5);
  assert.equal(f.state.writes, 1);
  assert.equal(f.state.enforces, 1);
  assert.equal(f.state.records, 2);
  assert.deepEqual(await ok(f.dealer(0, "outcome", { nonce: a.draft.ticket.nonce })), { recorded: false });
  assert.equal((await f.raw()).book, undefined);
});

test("funded signed offers above either private ceiling are accepted identically and never selectable", async t => {
  const f = await setup(t, 2, { ...terms, maxFee: "2000000" });
  const a = await f.offer(0, "3567891234");
  const b = await f.offer(1, "3200000001");
  const first = await ok(f.respond(a)), second = await ok(f.respond(b));
  assert.deepEqual(first, { recorded: true });
  assert.deepEqual(second, first);
  const visible = await ok(f.respond());
  const probe = await ok(f.dealer(0, "inspect"));
  for (const data of [visible, probe, a.draft, b.draft, first, second]) {
    const json = JSON.stringify(data);
    assert(!/maxFee|maxPayout|over budget|outcome|ownerHash|"signedEntry"|challengeHash/.test(json));
    assert(!json.includes(terms.maxPayout));
  }
  f.advance();
  const c = await f.compare();
  // V2.1 cannot build a review if the mandatory CPU reserve exceeds the fee limit.
  assert.deepEqual(c.offers.map(o => o.outcome), ["unavailable", "unavailable"]);
  for (const o of c.offers) await status(f.owner("select", { revision: c.revision, hash: o.hash }), 409);
  f.state.fee = 1500000;
  const reduced = await f.compare();
  assert.deepEqual(reduced.offers.map(o => o.outcome), ["eligible", "over budget"]);
  assert.equal(reduced.offers[0].dealer, f.dealers[1]);
  assert.equal(f.state.writes, 3);
  assert.equal(f.state.sends, 0);
});

test("signed declines consume only a funded participant's generation and cannot be forged, replayed or moved", async t => {
  const f = await setup(t, 7);
  const other = await f.createAnother();
  const decline = await f.decline(0);
  const badProof = { ...decline, signature: sign(f.keys.dealers[1], actionMessage(f.origin, decline.ticket)) };
  for (const input of [badProof, { ...decline, signature: "" }, { ...decline, dealer: f.dealers[1] },
    { ...decline, ticket: { ...decline.ticket, nonce: "A".repeat(43) } },
    { ...decline, signature: sign(f.keys.dealers[0], actionMessage("http://localhost:3219", decline.ticket)) }])
    await status(f.respond(input), 403);
  await status(f.respond(decline, other.id), 403);
  f.state.accounts[f.dealers[0]].spendable = "0";
  await status(f.respond(decline), 409);
  f.state.accounts[f.dealers[0]].spendable = "2000000000";
  assert.equal(f.state.writes, 2);
  const saved = await ok(f.respond(decline));
  assert.deepEqual(saved, { recorded: true });
  await status(f.respond(decline), 403);
  await status(f.respond(await f.decline(0)), 409);
  const expire = await f.decline(1);
  f.state.time += 90;
  await status(f.respond(expire), 403);
  f.state.time = time;
  for (let i = 1; i < 6; i++) await ok(f.respond(await f.decline(i)));
  const extra = await f.decline(6);
  await status(f.respond(extra), 409);
  await status(f.respond(await f.offer(6)), 409);
  const row = await f.raw();
  assert.equal(row.book.participants.length, 6);
  assert.equal(f.state.writes, 8);
  assert(!JSON.stringify(row).includes(decline.signature));
  assert(!JSON.stringify(await ok(f.respond())).includes(f.dealers[0]));
  const c = await f.compare();
  assert(c.offers.every(o => o.outcome === "declined"));
  const replacement = await f.offer(0);
  await ok(f.respond(replacement));
  assert.equal((await f.raw()).book.participants.length, 6);
});

test("replacement is revision-bound, atomic, nonce-safe and bounded to two changes", async t => {
  const f = await setup(t);
  f.state.fixedNonce = true;
  const a = await f.offer(0), stale = await f.decline(0);
  await ok(f.respond(a));
  await status(f.respond(a), 403);
  await status(f.respond(stale), 403);
  await status(f.respond(await f.offer(0, "3300000001")), 409);
  f.state.fixedNonce = false;
  f.state.nonce++;
  await status(f.respond(await f.offer(0)), 409);
  const r = await f.offer(0, "3300000002");
  const other = await f.decline(0);
  const race = await Promise.all([f.respond(r), f.respond(other)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  await ok(f.respond(await f.offer(0, "3350000002")));
  await status(f.respond(await f.decline(0)), 409);
  const record = await f.raw();
  assert.equal(record.book.participants.length, 1);
  assert.equal(record.book.participants[0].revision, 3);
  assert.equal(record.book.participants[0].offer.terms.payout, "3350000002");
  assert.equal(record.acknowledgments.length, 3);
  assert.deepEqual(await ok(f.dealer(0, "outcome", { nonce: a.draft.ticket.nonce })), { recorded: true });
  assert(!JSON.stringify(record).includes(a.signedEntry));
  assert.equal(f.state.writes, 4);
});

async function concurrent(f, actions, advance = 0) {
  const processes = actions.map(() => fork(new URL("./market-worker.mjs", import.meta.url), [], {
    stdio: ["ignore", "ignore", "inherit", "ipc"], execArgv: ["--experimental-strip-types"],
  }));
  function message(child) {
    return Promise.race([once(child, "message").then(([data]) => data), once(child, "exit").then(() => {
      throw new Error("Process exited without a result.");
    }), new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("Worker synchronization timeout")), 20000);
      timer.unref();
      child.once("exit", () => clearTimeout(timer));
    })]);
  }
  try {
    const ready = processes.map(message);
    processes.forEach((p, i) => p.send({ dir: f.dir, scenario: f.keys.scenario,
      cookie: f.cookie, id: f.id, advance, ...actions[i] }));
    const reached = await Promise.all(ready);
    assert(reached.every(v => v === "ready"), "Each process must obtain the old revision before either swap.");
    const results = processes.map(message);
    const exits = processes.map(p => once(p, "exit"));
    for (const p of processes) p.send("release");
    const values = await Promise.all(results);
    for (const [code] of await Promise.all(exits)) assert.equal(code, 0);
    return values;
  } finally { for (const p of processes) if (p.exitCode === null) p.kill(); }
}

test("independent processes preserve concurrent signatures, fence selection and reconcile lost replies after restart", async t => {
  const f = await setup(t);
  const a = await f.offer(0, "3312345678");
  const b = await f.offer(1);
  const pricing = await concurrent(f, [{ dealer: true, body: a, drop: true }, { dealer: true, body: b }]);
  assert.deepEqual(pricing.map(v => v.status).sort(), [200, 503]);
  assert.equal(pricing.reduce((n, r) => n + r.writes, 0), 2);
  assert.equal(pricing.reduce((n, r) => n + r.attempts, 0), 3);
  const reboot = marketFixture(f.dir, f.keys.scenario);
  for (const body of [a, b]) {
    const saved = await ok(reboot.api.dealer(f.req({ action: "outcome", dealer: body.dealer,
      nonce: body.draft.ticket.nonce }), f.id));
    assert.deepEqual(saved, { recorded: true });
    await status(f.respond(body), 403);
  }
  const both = await f.raw();
  assert.equal(both.book.participants.length, 2);
  for (const p of both.book.participants) verifySigned(p.offer);
  f.advance();
  const c = await f.compare();
  assert.deepEqual(c.offers.map(o => o.outcome), ["eligible", "eligible"]);
  const selection = await concurrent(f, c.offers.map(o => ({ drop: true,
    body: f.ownerBody("select", { revision: c.revision, hash: o.hash }) })), 6);
  assert.deepEqual(selection.map(r => r.status).sort(), [409, 503]);
  assert.equal(selection.reduce((n, r) => n + r.writes, 0), 1);
  assert.equal(selection.reduce((n, r) => n + r.attempts, 0), 2);
  const read = await ok(f.makeApi().owner(f.req(undefined, f.cookie)));
  const s = read.request.selection;
  assert.equal(read.request.status, "reviewing");
  assert(c.offers.some(o => o.hash === quoteHash(s.terms)));
  assert.equal((await f.raw()).book.selection.id, s.id);
  const close = await f.close({ attempt: s.id, txHash: s.txHash });
  const submission = await concurrent(f, [1, 2].map(() => ({
    body: f.ownerBody("submit", close), drop: true, miss: true,
  })), 6);
  assert.deepEqual(submission.map(r => r.status).sort(), [200, 409]);
  assert.equal(submission.reduce((n, r) => n + r.sends, 0), 1);
  assert.equal(submission.reduce((n, r) => n + r.writes, 0), 1);
  assert.equal((await f.raw()).book.selection.id, s.id);
  assert.equal((await ok(f.owner())).request.status, "pending");
  const recovered = await ok(f.owner("submit", close));
  assert.equal(recovered.request.status, "pending");
  assert.equal(f.state.sends, 0);
  t.diagnostic("Race pricing, selection, submission " + JSON.stringify([pricing, selection, submission]));
});

test("independent concurrent recovery rotates the owner exactly once and preserves the bidding revision", async t => {
  const f = await setup(t);
  const { comparison } = await f.compete();
  const before = await f.raw();
  const sessions = await Promise.all([f.recovery(), f.recovery()]);
  const results = await concurrent(f, sessions.map(s => ({ body: s.restore, cookie: s.browser })), 6);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 403]);
  assert.equal(results.reduce((n, r) => n + r.writes, 0), 1);
  assert.equal(results.reduce((n, r) => n + r.attempts, 0), 2);
  for (const session of sessions) await status(session.run(), 403);
  await status(f.owner(), 403);
  const after = await f.raw();
  assert.equal(after.book.revision, comparison.revision);
  assert.deepEqual(after.book, before.book);
  assert.notEqual(after.ownerHash, before.ownerHash);
  const fresh = await f.recovery();
  const restored = await fresh.run();
  assert.equal((await ok(restored)).request.responses, 2);
  const rows = await ok(f.owner("compare", {}, cookieOf(restored)));
  assert.deepEqual(rows.comparison, comparison);
  t.diagnostic("Recovery race " + JSON.stringify(results));
});

test("cancel versus submit uses one durable commit and cannot claim to revoke an accepted send", async t => {
  const f = await setup(t);
  const { comparison } = await f.compete();
  const close = await f.close(await f.select(comparison));
  const results = await concurrent(f, [{ body: f.ownerBody("cancel") },
    { body: f.ownerBody("submit", close), miss: true }], 6);
  assert.equal(results.reduce((n, r) => n + r.writes, 0), 1);
  const final = (await ok(f.owner())).request;
  assert(["cancelled", "pending"].includes(final.status));
  assert.equal(results[1].sends, final.status === "pending" ? 1 : 0);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  await status(f.owner("cancel"), 409);
  await status(f.owner("submit", close), final.status === "pending" ? 200 : 409);
  assert.equal(f.state.sends, 0);
});

test("no double send on dropped CAS reply, ambiguous RPC, duplicate click, expiry, cancellation and repeated lookup", async t => {
  const f = await setup(t);
  const { comparison } = await f.compete();
  const close = await f.close(await f.select(comparison));
  const { attempt, txHash } = close;
  f.state.loseReply = f.state.loseSend = f.state.miss = true;
  const pending = (await ok(f.owner("submit", close))).request;
  assert.equal(pending.status, "pending");
  assert.equal(f.state.sends, 1);
  assert.equal(f.state.writes, 5);
  f.state.time = terms.expiresAt + 1;
  await status(f.owner("cancel"), 409);
  await status(f.owner("reconcile", { attempt, txHash: "0".repeat(64) }), 409);
  for (let i = 0; i < 3; i++) {
    await ok(f.owner("submit", close));
    await ok(f.owner("reconcile", { attempt, txHash }));
  }
  assert.equal(f.state.writes, 5);
  f.state.miss = false;
  f.state.wrongHash = true;
  await status(f.owner("reconcile", { attempt, txHash }), 503);
  f.state.wrongHash = false;
  const record = f.state.record;
  f.state.record = { ...record, status: "PENDING" };
  assert.equal((await ok(f.owner("reconcile", { attempt, txHash }))).request.status, "pending");
  const resultXdr = xdr.TransactionResult.fromXdr(record.resultXdr.toXdr());
  resultXdr.feeCharged++;
  const envelopeXdr = xdr.TransactionEnvelope.fromXdr(record.envelopeXdr.toXdr());
  envelopeXdr.value.signatures.length = 0;
  for (const invalid of [{ resultXdr }, { envelopeXdr }, { createdAt: terms.expiresAt }, { status: "FAILED" }]) {
    f.state.record = { ...record, ...invalid };
    await status(f.owner("reconcile", { attempt, txHash }), 503);
    assert.equal((await ok(f.owner("submit", close))).request.status, "pending");
    assert.equal(f.state.saves, 0);
    assert.equal(f.state.sends, 1);
  }
  f.state.record = record;
  const restarted = f.makeApi();
  const resolved = await ok(restarted.owner(f.req(f.ownerBody("reconcile", { attempt, txHash }), f.cookie)));
  assert.equal(resolved.request.status, "settled");
  assert.equal(resolved.request.settlement.txHash, txHash);
  assert.equal(f.state.sends, 1);
  assert.equal(f.state.writes, 7);
  assert.equal(f.state.saves, 1);
  t.diagnostic("Restart " + JSON.stringify({ writes: f.state.writes, cas: f.state.attempts,
    archived: f.state.saves, sends: f.state.sends }));
});

test("accrual, strict refund headroom, TTL, wallet, permission, market pins and immutable position fail closed", async t => {
  const f = await setup(t);
  const a = await f.offer(0);
  const input = f.state.input, who = f.dealers[0], account = f.state.accounts[who];
  const reset = async (target, fields, action, expected = 409) => {
    const orig = { ...target };
    Object.assign(target, fields);
    await status(action(), expected);
    Object.assign(target, orig);
  };
  const submit = () => f.respond(a);
  for (const change of [{ spendable: null }, { spendable: "1320500018" }, { permitted: false }])
    await reset(account, change, submit);
  for (const change of [{ status: 0 }, { inLiquidation: true }, { signerAllowed: false }, { walletUsdc: null },
    { hasUsdcBalance: true, walletUsdc: 1n }, { ledger: input.ledger - 1 }, { walletXlm: 0n },
    { liveUntil: input.ledger + 5 }, { debtShares: input.debtShares - 1n }, { collateralShares: input.collateralShares - 1n },
    { positionHash: "e".repeat(64) }, { poolXlm: 100n }, { baseFee: 2000 },
    { market: { ...input.market, pool: input.market.guard } }, { xlmPrice: 1n }]) await reset(input, change, submit);
  await reset(input.debt.config, { r_base: 5500 }, submit);
  const cap = BigInt(terms.repaymentCap);
  const equality = cap * RATE / input.debtShares;
  assert.equal(cap * RATE / equality, input.debtShares);
  await reset(input.debt.data, { d_rate: equality }, submit);
  f.state.used.add(a.draft.quote.id);
  await status(submit(), 409);
  f.state.used.clear();
  f.state.crossed = 3;
  await status(submit(), 409);
  f.state.crossed = 1;
  await ok(submit());
  const first = await f.compare();
  assert.equal(first.offers[0].outcome, "waiting for accrual");
  f.advance(MIN_CLOSES - 1);
  assert.equal((await f.compare()).offers[0].outcome, "waiting for accrual");
  f.advance(1);
  const nowRate = input.debt.data.d_rate;
  input.debt.data.d_rate = 1100000000000n;
  assert.equal((await f.compare()).offers[0].outcome, "waiting for accrual");
  input.debt.data.d_rate = nowRate;
  assert.equal((await f.compare()).offers[0].outcome, "eligible");
  f.state.used.add(a.draft.quote.id);
  assert.equal((await f.compare()).offers[0].outcome, "unavailable");
  f.state.used.clear();
  account.spendable = "1";
  assert.equal((await f.compare()).offers[0].outcome, "insufficient funding");
  assert.equal(f.state.writes, 2);
});

test("resource fee drift before and after the wallet consumes one reserve without changing the selected hash", async t => {
  const f = await setup(t, 2, { ...terms, maxFee: "5000000", expiresAt: time + 900 });
  const { comparison } = await f.compete();
  const selected = await f.select(comparison);
  const { gross, txHash } = selected.request.selection;
  assert.equal(gross, "2751004");
  assert.equal(comparison.offers[0].gross, gross);
  const before = f.state.enforces;
  f.state.fee += 1;
  const close = await f.close(selected);
  assert.equal(f.state.enforces, before + 1);
  assert.equal(close.txHash, txHash);
  f.state.fee = 2750004;
  const { request } = await ok(f.owner("submit", close));
  // V2.1 also repeats the preflight after claiming the pending request.
  assert.equal(f.state.enforces, before + 3);
  assert.equal(f.state.envelope.toXdr(), close.envelope);
  assert.equal(request.settlement.txHash, txHash);
  assert.equal(f.state.sends, 1);
});

test("one stroop beyond the reviewed resource fee at submit blocks the mock send", async t => {
  const f = await setup(t, 2, { ...terms, maxFee: "5000000" });
  const { comparison } = await f.compete();
  const selected = await f.select(comparison);
  const close = await f.close(selected);
  const writes = f.state.writes;
  f.state.fee = 2750005;
  const res = await f.owner("submit", close);
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /original transaction hash.*Don’t sign or submit again/);
  assert.equal(f.state.sends, 0);
  assert.equal(f.state.writes, writes);
  const { book } = await f.raw();
  assert.equal(book.pending, undefined);
  assert.equal(book.selection.txHash, close.txHash);
});

test("gross debit, resource, source-sequence, signer, signed body, owner and position revalidated before send", async t => {
  const f = await setup(t);
  const { comparison } = await f.compete();
  const selected = await f.select(comparison);
  const { attempt, txHash } = selected;
  const close = await f.close(selected);
  const actual = new Transaction(close.envelope, NETWORK);
  const submit = (body = close) => f.owner("submit", body);
  const wrong = TransactionBuilder.cloneFrom(actual).build();
  wrong.sign(f.keys.dealers[0]);
  await status(submit({ ...close, envelope: wrong.toXdr() }), 403);
  const raised = TransactionBuilder.cloneFrom(actual, { fee: "1001" }).build();
  raised.sign(f.keys.owner);
  assert.notEqual(raised.fee, actual.fee);
  await status(submit({ ...close, envelope: raised.toXdr() }), 403);
  actual.sign(f.keys.dealers[1]);
  await status(submit({ ...close, envelope: actual.toXdr() }), 403);
  await status(submit({ ...close, attempt: "0".repeat(48) }), 409);
  await status(f.owner("signing", { attempt, txHash }, ""), 403);
  await status(f.owner("compare", { borrower: f.dealers[0] }), 403);
  await status(f.owner("submit", close, ""), 403);
  const winner = selected.request.selection.terms.dealer;
  const funding = f.state.accounts[winner];
  const failures = [
    [funding, "spendable", "0"], [funding, "permitted", false], [f.state, "enabled", false],
    [f.state, "sequence", "55556"], [f.state, "instructions", 510001], [f.state, "fee", 2750005],
    [f.state.input, "positionHash", "b".repeat(64)], [f.state.input, "signerAllowed", false],
    [f.state.input, "walletXlm", 2000000n], [f.state.input, "hasUsdcBalance", true],
    [f.state, "spentElsewhere", true], [f.state.input, "liveUntil", f.state.input.ledger + 1],
  ];
  for (const [object, key, value] of failures) {
    const old = object[key];
    object[key] = value;
    await status(submit(), 409);
    object[key] = old;
  }
  f.state.fee = 2750005;
  await status(f.owner("signing", { attempt, txHash }), 409);
  const newReview = (await ok(f.owner("reprice", { attempt, txHash }))).request;
  assert.equal(newReview.selection.gross, "3026009");
  assert.equal(newReview.selection.id, attempt);
  assert.notEqual(newReview.selection.txHash, txHash);
  await status(submit(), 409);
  assert.equal(f.state.sends, 0);
  assert.equal(f.state.writes, 5);
  assert.equal((await f.raw()).book.selection.review, 2);
});

test("request wall time, ledger expiry and signer lifetime are independent, including a CAS race", async t => {
  assert.equal(lastLedger({ ledger: 100, asOf: time, liveUntil: 1000 }, time + 1800, time), 280);
  assert.equal(lastLedger({ ledger: 100, asOf: time, liveUntil: 130 }, time + 1000, time), 130);
  assert.equal(lastLedger({ ledger: 100, asOf: time, liveUntil: 500 }, time + 72, time), 108);
  const f = await setup(t);
  const a = await f.offer(0);
  await ok(f.respond(a));
  f.advance();
  const c = await f.compare();
  f.state.input.ledger = a.draft.quote.terms.expiryLedger;
  assert.equal((await f.compare()).offers[0].outcome, "expired");
  assert(f.state.time < terms.expiresAt);
  await status(f.owner("select", { revision: c.revision, hash: c.offers[0].hash }), 409);
  const second = await setup(t);
  const { comparison } = await second.compete();
  const selected = await second.select(comparison);
  const close = await second.close(selected);
  second.state.beforeSwap = async () => {
    second.state.beforeSwap = undefined;
    second.state.time = terms.expiresAt;
    second.state.conflicts = 1;
  };
  await status(second.owner("submit", close), 409);
  assert.equal(second.state.sends, 0);
  assert.equal((await ok(second.owner())).request.status, "expired");
  assert.equal(second.state.writes, 4);
  const tx = new Transaction(close.envelope, NETWORK);
  for (const end of [0, terms.expiresAt, terms.expiresAt + 1]) {
    const changed = TransactionBuilder.cloneFrom(tx, { timebounds: { minTime: 0, maxTime: end } }).build();
    assert.throws(() => checkBounds(changed, selected.request.selection.terms, terms.expiresAt));
  }
  const short = await setup(t);
  const o = await short.offer(0);
  short.state.time = terms.expiresAt + 1;
  await status(short.respond(o), 409);
  assert.equal(short.state.writes, 1);
});

test("stale comparison and a competing request for the same position cannot submit after the first settles", async t => {
  const f = await setup(t);
  const b = await f.createAnother();
  const { comparison: c } = await f.compete();
  await ok(f.respond(await f.offer(0, "3330000000")));
  await status(f.owner("select", { revision: c.revision, hash: c.offers[0].hash }), 409);
  const quote = await f.offer(1, "3210000000", b.id);
  await ok(f.respond(quote, b.id));
  f.advance();
  const second = async (action, data = {}) => f.owner(action, { ...data, id: b.id }, b.cookie);
  const comparison = (await ok(second("compare"))).comparison;
  const selected = (await ok(second("select", { hash: comparison.offers[0].hash, revision: comparison.revision }))).request;
  const close = await f.close(await f.select(await f.compare()));
  await ok(f.owner("submit", close));
  await status(second("signing", { attempt: selected.selection.id, txHash: selected.selection.txHash }), 409);
  assert.equal(f.state.sends, 1);
});

test("strict atomic cancellation, dropped offer reply and ledger use invalidate old reviews", async t => {
  const f = await setup(t);
  const a = await f.offer(0);
  f.state.loseReply = true;
  await status(f.respond(a), 503);
  assert.deepEqual(await ok(f.dealer(0, "outcome", { nonce: a.draft.ticket.nonce })), { recorded: true });
  assert.deepEqual(await ok(f.dealer(1, "outcome", { nonce: a.draft.ticket.nonce })), { recorded: false });
  await status(f.respond(a), 403);
  const other = await f.offer(1);
  await ok(f.owner("cancel"));
  await status(f.respond(other), 409);
  assert.deepEqual(await ok(f.dealer(0, "outcome", { nonce: a.draft.ticket.nonce })), { recorded: true });
  assert.equal(f.state.writes, 3);
  assert(!(await f.raw()).book);
  const g = await setup(t);
  const { comparison } = await g.compete();
  const close = await g.close(await g.select(comparison));
  g.state.used.add(comparison.offers[0].hash);
  await status(g.owner("submit", close), 409);
  await ok(g.owner("cancel"));
  await status(g.owner("submit", close), 409);
  assert.equal(g.state.sends, 0);
});

test("finalized failure cannot be retried, unselected movement remains a separate failed balance check", async t => {
  for (const fail of [true, false]) {
    const f = await setup(t);
    const { comparison } = await f.compete();
    const close = await f.close(await f.select(comparison));
    f.state.miss = true;
    await ok(f.owner("submit", close));
    f.state.miss = false;
    f.state.changed = !fail;
    if (fail) {
      f.state.record.status = "FAILED";
      f.state.record.resultXdr = new xdr.TransactionResult({ ext: xdr.TransactionResultExt.v0(), feeCharged: 1000n,
        result: xdr.TransactionResultResult.txFailed([]) });
    }
    const result = await ok(f.owner("reconcile", { attempt: close.attempt, txHash: close.txHash }));
    assert.equal(result.request.status, fail ? "failed" : "settled");
    if (fail) assert(!result.request.settlement);
    else assert.equal(result.request.settlement.balancesVerified, false);
    await ok(f.owner("submit", close));
    assert.equal(f.state.sends, 1);
    assert.equal(f.state.saves, fail ? 0 : 1);
  }
});

test("exact price, net retention, fee and deterministic quote digest ties", () => {
  assert.equal(price("3210000000", "1320000000"), "2.4318182");
  assert.equal(price("9223372036854775807", "1"), "9223372036854775807.0000000");
  const row = { dealer: "a", outcome: "eligible", hash: "b", gross: "1024", retained: "999" };
  const sorted = [row, { ...row, outcome: "over budget", retained: "1005" }, { ...row, hash: "c", retained: "1000" },
    { ...row, hash: "d", gross: "1023" }, { ...row, hash: "a" }].sort(rank);
  assert.deepEqual(sorted.map(r => r.hash), ["d", "c", "a", "b", "b"]);
});

test("creation cannot replace the scoped cookie during review or an uncertain transaction", async t => {
  const f = await setup(t);
  const c = (await f.compete()).comparison;
  const selection = await f.select(c);
  const challenge = () => f.api.owner(f.req({ action: "challenge", review: reviewOf(f.position()), limits: terms }, f.cookie));
  const review = await challenge();
  assert.equal(review.status, 409);
  assert(!review.headers.has("set-cookie"));
  f.state.miss = true;
  await ok(f.owner("submit", await f.close(selection)));
  const pending = await challenge();
  assert.equal(pending.status, 409);
  assert(!pending.headers.has("set-cookie"));
  assert.equal((await ok(f.owner())).request.selection.id, selection.attempt);
  assert.equal(f.state.sends, 1);
});

test("six signed dealers, full-size encrypted request and installed Blob SDK CAS with outbound access disabled", async t => {
  const f = await setup(t, 6);
  for (let i = 0; i < 6; i++) await ok(f.respond(await f.offer(i, String(3000000001 + i))));
  f.advance();
  const c = await f.compare();
  assert.equal(c.offers.length, 6);
  assert(c.offers.every(o => o.outcome === "eligible"));
  await f.select(c);
  const review = await f.raw();
  const prior = getGlobalDispatcher(), agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  const env = {
    VERCEL: "1", VERCEL_ENV: "preview", SANDBOX_POOL_NAMESPACE: "preview-local-in-memory",
    BLOB_STORE_ID: "", VERCEL_OIDC_TOKEN: "", SANDBOX_PREVIEW_STORE_ID: "onlymock",
    BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_onlymock_" + randomBytes(32).toString("hex"),
    EXIT_REQUEST_BACKEND: "blob", EXIT_REQUEST_KEY: randomBytes(32).toString("hex"),
  };
  const old = { ...process.env };
  Object.assign(process.env, env);
  t.after(async () => {
    for (const key of Object.keys(env)) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
    setGlobalDispatcher(prior);
    await agent.close();
  });
  const dir = "testnet/previews/preview-local-in-memory/exit-requests/" + f.id + ".v1";
  const origin = "https://onlymock.private.blob.vercel-storage.com";
  const read = agent.get(origin), api = agent.get("https://vercel.com");
  const path = "/api/blob/?" + new URLSearchParams({ pathname: dir });
  const get = { path: "/" + dir + "?cache=0", method: "GET",
    headers: { "accept-encoding": "identity", "cache-control": "no-cache" } };
  const base = { "x-vercel-blob-access": "private", "x-add-random-suffix": "0" };
  const version = '"row-1"', fresh = '"row-2"';
  const meta = { pathname: dir, url: origin + "/" + dir, etag: version };
  const swap = etag => ({ path, method: "PUT", headers: { ...base, "x-if-match": etag, "x-allow-overwrite": "1" } });
  let sealed;
  api.intercept({ path, method: "PUT", headers: { ...base, "x-allow-overwrite": "0" } }).reply(200, opts => {
    sealed = String(opts.body);
    return meta;
  });
  const db = await requestStore();
  assert.equal(await db.create(review), true);
  assert(sealed.length > 20000);
  for (const secret of [terms.maxPayout, f.borrower, review.ownerHash, f.dealers[0], "signedEntry"]) assert(!sealed.includes(secret));
  read.intercept(get).reply(200, sealed, { headers: { etag: version } });
  api.intercept(swap(version)).reply(412, { error: { code: "precondition_failed" } });
  read.intercept(get).reply(200, sealed, { headers: { etag: fresh } });
  api.intercept(swap(fresh)).reply(200, { ...meta, etag: '"row-3"' });
  let checks = 0;
  const updated = await db.update(f.id, r => {
    checks++;
    assert.equal(r.book.participants.length, 6);
    for (const p of r.book.participants) verifySigned(p.offer);
    return { ...r, ownerHash: "a".repeat(64) };
  });
  assert.equal(checks, 2);
  assert.equal(updated.ownerHash, "a".repeat(64));
  read.intercept(get).reply(200, sealed, { headers: { etag: 'W/"weak"' } });
  await assert.rejects(db.read(f.id), /strong/);
  agent.assertNoPendingInterceptors();
  t.diagnostic("Offline Blob SDK, six-dealer review ciphertext " + Buffer.byteLength(sealed) + " bytes");
});

test("pinned footprints cover one Legacy V2 and 16 V2.1 closes, exclude On Ice and reject extra accounts and incorrect nonces", () => {
  let count = 0, newer = 0, onIce = 0;
  for (const saved of bundledReceipts) {
    const record = archivedRecord(saved);
    if (saved.txHash === ice.hash) {
      onIce++;
      assert.throws(() => decodeReceipt(record));
      continue;
    }
    const { terms } = decodeReceipt(record);
    const tx = record.envelopeXdr.type === "envelopeTypeTxFeeBump" ?
      new FeeBumpTransaction(record.envelopeXdr, NETWORK).innerTransaction : new Transaction(record.envelopeXdr, NETWORK);
    const nonce = checkSettlement(tx, terms).credentials.value.nonce;
    checkFootprint(tx, terms, nonce);
    assert.throws(() => checkFootprint(tx, terms, nonce + 1n));
    const data = tx.toEnvelope().value.tx.ext.value;
    const amended = new SorobanDataBuilder(data).appendFootprint([], accountKeys(terms.borrower)).build();
    const wrong = TransactionBuilder.cloneFrom(tx, { sorobanData: amended }).build();
    assert.throws(() => checkFootprint(wrong, terms, nonce));
    assert(tx.toXdr().length < 11500);
    if (terms.guard === v2.guard && terms.pool === v2.pool) count++;
    else {
      assert.equal(terms.guard, v21.guard);
      assert.equal(terms.pool, v21.pool);
      newer++;
    }
  }
  assert.equal(count, 1);
  assert.deepEqual([newer, onIce, bundledReceipts.length], [16, 1, 18]);
});
