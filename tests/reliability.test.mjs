import assert from "node:assert/strict";
import test from "node:test";
import { Transaction, xdr } from "@stellar/stellar-sdk";
import { deploymentEntries } from "./deployment-fixture.ts";
import { confirmOnce } from "../app/sandbox/warm.ts";
import { setup } from "../lib/funding.ts";
import { restoreReceipt } from "../app/sandbox/restoration.ts";
import { recheck, submitSettlement } from "../app/sandbox/settlement.ts";
import { archivedRecord } from "../lib/archive.ts";
import { checking, comparison, loan, result as receipt, verified } from "./sandbox-replay.ts";
import tight from "../records/sandbox/tight.json" with { type: "json" };
import finalized from "../records/receipts/run1-tight.json" with { type: "json" };
import { waitForAccrual } from "../lib/accrual.ts";
import { assertTestnet, checkOpenForSigning, server } from "../lib/chain.ts";
import { call } from "../lib/client.ts";
import { collateralAfter } from "../lib/collateral.ts";
import { applyIssues, bestOffer, checkCompetition, checkRefreshed, unavailable } from "../lib/competition.ts";
import { rank as marketRank } from "../lib/exit/comparison.ts";
import { checkDebit, feeBid, FeeIncrease, feeLimit } from "../lib/sandbox-fee.ts";
import { retryRead, TestnetRpc } from "../lib/retry.ts";
import { submit } from "../lib/submit.ts";
import { NETWORK, RATE, RPC_URL, verifyAccrual } from "../lib/terms.ts";

const initial = {
  ...tight.observations.signedAt, ledger: 100, dRate: String(RATE), debtShares: "1000000000", debt: "1000000000",
};
const next = { ...initial, ledger: 101, dRate: String(RATE + 1n), debt: "1000000001" };
const q = {
  state: "DEALER_SIGNED", sandbox: { before: tight.before }, signedAt: initial,
  terms: { debtShares: initial.debtShares, cap: "1005000000", expiryLedger: 200 },
};

test("Best terms in Sandbox and Marketplace use the same net stroops, fee and quote hash", () => {
  const [a, b] = comparison.offers;
  function checkPair(remainingA, maxFeeA, remainingB, maxFeeB, winner) {
    const pair = [
      { ...a, tieBreaker: "0".repeat(64), remaining: remainingA, maxFee: maxFeeA },
      { ...b, tieBreaker: "f".repeat(64), remaining: remainingB, maxFee: maxFeeB },
    ];
    for (const offers of [pair, pair.toReversed()]) {
      assert.equal(bestOffer({ ...comparison, offers }), winner.id);
      const market = offers.map(({ dealer, tieBreaker, remaining, maxFee }) =>
        ({ dealer, hash: tieBreaker, retained: remaining, gross: maxFee, outcome: "eligible" }));
      assert.equal(market.toSorted(marketRank)[0].dealer, winner.dealer);
    }
  }
  checkPair("300000000", "1400000", "299900000", "500000", b); // 29.86 vs 29.94 XLM
  checkPair("300000000", "600000", "299900000", "500000", b); // lower fee on equal net
  checkPair("300000000", "600000", "300000000", "600000", a); // hash, not Sandbox UUID
  // Rounding the burn up and the remaining shares down costs B one stroop.
  // Subtracting the payout directly from 45 XLM would incorrectly award B the tie.
  const after = payout => collateralAfter(300_000_000n, 3n * RATE / 2n, payout).remaining;
  assert.equal(after(150_100_000n), "299899999");
  checkPair(after(150_000_000n), "600000", after(150_100_000n), "500000", a);
  checkPair("9007199254740992", "500000", "9007199254740993", "500000", b);
});

test("competition requires two live dealers and compares remaining XLM net of each fee limit", () => {
  const [a, b] = comparison.offers;
  const rank = (...offers) => bestOffer({ ...comparison, offers });
  assert.equal(rank(a, b), b.id);
  assert.equal(rank(b, a), b.id);
  const tied = { ...a, remaining: b.remaining };
  assert.equal(rank(tied, b), a.tieBreaker < b.tieBreaker ? a.id : b.id);
  assert.equal(rank(tied, { ...b, maxFee: String(BigInt(b.maxFee) + 1n) }), a.id);
  assert.equal(rank(a), undefined);
  assert.equal(rank(a, { ...b, dealer: a.dealer }), undefined);
  assert.equal(rank(a, { ...b, id: a.id }), undefined);
  assert.equal(rank(a, { ...b, simulationLedger: comparison.ledger - 1 }), undefined);
  assert.equal(rank(a, { ...b, simulationLedger: comparison.expiryLedger }), undefined);
  assert.equal(bestOffer({ ...comparison, debt: String(BigInt(comparison.cap) + 1n) }), undefined);
  assert.equal(bestOffer({ ...comparison, debt: "0" }), undefined);
  assert.equal(bestOffer({ ...comparison, debtShares: "0" }), undefined);
  for (const issue of ["expired", "changed", "cancelled", "funds", "cap", "unavailable", "fee"]) {
    assert.equal(rank(a, unavailable(b, issue)), undefined);
    assert.equal(rank(unavailable(a, issue), b), undefined);
  }
});

test("a fresh fee bid can change within the limit, but the reviewed XDR must keep the original authority", () => {
  const unsigned = (change = () => {}) => {
    const tx = new Transaction(finalized.envelopeXdr, NETWORK);
    tx.signatures.splice(0);
    const envelope = tx.toEnvelope();
    const body = envelope.value.tx;
    const dealer = body.operations[0].body.value.auth.find(entry =>
      entry.credentials.type === "sorobanCredentialsAddressV2");
    change(body, dealer.credentials.value);
    return new Transaction(envelope.toXdr("base64"), NETWORK);
  };
  const original = unsigned();
  const check = next => checkRefreshed(original, next, checking.quote, String(BigInt(original.fee) + 1n));
  check(unsigned(body => { body.fee++; body.ext.value.resourceFee++; }));
  for (const change of [
    body => { body.fee += 2; }, body => { body.seqNum++; },
    (_, credential) => { credential.nonce++; },
    (_, credential) => { credential.signatureExpirationLedger++; },
    body => { body.operations[0].body.value.auth.reverse(); },
    body => { body.operations[0].body.value.auth.pop(); },
  ]) assert.throws(() => check(unsigned(change)));
  assert.throws(() => check(new Transaction(finalized.envelopeXdr, NETWORK)));
});

test("the approved maximum covers the gross bid, including all rent, with no projected refund", async t => {
  const tx = new Transaction(finalized.envelopeXdr, NETWORK);
  tx.signatures.splice(0);
  // Replay Pass 3's measured inclusive bid and resource amount on an unsigned
  // fixture. No transaction or resource change is ever submitted.
  const wire = tx.toEnvelope();
  const bid = (total, resource) => {
    wire.value.tx.fee = total;
    wire.value.tx.ext.value.resourceFee = resource;
    return new Transaction(wire.toXdr("base64"), NETWORK);
  };
  const reviewed = bid(176619157, 176618157n);
  assert.equal(feeBid(reviewed, "176618157"), 176619157n);
  assert.equal(feeLimit(reviewed, "10000000000"), "176700000");
  assert.throws(() => feeBid(reviewed, "176618158"));
  for (const resource of [-1n, 0n, 176619157n, 176619158n])
    assert.throws(() => feeBid(bid(176619157, resource)));
  for (const limit of ["153610357", "176618257", "176619156"])
    assert.throws(() => checkDebit(reviewed, limit), FeeIncrease);
  checkRefreshed(reviewed, bid(176700000, 176699000n), checking.quote, "176700000");
  assert.throws(() => checkRefreshed(reviewed, bid(176700001, 176699001n), checking.quote, "176700000"), FeeIncrease);
  const send = t.mock.method(server, "sendTransaction", () => assert.fail("over-budget send"));
  const signed = new Transaction(finalized.envelopeXdr, NETWORK);
  await assert.rejects(submitSettlement(signed, checking.quote, loan, () => {}, false, String(BigInt(signed.fee) - 1n)),
    FeeIncrease);
  assert.equal(send.mock.calls.length, 0);
});

test("one simulation crossing the shared expiry or cap invalidates both offers, a funding failure only one", () => {
  const pair = comparison.offers;
  for (const issue of ["expired", "cap"]) {
    for (const issues of [[undefined, issue], [issue, undefined]]) {
      const results = applyIssues(pair, issues);
      assert.deepEqual(results.map(o => o.issue), [issue, issue]);
      assert(results.every(o => o.remaining === undefined && o.maxFee === undefined));
    }
  }
  const partial = applyIssues(pair, ["funds", undefined]);
  assert.equal(partial[0].issue, "funds");
  assert.equal(partial[1], pair[1]);
  assert.deepEqual(applyIssues(partial, []), partial);
  assert.equal(bestOffer({ ...comparison, offers: partial }), undefined);
});

test("the other dealer and the loan stay bound across the final preparation", () => {
  const competition = {
    otherId: comparison.offers[0].id, otherDealer: comparison.offers[0].dealer,
    recipient: "recipient", otherBalances: { xlm: "321", usdc: "456" },
  };
  const original = { ...checking.quote, sandbox: { ...checking.quote.sandbox, competition } };
  checkCompetition(original, structuredClone(original));
  for (const fields of [{ otherId: "replacement" }, { otherDealer: original.terms.dealer },
    { recipient: original.terms.borrower }, { otherBalances: { xlm: "321", usdc: "455" } }]) {
    const changed = structuredClone(original);
    Object.assign(changed.sandbox.competition, fields);
    assert.throws(() => checkCompetition(original, changed), /pair changed/);
  }
  const changed = structuredClone(original);
  changed.sandbox.before.loan.txHash = "0".repeat(64);
  assert.throws(() => checkCompetition(original, changed), /pair changed/);
});

test("Sandbox accepts exactly one accrued base unit at the first new ledger, never the signing ledger", async () => {
  const heads = [100, 100, 101];
  const progress = [];
  let reads = 0;
  const observed = await waitForAccrual(q, l => progress.push(l), {
    latest: async () => heads.shift(), wait: async () => {}, snapshot: async () => { reads++; return next; },
  });
  assert.equal(reads, 1);
  assert.equal(observed, next);
  assert.deepEqual(progress, [100, 101]);
  assert.throws(() => verifyAccrual(q, { ...next, ledger: 100 }), /Wait for ledger/);
  assert.throws(() => verifyAccrual(q, { ...initial, ledger: 101 }), /not increased/);
  assert.throws(() => verifyAccrual({ ...q, sandbox: undefined }, next), /Wait for ledger 105/);
  assert.throws(() => verifyAccrual(q, { ...next, debt: "1000000002" }), /Blend rate/);
  assert.throws(() => verifyAccrual({ ...q, terms: { ...q.terms, cap: initial.debt } }, next), /exceeds/);
});

test("flat debt keeps polling, stale samples, changed shares, expiry and stalled chains cannot authorize", async () => {
  const heads = [101, 101, 102];
  const samples = [initial, { ...initial, ledger: 101 }, { ...next, ledger: 102 }];
  const reads = { latest: async () => heads.shift(), snapshot: async () => samples.shift(), wait: async () => {} };
  const result = await waitForAccrual(q, () => {}, reads);
  assert.equal(result.ledger, 102);
  await assert.rejects(waitForAccrual(q, () => {}, {
    ...reads, latest: async () => 101, snapshot: async () => ({ ...next, collateralShares: "1" }),
  }), /position changed/);
  await assert.rejects(waitForAccrual(q, () => {}, { ...reads, latest: async () => 200 }), /expires/);
  await assert.rejects(waitForAccrual(q, () => {}, { ...reads, latest: async () => 119 }), /window/);
  let polls = 0;
  await assert.rejects(waitForAccrual(q, () => {}, { ...reads, latest: async () => { polls++; return 100; } }),
    /wait limit/);
  assert.equal(polls, 75);
});

test("the Sandbox deadline also bounds an unresponsive RPC", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const stuck = waitForAccrual(q, () => {}, { latest: () => new Promise(() => {}) });
  const check = assert.rejects(stuck, /timed out/);
  t.mock.timers.tick(75_000);
  await check;
});

test("read retries are bounded and exclude validation, request and contract errors", async () => {
  for (const error of [{ response: { status: 429 } }, { status: 503 }, new TypeError("fetch failed"),
    { cause: { code: "ECONNRESET" } }, new Error("timeout of 5000ms exceeded"), new DOMException("", "TimeoutError")]) {
    const waits = [];
    let attempts = 0;
    const value = await retryRead(async () => { if (++attempts < 3) throw error; return 42; }, async ms => waits.push(ms));
    assert.deepEqual(waits, [250, 750]);
    assert.equal(value, 42);
  }
  for (const error of [new Error("Error(Contract, #1205)"), new Error("Bad XDR"), { status: 400 },
    { status: 404 }, { name: "AbortError" }, { code: "ECONNABORTED" }, { status: 500 }]) {
    let calls = 0;
    await assert.rejects(retryRead(async () => { calls++; throw error; }, async () => {}));
    assert.equal(calls, error.status === 500 ? 3 : 1);
  }
});

test("the Stellar SDK retries a timed-out read once, never a submission", async t => {
  const rpc = new TestnetRpc("https://rpc.invalid", { timeout: 12_000 });
  const methods = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    methods.push(JSON.parse(init.body).method);
    if (methods.length === 2) return Response.json({ jsonrpc: "2.0", id: 1, result: { passphrase: NETWORK } });
    // Let the installed SDK translate fetch's timeout into its own transport error.
    throw new DOMException("private transport detail", "TimeoutError");
  });
  assert.equal((await rpc.getNetwork()).passphrase, NETWORK);
  assert.deepEqual(methods, ["getNetwork", "getNetwork"]);
  await assert.rejects(rpc.getLatestLedger(), { code: "ECONNABORTED" });
  assert.deepEqual(methods.splice(2), ["getLatestLedger", "getLatestLedger"]);
  await assert.rejects(rpc.sendTransaction({ toXdr: () => "mock-only" }), { code: "ECONNABORTED" });
  assert.deepEqual(methods.slice(2), ["sendTransaction"]);
});

test("RPC timeout backoff is bounded even with mixed failures and excludes cancellations", async t => {
  const rpc = new TestnetRpc("https://rpc.invalid");
  const waits = [];
  t.mock.method(globalThis, "setTimeout", (resolve, ms) => { waits.push(ms); queueMicrotask(resolve); });
  let failures;
  const post = t.mock.method(rpc.httpClient, "post", async () => { throw failures.shift(); });
  for (const pair of [
    [{ code: "ECONNABORTED" }, { status: 503 }],
    [new DOMException("", "TimeoutError"), new DOMException("", "TimeoutError")],
    [new Error("timeout of 12000 ms exceeded"), new Error("timeout of 12000ms exceeded")],
    [{ status: 429 }, { name: "TimeoutError" }],
  ]) {
    failures = [...pair];
    await assert.rejects(rpc.getNetwork(), e => e === pair[1]);
    assert.deepEqual(waits.splice(0), [250]);
  }
  for (const error of [{ name: "AbortError", code: "ECONNABORTED" }, { code: "ERR_CANCELED" },
    { response: { status: 400 } }, { code: -32602 }]) {
    failures = [{ ...error, message: "timeout of 12000 ms exceeded" }];
    const calls = post.mock.calls.length;
    await assert.rejects(rpc.getNetwork());
    assert.equal(post.mock.calls.length, calls + 1);
    assert.deepEqual(waits, []);
  }
});

function productionDiagnostics(t) {
  const prior = process.env.VERCEL_ENV;
  t.after(() => {
    if (prior === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prior;
  });
  process.env.VERCEL_ENV = "production";
  const logs = [];
  t.mock.method(console, "warn", (...args) => logs.push(args));
  return () => logs.splice(0).map(args => {
    assert.equal(args.length, 1);
    const { durationMs, ...event } = JSON.parse(args[0]);
    assert(Number.isSafeInteger(durationMs) && durationMs >= 0);
    return event;
  });
}

test("Production RPC diagnostics contain only the method, safe code and attempt metadata", async t => {
  const rpc = new TestnetRpc("https://rpc.invalid/private");
  const logs = productionDiagnostics(t);
  const failures = [{ code: "ECONNABORTED" }, { code: -32602 }, { code: "private-code" },
    { response: { status: 403, data: "private-response" } }, { code: "ECONNABORTED" }, { code: -32602 }];
  t.mock.method(rpc.httpClient, "post", async () => {
    throw { ...failures.shift(), message: "private-message", data: finalized.envelopeXdr };
  });
  await assert.rejects(rpc.getTransaction(finalized.txHash));
  await assert.rejects(rpc.getNetwork());
  await assert.rejects(rpc.getLatestLedger());
  process.env.VERCEL_ENV = "development";
  await assert.rejects(rpc.getNetwork());
  assert.equal(failures.length, 0);
  assert.deepEqual(logs(), [
    { event: "rpc.read", method: "getTransaction", code: "ECONNABORTED", attempt: 1, retry: true },
    { event: "rpc.read", method: "getTransaction", code: -32602, attempt: 2, retry: false },
    { event: "rpc.read", method: "getNetwork", code: "UNKNOWN", attempt: 1, retry: false },
    { event: "rpc.read", method: "getLatestLedger", code: "HTTP_403", attempt: 1, retry: false },
  ]);
});

test("Production network checks distinguish invalid replies from a wrong passphrase without retries", async t => {
  const logs = productionDiagnostics(t);
  let result;
  const post = t.mock.method(server.httpClient, "post", async (_, body) => {
    assert.equal(body.method, "getNetwork");
    return { data: { result } };
  });
  for (result of [undefined, {}, { passphrase: 42 }, { passphrase: "" }, { passphrase: "private-network" }]) {
    const before = post.mock.calls.length;
    await assert.rejects(assertTestnet());
    assert.equal(post.mock.calls.length, before + 1);
    assert.deepEqual(logs(), [{ event: "rpc.check", method: "getNetwork",
      code: result?.passphrase === "private-network" ? "NETWORK_MISMATCH" : "INVALID_NETWORK_RESPONSE" }]);
  }
  result = { passphrase: NETWORK };
  await assertTestnet();
  process.env.VERCEL_ENV = "development";
  result = { passphrase: "private-network" };
  await assert.rejects(assertTestnet(), /Stellar Testnet RPC required/);
  assert.deepEqual(logs(), []);
});

test("Production ledger decoding reports no raw entries, retries or duplicate transport errors", async t => {
  const logs = productionDiagnostics(t);
  const rpc = new TestnetRpc("https://rpc.invalid/private");
  const entry = deploymentEntries()[0];
  const key = xdr.LedgerKey.fromXdr(entry.key, "base64");
  let result, failure;
  const post = t.mock.method(rpc.httpClient, "post", async (_, body) => {
    assert.equal(body.method, "getLedgerEntries");
    if (failure) throw failure;
    return { data: { result } };
  });
  for (result of [undefined, { entries: [{ private: finalized.envelopeXdr }] },
    { entries: [{ key: entry.key, xdr: "invalid-xdr" }] }]) {
    const before = post.mock.calls.length;
    await assert.rejects(rpc.getLedgerEntries(key));
    assert.equal(post.mock.calls.length, before + 1);
    assert.deepEqual(logs(), [{ event: "rpc.check", method: "getLedgerEntries", code: "LEDGER_DECODE_FAILED" }]);
  }
  failure = Object.assign(new Error("private-provider-error"), { response: { status: 403 } });
  await assert.rejects(rpc.getLedgerEntries(key), e => e === failure);
  assert.deepEqual(logs(), [
    { event: "rpc.read", method: "getLedgerEntries", code: "HTTP_403", attempt: 1, retry: false },
  ]);
  failure = undefined;
  result = { latestLedger: 100, entries: [entry] };
  assert((await rpc.getLedgerEntries(key)).entries[0].key.equals(key));
  process.env.VERCEL_ENV = "development";
  result = { entries: [{}] };
  await assert.rejects(rpc.getLedgerEntries(key), /invalid ledger entry/);
  assert.equal(post.mock.calls.length, 6);
  assert.deepEqual(logs(), []);
});

test("the actual SDK retries a 429 lookup and coordinator retries GET only", async t => {
  const rpc = new TestnetRpc(RPC_URL);
  let posts = 0;
  t.mock.method(rpc.httpClient, "post", async (_, body) => {
    assert.equal(body.method, "getTransaction");
    if (++posts === 1) throw { response: { status: 429 } };
    return { data: { result: { status: "NOT_FOUND" } } };
  });
  assert.equal((await rpc.getTransaction(finalized.txHash)).status, "NOT_FOUND");
  assert.equal(posts, 2);
  let gets = 0, writes = 0;
  t.mock.method(globalThis, "fetch", async (_, { method }) => {
    if (method === "POST") { writes++; throw new TypeError("fetch failed"); }
    return ++gets === 1 ? new Response("", { status: 502 }) : Response.json({ ok: true });
  });
  assert.deepEqual(await call("/api/quotes/id"), { ok: true });
  assert.equal(gets, 2);
  await assert.rejects(call("/api/quotes/id", { action: "sign" }));
  assert.equal(writes, 1);
});

test("Friendbot checks the same account before bounded retry and stops as soon as funding lands", async t => {
  const address = checking.quote.terms.borrower;
  const run = () => setup("fund", address);
  const calls = [];
  let funded = false, landed = true;
  t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  t.mock.method(server, "getLedgerEntries", async key => {
    calls.push("read");
    const account = { key, val: { type: "account", value: { seqNum: 10n, balance: 100n } } };
    return { entries: funded ? [account] : [] };
  });
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, "https://friendbot.stellar.org/?addr=" + address);
    calls.push("fund");
    funded = landed;
    return new Response(null, { status: 429 });
  });
  t.mock.method(globalThis, "setTimeout", (resolve, ms) => {
    calls.push(ms);
    queueMicrotask(resolve);
  });
  assert.deepEqual(await run(), { funded: true });
  assert.deepEqual(calls, ["read", "fund", 1000, "read"]);
  calls.length = 0;
  assert.deepEqual(await run(), { funded: true });
  assert.deepEqual(calls, ["read"]);
  calls.length = 0;
  funded = landed = false;
  await assert.rejects(run(), /Friendbot unavailable/);
  assert.deepEqual(calls, ["read", "fund", 1000, "read", "fund", 3000, "read", "fund", "read"]);
});

test("uncertain submission, busy network and duplicate responses look up only the original hash", async t => {
  const tx = new Transaction(finalized.envelopeXdr, NETWORK);
  const calls = [];
  let mode;
  t.mock.method(server, "sendTransaction", async () => {
    calls.push("send");
    if (!mode) throw new TypeError("fetch failed");
    return mode === "MISMATCH" ? { status: "PENDING", hash: "0".repeat(64) } : { status: mode, hash: finalized.txHash };
  });
  t.mock.method(server, "getTransaction", async hash => {
    calls.push(hash);
    return { status: "SUCCESS", txHash: hash };
  });
  for (mode of [undefined, "TRY_AGAIN_LATER", "DUPLICATE", "MISMATCH"]) {
    calls.length = 0;
    const result = await submit(tx, () => {});
    assert.equal(result.txHash, finalized.txHash);
    assert.deepEqual(calls, ["send", finalized.txHash]);
  }
});

test("an unavailable confirmation preserves the original hash and never repeats send", async t => {
  let sends = 0, reads = 0;
  t.mock.method(server, "sendTransaction", async () => { sends++; throw new Error("lost response"); });
  t.mock.method(server, "getTransaction", async hash => {
    assert.equal(hash, finalized.txHash);
    reads++;
    throw new Error("unavailable");
  });
  await assert.rejects(submit(new Transaction(finalized.envelopeXdr, NETWORK), () => {}), new RegExp(finalized.txHash));
  assert.equal(sends, 1);
  assert.equal(reads, 1);
});

// Replay the archived authorization with its original nonce and invocation.
// All sends, transaction reads, coordinator calls and receipt lookups are intercepted.
function sandbox(t) {
  const tx = new Transaction(finalized.envelopeXdr, NETWORK);
  const hash = finalized.txHash;
  const record = { status: "SUCCESS", ...archivedRecord(finalized) };
  const quote = { ...checking.quote };
  const proof = { ...receipt, after: tight.observations.after };
  const saved = { ...quote, state: "SETTLED", proof, sandbox: { ...quote.sandbox, after: tight.after } };
  const events = [], calls = [];
  const fixture = {
    send: () => { throw new TypeError("lost response"); },
    read: () => record,
    confirm: () => saved,
    receipt: () => receipt,
  };
  t.mock.method(server, "sendTransaction", async () => { calls.push("send"); return fixture.send(); });
  t.mock.method(server, "getTransaction", async id => { calls.push(id); return fixture.read(); });
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push([path, init.method, init.body && JSON.parse(init.body)]);
    return Response.json(init.method === "POST" ? { quote: fixture.confirm() } : fixture.receipt());
  });
  const report = frame => events.push(frame);
  return { hash, record, saved, quote, receipt, fixture, events, calls,
    run: () => submitSettlement(tx, quote, loan, report, false, tx.fee),
    retry: previous => recheck(previous, report),
  };
}

test("Sandbox treats only the matching PENDING acknowledgement as submitted", async t => {
  const { hash, fixture, events, calls, run } = sandbox(t);
  fixture.read = () => { throw new Error("offline"); };
  for (const response of [undefined, { status: "PENDING", hash: "0".repeat(64) },
    { status: "DUPLICATE", hash }, { status: "TRY_AGAIN_LATER", hash }, { status: "PENDING", hash }]) {
    events.length = calls.length = 0;
    fixture.send = () => { if (!response) throw new TypeError("lost response"); return response; };
    await run();
    assert.equal(events[0].step, "checking");
    assert.equal(events[0].submitted, undefined);
    assert.equal(events.at(-1).step, "pending");
    assert.equal(events.some(e => e.submitted), response?.status === "PENDING" && response.hash === hash);
    assert(events.every(e => e.hash === hash && !e.result));
    assert.deepEqual(calls, ["send", hash]);
  }
});

test("gross debit, rent and fee refund must match the independent public proof even with the same net fee", async t => {
  const { fixture, receipt, events, run } = sandbox(t);
  const old = receipt.networkFee;
  for (const change of [{ rentStroops: "1" }, { refundStroops: "0" },
    { debitStroops: String(BigInt(old.debitStroops) + 1n), refundStroops: String(BigInt(old.refundStroops) + 1n) }]) {
    fixture.receipt = () => ({ ...receipt, networkFee: { ...old, ...change } });
    await assert.rejects(run(), /Public receipt/);
    assert.equal(events.at(-1).step, "receipt");
  }
});

test("Sandbox re-check stays on one hash through NOT_FOUND and a finalized failure, with no second send", async t => {
  const { hash, fixture, events, calls, run, retry } = sandbox(t);
  fixture.read = () => { throw new Error("RPC unavailable"); };
  await run();
  const pending = events.at(-1);
  fixture.read = () => ({ status: "NOT_FOUND", txHash: hash });
  await retry(pending);
  assert.equal(events.at(-1).step, "pending");
  const failure = { status: "FAILED", txHash: hash, ledger: 900, resultXdr: { result: { type: "txFailed" } } };
  fixture.read = () => failure;
  await retry(pending);
  assert.equal(events.at(-1).step, "tx-failed");
  assert.equal(events.at(-1).ledger, 900);
  assert(events.every(e => !e.result && e.hash === hash));
  assert.deepEqual(calls, ["send", hash, hash, hash]);
  // The original submit path also distinguishes a final FAILED from a send rejection.
  await run();
  assert.equal(events.at(-1).step, "tx-failed");
  fixture.send = () => ({ hash, status: "ERROR" });
  await run();
  assert.equal(events.at(-1).step, "rejected");
});

test("Sandbox refuses a different run, wrong ledger or unproven position before showing a close", async t => {
  const { quote, fixture, record, events, run } = sandbox(t);
  for (const change of [{ pendingHash: "0".repeat(64) }, { simulationLedger: record.ledger },
    { signedEntry: quote.unsignedEntry }, { terms: { ...quote.terms, payout: "1" } }]) {
    const original = { ...quote };
    Object.assign(quote, change);
    await assert.rejects(run());
    Object.assign(quote, original);
  }
  fixture.read = () => ({ ...record, resultMetaXdr: { type: "v3" } });
  await assert.rejects(run());
  assert(events.every(e => !e.result && e.step === "checking"));
});

test("warm pending recovery verifies and archives the original hash without another confirmation or send", async t => {
  const { hash, events, calls, retry, saved } = sandbox(t);
  const quote = { ...checking.quote, sandbox: { ...checking.quote.sandbox, warm: { opened: {} } } };
  saved.sandbox.warm = quote.sandbox.warm;
  await retry({ ...checking, quote, step: "pending" });
  assert.deepEqual(events.map(frame => frame.step), ["verify", "receipt", "done"]);
  assert.deepEqual(calls, [hash, ["/api/sandbox", "POST", { action: "verify", hash }],
    ["/api/receipts/" + hash, "GET", undefined]]);
  calls.length = 0;
  await retry({ ...events.at(-1), step: "unavailable" });
  assert.deepEqual(calls, [["/api/receipts/" + hash, "GET", undefined]]);
});

test("a confirmed close survives missing balances or public evidence, and receipt retry is GET only", async t => {
  const { hash, fixture, receipt, saved, calls, events, run, retry } = sandbox(t);
  const { after } = saved.proof;
  for (const proof of [undefined, { ...saved.proof, after: { ...after, dealer: undefined } },
    { ...saved.proof, after: { ...after, dealer: { ...after.dealer, usdc: "0" } } },
    { ...saved.proof, after: { ...after, debtShares: "1" } }]) {
    fixture.confirm = () => ({ ...saved, proof });
    await assert.rejects(run(), /Account proof/);
    assert.equal(events.at(-1).step, "verify");
    assert.equal(events.at(-1).result.residualShares, "0");
    assert.equal(events.at(-1).result.residualDebt, "0");
    assert.equal(events.at(-1).result.txHash, hash);
  }
  fixture.confirm = () => saved;
  fixture.receipt = () => { throw new Error("unavailable"); };
  events.length = calls.length = 0;
  await assert.rejects(run(), /unavailable/);
  assert.deepEqual(events.map(e => e.step), ["checking", "verify", "receipt"]);
  assert.deepEqual(calls, ["send", hash, ["/api/quotes/local", "POST", { action: "confirm", hash }],
    ["/api/receipts/" + hash, "GET", undefined]]);
  const unavailable = { ...events.at(-1), step: "unavailable" };
  calls.length = 0;
  for (const bad of [{ txHash: "0".repeat(64) }, { residualShares: "1" }, { quoteHash: "wrong" },
    { terms: { ...receipt.terms, payout: "1" } }]) {
    fixture.receipt = () => ({ ...receipt, ...bad });
    await assert.rejects(retry(unavailable), /Public receipt/);
    assert.equal(events.at(-1).step, "receipt");
  }
  fixture.receipt = () => receipt;
  await retry(unavailable);
  assert.equal(events.at(-1).step, "done");
  assert.deepEqual(calls, Array(5).fill(["/api/receipts/" + hash, "GET", undefined]));
});

test("recovery requires the hash-bound verified receipt, including both zero residuals and exact amounts", () => {
  const { txHash, terms, collateral } = receipt;
  assert.equal(restoreReceipt(txHash, receipt).result, receipt);
  for (const change of [
    { txHash: "0".repeat(64) }, { quoteHash: "1".repeat(64) }, { verificationSource: "unknown" },
    { stellarExpertTxUrl: "https://stellar.expert/" }, { ledger: 0 }, { residualDebt: "1" },
    { residualShares: "1" }, { terms: { ...terms, nonce: "42" } }, { refund: "0" },
    { fee: "0" }, { collateral: { ...collateral, remaining: "1" } },
  ]) assert.throws(() => restoreReceipt(txHash, { ...receipt, ...change }, verified));
});

test("a stale simulation cannot supply a badge, quote or balances for a valid settlement", () => {
  const { txHash } = receipt;
  const { quote } = verified;
  const { before } = quote.sandbox;
  assert.equal(restoreReceipt(txHash, receipt, verified).quote, quote);
  for (const stale of [
    { ...verified, hash: loan }, { ...verified, loan: txHash },
    { ...verified, quote: { ...quote, pendingHash: loan } },
    { ...verified, quote: { ...quote, sandbox: undefined } },
    ...[{ debtShares: "12" }, { collateralShares: "42" }, { dealer: before.borrower },
      { pool: quote.terms.guard }, { ledger: before.ledger + 50 },
      { payout: { ...before.payout, requestedXlm: "1" } },
      { payout: { ...before.payout, ledger: before.ledger + 1 } },
    ].map(fields => ({ ...verified, quote: { ...quote, sandbox: { before: { ...before, ...fields } } } })),
  ]) {
    assert.deepEqual(restoreReceipt(txHash, receipt, stale), { step: "restored", result: receipt, hash: txHash });
  }
});

test("provider 429 and 503 at the final guard check exhaust bounded reads without a submission", async t => {
  const { terms } = checking.quote;
  const send = t.mock.method(server, "sendTransaction", () => assert.fail("unexpected submission"));
  t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  t.mock.method(server, "getLedgerEntries", async () => ({
    latestLedger: terms.expiryLedger - 1,
    entries: deploymentEntries().map(row => ({
      key: xdr.LedgerKey.fromXdr(row.key, "base64"), val: xdr.LedgerEntryData.fromXdr(row.xdr, "base64"),
    })),
  }));
  let status, reads = 0;
  t.mock.method(server.httpClient, "post", async (_, body) => {
    assert.equal(body.method, "simulateTransaction");
    reads++;
    throw Object.assign(new Error("provider unavailable"), { response: { status } });
  });
  t.mock.method(globalThis, "setTimeout", resolve => { queueMicrotask(resolve); });
  for (status of [429, 503]) {
    reads = 0;
    await assert.rejects(checkOpenForSigning(terms, terms.expiryLedger - 2), /provider unavailable/);
    assert.equal(reads, 3);
    assert.equal(send.mock.calls.length, 0);
  }
});

test("a dropped confirmation is followed only by status reads bound to the same selection and fee", async t => {
  const approval = { quoteId: "quote", selectionId: "selection", approvedFee: "176700000" };
  const tracked = { kind: "checking", hash: checking.hash };
  const calls = [];
  let unavailable;
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/sandbox");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.method, "POST");
    const { action, ...bound } = JSON.parse(init.body);
    assert.deepEqual(bound, approval);
    calls.push(action);
    if (action === "confirm") throw new TypeError("response lost");
    if (unavailable) return Response.json({}, { status: 503 });
    return Response.json(calls.length < 4 ? { kind: "waiting" } : tracked);
  });
  t.mock.method(globalThis, "setTimeout", resolve => { queueMicrotask(resolve); });
  assert.deepEqual(await confirmOnce(approval), tracked);
  assert.deepEqual(calls, ["confirm", "status", "status", "status"]);
  calls.length = 0;
  unavailable = true;
  assert.equal(await confirmOnce(approval), undefined);
  assert.deepEqual(calls, ["confirm", "status"]);
});
