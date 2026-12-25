import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from "undici";
import { HEAD } from "../app/api/sandbox/warm/route.ts";
import { fundingPath } from "../lib/storage-path.ts";
import { configDigest, deployedConfigDigest } from "../lib/warm/preview.ts";
import { coldFaucet } from "../lib/warm/replenish.ts";
import { claimAccount, claimFunding, coldTicket, commitIssuer, directGrant, emptyState, finishFunding,
  claimIssuer, gateLimits, grantIssuer, namespaceUsage, recordPrepTx, sweep } from "../lib/warm/state.ts";
import { PoolStore } from "../lib/warm/store.ts";
import { diagnostics, gateOneBaseline, gateZeroEvidence, verifyGateOneDelta, verifyGateZero,
  verifyPin, verifyRegister } from "../scripts/preview/gates.mjs";

// The Node test runner gives this file its own process. Discard any inherited
// project configuration before constructing the disposable fixture.
for (const name of Object.keys(process.env))
  if (/^(BLOB_|VERCEL|SANDBOX_|EXIT_)/.test(name)) delete process.env[name];
const now = Date.UTC(2026, 11, 23, 9);
const day = 86_400_000;
const secret = () => randomBytes(32).toString("hex");
const root = ".local/hosted-preview-rc";
const history = { slot: "legacy", namespace: "preview-previous" };
const owner = { session: "one", until: now + 30 * 60_000 };
const baseline = () => ({ ...emptyState(), day: 20810, total: 2, funded: 1, fence: 1, namespace: "preview-sandbox",
  slots: [{ id: history.slot, namespace: history.namespace, phase: "retired", expires: now - 60_000 }] });

function pinFor(gate) {
  const gateLimits = gate === "sandbox" ? { warm: 3, cold: 1, direct: 0, total: 4 } :
    { warm: 0, cold: 0, direct: 0, total: 0 };
  const pin = { gate, gateLimits, id: "dpl_" + gate, origin: "https://close-quote-testnet-" + gate + "-fixture.vercel.app",
    team: "team_fixture", scope: "fixture", project: "prj_fixture", production: "dpl_production",
    store: "onlymock", namespace: gate === "sandbox" ? "preview-sandbox" : "preview-rfq",
    tree: "a".repeat(64), build: "b".repeat(64), history,
    poolAfter: gate === "sandbox" ? "1" : "0", rfqSubmission: gate === "rfq" ? "enabled" : "disabled" };
  return { ...pin, configSha256: configDigest(pin) };
}

function fixture(t, gate = "sandbox") {
  const pin = pinFor(gate);
  const env = {
    VERCEL: "1", VERCEL_ENV: "preview", VERCEL_DEPLOYMENT_ID: pin.id, VERCEL_URL: new URL(pin.origin).hostname,
    BLOB_STORE_ID: "", VERCEL_OIDC_TOKEN: "", BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_onlymock_" + secret(),
    SANDBOX_PREVIEW_STORE_ID: pin.store, SANDBOX_POOL_NAMESPACE: pin.namespace, SANDBOX_POOL_AFTER: pin.poolAfter,
    SANDBOX_POOL_BACKEND: "blob", SANDBOX_GLOBAL_DAILY_LIMIT: "12", SANDBOX_WARM_DAILY_LIMIT: "8",
    SANDBOX_POOL_KEY: secret(), SANDBOX_WARM_SECRET: secret(), EXIT_REQUEST_KEY: secret(),
    EXIT_REQUEST_BACKEND: "blob", EXIT_TESTNET_SUBMISSION: pin.rfqSubmission,
  };
  for (const [kind, value] of Object.entries(pin.gateLimits)) env["SANDBOX_GATE_" + kind.toUpperCase() + "_LIMIT"] = String(value);
  Object.assign(process.env, env);
  t.after(() => { for (const name of Object.keys(env)) delete process.env[name]; });
  return pin;
}

for (const gate of ["sandbox", "rfq", "post"]) {
  test("B4: the " + gate + " pin requires the exact deployment and effective runtime settings", async t => {
    const pin = fixture(t, gate);
    const dir = gate === "sandbox" ? root : root + "-" + gate;
    verifyPin(pin, dir, process.env);
    assert.equal(deployedConfigDigest(), pin.configSha256);
    for (const change of [{ gateLimits: undefined }, { rfqSubmission: undefined }, { id: "dpl_other" },
      { poolAfter: undefined }, { namespace: "preview-other" }, { configSha256: "0".repeat(64) }])
      assert.throws(() => verifyPin({ ...pin, ...change }, dir, process.env));
    assert.throws(() => verifyPin(pin, dir + "-copy", process.env));
    assert.throws(() => verifyPin(pin, dir, { ...process.env, EXIT_REQUEST_BACKEND: "" }));
    if (gate !== "sandbox") assert.throws(() => gateOneBaseline(pin, { state: baseline(), version: "v1" }, now));

    // The deployed handler may only GET the already-sealed authority. This
    // mock has no fallback transport and admits exactly one read.
    // Node 26 initializes its own dispatcher on the first Request. Do this
    // before installing the locked Blob SDK's network-disabled MockAgent.
    const warm = new Request(pin.origin + "/api/sandbox/warm", { method: "HEAD" });
    const prior = getGlobalDispatcher(), agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    t.after(async () => { setGlobalDispatcher(prior); await agent.close(); });
    let sealed;
    const mem = new PoolStore({ async swap(_, value) { sealed = value; return true; } },
      Buffer.from(process.env.SANDBOX_POOL_KEY, "hex"), fundingPath, pin.namespace);
    await mem.initialize(false);
    agent.get("https://onlymock.private.blob.vercel-storage.com").intercept({
      path: "/" + fundingPath + "?cache=0", method: "GET",
    }).reply(200, sealed, { headers: { etag: '"fixture"' } });
    const head = (token, digest = pin.configSha256) => HEAD(new Request(warm, {
      headers: { authorization: "Bearer " + token, "x-unborrow-config": digest },
    }));
    const token = process.env.SANDBOX_WARM_SECRET;
    assert.equal((await head("wrong")).status, 401);
    assert.equal((await head(token, "different")).status, 409);
    for (const [key, value] of Object.entries({
      VERCEL_DEPLOYMENT_ID: "dpl_other", SANDBOX_POOL_NAMESPACE: "preview-changed", SANDBOX_POOL_AFTER: "2",
      SANDBOX_GATE_WARM_LIMIT: "", SANDBOX_GATE_COLD_LIMIT: "2", SANDBOX_GATE_DIRECT_LIMIT: "1",
      SANDBOX_GATE_TOTAL_LIMIT: "5", SANDBOX_WARM_DAILY_LIMIT: "9", SANDBOX_GLOBAL_DAILY_LIMIT: "10",
      EXIT_REQUEST_BACKEND: "sqlite", EXIT_REQUEST_KEY: process.env.SANDBOX_POOL_KEY,
      EXIT_TESTNET_SUBMISSION: gate === "rfq" ? "disabled" : "enabled",
    })) {
      const saved = process.env[key];
      process.env[key] = value;
      assert([409, 503].includes((await head(token)).status), key);
      process.env[key] = saved;
    }
    const ok = await head(token);
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get("x-unborrow-config"), pin.configSha256);
    assert.deepEqual([...ok.headers.keys()].sort(), ["cache-control", "x-unborrow-config"]);
    assert.equal(await ok.text(), "");
    agent.assertNoPendingInterceptors();
  });
}

test("B4: Gate 0 evidence binds the same deployment, configuration, source and authority version", t => {
  const pin = fixture(t);
  const state = baseline();
  const before = gateOneBaseline(pin, { state, version: "v1" }, now);
  const evidence = { ...gateZeroEvidence(pin, before), passed: true, checkedPayloads: true,
    archives: 17, browserStorageWrites: 0, assetFingerprint: "a".repeat(64) };
  verifyGateZero(pin, before, evidence);
  for (const change of [{ deployment: "dpl_other" }, { build: "1".repeat(64) }, { tree: "2".repeat(64) },
    { configSha256: "3".repeat(64) }, { archives: 16 }, { browserStorageWrites: 1 }, { passed: false }])
    assert.throws(() => verifyGateZero(pin, before, { ...evidence, ...change }));
  const changed = gateOneBaseline(pin, { state, version: "v2" }, now);
  assert.throws(() => verifyGateZero(pin, changed, evidence));
  const rfq = pinFor("rfq"), post = pinFor("post");
  verifyRegister([pin, rfq, post]);
  const repin = changes => {
    const updated = { ...post, ...changes };
    return { ...updated, configSha256: configDigest(updated) };
  };
  for (const changes of [{ id: rfq.id }, { origin: pin.origin }, { build: "1".repeat(64) },
    { namespace: pin.namespace }, { store: "other" }, { scope: "other" }, { team: "team_other" },
    { production: post.id }, { project: undefined }, { origin: "https://alias.vercel.app" }])
    assert.throws(() => verifyRegister([pin, rfq, repin(changes)]));
  const wrongProfile = { ...rfq, rfqSubmission: "disabled" };
  assert.throws(() => verifyRegister([pin, { ...wrongProfile, configSha256: configDigest(wrongProfile) }, post]));
});

test("B4: Gate 1 rejects a lost historical charge, a used namespace, a backwards day or a missing marker", t => {
  const pin = fixture(t);
  const read = state => gateOneBaseline(pin, { state, version: "v1" }, now);
  for (const change of [{ total: 1 }, { funded: 0 }, { fence: 0 }, { day: 20811 }, { slots: [] },
    { total: 2, funded: 2, fence: 2, slots: [{ ...baseline().slots[0], fence: 1 }] },
    { total: 3, funded: 2, fence: 1 }, { fence: 1.5 }, { total: 9 },
    { lease: {} }, { issuer: {} }, { grant: {} }, { nsUsage: { [pin.namespace]: { cold: 1, total: 1, warm: 0, direct: 0 } } }])
    assert.throws(() => read({ ...baseline(), ...change }));
  const state = baseline();
  assert.deepEqual(read(state), read(state));
  const additional = { ...baseline(), total: 3 };
  const starting = read(additional);
  assert.equal(starting.total, 3);
  assert.equal(coldTicket(additional, owner, "fixture", now), "cold");
  verifyGateOneDelta(pin, starting, additional, now);
  assert.equal(additional.total, 4);
  assert(!state.prepLog);
  const next = gateOneBaseline(pin, { state, version: "v1" }, now + day);
  assert.deepEqual([next.total, next.warm, next.fence, next.persistedTotal, next.persistedWarm], [0, 0, 1, 2, 1]);
  assert.equal(state.total, 2);
  assert.equal(state.day, 20810);
  assert(!state.prepLog);
});

test("B4/B5: every Gate 1 charge reconciles against both counters and preserves actual tombstones", t => {
  const pin = fixture(t);
  const state = baseline();
  const before = gateOneBaseline(pin, { state, version: "v1" }, now);
  assert.equal(coldTicket(state, owner, "fixture", now), "cold");
  verifyGateOneDelta(pin, before, state, now);
  assert.throws(() => claimAccount(state, owner, now, "a"));
  for (let i = 1; i <= 3; i++) {
    const lease = claimFunding(state, now, "test-" + i);
    recordPrepTx(state, lease, now, { stage: "trust", hash: "a".repeat(64) });
    verifyGateOneDelta(pin, before, state, now);
    const status = diagnostics(state);
    assert.equal(status.prepDiagnostics.length, 2);
    assert.equal(status.prepDiagnostics[1].txs[0].hash, "a".repeat(64));
    assert.equal(status.nsUsage[pin.namespace].warm, i);
    finishFunding(state, lease, now, { run: { borrower: "b" + i, dealers: ["a" + i, "d" + i],
      recipient: "r" + i, sandboxLoan: "l" + i }, borrowerKey: "private-marker", dealerKeys: [] });
    assert(!JSON.stringify(diagnostics(state)).includes("private-marker"));
    verifyGateOneDelta(pin, before, state, now);
  }
  assert.deepEqual([state.total, state.funded, state.fence], [6, 4, 4]);
  const extended = structuredClone(state);
  extended.nsUsage[pin.namespace].extra = "private-marker";
  assert.deepEqual(diagnostics(extended).nsUsage, state.nsUsage);
  for (const mutate of [s => { s.prepLog = []; }, s => { s.prepLog[0].legacy = false; },
    s => { s.slots[0].namespace = "preview-other"; }, s => { s.cold[0].accounts.push("unexpected"); },
    s => { s.nsUsage[pin.namespace].warm--; }, s => { s.total++; }, s => { s.fence++; }]) {
    const copy = structuredClone(state);
    mutate(copy);
    assert.throws(() => verifyGateOneDelta(pin, before, copy, now));
  }
  sweep(state, now + day);
  assert.deepEqual(namespaceUsage(state), { warm: 0, cold: 0, direct: 0, total: 0 });
  assert.equal(state.fence, 4);
  assert.equal(state.prepLog[0].slot, history.slot);
});

test("B5: gate accounting cannot exceed the shared spend or tighten the shared limits", t => {
  fixture(t);
  const state = baseline();
  const prior = { warm: 1, cold: 1, direct: 0, total: 2 };
  state.nsUsage = { [history.namespace]: prior };
  assert.deepEqual(namespaceUsage(state), { warm: 0, cold: 0, direct: 0, total: 0 });
  for (const extra of [prior, { warm: 0, cold: 1, direct: 0, total: 1 },
    { warm: 1, cold: 0, direct: 0, total: 0 }]) {
    const copy = { ...state, nsUsage: { ...state.nsUsage, "preview-other": extra } };
    assert.throws(() => claimFunding(copy, now, "unused"), /namespace accounting/);
    assert.throws(() => sweep(copy, now + day), /namespace accounting/);
    assert.deepEqual([copy.total, copy.funded, copy.fence], [2, 1, 1]);
  }
  process.env.SANDBOX_WARM_DAILY_LIMIT = "3";
  process.env.SANDBOX_GLOBAL_DAILY_LIMIT = "4";
  assert.throws(() => sweep(state, now), /Preview daily limits/);
  assert.deepEqual(state.limits, { warm: 8, total: 12 });
});

test("B5: direct continuation and cold grants cannot cross into a gated deployment", async t => {
  t.mock.method(Date, "now", () => now);
  const state = { ...emptyState(), namespace: history.namespace };
  assert(directGrant(state, now, "prior", "fund", "one"));
  assert.equal(coldTicket(state, owner, "one", now), "cold");
  claimAccount(state, owner, now, "dealer");
  const intent = { hash: "b".repeat(64), source: "fixture", sequence: "10", maxTime: 0 };
  assert(claimIssuer(state, owner, now, "first", "dealer"));
  grantIssuer(state, owner, now, "first", "dealer", intent);
  const pin = fixture(t, "rfq");
  for (const name of [history.namespace, pin.namespace]) {
    state.namespace = name;
    assert(!directGrant(state, now, "prior", "faucet", "one"));
    assert.throws(() => claimAccount(state, owner, now, "other"));
    assert.throws(() => claimIssuer(state, owner, now, "second", "dealer"));
    assert.throws(() => grantIssuer(state, owner, now, "first", "dealer", intent));
    assert.throws(() => commitIssuer(state, owner, now, intent.hash));
    await assert.rejects(coldFaucet({ read: async () => ({ state: structuredClone(state) }) }, owner, "dealer"),
      /Cold funding unavailable/);
  }
  assert.equal(state.total, 2);
  assert.deepEqual(state.direct, [{ namespace: history.namespace, address: "prior", fund: true }]);
  assert.equal(state.grant.intent.hash, intent.hash);
  delete process.env.SANDBOX_GATE_DIRECT_LIMIT;
  assert.throws(gateLimits);
});
