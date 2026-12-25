import test from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { checkOrigin } from "../lib/http.ts";
import { admit } from "../lib/admission.ts";
import { POST as sandboxPost } from "../app/api/sandbox/route.ts";
import { POST as protectedWarm } from "../app/api/sandbox/warm/route.ts";
import { POST as setupPost } from "../app/api/setup/route.ts";
import { POST as quotePost } from "../app/api/quotes/route.ts";
import { GET as receiptGet } from "../app/api/receipts/[txHash]/route.ts";
import { rpc, StrKey } from "@stellar/stellar-sdk";
import { hosted, insert } from "../lib/store.ts";
import { checking } from "./sandbox-replay.ts";
import { CAP, ISSUER, LIFETIME, NETWORK, PRINCIPAL, RATE, verifyAccrual } from "../lib/terms.ts";
import { server } from "../lib/chain.ts";
import { coldFaucet, reconcileIssuer } from "../lib/warm/replenish.ts";
import { resumable } from "../lib/warm/settlement.ts";
import { stageDurations } from "../scripts/testnet/timing.ts";
import { checkPosition } from "../lib/warm/validate.ts";
import { blobBackend, PoolStore, poolStore } from "../lib/warm/store.ts";
import { fundingPath, recordPath } from "../lib/storage-path.ts";
import { localBackend } from "../lib/warm/sqlite.ts";
import { canWarm, clientTag, identity, newCookie } from "../lib/warm/session.ts";
import {
  assigned, authorize, checkFence, claimFunding, coldTicket, commitIssuer, DAILY_LIMIT, emptyState,
  claimAccount, claimIssuer, directGrant, finishFunding, grantIssuer, journal, WARM_LIMIT,
  LEASE_MS, OFFER_CLAIM_MS, owned, publishOffers, READY_MS, refresh, reserve, SESSION_LIMIT, SESSION_MS,
  select, sweep, TARGET,
} from "../lib/warm/state.ts";

// Always isolated. Never inherit a project namespace, private store or token.
for (const k of Object.keys(process.env))
  if (/^(BLOB_|VERCEL|NEXT_PUBLIC_VERCEL|SANDBOX_)/.test(k)) delete process.env[k];
const now = Date.UTC(2026, 11, 22, 6);
const key = randomBytes(32);
const name = "test-" + randomUUID();
const secret = () => randomBytes(32).toString("base64url");
const person = () => ({ session: randomUUID(), idempotency: randomUUID(), tokenHash: secret(), until: now + SESSION_MS });
const position = () => ({
  run: { borrower: randomUUID(), recipient: randomUUID(), dealers: [randomUUID(), randomUUID()], sandboxLoan: randomUUID() },
  opened: {}, borrowerKey: secret(), dealerKeys: [secret(), secret()],
});
function fill(s, count = TARGET, at = now) {
  for (let i = 0; i < count; i++) {
    const lease = claimFunding(s, at, randomUUID());
    assert(lease);
    finishFunding(s, lease, at, position());
  }
}
async function isolated(t) {
  const dir = await mkdtemp(join(tmpdir(), "test-pool-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = localBackend(name, join(dir, '.local/pools'));
  const store = new PoolStore(db, key, name);
  return { dir, db, store };
}

async function race(dir, jobs) {
  const children = jobs.map(job => {
    const proc = fork(new URL("./pool-process.mjs", import.meta.url), {
      cwd: dir, env: {}, execArgv: ["--experimental-strip-types", "--no-warnings"], silent: true,
    });
    let ready, result;
    const barrier = new Promise(resolve => { ready = resolve; });
    const output = new Promise((resolve, reject) => {
      proc.on("message", msg => { if (msg === "ready") ready(); else result = msg; });
      proc.on("error", reject);
      proc.on("exit", code => {
        ready();
        if (code !== 0 || (!job.drop && result === undefined)) reject(new Error("Pool child failed."));
        else resolve(result);
      });
    });
    proc.send({ name, key: key.toString("hex"), job, now });
    return { proc, barrier, output };
  });
  await Promise.all(children.map(o => o.barrier));
  for (const { proc } of children) if (proc.connected) proc.send("go");
  return Promise.all(children.map(c => c.output));
}

test("independent processes reserve distinct borrowers, exhaust the pool, and never recycle abandonment", async t => {
  const { dir, store } = await isolated(t);
  await store.update(s => fill(s));
  const jobs = Array.from({ length: 6 }, () => ({ owner: person() }));
  const results = await race(dir, jobs);
  const winners = results.filter(r => r !== "empty");
  assert.equal(winners.length, TARGET);
  assert.equal(new Set(winners.map(r => r.id)).size, TARGET);
  const { state } = await store.read();
  assert.equal(state.slots.filter(s => s.phase === "reserved").length, TARGET);
  assert.equal(new Set(state.slots.flatMap(s => [s.position.run.borrower, ...s.position.run.dealers])).size, 9);
  const old = state.slots.map(slot => slot.id);
  for (const [i, job] of jobs.entries()) assert.equal(assigned(state, job.owner, now)?.id, results[i].id);
  sweep(state, now + 23 * 60_000);
  assert(state.slots.every(s => s.phase === "retired" && !s.position));
  fill(state, TARGET, now + 23 * 60_000);
  assert(state.slots.filter(s => s.phase === "ready").every(s => !old.includes(s.id)));
  const prior = jobs[results.findIndex(r => r !== "empty")].owner;
  assert.equal(reserve(state, prior, "same", now + 23 * 60_000, "new").phase, "retired");
  assert.equal(state.slots.filter(s => s.phase === "ready").length, TARGET);
});

test("lost committed response, restart and simultaneous identical retries keep the original mapping", async t => {
  const { dir, store } = await isolated(t);
  await store.update(s => fill(s));
  const owner = person();
  assert.deepEqual(await race(dir, [{ owner, drop: true }]), [undefined]);
  const slot = assigned((await store.read()).state, owner, now);
  const retried = await race(dir, [{ owner }, { owner }, { owner }]);
  assert(retried.every(r => r.id === slot.id && !r.builder));
  const second = person();
  const concurrent = await race(dir, [{ owner: second }, { owner: second }]);
  assert.equal(concurrent[0].id, concurrent[1].id);
  assert.equal(concurrent.filter(v => v.builder).length, 1);
  const { state } = await store.read();
  assert.equal(state.rates.length, 2);
  assert.equal(state.slots.filter(s => s.phase === "ready").length, 1);
  const takeover = now + OFFER_CLAIM_MS;
  const replacement = reserve(state, owner, "new", takeover, "takeover");
  assert.equal(replacement.id, slot.id);
  assert.throws(() => publishOffers(state, owner, takeover, slot.claim.id, ["a", "b"]));
  publishOffers(state, owner, takeover, "takeover", ["a", "b"]);
  assert.throws(() => assigned(state, { ...owner, tokenHash: secret() }, takeover));
  assert.throws(() => assigned(state, { ...owner, session: randomUUID() }, takeover));
  assert.throws(() => owned(state, owner, owner.until));
});

test("fenced replenishment across processes charges durable UTC budget before work, including crashes", async t => {
  const { dir, store } = await isolated(t);
  const starts = await race(dir, [{ fund: true }, { fund: true }, { fund: true }]);
  assert.equal(starts.filter(Boolean).length, 1);
  const before = (await store.read()).state;
  assert.equal(before.funded, 1);
  const later = now + LEASE_MS;
  const second = await store.update(s => claimFunding(s, later, randomUUID()));
  assert(second.fence > before.lease.fence);
  await assert.rejects(store.update(s => finishFunding(s, before.lease, later, position())), /lease lost/);
  await store.update(s => {
    checkFence(s, second, later);
    finishFunding(s, second, later);
    for (let i = 2; i < WARM_LIMIT; i++) {
      const lease = claimFunding(s, later, randomUUID());
      finishFunding(s, lease, later);
    }
  });
  const { state } = await store.read();
  assert.equal(state.funded, WARM_LIMIT);
  assert.equal(state.total, WARM_LIMIT);
  assert.equal(claimFunding(state, later, randomUUID()), undefined);
  assert(claimFunding(state, later + 86_400_000, randomUUID()));
  assert.equal(state.funded, 1);
  assert(!state.slots.some(v => v.phase === "ready"));
});

test("expiry, duplicate accounts, one shared issuer journal and client limits fail closed", () => {
  const s = emptyState();
  fill(s, 1);
  const lease = claimFunding(s, now, randomUUID());
  assert.throws(() => finishFunding(s, lease, now, s.slots[0].position), /independent/);
  s.issuer = { hash: "a".repeat(64) };
  assert.equal(claimFunding(s, now + LEASE_MS, randomUUID()), undefined);
  assert.throws(() => checkFence(s, lease, now + LEASE_MS));
  delete s.issuer;
  assert.equal(reserve(s, { ...person(), until: now + READY_MS + 100 }, "fresh", now + READY_MS, "x"), "empty");
  const limited = emptyState();
  for (let i = 0; i < SESSION_LIMIT; i++) {
    fill(limited, 1);
    reserve(limited, person(), "same", now, "claim");
  }
  fill(limited, 1);
  assert.equal(reserve(limited, person(), "same", now, "claim"), "limited");
  assert.equal(reserve(limited, person(), "separate", now, "claim").phase, "reserved");
  fill(limited, 1);
  assert.equal(reserve(limited, person(), "same", now + 15 * 60_000, "claim").phase, "reserved");
});

test("selection, re-quote and concurrent authorization are bound to owner and one durable attempt", async t => {
  const { dir, store } = await isolated(t);
  const owner = person();
  await store.update(s => {
    fill(s);
    reserve(s, owner, "client", now, "builder");
    publishOffers(s, owner, now, "builder", ["a", "b"]);
    assert.throws(() => authorize(s, owner, now, "a", "wrong", "1000"));
    assert.throws(() => select(s, owner, now, ["a", "c"], { id: "x", quoteId: "a", limit: "1000" }));
    select(s, owner, now, ["a", "b"], { id: "old", quoteId: "b", limit: "1000" });
    refresh(s, owner, now, ["a", "b"], "builder2");
    publishOffers(s, owner, now, "builder2", ["c", "d"]);
    assert.throws(() => authorize(s, owner, now, "b", "old", "1000"));
    select(s, owner, now, ["c", "d"], { id: "verified", quoteId: "c", limit: "1000" });
    for (const limit of ["1001", "999", "01000", undefined])
      assert.throws(() => authorize(s, owner, now, "c", "verified", limit));
    assert.throws(() => authorize(s, owner, now, "d", "verified", "1000"));
    assert.throws(() => authorize(s, person(), now, "c", "verified", "1000"));
  });
  const job = { owner, quote: "c", select: "verified" };
  assert.equal((await race(dir, [job, job, job])).filter(Boolean).length, 1);
  const attempt = { selectionId: "verified", quoteId: "c", hash: "b".repeat(64), fee: "1000", approvedFee: "1000" };
  await assert.rejects(store.update(s => journal(s, owner, now, { ...attempt, fee: "1001" })));
  await store.update(s => journal(s, owner, now, attempt));
  const state = (await store.read()).state;
  const slot = owned(state, owner, now);
  assert(!slot.position && !slot.selection);
  assert.equal(slot.phase, "broadcast");
  assert.throws(() => journal(state, owner, now, attempt));
  assert.throws(() => refresh(state, owner, now, ["c", "d"], "x"));
  assert.deepEqual(authorize(state, owner, now, "c", "verified", "1000").slot.attempt, attempt);
  assert.deepEqual(await race(dir, [job, job]), [false, false]);
  assert.throws(() => authorize(state, owner, now, "d", "verified", "1000"));
  sweep(state, now + SESSION_MS);
  assert.deepEqual(state.slots.find(s => s.attempt)?.attempt, attempt);
});

test("pool is sealed on disk, authenticated, namespace-bound and never reset on read failure", async t => {
  const { store, dir, db } = await isolated(t);
  await store.update(s => fill(s, 1));
  const { state } = await store.read();
  const { borrowerKey, dealerKeys, run } = state.slots[0].position;
  const raw = await readFile(join(dir, ".local/pools", name + ".sqlite"));
  for (const field of [borrowerKey, ...dealerKeys, run.borrower, key]) assert(!raw.includes(field));
  const row = await db.read();
  await assert.rejects(new PoolStore(db, randomBytes(32), name).read());
  await assert.rejects(new PoolStore(db, key, "other-namespace").read());
  const [iv, tag, body] = row.ciphertext.split(".");
  const altered = [iv, tag, (body[0] === "a" ? "b" : "a") + body.slice(1)].join(".");
  assert(await db.swap(row.version, altered));
  await assert.rejects(store.update(s => claimFunding(s, now, randomUUID())));
  assert.equal((await db.read()).ciphertext, altered);
});

test("bounded CAS conflicts and ambiguous writes never trigger an unconditional fallback", async () => {
  let count = 0;
  let row;
  const backend = { read: async () => row, swap: async () => { count++; return false; } };
  const store = new PoolStore(backend, key, name);
  await assert.rejects(store.update(s => fill(s)), /contention/);
  assert.equal(count, 8);
  const owner = person();
  backend.swap = async (_, ciphertext) => {
    row = { version: "committed", ciphertext };
    throw new Error("lost acknowledgement");
  };
  await assert.rejects(store.update(s => { fill(s); reserve(s, owner, "user", now, "claim"); }), /lost/);
  const current = assigned((await store.read()).state, owner, now);
  const same = await store.update(s => reserve(s, owner, "user", now, "retry"));
  assert.equal(same.id, current.id);
  assert.equal(same.claim.id, "claim");
});

test("installed private Blob SDK sends cache=0, create-only and the exact strong ETag read with the body", async t => {
  // Exercise the real SDK's wire format with all network connections disabled.
  // Never send concurrency tests or exhaustion traffic to a shared store.
  const previous = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_localtest_" + secret();
  t.after(async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    setGlobalDispatcher(previous);
    await agent.close();
  });
  const dir = fundingPath;
  const origin = "https://localtest.private.blob.vercel-storage.com";
  const read = agent.get(origin);
  const api = agent.get("https://vercel.com");
  const path = "/api/blob/?" + new URLSearchParams({ pathname: dir });
  const version = '"exact-v1"';
  const options = { path: "/" + dir + "?cache=0", method: "GET",
    headers: { "accept-encoding": "identity", "cache-control": "no-cache" } };
  const writes = { "x-vercel-blob-access": "private", "x-add-random-suffix": "0" };
  const create = { path, method: "PUT", headers: { ...writes, "x-allow-overwrite": "0" }, body: "sealed-1" };
  const swap = { path, method: "PUT", headers: { ...writes, "x-if-match": version, "x-allow-overwrite": "1" } };
  const meta = { pathname: dir, url: origin + "/" + dir, etag: version };
  read.intercept(options).reply(404);
  api.intercept(create).reply(200, meta);
  read.intercept(options).reply(200, "sealed-1", { headers: { etag: version } });
  api.intercept({ ...swap, body: "sealed-2" }).reply(200, { ...meta, etag: '"other"' });
  api.intercept({ ...swap, body: "stale" }).reply(412, { error: { code: "precondition_failed" } });
  read.intercept(options).reply(200, "other", { headers: { etag: 'W/"weak"' } });
  read.intercept(options).reply(200, "other");
  const backend = blobBackend();
  assert.equal(await backend.read(), undefined);
  assert(await backend.swap(undefined, "sealed-1"));
  const body = await backend.read();
  assert.deepEqual(body, { version, ciphertext: "sealed-1" });
  assert(await backend.swap(body.version, "sealed-2"));
  assert.equal(await backend.swap(body.version, "stale"), false);
  await assert.rejects(backend.read(), /strong/);
  await assert.rejects(backend.read(), /strong/);
  agent.assertNoPendingInterceptors();
});

test("scoped signed cookie, same-origin POST, platform client identity and distinct operator credential", t => {
  const env = {
    SANDBOX_POOL_BACKEND: "sqlite", SANDBOX_POOL_NAMESPACE: name, SANDBOX_POOL_KEY: key.toString("hex"),
    SANDBOX_WARM_SECRET: secret(),
  };
  Object.assign(process.env, env);
  t.after(() => {
    for (const k of [...Object.keys(env), "VERCEL", "VERCEL_URL"]) delete process.env[k];
  });
  const local = "http://127.0.0.1:3118";
  const cookie = newCookie(now);
  assert.match(cookie, /; Path=\/api\/sandbox; HttpOnly; SameSite=Lax; Max-Age=1800$/);
  const value = cookie.split(";")[0];
  const request = (extra = {}) => new Request(local + "/api/sandbox", {
    method: "POST", headers: { host: "127.0.0.1:3118", origin: local, cookie: value, ...extra },
  });
  const owner = identity(request(), now);
  assert(owner && owner.tokenHash && !value.includes(owner.tokenHash));
  assert.deepEqual(identity(request(), now + 10_000), owner);
  assert.equal(identity(request(), now + SESSION_MS), undefined);
  assert.equal(identity(request({ cookie: value + "; " + value }), now), undefined);
  assert.equal(identity(request({ cookie: value.slice(0, -6) + "other" }), now), undefined);
  assert.equal(identity(request({ cookie: "" }), now), undefined);
  assert.equal(canWarm(request()), false);
  assert(canWarm(request({ authorization: "Bearer " + env.SANDBOX_WARM_SECRET })));
  checkOrigin(request());
  for (const origin of ["", "null", "https://other.invalid", "http://127.0.0.1:3119"])
    assert.throws(() => checkOrigin(request({ origin })), /origin/);
  assert.throws(() => checkOrigin(request({ host: "other.invalid", origin: "http://other.invalid" })), /host/);
  assert.equal(clientTag(request()), clientTag(request({ "x-forwarded-for": "192.0.2.1" })));
  process.env.VERCEL = "1";
  process.env.VERCEL_URL = "pool.example";
  assert.match(newCookie(now), /; Secure$/);
  checkOrigin(request({ host: "pool.example", origin: "https://pool.example" }));
  assert.throws(() => checkOrigin(request()), /host/);
  assert.notEqual(clientTag(request()), clientTag(request({ "x-vercel-forwarded-for": "192.0.2.1" })));
});

test("an accrued loan can be compared now, while final review must still outgrow the actual signature", () => {
  const sample = { ledger: 100, dRate: String(RATE), debtShares: String(PRINCIPAL), debt: String(PRINCIPAL),
    positionXdr: "verified", borrower: { usdc: "0" } };
  const signedAt = { ...sample, ledger: 101, dRate: String(RATE + 1n), debt: String(PRINCIPAL + 1n) };
  const q = { state: "DEALER_SIGNED", signedAt, createdLedger: 101,
    sandbox: { before: { loan: { ledger: 99 } }, warm: { opened: sample } },
    terms: { debtShares: sample.debtShares, cap: String(CAP), expiryLedger: 281 } };
  verifyAccrual(q, signedAt, true);
  assert.throws(() => verifyAccrual(q, signedAt), /Wait for ledger/);
  assert.throws(() => verifyAccrual({ ...q, sandbox: {} }, signedAt, true), /Wait for ledger/);
  assert.throws(() => verifyAccrual(q, { ...signedAt, ledger: 102 }), /not increased/);
  assert.throws(() => verifyAccrual(q, { ...signedAt, positionXdr: "different" }, true), /changed/);
  assert.throws(() => verifyAccrual(q, { ...signedAt, ledger: 282 }, true), /expired/);
  assert.throws(() => verifyAccrual(q, { ...signedAt, debt: String(PRINCIPAL + 2n) }, true), /rate/);
  verifyAccrual(q, { ...signedAt, ledger: 102, dRate: String(RATE + 1001n), debt: String(PRINCIPAL + 2n) });
});

test("readiness requires both funded dealers, active health, enough TTL, and the original cap", () => {
  const p = position();
  const sample = {
    ledger: 100, bRate: String(RATE), debtShares: String(PRINCIPAL), debt: String(PRINCIPAL),
    collateralShares: "2850000000", borrower: { usdc: "0", xlm: "1000000000" },
  };
  const oracle = { ledgers: [100, 100, 100, 100], xlm: "4200000", usdc: "10000000", decimals: 7 };
  const live = {
    observation: sample, liveUntil: 100 + LIFETIME + 100, cFactor: 9_000_000n, lFactor: 9_900_000n,
    forDealer: () => ({ dealer: { xlm: "50000000", usdc: String(CAP) } }),
  };
  const check = (changed, price = oracle) => checkPosition(p.run, { ...live, ...changed }, price);
  check({});
  assert.throws(() => check({ observation: { ...sample, debt: String(CAP + 1n) } }));
  assert.throws(() => check({ observation: { ...sample, debtShares: "0" } }));
  assert.throws(() => check({ liveUntil: 100 + LIFETIME }));
  assert.throws(() => check({ cFactor: 1n }), /Unhealthy/);
  assert.throws(() => check({}, { ...oracle, ledgers: [99, 100] }), /Mixed/);
  for (const low of p.run.dealers) assert.throws(() => check({ forDealer: who => who === low
    ? { dealer: { usdc: String(CAP - 1n), xlm: "50000000" } } : live.forDealer() }), /funds/);
});

test("cold claims race across processes and stale workers cannot publish over a new fence", async t => {
  const { dir, store } = await isolated(t);
  const owner = person();
  const intent = { source: ISSUER, sequence: "10", maxTime: 0, hash: "b".repeat(64) };
  await store.update(s => {
    coldTicket(s, owner, "one", now);
    for (const address of ["a", "b", "c"]) claimAccount(s, owner, now, address);
  });
  const results = await race(dir, Array(4).fill({ owner, issuer: "a" }));
  assert.equal(results.filter(Boolean).length, 1);
  const { state } = await store.read();
  assert.equal(state.cold[0].grants, 1);
  const first = state.grant;
  assert(!claimFunding(state, now, randomUUID()));
  assert.throws(() => grantIssuer(state, owner, now, first.claim, "b", intent));
  assert.throws(() => grantIssuer(state, person(), now, first.claim, "a", intent));
  assert.throws(() => grantIssuer(state, owner, first.until, first.claim, "a", intent));
  assert(claimIssuer(state, owner, first.until, "next", "b"));
  assert.throws(() => grantIssuer(state, owner, first.until, first.claim, "a", intent));
  assert.throws(() => claimIssuer(structuredClone(state), owner, state.grant.until, "third", "c"));
  for (let i = 2; i < 6; i++)
    assert(claimIssuer(state, owner, state.grant.until, "retry-" + i, "b"));
  assert.equal(state.cold[0].grants, 6);
  assert.throws(() => claimIssuer(state, owner, state.grant.until, "overflow", "b"));
  assert.deepEqual(state.cold[0].dealers, []);
});

test("cold issuer grants exclude other visitors and the replenisher, even after a process restart", async t => {
  const { dir, store } = await isolated(t);
  const a = person(), b = person();
  const intent = { source: ISSUER, sequence: "10", maxTime: 0, hash: "a".repeat(64) };
  await store.update(s => {
    assert.equal(coldTicket(s, a, "1", now), "cold");
    assert.equal(coldTicket(s, b, "2", now), "cold");
    claimAccount(s, a, now, "dealer-a");
    claimAccount(s, b, now, "dealer-b");
    assert(claimIssuer(s, a, now, "first", "dealer-a"));
    assert(!claimIssuer(s, b, now, "second", "dealer-b"));
    assert.throws(() => commitIssuer(s, a, now, intent.hash));
    grantIssuer(s, a, now, "first", "dealer-a", intent);
    assert(!claimIssuer(s, b, now, "second", "dealer-b"));
    assert.throws(() => commitIssuer(s, b, now, intent.hash));
    assert.throws(() => commitIssuer(s, a, now, "b".repeat(64)));
  });
  assert.deepEqual(await race(dir, [{ fund: true }]), [false]);
  await store.update(s => commitIssuer(s, a, now, intent.hash));
  await assert.rejects(store.update(s => commitIssuer(s, a, now, intent.hash)));
  assert.deepEqual(await race(dir, [{ fund: true }]), [false]);
  let sequence = "9";
  t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  t.mock.method(server, "getTransaction", async hash => ({
    txHash: hash, status: "NOT_FOUND", latestLedgerCloseTime: 2_000_000_000,
  }));
  t.mock.method(server, "getAccount", async () => ({ sequenceNumber: () => sequence }));
  const send = t.mock.method(server, "sendTransaction", () => { throw new Error("Never resubmit."); });
  await reconcileIssuer(store);
  assert.deepEqual((await store.read()).state.issuer, intent);
  sequence = "10";
  await reconcileIssuer(store);
  assert.equal((await store.read()).state.issuer, undefined);
  assert.deepEqual(await race(dir, [{ fund: true }]), [true]);
  assert.equal(send.mock.calls.length, 0);
});

test("abandoned unsigned grant can expire, late or stale workers have no send permission", () => {
  const state = emptyState();
  const owner = person();
  const intent = { source: ISSUER, sequence: "10", maxTime: 0, hash: "a".repeat(64) };
  coldTicket(state, owner, "client", now);
  claimAccount(state, owner, now, "dealer");
  assert(claimIssuer(state, owner, now, "first", "dealer"));
  grantIssuer(state, owner, now, "first", "dealer", intent);
  const deadline = state.grant.until;
  assert.throws(() => commitIssuer(state, owner, deadline, intent.hash));
  const lease = claimFunding(state, deadline, randomUUID());
  assert(lease);
  assert(!claimIssuer(state, owner, deadline, "second", "dealer"));
  assert.throws(() => commitIssuer(state, owner, deadline, intent.hash));
  finishFunding(state, lease, deadline, position());
  assert.equal(reserve(state, owner, "client", deadline, "retry"), "empty");
  assert.equal(state.slots[0].phase, "ready");
});

test("pre-journal crash requires a new selection and permanently fences the old signer", () => {
  const state = emptyState();
  const owner = person();
  fill(state, 1);
  reserve(state, owner, "client", now, "builder");
  publishOffers(state, owner, now, "builder", ["a", "b"]);
  select(state, owner, now, ["a", "b"], { id: "first", quoteId: "a", limit: "1000" });
  const { slot } = authorize(state, owner, now, "a", "first", "1000");
  const later = slot.claim.until;
  sweep(state, later);
  assert.equal(slot.phase, "offered");
  assert(!slot.selection);
  select(state, owner, later, ["a", "b"], { id: "next", quoteId: "b", limit: "1000" });
  authorize(state, owner, later, "b", "next", "1000");
  assert.throws(() => journal(state, owner, later, { selectionId: "first", quoteId: "a", hash: "a".repeat(64), fee: "1000", approvedFee: "1000" }));
  assert(!slot.attempt);
});

test("only a matching finalized failure unlocks a new Run after the worker leaves during broadcast", async t => {
  const hash = "b".repeat(64);
  const slot = { phase: "broadcast", attempt: { hash }, expires: now + 30_000 };
  let reply;
  const read = t.mock.method(server, "getTransaction", async id => {
    assert.equal(id, hash);
    if (!reply) throw new Error("offline");
    return reply;
  });
  const send = t.mock.method(server, "sendTransaction", () => { throw new Error("Never resubmit."); });
  for (const record of [undefined, { txHash: hash, status: "NOT_FOUND" },
    { txHash: "a".repeat(64), status: "FAILED" }, { txHash: hash, status: "SUCCESS" }]) {
    reply = record;
    assert.equal(await resumable(slot, now), true);
  }
  reply = { txHash: hash, status: "FAILED" };
  assert.equal(await resumable(slot, now), false);
  assert.equal(await resumable({ ...slot, phase: "settled" }, now), false);
  assert.equal(await resumable({ phase: "offered", expires: now }, now), false);
  assert.equal(read.mock.calls.length, 5);
  assert.equal(send.mock.calls.length, 0);
});

test("timing counts the warm lookup on a cold miss and excludes user comparison from confirmation", () => {
  const stages = ["ready", "sign", "fund", "trust", "loan", "sign", "wait", "close", "review",
    "selecting", "review", "signing", "checking", "verify", "receipt", "done"];
  const ms = stageDurations(stages.map((step, i) => ({ step, at: i * 100 })));
  assert.equal(ms.totalPreparation, 700);
  assert.equal(ms.quotePreparation, 300);
  assert.equal(ms.openingLoan, 100);
  assert.equal(ms.accrualWait, 100);
  assert.deepEqual(ms.selections, [100]);
  assert.equal(ms.totalConfirmation, 400);
});

test("last daily start is atomic across warm, cold, direct grants, separate processes and pool names", async t => {
  const { dir, db, store } = await isolated(t);
  await store.update(s => {
    for (let i = 0; i < DAILY_LIMIT - 1; i++)
      assert.equal(coldTicket(s, person(), "visitor-" + i, now), "cold");
  });
  const jobs = [{ fund: true }, { cold: true, owner: person() }, { direct: "legacy" },
    { cold: true, owner: person() }, { fund: true }].map((job, i) => ({ ...job, pool: "preview-" + i }));
  assert.equal((await race(dir, jobs)).filter(Boolean).length, 1);
  assert.equal((await store.read()).state.total, DAILY_LIMIT);
  const restarted = new PoolStore(db, key, name, "preview-changed");
  await restarted.update(s => {
    assert.equal(coldTicket(s, person(), "visitor-new", now), "quota");
    assert.equal(claimFunding(s, now + LEASE_MS, randomUUID()), undefined);
    assert.equal(directGrant(s, now, "other", "fund", "other"), false);
    assert.equal(s.total, DAILY_LIMIT);
    sweep(s, now - 86_400_000);
    assert.equal(s.total, DAILY_LIMIT);
    assert.equal(coldTicket(s, { ...person(), until: now + 90_000_000 }, "tomorrow", now + 86_400_000), "cold");
    assert.equal(s.total, 1);
    assert.equal(s.funded, 0);
  });
});

test("global and warm budgets are independent, lower limits stick and cold tickets cannot fan out", () => {
  const s = emptyState();
  for (let i = 0; i < WARM_LIMIT; i++) {
    const lease = claimFunding(s, now, randomUUID());
    finishFunding(s, lease, now);
  }
  assert.equal(claimFunding(s, now, randomUUID()), undefined);
  const a = person();
  assert.equal(coldTicket(s, a, "one", now), "cold");
  assert.equal(coldTicket(s, a, "one", now), "cold");
  assert.equal(s.total, WARM_LIMIT + 1);
  for (const address of ["a","b","c"]) claimAccount(s, a, now, address);
  assert.throws(() => claimAccount(s, a, now, "a"));
  assert.throws(() => claimAccount(s, a, now, "fourth"));
  assert.throws(() => claimAccount(s, person(), now, "a"));
  assert.throws(() => claimIssuer(s, a, now, "invalid", "fourth"));
  const intent = { source: ISSUER, hash: "a".repeat(64), sequence: "10", maxTime: 0 };
  assert(claimIssuer(s, a, now, "first", "a"));
  grantIssuer(s, a, now, "first", "a", intent);
  assert(claimIssuer(s, a, now + 21_000, "second", "b"));
  grantIssuer(s, a, now + 21_000, "second", "b", intent);
  assert.throws(() => claimIssuer(s, a, now + 42_000, "third", "c"));
  assert(directGrant(s, now, "direct", "fund", "direct"));
  assert(directGrant(s, now, "direct", "faucet", "direct"));
  assert(!directGrant(s, now, "direct", "fund", "direct"));
  assert.equal(s.total, WARM_LIMIT + 2);
  assert.throws(() => claimAccount(s, a, now + SESSION_MS, "late"));
  assert.equal(s.total, WARM_LIMIT + 2);
});

test("production store factory shares the durable budget and isolates ready slots after namespace changes", async t => {
  const original = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), "unborrow-quota-"));
  const env = {
    SANDBOX_POOL_BACKEND: "sqlite", SANDBOX_POOL_NAMESPACE: "preview-first", SANDBOX_POOL_KEY: key.toString("hex"),
    SANDBOX_WARM_SECRET: secret(), SANDBOX_GLOBAL_DAILY_LIMIT: "3", SANDBOX_WARM_DAILY_LIMIT: "1",
  };
  Object.assign(process.env, env);
  process.chdir(dir);
  t.after(async () => {
    process.chdir(original);
    for (const k of [...Object.keys(env), "VERCEL_ENV"]) delete process.env[k];
    await rm(dir, { recursive: true, force: true });
  });
  const one = await poolStore();
  await assert.rejects(one.read(), /unavailable/);
  await one.initialize(false);
  await assert.rejects(one.initialize(false), /already initialized/);
  const when = Date.now();
  const visitor = () => ({ ...person(), until: when + SESSION_MS });
  const own = visitor();
  await one.update(s => fill(s, 1, when));
  process.env.SANDBOX_POOL_NAMESPACE = "preview-second";
  process.env.SANDBOX_GLOBAL_DAILY_LIMIT = "12";
  process.env.SANDBOX_WARM_DAILY_LIMIT = "8";
  const two = await poolStore();
  await assert.rejects(two.initialize(false));
  await two.update(s => {
    assert.equal(claimFunding(s, when, randomUUID()), undefined);
    assert.equal(reserve(s, visitor(), "other", when, "claim"), "empty");
    assert.equal(coldTicket(s, visitor(), "other", when), "cold");
    assert.equal(s.total, 2);
    assert.deepEqual(s.limits, { warm: 1, total: 3 });
  });
  await one.update(s => {
    assert.equal(coldTicket(s, visitor(), "third", when), "cold");
    assert.equal(reserve(s, own, "first", when, "claim").phase, "reserved");
  });
  const next = await poolStore();
  await next.update(s => {
    assert.equal(coldTicket(s, visitor(), "fourth", when), "quota");
    assert.throws(() => assigned(s, own, when));
  });
  process.env.SANDBOX_POOL_KEY = randomBytes(32).toString("hex");
  await assert.rejects((await poolStore()).read());
  assert.equal(recordPath("receipts", "tx.json"), "testnet/receipts/tx.json");
  process.env.VERCEL_ENV = "preview";
  assert.equal(recordPath("quotes", "a.json"), "testnet/previews/preview-second/quotes/a.json");
  assert.equal(recordPath("receipts", "tx.json"), "testnet/previews/preview-second/receipts/tx.json");
  process.env.SANDBOX_POOL_NAMESPACE = "prod";
  assert.throws(() => recordPath("receipts", "tx.json"), /Preview/);
  for (const raw of ["13", "-1", "3e0", "0.5", "00"]) {
    process.env.SANDBOX_GLOBAL_DAILY_LIMIT = raw;
    assert.throws(emptyState);
  }
});

test("warm, cold and direct grants share one rolling client limit and expired tickets cannot restart", () => {
  const s = emptyState();
  fill(s, 1);
  reserve(s, person(), "visitor", now, "claim");
  const owner = person();
  assert.equal(coldTicket(s, owner, "visitor", now), "cold");
  assert(directGrant(s, now, "a", "fund", "visitor"));
  assert.equal(coldTicket(s, person(), "visitor", now), "cold");
  assert.equal(s.rates.length, SESSION_LIMIT);
  assert.equal(coldTicket(s, person(), "visitor", now), "limited");
  assert(!directGrant(s, now, "b", "fund", "visitor"));
  const used = s.total;
  const later = now + 15 * 60_000;
  assert.equal(coldTicket(s, owner, "visitor", later), "limited");
  assert.throws(() => claimAccount(s, owner, later, "expired"));
  assert.equal(s.total, used);
  assert.equal(coldTicket(s, person(), "visitor", later), "cold");
});

async function isolatedApi(t, total = "2") {
  const dir = await mkdtemp(join(tmpdir(), "unborrow-api-"));
  const original = process.cwd();
  const env = {
    SANDBOX_POOL_BACKEND: "sqlite", SANDBOX_POOL_NAMESPACE: "preview-" + randomUUID(),
    SANDBOX_POOL_KEY: randomBytes(32).toString("hex"), SANDBOX_WARM_SECRET: secret(),
    SANDBOX_GLOBAL_DAILY_LIMIT: total, SANDBOX_WARM_DAILY_LIMIT: total,
  };
  Object.assign(process.env, env);
  process.chdir(dir);
  t.after(async () => {
    process.chdir(original);
    for (const k of Object.keys(env)) delete process.env[k];
    await rm(dir, { recursive: true, force: true });
  });
  const host = "127.0.0.1:3118", origin = "http://" + host;
  const request = (body, cookie = "", setup = false) => new Request(origin + (setup ? "/api/setup" : "/api/sandbox"), {
    method: "POST", headers: { host, origin, cookie, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const session = async cookie => sandboxPost(request({ action: "session" }, cookie));
  const store = await poolStore();
  return { store, request, session };
}

test("independent workers share quote and receipt budgets, including after restart", async t => {
  const { dir } = await isolated(t);
  for (const admission of ["quotes", "receipts"]) {
    const jobs = Array(4).fill({ admission });
    const results = await race(dir, jobs);
    assert.equal(results.filter(n => n === 200).length, admission === "quotes" ? 1 : 2);
    assert(results.every(n => n === 429 || n === 200));
    assert.deepEqual(await race(dir, [{ admission }]), [429]);
  }
});

test("quote limits count both drafts, survive minute rollover and reject a corrupt row", async t => {
  await isolatedApi(t);
  let time = now;
  t.mock.method(Date, "now", () => time);
  const pair = i => admit("quotes", new Headers({ "x-forwarded-for": "192.0.2." + i }), "pair/" + i, 2);
  for (let minute = 0; minute < 20; minute++) {
    for (let i = 1; i <= 3; i++) await pair(i);
    time += 11_000;
    await assert.rejects(pair(4), { status: 429 });
    time += 49_000;
  }
  await assert.rejects(pair(1), { status: 429 });
  const db = localBackend("quotes-admission-v1");
  const budget = JSON.parse((await db.read()).ciphertext);
  assert.equal(budget.used, 120);
  assert.equal(budget.recent.length, 3);
  time += 86_400_000;
  await pair(1);
  const fresh = await db.read();
  assert.equal(JSON.parse(fresh.ciphertext).used, 2);
  assert(await db.swap(fresh.version, "{}"));
  await assert.rejects(pair(2), { status: 503 });
});

test("hosted limits use fixed private CAS paths and recheck a concurrent winner", async t => {
  const original = getGlobalDispatcher(), agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  process.env.VERCEL = "1";
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_localtest_" + secret();
  t.after(async () => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.VERCEL;
    setGlobalDispatcher(original);
    await agent.close();
  });
  const origin = "https://localtest.private.blob.vercel-storage.com";
  const client = new Headers({ "x-vercel-forwarded-for": "192.0.2.1" });
  const key = checking.quote.terms.borrower;
  for (const service of ["quotes", "receipts"]) {
    const name = "testnet/" + service + "/admission.v1";
    const read = agent.get(origin), api = agent.get("https://vercel.com");
    const target = { path: "/" + name + "?cache=0", method: "GET" };
    const write = { path: "/api/blob/?" + new URLSearchParams({ pathname: name }), method: "PUT" };
    const etag = '"first"';
    read.intercept(target).reply(404);
    let captured;
    api.intercept({ ...write, headers: { "x-allow-overwrite": "0", "x-vercel-blob-access": "private" } })
      .reply(200, ({ body }) => {
        captured = String(body);
        return { pathname: name, url: origin + "/" + name, etag };
      });
    await admit(service, client, key);
    assert(!captured.includes("192.0.2.1") && !captured.includes(key));
    const row = JSON.parse(captured);
    assert.equal(row.used, 1);
    read.intercept(target).reply(200, captured, { headers: { etag } });
    api.intercept({ ...write, headers: { "x-if-match": etag } }).reply(412, { error: { code: "precondition_failed" } });
    const count = service === "quotes" ? 6 : 8;
    const recent = Array.from({ length: count }, () => row.recent[0]);
    read.intercept(target).reply(200, { ...row, used: count, recent }, { headers: { etag: '"winner"' } });
    await assert.rejects(admit(service, new Headers({ "x-vercel-forwarded-for": "192.0.2.2" }), "other"), { status: 429 });
  }
  agent.assertNoPendingInterceptors();
});

test("parallel cold requests charge once before provider work, even if the response is invalid", async t => {
  const { store, session, request } = await isolatedApi(t);
  await store.initialize(false);
  const token = (await session()).headers.get("set-cookie").split(";")[0];
  const address = checking.quote.terms.dealer;
  const owner = identity(request({}, token));
  await store.update(s => {
    assert.equal(coldTicket(s, owner, "one", Date.now()), "cold");
    claimAccount(s, owner, Date.now(), address);
  });
  const reads = t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  t.mock.method(server, "getLedgerEntries", async key => ({
    entries: [{ key, val: { type: "account", value: { seqNum: 10n, balance: 100n } } }],
  }));
  const observed = [];
  t.mock.method(globalThis, "fetch", async () => {
    const { state } = await store.read();
    observed.push([state.grant?.session, state.grant?.address, state.cold[0].grants]);
    return new Response("invalid test envelope");
  });
  const results = await Promise.all(Array.from({ length: 5 }, () =>
    sandboxPost(request({ action: "faucet", address }, token))));
  assert(results.every(r => r.status === 409));
  assert.equal(reads.mock.calls.length, 1);
  assert.deepEqual(observed, [[owner.session, address, 1]]);
  const { state } = await store.read();
  assert.equal(state.cold[0].grants, 1);
  assert.deepEqual(state.cold[0].recipients, [address]);
  assert.deepEqual(state.cold[0].dealers, []);
  assert.throws(() => commitIssuer(state, owner, Date.now(), "a".repeat(64)));
});

test("cold transport retries cannot exceed six attempts or work after a lost claim acknowledgement", async t => {
  const { db, store } = await isolated(t);
  const owner = person(), who = checking.quote.terms.dealer;
  let time = now;
  t.mock.method(Date, "now", () => time);
  await store.update(s => {
    coldTicket(s, owner, "one", now);
    claimAccount(s, owner, now, who);
    s.cold[0].grants = 3;
    s.cold[0].dealers = [who];
  });
  const reads = t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  t.mock.method(server, "getLedgerEntries", async key => ({
    entries: [{ key, val: { type: "account", value: { seqNum: 10n, balance: 100n } } }],
  }));
  const counts = [];
  t.mock.method(globalThis, "fetch", async () => {
    counts.push((await store.read()).state.cold[0].grants);
    return new Response(null, { status: 503 });
  });
  const swap = db.swap;
  db.swap = async (...args) => { assert(await swap(...args)); throw new Error("lost acknowledgement"); };
  await assert.rejects(coldFaucet(store, owner, who), /lost acknowledgement/);
  assert.equal(reads.mock.calls.length, 0);
  db.swap = swap;
  const { state } = await store.read();
  assert.equal(state.cold[0].grants, 4);
  time = state.grant.until;
  await assert.rejects(coldFaucet(store, owner, who), /Cold funding unavailable/);
  assert.deepEqual(counts, [5, 6]);
  assert.equal((await store.read()).state.issuer, undefined);
});

test("parallel direct and Sandbox quote creation is metered before any RPC", async t => {
  await isolatedApi(t);
  const { borrower, dealer } = checking.quote.terms;
  const host = "127.0.0.1:3118", origin = "http://" + host;
  const post = input => quotePost(new Request(origin + "/api/quotes", {
    method: "POST", headers: { host, origin, "content-type": "application/json" }, body: JSON.stringify(input),
  }));
  const reads = t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  const offline = async () => { throw new Error("fixture unavailable"); };
  t.mock.method(server, "getLedgerEntries", offline);
  t.mock.method(server, "simulateTransaction", offline);
  const sandbox = { borrower, dealers: [dealer, ISSUER], recipient: StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1)),
    sandboxLoan: "1".repeat(64) };
  assert.equal((await post({ borrower, dealer: borrower })).status, 400);
  assert.equal(reads.mock.calls.length, 0);
  for (const body of [{ borrower, dealer }, sandbox]) {
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => post({ ...body, ignored: i })));
    assert.deepEqual(results.map(r => r.status).sort(), [400, 429, 429, 429, 429]);
    assert(results.every(r => r.headers.get("cache-control").includes("no-store")));
  }
  assert.equal(reads.mock.calls.length, 2);
});

test("parallel public receipt misses coalesce, cache briefly and keep archive-only offline", async t => {
  await isolatedApi(t);
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const get = (txHash, suffix = "") => receiptGet(new Request("http://127.0.0.1/api/receipts/" + txHash + suffix),
    { params: Promise.resolve({ txHash }) });
  const lookup = t.mock.method(rpc.Server.prototype, "getTransaction", async txHash => ({ status: "NOT_FOUND", txHash }));
  const hash = "3".repeat(64);
  assert.equal((await get("bad")).status, 404);
  assert.equal((await get(hash, "?source=saved_archive")).status, 404);
  assert.equal(lookup.mock.calls.length, 0);
  const responses = await Promise.all(Array.from({ length: 5 }, () => get(hash)));
  assert(responses.every(r => r.status === 404));
  assert.equal((await get(hash)).status, 404);
  assert.equal(lookup.mock.calls.length, 1);
  time += 11_000;
  assert.equal((await get(hash)).status, 404);
  assert.equal(lookup.mock.calls.length, 2);
  lookup.mock.mockImplementation(async () => { throw Object.assign(new Error("offline"), { status: 429 }); });
  assert.equal((await get("4".repeat(64))).status, 404);
  assert.equal(lookup.mock.calls.length, 3);
});

test("hosted admission fails closed without shared storage, bundled proofs stay public", async t => {
  const host = "fixture.vercel.app", origin = "https://" + host;
  Object.assign(process.env, { VERCEL: "1", VERCEL_URL: host });
  t.after(() => { delete process.env.VERCEL; delete process.env.VERCEL_URL; });
  const reads = ["getNetwork", "getLedgerEntries", "simulateTransaction"].map(name =>
    t.mock.method(server, name, async () => assert.fail("unexpected RPC")));
  const lookup = t.mock.method(rpc.Server.prototype, "getTransaction", async () => assert.fail("unexpected lookup"));
  const get = (txHash, suffix = "") => receiptGet(new Request(origin + "/api/receipts/" + txHash + suffix),
    { params: Promise.resolve({ txHash }) });
  for (const suffix of ["", "?source=saved_archive"]) {
    const saved = await get(checking.hash, suffix);
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).verificationSource, "saved_archive");
    assert.equal((await get("5".repeat(64), suffix)).status, 503);
  }
  const { borrower, dealer } = checking.quote.terms;
  const response = await quotePost(new Request(origin + "/api/quotes", {
    method: "POST", headers: { host, origin, "content-type": "application/json" }, body: JSON.stringify({ borrower, dealer }),
  }));
  assert.equal(response.status, 503);
  assert(!/storage|blob|token/i.test(await response.text()));
  assert([...reads, lookup].every(method => method.mock.calls.length === 0));
});

test("actual routes fail closed, precharge cold once, and prevent funding bypass through direct setup", async t => {
  const { store, session, request } = await isolatedApi(t);
  const a = checking.quote.terms.borrower, b = checking.quote.terms.dealer;
  const direct = address => setupPost(request({ action: "fund", address }, "", true));
  const calls = [];
  let funded = false;
  t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  t.mock.method(server, "getLedgerEntries", async key => ({
    entries: funded ? [{ key, val: { type: "account", value: { seqNum: 10n, balance: 100n } } }] : [],
  }));
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url);
    return new Response(null, { status: 200 });
  });
  assert.equal((await session()).status, 503);
  assert.equal((await direct(a)).status, 400);
  assert.deepEqual(calls, []);
  await store.initialize(false);
  assert.equal((await sandboxPost(request({ action: "reserve" }))).status, 403);
  const token = (await session()).headers.get("set-cookie").split(";")[0];
  const post = (action, extra = {}) => sandboxPost(request({ action, ...extra }, token));
  assert.equal((await post("fund", { address: b })).status, 409);
  assert.deepEqual(await (await post("reserve")).json(), { kind: "cold" });
  assert.equal((await session(token)).headers.get("set-cookie"), null);
  assert.deepEqual(await (await post("resume")).json(), { kind: "cold" });
  assert.deepEqual(await (await post("reserve")).json(), { kind: "cold" });
  assert.equal((await (await poolStore()).read()).state.total, 1);
  assert.equal((await post("fund", { address: b })).status, 200);
  assert.equal((await post("fund", { address: b })).status, 409);
  assert.equal((await post("resume")).status, 403);
  const grants = await Promise.all([direct(a), direct(a)]);
  assert.deepEqual(grants.map(r => r.status).sort(), [200, 400]);
  assert.equal((await direct(b)).status, 400);
  const fresh = (await session()).headers.get("set-cookie").split(";")[0];
  const blocked = await sandboxPost(request({ action: "reserve" }, fresh));
  assert.equal(blocked.status, 429);
  assert.deepEqual(await blocked.json(), { kind: "quota" });
  assert.equal((await store.read()).state.total, 2);
  funded = true;
  assert.deepEqual(await (await direct(b)).json(), { funded: true });
  assert.deepEqual(calls, [b, a].map(address => "https://friendbot.stellar.org/?addr=" + address));
});

test("a journaled close survives a lost response and fresh store handles without another send", async t => {
  const { store, session, request } = await isolatedApi(t);
  await store.initialize(false);
  const token = (await session()).headers.get("set-cookie").split(";")[0];
  const owner = identity(request({}, token));
  const sent = t.mock.method(server, "sendTransaction", () => assert.fail("must not send"));
  const reads = t.mock.method(server, "getTransaction", async hash => ({ status: "NOT_FOUND", txHash: hash }));
  const post = (action, extra = {}) => sandboxPost(request({ action, ...extra }, token));
  const quoteId = randomUUID(), selectionId = randomUUID(), approvedFee = checking.maxFee;
  const approval = { quoteId, selectionId, approvedFee };
  const hash = checking.hash;
  const q = { ...checking.quote, id: quoteId, sandbox: { ...checking.quote.sandbox, warm: { opened: {} } } };
  await insert(q);
  const ids = [quoteId, randomUUID()];
  const when = Date.now();
  await store.update(s => {
    fill(s, 1, when);
    reserve(s, owner, "same", when, "claim");
    publishOffers(s, owner, when, "claim", ids);
    select(s, owner, when, ids, { id: selectionId, quoteId, limit: approvedFee });
    authorize(s, owner, when, quoteId, selectionId, approvedFee);
    journal(s, owner, when, { ...approval, hash, fee: checking.maxFee });
  });
  assert.equal((await session(token)).headers.get("set-cookie"), null);
  assert.equal(reads.mock.calls.length, 1);
  for (const action of ["resume", "status", "confirm", "reserve"]) {
    const response = await post(action, approval);
    assert.equal(response.status, 200);
    const value = await response.json();
    assert.equal(value.kind, "checking");
    assert.equal(value.hash, hash);
    assert.equal(value.quote.signedEntry, q.signedEntry);
    assert.equal(value.quote.id, quoteId);
    assert.equal(value.maxFee, approvedFee);
  }
  for (const action of ["status","confirm"]) {
    for (const altered of [{ approvedFee: "1" }, { quoteId: ids[1] }, { selectionId: randomUUID() }]) {
      assert.equal((await post(action, { ...approval, ...altered })).status, 409);
    }
  }
  assert.equal(sent.mock.calls.length, 0);
  const { state } = await (await poolStore()).read();
  assert.equal(state.total, 1);
  assert.equal(owned(state, owner, Date.now()).attempt.hash, hash);
});

test("Preview refuses an unpinned store or conflicting Blob credentials before any I/O", t => {
  const values = {
    VERCEL_ENV: "preview", SANDBOX_POOL_NAMESPACE: "preview-check", BLOB_STORE_ID: "store_isolated",
    VERCEL_OIDC_TOKEN: secret(),
  };
  Object.assign(process.env, values);
  t.after(() => {
    for (const k of [...Object.keys(values), "BLOB_READ_WRITE_TOKEN", "SANDBOX_PREVIEW_STORE_ID"]) delete process.env[k];
  });
  assert.throws(hosted, /isolated Preview/i);
  process.env.SANDBOX_PREVIEW_STORE_ID = "store_isolated";
  assert(hosted());
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_wrong_" + secret();
  assert.throws(hosted, /isolated Preview/i);
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_isolated_" + secret();
  assert(hosted());
  delete process.env.BLOB_STORE_ID;
  delete process.env.VERCEL_OIDC_TOKEN;
  assert(hosted());
  process.env.SANDBOX_POOL_NAMESPACE = "production";
  assert.throws(hosted, /Preview/);
});

test("protected warming cannot spend a reserved day or refill it via init", async t => {
  const { store } = await isolatedApi(t);
  const request = token => protectedWarm(new Request("http://127.0.0.1:3118/api/sandbox/warm", {
    method: "POST", headers: token ? { authorization: "Bearer " + token } : {},
  }));
  t.mock.method(globalThis, "fetch", () => assert.fail("no provider calls at the daily cap"));
  assert.equal((await request()).status, 401);
  assert.equal((await request(secret())).status, 401);
  assert.equal((await request(process.env.SANDBOX_WARM_SECRET)).status, 503);
  await store.initialize(true);
  await assert.rejects(store.initialize(false));
  const result = await request(process.env.SANDBOX_WARM_SECRET);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    ready: 0, target: TARGET, startedToday: 0, warmLimit: 2, totalToday: 2, globalLimit: 2,
    busy: false, reconciling: false,
  });
});
