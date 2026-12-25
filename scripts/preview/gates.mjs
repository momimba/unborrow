import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { configDigest } from "../../lib/warm/preview.ts";
import { namespaceUsage, sweep } from "../../lib/warm/state.ts";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const historicalDay = 20810;
const dayMs = 86_400_000;
const zero = { warm: 0, cold: 0, direct: 0, total: 0 };
const sandbox = { warm: 3, cold: 1, direct: 0, total: 4 };

function verifyIdentity(pin) {
  const { gate, namespace, store, id, tree, build, poolAfter, rfqSubmission } = pin;
  assert(["sandbox", "rfq", "post"].includes(gate));
  assert(/^dpl_[a-zA-Z0-9]+$/.test(id) && hash(id) !== "e7b9870835060c9a6121dd1b43775c8d52219338c8de918bf7979cbea1febcdd");
  assert(/^prj_[a-zA-Z0-9]+$/.test(pin.project) && /^dpl_[a-zA-Z0-9]+$/.test(pin.production) &&
    /^team_[a-zA-Z0-9]+$/.test(pin.team) && typeof pin.scope === "string" &&
    /^[a-z0-9-]+$/.test(pin.scope) && id !== pin.production);
  const url = new URL(pin.origin);
  assert(url.origin === pin.origin && url.protocol === "https:" && !url.port &&
    /^close-quote-testnet-[a-z0-9]+-[a-z0-9-]+\.vercel\.app$/.test(url.hostname));
  assert([tree, build].every(h => /^[0-9a-f]{64}$/.test(h)));
  assert(/^preview-[a-z0-9-]{1,55}$/.test(namespace) && typeof store === "string" &&
    /^(?:store_)?[a-zA-Z0-9]+$/.test(store));
  assert.deepEqual(pin.gateLimits, gate === "sandbox" ? sandbox : zero);
  assert.equal(poolAfter, gate === "sandbox" ? "1" : "0");
  assert.equal(rfqSubmission, gate === "rfq" ? "enabled" : "disabled");
  assert.equal(pin.configSha256, configDigest(pin));
}

export function verifyPin(pin, directory, env) {
  verifyIdentity(pin);
  const { gate, namespace, store, poolAfter, rfqSubmission } = pin;
  assert.equal(directory, ".local/hosted-preview-rc" + (gate === "sandbox" ? "" : "-" + gate));
  assert(env.VERCEL_ENV === "preview" && env.SANDBOX_POOL_BACKEND === "blob" &&
    env.EXIT_REQUEST_BACKEND === "blob" && env.EXIT_TESTNET_SUBMISSION === rfqSubmission &&
    env.SANDBOX_GLOBAL_DAILY_LIMIT === "12" && env.SANDBOX_WARM_DAILY_LIMIT === "8" &&
    env.SANDBOX_POOL_AFTER === poolAfter && env.SANDBOX_PREVIEW_STORE_ID === store &&
    env.SANDBOX_POOL_NAMESPACE === namespace);
  for (const [kind, limit] of Object.entries(pin.gateLimits))
    assert.equal(env["SANDBOX_GATE_" + kind.toUpperCase() + "_LIMIT"], String(limit));
}

export function deploymentIdentity(pin) {
  const { gate, id, origin, tree, build, configSha256, namespace } = pin;
  return { gate, deployment: id, origin, tree, build, configSha256, namespace };
}

// Environment changes require new deployments. Never infer the next
// deployment from an alias or reuse an earlier gate's identity.
export function verifyRegister(pins) {
  const [first, rfq, post] = pins;
  assert(first);
  assert.deepEqual(pins.map(p => p.gate), ["sandbox", "rfq", "post"].slice(0, pins.length));
  assert.equal(new Set(pins.map(p => p.id)).size, pins.length);
  assert.equal(new Set(pins.map(p => p.origin)).size, pins.length);
  for (const p of pins) {
    verifyIdentity(p);
    for (const field of ["project", "production", "team", "scope", "store", "build", "tree"])
      assert.equal(p[field], first[field]);
  }
  if (rfq) assert.notEqual(rfq.namespace, first.namespace);
  // Keep the private Gate 2 receipt prefix readable after disabling submission.
  if (post) assert.equal(post.namespace, rfq.namespace);
}

export function gateZeroEvidence(pin, baseline) {
  return { ...deploymentIdentity(pin), day: baseline.day, baselineSha256: hash(baseline) };
}

export function verifyGateZero(pin, baseline, result) {
  assert(result.passed === true && result.checkedPayloads === true && result.archives === 17 &&
    result.browserStorageWrites === 0 && /^[a-f0-9]{64}$/.test(result.assetFingerprint));
  for (const [field, expected] of Object.entries(gateZeroEvidence(pin, baseline)))
    assert.equal(result[field], expected, "Gate 0 evidence does not match this authorization.");
}

const legacySlot = s => s.phase === "retired" && !s.owner && !s.attempt && !s.hadReady && !s.prep;
const directDigest = state => hash(state.direct ?? []);
function usageCounts(state, exclude) {
  return Object.fromEntries(Object.entries(state.nsUsage ?? {}).filter(([name]) => name !== exclude)
    .map(([name, { warm, cold, direct, total }]) => [name, { warm, cold, direct, total }]));
}
const otherUsage = state => usageCounts(state, state.namespace);

function historicalMarker(state, history) {
  const entry = state.prepLog?.find(p => p.slot === history.slot);
  assert(entry?.legacy === true && entry.outcome === "retired" && entry.stage === "init" &&
    entry.namespace === history.namespace && entry.day === historicalDay && entry.fence === 1 &&
    !entry.txs.length && !entry.borrower && !entry.dealers && !entry.recipient,
    "Missing historical preparation tombstone.");
}

// Inspect the persisted day before projecting a sweep. A genuine forward UTC
// rollover may reset daily spend, but must never erase the old fence or marker.
export function gateOneBaseline(pin, { state, version }, now) {
  const day = Math.floor(now / dayMs);
  const { history, namespace } = pin;
  assert(pin.gate === "sandbox" && pin.rfqSubmission === "disabled" && pin.poolAfter === "1");
  assert.deepEqual(pin.gateLimits, sandbox);
  assert(version && history?.slot && history.namespace && history.namespace !== namespace &&
    state.namespace === namespace && [state.day, state.total, state.funded, state.fence].every(Number.isSafeInteger) &&
    state.day >= historicalDay && state.day <= day && state.fence >= 1 && state.fence >= state.funded &&
    state.total <= 12 && state.total >= state.funded && state.funded >= 0 && state.funded <= 8);
  // The retired preparation and the cold admission were separate charges.
  if (state.day === historicalDay) assert(state.funded >= 1 && state.total - state.funded >= 1);
  assert(!state.lease && !state.grant && !state.issuer &&
    !state.slots.some(s => s.namespace === namespace || s.phase === "preparing" ||
      s.phase === "authorizing" || s.phase === "broadcast") &&
    !state.cold?.some(t => t.namespace === namespace || (!t.done && t.until > now)) &&
    !state.prepLog?.some(p => p.namespace === namespace));
  assert.deepEqual(namespaceUsage(state), zero);
  const projected = { ...structuredClone(state), namespace };
  sweep(projected, now);
  historicalMarker(projected, history);
  assert(projected.limits.total === 12 && projected.limits.warm === 8 &&
    projected.total + sandbox.total <= 12 && projected.funded + sandbox.warm <= 8);
  return {
    day, authorityVersion: hash(version), persistedDay: state.day, persistedTotal: state.total,
    persistedWarm: state.funded, total: projected.total, warm: projected.funded, fence: state.fence,
    direct: directDigest(projected), otherUsage: otherUsage(projected),
    priorRetired: state.slots.filter(legacySlot).map(s => ({ slot: s.id, namespace: s.namespace })),
    priorPrep: (state.prepLog ?? []).map(p => [p.slot, hash(p)]),
  };
}

export function verifyGateOneDelta(pin, baseline, state, now) {
  const warm = state.funded - baseline.warm;
  const own = state.slots.filter(s => s.namespace === pin.namespace);
  const cold = (state.cold ?? []).filter(t => t.namespace === pin.namespace || (!t.done && t.until > now));
  assert(state.namespace === pin.namespace && state.day === baseline.day && state.day === Math.floor(now / dayMs));
  assert(state.limits.total === 12 && state.limits.warm === 8 &&
    Number.isInteger(warm) && warm >= 0 && warm <= sandbox.warm &&
    state.total === baseline.total + warm + 1 && state.fence === baseline.fence + warm &&
    own.length === warm && new Set(own.map(s => s.id)).size === warm &&
    own.every((s, i) => s.fence === baseline.fence + i + 1 && s.phase !== "retired"));
  assert.deepEqual(namespaceUsage(state), { warm, cold: 1, direct: 0, total: warm + 1 });
  assert.deepEqual(otherUsage(state), baseline.otherUsage);
  assert(directDigest(state) === baseline.direct && cold.length === 1 && cold[0].namespace === pin.namespace &&
    !cold[0].done && !cold[0].accounts.length && !cold[0].dealers.length && !cold[0].grants && !state.grant);
  historicalMarker(state, pin.history);
  for (const { slot, namespace } of baseline.priorRetired)
    assert(state.prepLog.some(p => p.slot === slot && p.namespace === namespace && p.legacy && p.outcome === "retired"));
  for (const [slot, digest] of baseline.priorPrep)
    assert(state.prepLog.some(p => p.slot === slot && hash(p) === digest));
}

export function diagnostics(state) {
  const pending = state.slots.flatMap(s => s.prep ? [s.prep] : []);
  const prepDiagnostics = [...(state.prepLog ?? []), ...pending]
    .map(({ slot, fence, day, namespace, stage, outcome, error, legacy, txs }) => ({
      slot, fence, day, namespace, stage, outcome, error, legacy,
      txs: txs.map(({ stage, hash, outcome }) => ({ stage, hash, outcome })),
    }));
  const retired = state.slots.filter(legacySlot).map(({ id: slot, namespace }) => ({ slot, namespace }));
  const issuerJournal = state.issuer ? { hash: state.issuer.hash, sequence: state.issuer.sequence,
    maxTime: state.issuer.maxTime } : null;
  return { retired, prepDiagnostics, issuerJournal, nsUsage: usageCounts(state) };
}
