import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { amount, payoff, RATE, UNIT } from "../lib/terms.ts";
import { v2, v21, marketFor } from "../lib/exit/market.ts";
import { spending } from "../lib/exit/discovery.ts";
import { evaluatePosition, positionAmounts } from "../lib/exit/position.ts";
import { parseAmount, rateThrough, refundRateLimit, repaymentWindow, reviewOf, validateLimits } from "../lib/exit/limits.ts";
import { requestMessage } from "../lib/exit/message.ts";
import { requestBackend } from "../lib/exit/sqlite.ts";
import { exitFixture, inputs } from "./exit-fixture.ts";

const time = 1797947000;
const origin = "http://127.0.0.1:3219";
const sample = { maxPayout: "3451234567", repaymentCap: "1320500019", maxFee: "20135791", expiresAt: time + 600 };
const other = Keypair.random();
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "exit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fx = exitFixture(dir, time);
  function req(body, cookie, headers = {}, path = "/api/requests") {
    return new Request(origin + path, {
      method: body ? "POST" : "GET",
      headers: { host: new URL(origin).host, origin, "content-type": "application/json",
        "x-unborrow-borrower": fx.borrower, ...(cookie ? { cookie } : {}), ...headers },
      body: body && JSON.stringify(body),
    });
  }
  const call = (body, cookie, headers) => fx.api.owner(req(body, cookie, headers));
  const review = reviewOf(fx.state.view.position);
  const challenge = (limits = sample) => ({ action: "challenge", review, limits });
  async function prepare(limits = sample) {
    const response = await call(challenge(limits));
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie");
    assert.match(cookie, /Path=\/api\/requests; HttpOnly; SameSite=Lax; Max-Age=3600/);
    const { challenge: issued } = await response.json();
    const message = requestMessage(origin, issued, limits);
    const signature = Buffer.from(fx.signer.signMessage(message)).toString("base64");
    const create = { action: "create", challenge: issued, limits, signer: fx.borrower, signature };
    return { cookie: cookie.split(";")[0], create, message, id: issued.id,
      cancel: { action: "cancel", id: issued.id, borrower: fx.borrower } };
  }
  const dealer = id => fx.api.dealer(req(undefined, undefined, {}, "/api/dealer/" + id), id);
  return { ...fx, dir, call, req, review, challenge, prepare, dealer };
}

test("Only the two pinned Testnet markets resolve, with the exact reserve order", () => {
  assert.equal(marketFor(v2.network, v2.guard), v2);
  assert.equal(new Set(v2.reserves).size, 4);
  assert.equal(v2.reserves[0], v2.collateralAsset);
  assert.equal(v2.reserves[3], v2.debtAsset);
  assert.throws(() => marketFor("other network", v2.guard));
  assert.throws(() => marketFor(v2.network, v2.pool));
  assert.equal(marketFor(v2.network, v21.guard), v21);
  assert.equal(v21.guard, "CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC");
  assert.equal(v21.pool, "CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q");
  assert.equal(v21.reserves[v21.collateralIndex], v21.collateralAsset);
  assert.equal(v21.reserves[v21.debtIndex], v21.debtAsset);
  assert.throws(() => marketFor(v2.network, "CDQBXCUGVQA5WUQG634ZOL4HR4DTXA5CQY7JWVQPXTRUSA2OGJFHN3XT"));
  assert.throws(() => marketFor(v2.network, "CCE5QYVFDKNIMRVVIEUGPEPYWMXSCNZ3QSUG6ITYYVLNLY3MXLW4ZDPL"));
});

test("decimal amounts are lossless, positive, seven places or fewer and bounded by classic balances", () => {
  for (const [value, raw] of [["0.0000001", "1"], ["345.1234567", "3451234567"], ["132", "1320000000"],
    ["0.9", "9000000"], ["922337203685.4775807", "9223372036854775807"]]) {
    assert.equal(parseAmount(value), raw);
    assert.equal(parseAmount(amount(raw)), raw);
  }
  for (const value of ["", "0", "0.0000000", "0.00000001", "1.00000000", "1e2", " 12", "1,23", ".1",
    "01", "-1", "+1", "0x100", "1.", "12\n", "922337203685.4775808", 1.5]) assert.throws(() => parseAmount(value));
});

test("refund needs a strict excess of shares, including the 10/11/12 raw-unit boundary", () => {
  const d = 11n * RATE / 10n;
  assert.equal(payoff(10n, d), 11n);
  assert.equal(12n * RATE / d, 10n);
  assert(refundRateLimit(12n, 10n) < d);
  assert(refundRateLimit(13n, 10n) >= d);
  for (const shares of [1n, 10n, 907147543n, 900719925474099300001n]) {
    for (const cap of [shares + 2n, shares * 2n, shares * 1234n + 123n]) {
      const bound = refundRateLimit(cap, shares);
      assert(cap * RATE / bound > shares);
      assert(cap * RATE / (bound + 1n) <= shares);
    }
  }
});

test("headroom is checked through expiry, including per-second upward rounding, without widening the cap", () => {
  const p = evaluatePosition(inputs(other.publicKey(), time)).position;
  const { minimum, rate } = repaymentWindow(p, sample.expiresAt);
  const shares = BigInt(p.debtShares);
  assert(rate > BigInt(p.dRate));
  assert.equal(rateThrough(rate, BigInt(p.maxApr), 0), rate);
  assert.throws(() => rateThrough(rate, BigInt(p.maxApr), 1801));
  assert.throws(() => validateLimits(p, { ...sample, repaymentCap: String(minimum - 1n) }, time), /refund/);
  const exact = Object.freeze({ ...sample, repaymentCap: String(minimum) });
  const result = validateLimits(p, exact, time);
  assert(BigInt(result.maxDebtRate) >= rate);
  assert(minimum * RATE / rate > shares);
  assert((minimum - 1n) * RATE / rate <= shares);
  // Independently apply the released curve's time floor and both ceilings
  // with the maximum modifier. Compare several possible update schedules.
  const up = (n, d) => (n + d - 1n) / d;
  for (const step of [1, 2, 5, 12, 60, 300, 600]) {
    let current = BigInt(p.dRate);
    for (let second = 0; second < 600; second += step) {
      const interest = up(BigInt(step) * RATE / 31536000n * 23050000n, UNIT);
      current = up(current * (RATE + interest), RATE);
    }
    assert(current <= rate);
  }
  assert.equal(validateLimits(p, { ...sample, maxPayout: "1" }, time).retained, "4199999998");
  for (const delta of [{ maxPayout: "4200000001" }, { maxFee: "99" }, { maxFee: "1000" }, { maxFee: "4294967296" },
    { maxFee: "3000000001" }, { expiresAt: time }, { expiresAt: time + 1801 }])
    assert.throws(() => validateLimits(p, { ...sample, ...delta }, time));
  assert.throws(() => validateLimits({ ...p, liveUntil: p.ledger + 50 }, sample, time));
  assert.throws(() => validateLimits({ ...p, baseFee: "1200" }, { ...sample, maxFee: "1200" }, time));
  assert.doesNotThrow(() => validateLimits(p, { ...sample, maxFee: "1001" }, time));
});

test("withdrawal headroom checks rounded share burn, the V2 health threshold and post-burn utilization", () => {
  const f = inputs(other.publicKey(), time);
  const a = positionAmounts(f);
  assert.equal(a.total, 420n * UNIT);
  assert.equal(a.owed, 132n * UNIT);
  assert.equal(a.payoutRoom, a.total);
  const after = value => positionAmounts({ ...f,
    collateralShares: f.collateralShares - (value * RATE + f.collateral.data.b_rate - 1n) / f.collateral.data.b_rate });
  assert(BigInt(after(a.headroom).healthFactor) >= 10_000_100n);
  assert(BigInt(after(a.headroom + 1n).healthFactor) < 10_000_100n);
  assert.equal(positionAmounts({ ...f, poolXlm: 19n }).headroom, 19n);
  f.collateral.data.b_supply = 5160n * UNIT;
  const limited = positionAmounts(f);
  assert(limited.payoutRoom < 40n * UNIT);
  assert(limited.payoutRoom > 39n * UNIT);
  f.collateral.data.b_supply = 5000n * UNIT;
  assert.equal(positionAmounts(f).payoutRoom, 0n);
});

test("sponsorship, selling liabilities, missing trustlines, signer weight and blocked pool states", () => {
  const a = { balance: 6n * UNIT, numSubEntries: 3, thresholds: { toBytes: () => [1, 1, 2, 2] },
    ext: { value: { liabilities: { selling: 2n }, ext: { value: { numSponsoring: 1, numSponsored: 2 } } } } };
  const line = { flags: 1, balance: 101n, ext: { value: { liabilities: { selling: 100n } } } };
  const spend = spending(a, line, 5_000_000);
  assert.deepEqual(spend, { signerAllowed: false, walletXlm: 39999998n, walletUsdc: 1n, hasUsdcBalance: true });
  assert.equal(spending(a, undefined, 5_000_000).walletUsdc, null);
  assert.equal(spending(a, { ...line, flags: 2 }, 5_000_000).walletUsdc, null);
  a.thresholds.toBytes = () => [0, 0, 0, 0];
  assert.equal(spending(a, line, 5_000_000).signerAllowed, false);
  const f = inputs(other.publicKey(), time);
  for (const delta of [{ signerAllowed: false }, { status: 1 }, { status: 3 }, { walletXlm: 0n }, { walletUsdc: null },
    { walletUsdc: 200n * UNIT }, { hasUsdcBalance: true }, { inLiquidation: true }, { debtShares: 150n * UNIT }])
    assert.equal(evaluatePosition({ ...f, ...delta }).state, "unsupported");
  assert.equal(evaluatePosition(f).state, "eligible");
});

test("public inspection is read-only. Forged sessions, wrong networks, markets and stale reviews fail closed", async t => {
  const f = setup(t);
  const inspect = await f.api.discover(f.req({ borrower: f.borrower }));
  assert.equal(inspect.status, 200);
  assert(!inspect.headers.has("set-cookie"));
  assert.equal((await inspect.json()).position.borrower, f.borrower);
  assert.equal((await f.api.discover(f.req({ borrower: f.borrower, guard: v2.guard }))).status, 400);
  assert.equal((await f.api.discover(f.req({ borrower: "not-an-address" }))).status, 400);
  assert.deepEqual(await (await f.call()).json(), { request: null });
  assert.equal((await f.call(f.challenge(), undefined, { origin: "http://127.0.0.1:3254" })).status, 403);
  assert.equal((await f.call(f.challenge(), undefined, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await f.call(f.challenge(), undefined, { host: "not.test" })).status, 403);
  for (const patch of [{ guard: v2.pool }, { network: "other network" }, { ledger: f.review.ledger + 1 },
    { asOf: time - 121 }, { positionHash: "0".repeat(64) }]) {
    const body = { ...f.challenge(), review: { ...f.review, ...patch } };
    assert((await f.call(body)).status >= 400);
  }
  const { id, create, cookie, cancel } = await f.prepare();
  assert.equal((await f.dealer(id)).status, 404);
  assert.equal((await f.call(create)).status, 403);
  assert.equal((await f.call(cancel)).status, 403);
  assert.equal((await f.call(create, cookie + "x")).status, 403);
  assert.equal((await f.call(create, cookie + "; " + cookie)).status, 403);
  assert(!existsSync(join(f.dir, "requests.sqlite")));
  assert.equal(f.state.writes, 0);
});

test("SEP-53 binds the exact borrower, message, request, origin, network, version, position and every private limit", async t => {
  const f = setup(t);
  const { create, message, cookie } = await f.prepare();
  assert(message.includes(origin) && message.includes(v2.network) && message.includes(f.borrower));
  assert(message.includes("No transfer or settlement"));
  const wrong = sig => ({ ...create, signature: Buffer.from(sig).toString("base64") });
  const tamper = patch => ({ ...create, challenge: { ...create.challenge, ...patch } });
  for (const body of [wrong(other.signMessage(message)), wrong(f.signer.signMessage(message + "x")),
    wrong(f.signer.sign(Buffer.from(message))), { ...create, signer: other.publicKey() },
    tamper({ nonce: "x".repeat(43) }), tamper({ version: 2 }), tamper({ validUntil: time + 9999 }),
    tamper({ snapshot: { ...create.challenge.snapshot, network: "different" } }),
    tamper({ snapshot: { ...create.challenge.snapshot, guard: v2.pool } }),
    ...["maxPayout", "maxFee", "repaymentCap"].map(k => ({ ...create, limits: { ...sample, [k]: "111111" } })),
  ]) assert.equal((await f.call(body, cookie)).status, 403);
  assert.equal(f.state.writes, 0);
});

test("expired challenges, a late signer policy change, an expired fee balance or a moved loan cannot commit", async t => {
  const f = setup(t);
  const { cookie, create } = await f.prepare();
  const view = structuredClone(f.state.view);
  for (const delta of [{ state: "unsupported" }, { state: "stale" }, { state: "unavailable" },
    { position: { ...view.position, positionHash: "0".repeat(64) } },
    { position: { ...view.position, walletXlm: "1" } },
    { position: { ...view.position, maxApr: "23100000" } },
    { position: { ...view.position, dRate: String(BigInt(view.position.dRate) + 1n) } },
    { position: { ...view.position, dRate: String(RATE * 2n) } }]) {
    f.state.view = { ...view, ...delta };
    assert.equal((await f.call(create, cookie)).status, 409);
  }
  f.state.time = create.challenge.validUntil;
  assert.equal((await f.call(create, cookie)).status, 403);
  assert.equal(f.state.writes, 0);
});

test("a fresh recheck after a 70 second prompt can accrue inside the signed bound without changing the limits", async t => {
  const f = setup(t);
  const { cookie, create, id } = await f.prepare();
  const p = f.state.view.position;
  f.state.time += 70;
  p.ledger += 14;
  p.asOf = f.state.time;
  p.dRate = String(BigInt(p.dRate) + 12345n);
  p.debt = String(payoff(BigInt(p.debtShares), BigInt(p.dRate)));
  const response = await f.call(create, cookie);
  assert.equal(response.status, 201);
  const { record } = await f.makeStore().read(id);
  assert.deepEqual(record.limits, sample);
  assert.deepEqual(record.snapshot, create.challenge.snapshot);
  assert.equal(record.checked.dRate, p.dRate);
  assert.equal(record.checked.ledger, p.ledger);
  assert(BigInt(record.checked.debt) > BigInt(record.snapshot.debt));
  assert.equal(f.state.writes, 1);
});

test("a second browser for the same address cannot steal ownership using an unconsumed cookie or a public ID", async t => {
  const f = setup(t);
  const owner = await f.prepare(), visitor = await f.prepare();
  assert.notEqual(owner.id, visitor.id);
  assert.notEqual(owner.create.challenge.nonce, visitor.create.challenge.nonce);
  assert.equal((await f.call(owner.create, visitor.cookie)).status, 403);
  assert.equal((await f.call(owner.create, owner.cookie)).status, 201);
  assert.equal((await f.call(owner.cancel, visitor.cookie)).status, 403);
  assert.deepEqual(await (await f.call(undefined, visitor.cookie)).json(), { request: null, pendingUntil: time + 96 });
  assert.deepEqual(await (await f.call(undefined, owner.cookie,
    { "x-unborrow-borrower": other.publicKey() })).json(), { request: null });
  assert.equal((await f.call({ ...owner.cancel, borrower: other.publicKey() }, owner.cookie)).status, 403);
  assert.equal((await f.call({ ...visitor.create, signature: owner.create.signature }, visitor.cookie)).status, 403);
  assert.equal((await (await f.dealer(owner.id)).json()).status, "open");
  assert.equal(f.state.writes, 1);
});

test("an abandoned challenge exposes no owner data and its pending window ends without writes", async t => {
  const f = setup(t);
  const { cookie, create } = await f.prepare();
  const pending = await (await f.call(undefined, cookie)).json();
  assert.deepEqual(pending, { request: null, pendingUntil: create.challenge.validUntil + 6 });
  f.state.time = pending.pendingUntil;
  assert.deepEqual(await (await f.call(undefined, cookie)).json(), { request: null });
  assert.equal((await f.call(create, cookie)).status, 403);
  assert.equal(f.state.writes, 0);
});

test("one create wins duplicate submission, owner recovery needs no write, and the dealer is projected by allowlist", async t => {
  const f = setup(t);
  const { id, create, cookie, cancel } = await f.prepare();
  assert.equal(f.state.writes, 0);
  const results = await Promise.all([f.call(create, cookie), f.call(create, cookie)]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.equal(f.state.writes, 1);
  const { request } = await results.find(r => r.status === 201).json();
  assert.equal(request.maxPayout, sample.maxPayout);
  assert.equal(request.maxFee, sample.maxFee);
  assert.equal(request.repaymentCap, sample.repaymentCap);
  for (let i = 0; i < 6; i++) {
    assert.deepEqual(await (await f.call(undefined, cookie)).json(), { request });
    const read = await f.dealer(id);
    assert.match(read.headers.get("cache-control"), /no-store/);
    assert(!read.headers.has("set-cookie"));
    const data = await read.json();
    assert.deepEqual(Object.keys(data).sort(), ["version", "id", "status", "createdAt", "network", "guard", "pool",
      "name", "proofVersion", "collateralAsset", "debtAsset", "debtIssuer", "borrower", "ledger", "asOf",
      "debtShares", "debt", "dRate", "collateralShares", "collateral", "bRate", "repaymentCap", "expiresAt"].sort());
    assert.equal(data.repaymentCap, sample.repaymentCap);
    for (const value of [sample.maxPayout, sample.maxFee, create.signature, cookie]) assert(!JSON.stringify(data).includes(value));
  }
  assert.equal((await f.call(create, cookie)).status, 409);
  assert.equal((await f.call(f.challenge(), cookie)).status, 409);
  assert.equal((await f.call({ ...cancel, id: "c".repeat(48) }, cookie)).status, 403);
  assert.equal((await f.call(cancel, cookie + "x")).status, 403);
  assert.equal((await f.call(cancel, cookie, { origin: "https://example.test" })).status, 403);
  assert.equal((await f.call(cancel, cookie, { origin: "http://localhost:3219", host: "localhost:3219" })).status, 403);
  assert.equal(f.state.writes, 1);
  const race = await Promise.all([f.call(cancel, cookie), f.call(cancel, cookie)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal((await (await f.dealer(id)).json()).status, "cancelled");
  assert.equal((await f.call(create, cookie)).status, 409);
  assert.equal((await f.call(cancel, cookie)).status, 409);
  assert.equal(f.state.writes, 2);
  const disk = readFileSync(join(f.dir, "requests.sqlite"));
  for (const value of [sample.maxPayout, sample.maxFee, f.borrower, create.signature, cookie]) assert(!disk.includes(value));
});

test("lost commit response recovers the original ID, expiry never writes and sessions time out", async t => {
  const f = setup(t);
  const { id, cookie, create, cancel } = await f.prepare();
  f.state.loseReply = true;
  assert.equal((await f.call(create, cookie)).status, 503);
  assert.equal((await (await f.call(undefined, cookie)).json()).request.id, id);
  assert.equal((await f.call(create, cookie)).status, 409);
  f.state.time = sample.expiresAt;
  assert.equal((await (await f.dealer(id)).json()).status, "expired");
  assert.equal((await f.call(cancel, cookie)).status, 409);
  assert.equal((await f.call(create, cookie)).status, 403);
  f.state.time = time + 3600;
  assert.equal((await f.call(undefined, cookie)).status, 403);
  assert.equal(f.state.writes, 1);
});

test("storage rejects altered ciphertext and cross-request swaps. Cancellation retries are bounded", async t => {
  const f = setup(t);
  const { cookie, create, id, cancel } = await f.prepare();
  assert.equal((await f.call(create, cookie)).status, 201);
  f.state.conflicts = 10;
  assert.equal((await f.call(cancel, cookie)).status, 503);
  assert.equal(f.state.attempts, 5);
  assert.equal(f.state.writes, 1);
  const backend = requestBackend(id, f.dir);
  const row = await backend.read();
  const foreign = "a".repeat(48);
  await requestBackend(foreign, f.dir).swap(undefined, row.ciphertext);
  assert.equal((await f.dealer(foreign)).status, 503);
  assert.equal(await backend.swap(row.version, "z." + row.ciphertext), true);
  assert.equal((await f.dealer(id)).status, 503);
  assert.equal((await f.call(undefined, cookie)).status, 503);
});

test("wallet prompts are rate-limited without writes. Deployed HTTPS cookies require Secure", async t => {
  const f = setup(t);
  const host = "local-test.vercel.app";
  const { VERCEL, VERCEL_URL } = process.env;
  t.after(() => {
    if (VERCEL === undefined) delete process.env.VERCEL; else process.env.VERCEL = VERCEL;
    if (VERCEL_URL === undefined) delete process.env.VERCEL_URL; else process.env.VERCEL_URL = VERCEL_URL;
  });
  process.env.VERCEL = "1";
  process.env.VERCEL_URL = host;
  const call = () => f.call(f.challenge(), undefined, { host, origin: "https://" + host });
  for (let i = 0; i < 8; i++) assert.match((await call()).headers.get("set-cookie"), /; Secure$/);
  assert.equal((await call()).status, 429);
  assert.equal(f.state.writes, 0);
});
