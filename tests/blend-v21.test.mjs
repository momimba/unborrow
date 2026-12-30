// A separate node:test process, with both profiles and only the in-memory
// settlement fixture. The real Testnet transport must remain disabled.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeEntry, Contract, Keypair, SorobanDataBuilder, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";

delete process.env.NEXT_PUBLIC_UNBORROW_VM;
globalThis.fetch = () => assert.fail("Network access in an offline test");
const { v2, v21, markets, marketFor } = await import("../lib/exit/market.ts");
const { checkTerms, NETWORK } = await import("../lib/terms.ts");
const { checkOpenForSigning, quoteState } = await import("../lib/chain.ts");
const { actionMessage, requestMessage } = await import("../lib/exit/message.ts");
const { receipt } = await import("../lib/receipts.ts");
const { openLoanArgs, verifyDraft, verifySigned } = await import("../lib/auth.ts");
const { checkLoan, LOAN_COLLATERAL, reviewLoan } = await import("../lib/exit/test-loan.ts");
const { confirmedLoan } = await import("../lib/exit/loan-service.ts");
const { decodeReceipt, decodeRecordedClose, txId } = await import("../lib/proof.ts");
const { reviewOf } = await import("../lib/exit/limits.ts");
const { testnet, checkDispatch } = await import("../lib/exit/network.ts");
const { ice } = await import("../lib/on-ice.ts");
const { actors, marketFixture } = await import("./market-fixture.ts");
const time = 1797947000;
const limits = { maxPayout: "3451234567", repaymentCap: "1320500019", maxFee: "20135791", expiresAt: time + 600 };

async function ok(promise, status = 200) {
  const response = await promise, result = await response.json();
  assert.equal(response.status, status, result.error);
  return result;
}

function desk(t, market) {
  const dir = mkdtempSync(join(tmpdir(), "unborrow-v21-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keys = actors(1, time);
  const f = marketFixture(dir, keys.scenario, market);
  const { borrower, api, req } = f;
  const review = reviewOf(f.position());
  const challenge = (cookie = "", snapshot = review) =>
    api.owner(req({ action: "challenge", review: snapshot, limits }, cookie));
  async function approve(prior = "", snapshot = review) {
    const response = await challenge(prior, snapshot);
    const { challenge: issued } = await ok(response);
    return signed(issued, response.headers.get("set-cookie").split(";")[0]);
  }
  function signed(issued, cookie) {
    const message = requestMessage(f.origin, issued, limits);
    assert(message.includes(market.guard));
    const signature = Buffer.from(keys.owner.signMessage(message)).toString("base64");
    const id = issued.id, dealer = f.dealers[0];
    return {
      id, cookie, signature, read: () => f.makeApi().owner(req(undefined, cookie)),
      create: (proof = signature) =>
        api.owner(req({ action: "create", challenge: issued, limits, signature: proof, signer: borrower }, cookie)),
      owner: (action, data = {}) => api.owner(req({ action, id, borrower, ...data }, cookie)),
      respond: (action, data = {}) => api.dealer(req({ action, dealer, ...data }, "", "/api/dealer/" + id), id),
    };
  }
  function legacy() {
    const { challenge, cookie, seed } = f.legacyRequest(limits);
    return { ...signed(challenge, cookie), seed };
  }
  return { ...f, keys, challenge, approve, legacy };
}

async function openingDesk(t) {
  const f = desk(t, v21);
  const recipient = Keypair.random().publicKey(), borrower = f.borrower;
  f.emptyPosition(recipient);
  const call = (action, data = {}) => f.makeApi().loan(f.req({ action, borrower, recipient, ...data }, "", "/api/test-loan"));
  const prepared = await call("prepare");
  const marker = prepared.headers.get("set-cookie");
  const preview = await ok(prepared);
  const tx = reviewLoan(preview, borrower, recipient, time);
  const send = (target = tx, signer = f.keys.owner) => {
    const signed = new Transaction(target.toXdr(), NETWORK);
    signed.sign(signer);
    return call("open", { hash: txId(signed), envelope: signed.toXdr() });
  };
  return { ...f, recipient, tx, preview, marker, call, send };
}

test("loan recovery requires the same browser marker, origin, borrower and claimed hash", async t => {
  const f = await openingDesk(t);
  const cookie = f.marker.split(";")[0];
  const read = (value = cookie, site) => f.makeApi().owner(f.req(undefined, value, "/api/requests", site));
  assert.match(f.marker, /^cq_loan_.*; Path=\/api\/requests; HttpOnly; SameSite=Strict; Max-Age=3600$/);
  for (const value of [f.borrower, f.recipient, f.preview.hash, f.preview.envelope]) assert(!cookie.includes(value));
  assert.equal(f.preview.cookie, undefined);
  assert.deepEqual(await ok(read()), { request: null });
  f.advance(1);
  const other = await f.call("prepare");
  const draft = other.headers.get("set-cookie").split(";")[0];
  assert.notEqual((await ok(other)).hash, f.preview.hash);
  await ok(f.send());
  f.state.enabled = false;
  const switched = f.req(undefined, cookie);
  switched.headers.set("x-unborrow-borrower", f.recipient);
  assert.deepEqual(await ok(f.api.owner(switched)), { request: null });
  for (const request of [read(""), read(cookie + "x"), read(draft), read(cookie, "http://localhost:3219")])
    assert.deepEqual(await ok(request), { request: null });
  assert.deepEqual(f.opening.lookups, []);
  f.state.miss = true;
  const attempt = { request: null, loan: { hash: f.preview.hash, status: "pending" } };
  assert.deepEqual(await ok(read(draft + "; " + cookie)), attempt);
  f.state.miss = false;
  const receipt = f.opening.record;
  f.opening.record = { ...receipt, txHash: "0".repeat(64) };
  assert.deepEqual(await ok(read()), attempt);
  f.opening.record = receipt;
  const result = await read();
  assert.equal(result.headers.get("set-cookie"), cookie.split("=")[0] + "=; Path=/api/requests; HttpOnly; SameSite=Strict; Max-Age=0");
  assert.deepEqual(await ok(result), { request: null, loan: {
    status: "confirmed", ...confirmedLoan(receipt, f.borrower, f.recipient),
  } });
  f.advance(3600);
  assert.deepEqual(await ok(read()), { request: null });
  assert.deepEqual(f.opening.lookups, Array(3).fill(f.preview.hash));
  assert.equal(f.opening.sends, 1);
  assert.equal(f.state.writes, 1);
});

test("the test loan uses the V2.1 pool, opens once, and becomes an eligible RFQ with a constrained withdrawal", async t => {
  const f = await openingDesk(t);
  const inspect = () => ok(f.api.discover(f.req({ borrower: f.borrower })));
  assert.equal((await inspect()).state, "no-debt");
  assert.equal(f.state.writes, 0);
  f.state.loseSend = true;
  const result = await ok(f.send());
  assert.equal(result.hash, f.preview.hash);
  assert.equal(result.status, "pending");
  f.state.miss = true;
  assert.equal((await ok(f.call("status", { hash: result.hash }))).status, "pending");
  assert.equal((await ok(f.send())).hash, result.hash);
  assert.equal(f.opening.sends, 1);
  assert.equal(f.opening.rechecks, 1);
  f.state.miss = false;
  // Testnet getTransaction can return a decimal string even with a numeric SDK type.
  f.opening.record.createdAt = String(f.opening.record.createdAt);
  const opened = await ok(f.call("status", { hash: result.hash }));
  const view = await inspect();
  assert.equal(opened.status, "confirmed");
  assert.equal(opened.debtShares, view.position.debtShares);
  assert.equal(view.state, "eligible");
  assert.equal(view.position.guard, v21.guard);
  assert.equal(view.position.pool, v21.pool);
  assert.equal(view.position.walletUsdc, "0");
  assert.equal(view.position.debt, "1000000000");
  assert.equal(view.position.collateral, "2850000000");
  assert(BigInt(view.position.headroom) < BigInt(view.withdrawal.amount));
  assert.throws(() => confirmedLoan(f.opening.record, f.borrower, f.borrower));
  const bad = f.opening.record;
  bad.resultMetaXdr.value.operations[0].events.pop();
  assert.throws(() => confirmedLoan(bad, f.borrower, f.recipient), /events/);
});

test("two tabs opening the same loan reconcile one hash and a lost storage reply never triggers a send", async t => {
  const f = await openingDesk(t);
  let other;
  f.state.beforeSwap = async () => {
    f.state.beforeSwap = undefined;
    other = await ok(f.send());
  };
  const result = await ok(f.send());
  assert.deepEqual(result, { hash: f.preview.hash, status: "pending" });
  assert.deepEqual(other, result);
  assert.equal(f.state.writes, 1);
  assert.equal(f.opening.sends, 1);

  const g = await openingDesk(t);
  g.state.loseReply = true;
  await ok(g.send(), 503);
  assert.equal(g.state.writes, 1);
  assert.equal((await ok(g.send())).hash, g.preview.hash);
  await ok(g.call("prepare"), 409);
  assert.equal(g.opening.sends, 0);

  const h = await openingDesk(t);
  h.state.beforeSwap = async () => {
    h.state.beforeSwap = undefined;
    const rival = await h.makeStore().loanAttempt(h.borrower, h.tx.sequence);
    assert(await rival.claim("a".repeat(64), Number(h.tx.timeBounds.maxTime)));
  };
  await ok(h.send(), 409);
  assert.equal(h.opening.sends, 0);
});

test("a loan signature cannot authorize another recipient, a Legacy operation, extra writes or an excessive fee", async t => {
  const { tx, borrower, recipient, preview, call, send, opening, state } = await openingDesk(t);
  const data = checkLoan(tx, borrower, recipient, time);
  const replace = builder => TransactionBuilder.cloneFrom(tx, { sorobanData: builder.build() }).build();
  const legacy = TransactionBuilder.cloneFrom(tx, { sorobanData: data }).clearOperations().addOperation(new Contract(v2.pool)
    .call("submit", ...openLoanArgs(borrower, recipient, LOAN_COLLATERAL))).build();
  const extra = replace(new SorobanDataBuilder(data).appendFootprint([], [new Contract(v2.pool).getFootprint()]));
  const costly = replace(new SorobanDataBuilder(data).setResourceFee(500000n));
  for (const changed of [legacy, extra, costly]) {
    assert.throws(() => reviewLoan({ ...preview, envelope: changed.toXdr(), hash: txId(changed) }, borrower, recipient, time));
    await ok(send(changed), 400);
  }
  assert.throws(() => reviewLoan(preview, borrower, Keypair.random().publicKey(), time));
  assert.throws(() => reviewLoan(preview, borrower, recipient, time + 220));
  await ok(call("prepare", { recipient: borrower }), 400);
  await ok(call("prepare", { pool: v2.pool }), 400);
  await ok(send(tx, Keypair.random()), 400);
  state.enabled = false;
  const disabled = await call("prepare");
  assert.equal(disabled.headers.get("set-cookie"), null);
  assert.equal((await ok(disabled)).enabled, false);
  await ok(send(), 409);
  state.enabled = true;
  state.input.status = 0;
  await ok(send(), 503);
  assert.equal(opening.sends, 0);
  assert.equal(state.writes, 0);
});

test("public RFQs discover and create only Blend V2.1 when both loans exist", async t => {
  const f = desk(t, v21);
  f.state.alternative = { ...f.state.input, market: v2, status: v2.allowedStatus };
  const view = await ok(f.api.discover(f.req({ borrower: f.borrower })));
  assert.equal(view.position.guard, v21.guard);
  assert.equal(view.alternatives, undefined);
  const approved = await f.approve();
  const { request } = await ok(approved.create(), 201);
  assert.equal(request.guard, v21.guard);
  assert.equal(request.pool, v21.pool);
  assert.equal(f.state.writes, 1);
});

test("a V2-only address has no public RFQ position or fallback", async t => {
  const f = desk(t, v2);
  const view = await ok(f.api.discover(f.req({ borrower: f.borrower })));
  assert.equal(view.state, "no-debt");
  assert.equal(view.position, undefined);
  assert.equal(view.alternatives, undefined);
});

test("new V2 challenges and previously signed V2 creates are rejected without writes", async t => {
  const f = desk(t, v2);
  const prior = f.legacy();
  for (const response of [await f.challenge(), await prior.create()]) {
    const result = await ok(response, 409);
    assert.match(result.error, /Blend V2\.1/);
    assert(!response.headers.has("set-cookie"));
  }
  assert.equal(f.state.attempts, 0);
  assert.equal(await f.makeStore().read(prior.id), undefined);
});

test("stored V2 requests retain owner and dealer views, session recovery and cancellation", async t => {
  const f = desk(t, v2);
  const prior = f.legacy();
  assert(await prior.seed());
  const { id } = prior, signer = f.borrower;
  assert.equal((await ok(prior.read())).request.guard, v2.guard);
  const dealer = () => f.api.dealer(f.req(undefined, "", "/api/dealer/" + id), id);
  assert.equal((await ok(dealer())).pool, v2.pool);
  const response = await f.api.owner(f.req({ action: "recoveryChallenge", id, signer }));
  const { ticket } = await ok(response);
  assert.equal(ticket.guard, undefined);
  const signature = Buffer.from(f.keys.owner.signMessage(actionMessage(f.origin, ticket))).toString("base64");
  const restored = await f.makeApi().owner(f.req({ action: "recover", id, signer, ticket, signature },
    response.headers.get("set-cookie").split(";")[0]));
  assert.equal((await ok(restored)).request.id, id);
  await ok(prior.read(), 403);
  const cookie = restored.headers.get("set-cookie").split(";")[0];
  f.state.alternative = { ...f.state.input, market: v21, status: v21.allowedStatus };
  const view = await ok(f.api.discover(f.req({ borrower: signer })));
  const review = reviewOf(view.position);
  const blocked = await f.challenge(cookie, review);
  await ok(blocked, 409);
  assert(!blocked.headers.has("set-cookie"));
  const { request } = await ok(f.api.owner(f.req({ action: "cancel", id, borrower: signer }, cookie)));
  assert.equal(request.status, "cancelled");
  assert.equal((await ok(dealer())).status, "cancelled");
  assert.equal((await ok(f.challenge(cookie, review))).challenge.snapshot.guard, v21.guard);
  assert.equal(f.state.sends, 0);
});

test("the historical public V2 receipt still verifies offline", async () => {
  const saved = await receipt("cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df", true);
  assert.equal(saved.verificationSource, "saved_archive");
  assert.equal(saved.terms.guard, v2.guard);
  assert.equal(saved.terms.pool, v2.pool);
  assert.equal(saved.residualDebt, "0");
  assert.equal(saved.residualShares, "0");
});

async function reviewed(t, market, blockedInput) {
  const f = desk(t, market);
  const approval = market === v2 ? f.legacy() : await f.approve();
  if (market === v2) assert(await approval.seed());
  else await ok(approval.create(), 201);
  const { id, cookie, signature, read, owner, respond } = approval;
  const { ticket } = await ok(respond("declineChallenge"));
  assert(actionMessage(f.origin, ticket).includes("Guard " + market.guard));
  const draft = await ok(respond("preview", { payout: "3200000001" }));
  const q = draft.quote;
  const signedEntry = (await authorizeEntry(verifyDraft(q), f.keys.dealers[0], q.terms.expiryLedger, NETWORK)).toXdr("base64");
  if (market === v21) {
    await assert.rejects(quoteState(q.terms), /Direct quotes require the V2 market/);
    await assert.rejects(checkOpenForSigning(q.terms, 1), /Direct quotes require the V2 market/);
  }
  const other = market === v2 ? v21 : v2;
  const mixed = { ...q.terms, pool: other.pool, guard: other.guard };
  assert.throws(() => checkTerms({ ...q.terms, pool: other.pool }));
  assert.throws(() => checkTerms({ ...q.terms, guard: other.guard }));
  assert.throws(() => verifySigned({ ...q, terms: mixed, signedEntry }));
  const switched = { ...draft, ticket: { ...draft.ticket, guard: other.guard } };
  await ok(respond("offer", { draft: switched, signedEntry }), 403);
  await ok(respond("offer", { draft, signedEntry }));
  f.advance();
  if (blockedInput) Object.assign(f.state, blockedInput);
  const { comparison } = await ok(owner("compare"));
  if (blockedInput) {
    assert.notEqual(comparison.offers[0].outcome, "eligible");
    await ok(owner("select", { revision: comparison.revision, hash: q.id }), 409);
    assert.equal((await read().then(ok)).request.selection, undefined);
    assert.equal(f.state.sends, 0);
    return;
  }
  const { request } = await ok(owner("select", { revision: comparison.revision, hash: q.id }));
  const attempt = { attempt: request.selection.id, txHash: request.selection.txHash };
  const { envelope } = await ok(owner("signing", attempt));
  const tx = new Transaction(envelope, NETWORK);
  tx.sign(f.keys.owner);
  return { ...f, q, id, cookie, signature, read, attempt, tx, request, submit: () => owner("submit", { ...attempt, envelope: tx.toXdr() }),
    reconcile: () => owner("reconcile", attempt), signing: () => owner("signing", attempt) };
}

test("Default allowlist excludes On Ice, arbitrary guards and live submission", () => {
  assert.deepEqual(markets, [v2, v21]);
  assert(!testnet.enabled());
  for (const guard of [ice.guard, v21.pool, v21.backstop]) assert.throws(() => marketFor(NETWORK, guard));
  assert.throws(() => marketFor("other network", v21.guard));
});

for (const market of [v2, v21]) test(market.name + " fixes the resource budget once before selection", async t => {
  const f = await reviewed(t, market);
  const readTx = async () => new Transaction((await ok(f.signing())).envelope, NETWORK);
  const tx = await readTx(), data = tx.toEnvelope().value.tx.ext.value;
  const cpu = market === v21 ? 10_000 : 0;
  const cost = BigInt(f.state.fee) + (market === v21 ? 3n : 0n);
  assert.equal(data.resources.instructions, f.state.instructions + cpu);
  assert.equal(data.resources.diskReadBytes, 8192);
  assert.equal(data.resources.writeBytes, 1024);
  assert.equal(data.resourceFee, cost + (cost + 9n) / 10n);
  assert.equal(BigInt(tx.fee), data.resourceFee + 1000n);
  f.state.instructions += cpu;
  f.state.fee = Number(data.resourceFee);
  assert.equal((await readTx()).toXdr(), tx.toXdr());
  f.state.instructions++;
  await ok(f.signing(), 409);
  f.state.instructions--;
  f.state.fee++;
  await ok(f.signing(), 409);
  assert.equal((await ok(f.read())).request.selection.txHash, f.attempt.txHash);
  assert.equal(f.state.sends, 0);
});

test("v2.1 refuses a CPU reserve beyond either the network limit or 0.5 XLM", async t => {
  await reviewed(t, v21, { instructions: 399_990_001 });
  await reviewed(t, v21, { fee: 4_998_998 });
});

test("v2.1 pre-sign diagnostics contain only the reason, failed checks and numeric budgets", async t => {
  const f = await reviewed(t, v21);
  const prior = process.env.VERCEL_ENV;
  t.after(() => {
    if (prior === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prior;
  });
  process.env.VERCEL_ENV = "preview";
  const logs = [];
  t.mock.method(console, "warn", line => logs.push(JSON.parse(line)));
  const prepared = { instructions: 510000, diskReadBytes: 8192, writeBytes: 1024,
    resourceFee: 2750004, gross: 2751004, readOnly: 9, readWrite: 9 };
  for (const [instructions, fee, reason, field] of [
    [510001, 2500000, "resources", "instructions"],
    [500000, 2750005, "resource_fee", "resourceFee"],
  ]) {
    f.state.instructions = instructions;
    f.state.fee = fee;
    const body = await ok(f.signing(), 409);
    assert.deepEqual(Object.keys(body), ["error"]);
    assert.deepEqual(logs.filter(l => l.event === "rfq.resources"), [{
      event: "rfq.resources", reason, fields: [field], prepared,
      fresh: { ...prepared, instructions, resourceFee: fee, gross: fee + 1000 },
    }]);
    logs.length = 0;
  }
  assert.equal(f.state.sends, 0);
});

for (const market of [v2, v21]) {
  test(market.name + " binds the last pre-send check to its signed market with real transport disabled", async t => {
    const f = await reviewed(t, market);
    const { tx, request, state } = f;
    const other = market === v2 ? v21 : v2;
    checkDispatch(tx, request, state.time);
    for (const change of [{ guard: other.guard }, { pool: other.pool }, { status: "pending" },
      { maxFee: "1" }, { borrower: request.selection.terms.dealer }, { selection: undefined },
      { selection: { ...request.selection, txHash: "0".repeat(64) } }])
      assert.throws(() => checkDispatch(tx, { ...request, ...change }, state.time));
    assert.throws(() => checkDispatch(tx, request, request.expiresAt));
    assert(!testnet.enabled());
    let attempted = false;
    await assert.rejects(testnet.send(tx, request, () => { attempted = true; }), /disabled/);
    assert.equal(attempted, false);
    assert.equal(state.sends, 0);
  });

  if (market === v21) test(market.name + " rechecks the exact status at discovery, challenge and creation", async t => {
    const f = desk(t, market);
    const { create } = await f.approve();
    for (const status of [0, 1, 2, 3, 4, 5, 6, 99]) {
      if (status === market.allowedStatus) continue;
      f.state.input.status = status;
      const view = await ok(f.api.discover(f.req({ borrower: f.borrower })));
      assert.equal(view.state, "unsupported");
      assert.equal(view.position.headroom, null);
      assert.equal(view.alternatives, undefined);
      await ok(f.challenge(), 409);
      await ok(create(), 409);
    }
    assert.equal(f.state.writes, 0);
  });

  test(market.name + " binds the entire RFQ and receipt to the selected pool and Guard", async t => {
    const f = await reviewed(t, market);
    const { request } = await ok(f.submit());
    assert.equal(request.status, "settled");
    assert.equal(f.state.sends, 1); // in-memory fixture only
    for (const receipt of [decodeReceipt(f.state.record), decodeRecordedClose(f.state.record)]) {
      assert.equal(receipt.terms.guard, market.guard);
      assert.equal(receipt.terms.pool, market.pool);
      assert.equal(receipt.residualShares, "0");
      assert.equal(receipt.residualDebt, "0");
    }
    const other = market === v2 ? v21 : v2;
    const terms = { ...f.q.terms, pool: other.pool, guard: other.guard };
    assert.throws(() => decodeReceipt(f.state.record, { ...f.q, terms }));
    assert.equal(f.state.saves, 1);
  });

  test(market.name + " restores a refusal without authorizing a replacement RFQ", async t => {
    const f = await reviewed(t, market);
    f.state.loseReply = true;
    f.state.beforeSwap = () => { f.state.enabled = false; };
    await ok(f.submit());
    f.state.beforeSwap = undefined;
    f.state.enabled = true;
    const { request } = await ok(f.read());
    assert.equal(request.status, "rejected");
    assert.equal(request.rejection, "submission_disabled");
    assert.equal(request.selection.txHash, f.attempt.txHash);
    if (market === v2) {
      await ok(f.challenge(f.cookie, reviewOf(f.position())), 409);
      assert.equal((await ok(f.read())).request.status, "rejected");
      return;
    }
    const review = reviewOf(f.position());
    f.state.input.status = 3;
    const blocked = await f.challenge(f.cookie, review);
    await ok(blocked, 409);
    assert(!blocked.headers.has("set-cookie"));
    f.state.input.status = market.allowedStatus;
    const next = await f.approve(f.cookie, review);
    assert.notEqual(next.id, f.id);
    await ok(next.create(f.signature), 403);
    f.state.input.walletUsdc = 1n;
    await ok(next.create(), 409);
    assert.equal(await f.makeStore().read(next.id), undefined);
    f.state.input.walletUsdc = 0n;
    const fresh = (await ok(next.create(), 201)).request;
    assert.equal(fresh.status, "open");
    assert.equal(fresh.guard, market.guard);
    assert.equal(fresh.pool, market.pool);
    assert.equal(fresh.selection, undefined);
    assert.equal(fresh.responses, undefined);
    assert.deepEqual((await ok(next.owner("compare"))).comparison.offers, []);
    assert.equal((await ok(f.submit())).request.status, "rejected");
    assert.equal(f.state.sends, 0);
    assert.equal(f.state.saves, 0);
  });

  test(market.name + " refuses a status change after borrower approval", async t => {
    const f = await reviewed(t, market);
    f.state.input.status = market === v2 ? 1 : 3;
    await ok(f.submit(), 409);
    assert.equal(f.state.sends, 0);
  });
}

for (const [reason, change] of [
  ["resources", f => { f.state.instructions += 10_001; }],
  ["resource_fee", f => { f.state.fee = 2_750_005; }],
  ["pool_status", f => { f.state.input.status = 3; }],
  ["funding", f => { f.state.accounts[f.dealers[0]].spendable = "0"; }],
  ["request_window", f => { f.state.time = limits.expiresAt - 5; }],
  ["stale_read", f => { f.state.time += 31; }],
  ["submission_disabled", f => { f.state.enabled = false; }],
  ["simulation_enforce", f => { f.state.simulateFailure = true; }],
]) {
  test("v2.1 rejects before dispatch and preserves the original hash on " + reason, async t => {
    const f = await reviewed(t, v21);
    f.state.beforeSwap = () => {
      f.state.beforeSwap = undefined;
      change(f);
    };
    const { request } = await ok(f.submit());
    assert.equal(request.status, "rejected");
    assert.equal(request.rejection, reason);
    assert.equal(request.selection.txHash, f.attempt.txHash);
    assert.equal(f.state.sends, 0);
    assert.equal(f.state.saves, 0);
    const { record } = await f.makeStore().read(f.id);
    assert.equal(record.book.pending, undefined);
    assert.equal(record.book.envelope, undefined);
    assert.deepEqual(record.book.participants, []);
    const dealer = await ok(f.api.dealer(new Request(f.origin + "/api/dealer/" + f.id, {
      headers: { host: new URL(f.origin).host, origin: f.origin },
    }), f.id));
    assert.equal(dealer.status, "closed");
    assert(!("rejection" in dealer || "selection" in dealer));
    const writes = f.state.writes;
    f.state.time = limits.expiresAt + 1;
    for (const action of [f.read, f.submit, f.reconcile]) {
      const current = (await ok(action())).request;
      assert.equal(current.status, "rejected");
      assert.equal(current.rejection, reason);
      assert.equal(current.selection.txHash, f.attempt.txHash);
    }
    await ok(f.signing(), 409);
    assert.equal(f.state.writes, writes);
    assert.equal(f.state.sends, 0);
  });
}

for (const market of [v2, v21]) test(market.name + " unknown delivery blocks a new RFQ and any resend", async t => {
  const f = await reviewed(t, market);
  f.state.loseReply = f.state.loseSend = f.state.miss = true;
  const { request } = await ok(f.submit());
  assert.equal(request.status, "pending");
  assert.equal(f.state.sends, 1);
  if (market === v2) f.state.alternative = { ...f.state.input, market: v21, status: v21.allowedStatus };
  const view = await ok(f.api.discover(f.req({ borrower: f.borrower })));
  assert.equal(view.position.guard, v21.guard);
  const blocked = await f.challenge(f.cookie, reviewOf(view.position));
  await ok(blocked, 409);
  assert(!blocked.headers.has("set-cookie"));
  f.state.input.status = 3;
  f.state.time = limits.expiresAt + 1;
  for (const action of [f.read, f.submit, f.reconcile]) {
    const current = (await ok(action())).request;
    assert.equal(current.status, "pending");
    assert.equal(current.selection.txHash, f.attempt.txHash);
    assert.equal(current.rejection, undefined);
  }
  f.state.miss = false;
  const resolved = (await ok(f.reconcile())).request;
  assert.equal(resolved.status, "settled");
  assert.equal(resolved.settlement.txHash, f.attempt.txHash);
  assert.equal(f.state.sends, 1);
});
