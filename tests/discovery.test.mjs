import test from "node:test";
import assert from "node:assert/strict";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { deploymentEntries } from "./deployment-fixture.ts";
import { inputs } from "./exit-fixture.ts";
import { server } from "../lib/chain.ts";
import { addr } from "../lib/codec.ts";
import { decodePosition, discoveryKeys, inspectPosition } from "../lib/exit/discovery.ts";
import { v2 as m } from "../lib/exit/market.ts";
import { UNIT } from "../lib/terms.ts";
import control from "../records/sandbox/gate2-control.json" with { type: "json" };

const borrower = control.borrower;
const sym = xdr.ScVal.scvSymbol;
const item = (key, val) => new xdr.ScMapEntry({ key, val });
function encode(value) {
  if (typeof value === "number") return xdr.ScVal.scvU32(value);
  if (typeof value === "string") return addr(value);
  if (Array.isArray(value)) return xdr.ScVal.scvVec(value.map(encode));
  if (typeof value !== "object") return nativeToScVal(value);
  return xdr.ScVal.scvMap(Object.keys(value).sort().map(key =>
    item(/^\d+$/.test(key) ? xdr.ScVal.scvU32(+key) : sym(key), encode(value[key]))));
}

function instance(hash, config) {
  return xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({
    executable: hash ? xdr.ContractExecutable.contractExecutableWasm(new xdr.Hash(hash)) :
      xdr.ContractExecutable.contractExecutableStellarAsset(),
    storage: config ? [item(sym("Config"), encode(config))] : null,
  }));
}

// Reuse the archived constructor pins, then construct the public ledger
// entries and simulated ScVals in memory. All RPC calls are replaced below.
function sample({ time = Math.floor(Date.now() / 1000), status = 0, oracle = m.oracle, maps,
  missing = false, auction = false } = {}) {
  const f = inputs(borrower, time), k = discoveryKeys(borrower, m);
  const position = maps ?? { collateral: { 0: f.collateralShares }, liabilities: { 3: f.debtShares }, supply: {} };
  const rows = { latestLedger: f.ledger, entries: [] };
  const head = { sequence: f.ledger, closeTime: String(time), headerXdr: {
    ledgerSeq: f.ledger, scpValue: { closeTime: BigInt(time) }, baseFee: 100, baseReserve: 5000000,
  } };
  const put = (key, val) => rows.entries.push({ key, val, liveUntilLedgerSeq: f.liveUntil });
  const putData = (key, val) => put(key, { type: "contractData", value: { val } });
  put(k.guard, xdr.LedgerEntryData.fromXdr(deploymentEntries()[0].xdr, "base64"));
  putData(k.pool, instance(m.poolHash, { status, oracle, min_collateral: 0n }));
  putData(k.oracle, instance(m.oracleHash));
  putData(k.list, encode(m.reserves));
  for (const key of [k.xlm, k.usdc]) putData(key, instance());
  for (const key of k.reserves) putData(key, encode({}));
  for (const key of [k.xlmBalance, k.usdcBalance]) putData(key, encode({ amount: f.poolXlm, authorized: true }));
  put(k.wallet, { type: "account", value: { balance: 3n * UNIT, numSubEntries: 1, ext: {}, seqNum: 28n,
    thresholds: { toBytes: () => [1, 0, 0, 0] } } });
  put(k.line, { type: "trustline", value: { balance: 0n, flags: 1, ext: {} } });
  if (auction) putData(k.auction, encode({}));
  if (!missing) putData(k.position, encode(position));
  const price = price => ({ price, timestamp: BigInt(time) });
  const sim = data => ({ latestLedger: f.ledger, events: [], result: { retval: encode(data), auth: [] },
    transactionData: { build: () => ({ ext: {} }) } });
  const reads = [f.collateral, f.debt, 7, price(f.xlmPrice), price(f.usdcPrice), position].map(sim);
  const row = key => rows.entries.find(e => e.key.equals(key));
  const result = () => decodePosition(borrower, m, rows, head, reads, time);
  return { f, k, row, rows, head, reads, result, price, sim, position };
}

test("V2 getters, ledger data, account reserves and the stored position must agree", () => {
  const { f, k, row, reads, result } = sample();
  const { state, position: p } = result();
  assert.equal(state, "eligible");
  assert.equal(p.walletXlm, "15000000");
  assert.equal(p.walletUsdc, "0");
  assert.equal(p.debt, "1320000000");
  assert.equal(p.collateral, "4200000000");
  assert.equal(p.maxApr, "23050000");
  assert.equal(p.positionHash.length, 64);
  assert.equal(p.liveUntil, f.liveUntil);
  reads[1].result.retval = encode({ ...f.debt, asset: m.reserves[1] });
  assert.throws(result, /reserve/);
  reads[1].result.retval = encode(f.debt);
  row(k.position).val.value.val = encode({ collateral: {}, liabilities: {}, supply: {} });
  assert.throws(result, /getter mismatch/);
  assert.throws(sample({ missing: true }).result, /getter mismatch/);
});

test("crossed closes, stale prices, expiring keys and archival are never eligible", () => {
  for (const change of [
    s => { s.rows.latestLedger++; }, s => { s.reads[3].latestLedger--; }, s => { s.head.closeTime -= 31; },
    s => { s.reads[4] = s.sim({ ...s.price(1n), timestamp: BigInt(s.f.asOf + 1) }); },
    s => { s.reads[3] = s.sim({ ...s.price(1n), timestamp: BigInt(s.f.asOf - 86401) }); },
    s => { s.row(s.k.reserves[2]).liveUntilLedgerSeq = s.f.ledger - 1; },
    s => { s.reads[5].restorePreamble = { transactionData: {} }; },
    s => { s.reads[0].transactionData.build = () => ({ ext: { value: { archivedSorobanEntries: [0] } } }); },
  ]) {
    const s = sample();
    change(s);
    assert.equal(s.result().state, "stale");
    assert.equal(s.result().position, undefined);
  }
  const s = sample();
  s.head.headerXdr.ledgerSeq++;
  assert.throws(s.result, /header/);
});

test("unknown contracts, hashes, reserve mapping or auth requirements stop the read", () => {
  assert.throws(sample({ oracle: m.guard }).result, /market/);
  for (const change of [
    s => { s.row(s.k.oracle).val.value.val = instance(m.guardHash); },
    s => { s.row(s.k.guard).val.value.val = instance(m.poolHash); },
    s => { s.row(s.k.pool).val.value.val = instance(m.guardHash); },
    s => { s.row(s.k.xlm).val.value.val = instance(m.poolHash); },
    s => { s.row(s.k.list).val.value.val = encode(m.reserves.toReversed()); },
    s => { s.reads[0].result.auth.push({}); },
    s => { s.reads[2] = s.sim(14); },
    s => { s.reads[1] = s.sim({ ...s.f.debt, config: { ...s.f.debt.config, index: 2 } }); },
    s => { s.reads[1] = s.sim({ ...s.f.debt, data: { ...s.f.debt.data, last_time: 0n } }); },
  ]) {
    const s = sample();
    change(s);
    assert.throws(s.result);
  }
});

test("no debt, other positions, liquidation, pool status and missing wallet data remain distinct", () => {
  const maps = { liabilities: {}, collateral: {}, supply: {} };
  for (const missing of [true, false]) assert.equal(sample({ missing, maps }).result().state, "no-debt");
  const { position: original } = sample();
  for (const delta of [{ liabilities: { 1: 1n } }, { liabilities: { 3: 50n, 2: 1n } },
    { collateral: { 0: 12n, 1: 2n } }, { supply: { 2: 1n } }]) {
    const result = sample({ maps: { ...original, ...delta } }).result();
    assert.equal(result.state, "unsupported");
    assert(!result.position);
  }
  assert.match(sample({ auction: true }).result().reason, /liquidation/);
  assert.equal(sample({ status: 1 }).result().state, "unsupported");
  const s = sample();
  s.row(s.k.line).val = undefined;
  assert.equal(s.result().position.walletUsdc, null);
  assert.equal(s.result().state, "unsupported");
  s.row(s.k.wallet).val = undefined;
  assert.equal(s.result().state, "unavailable");
});

function rpcFixture(t, s) {
  let index = 0;
  const observed = { mode: [], wrong: false, withdrawal: undefined, batches: 0, sent: 0 };
  t.mock.method(server, "getNetwork", async () => ({ passphrase: observed.wrong ? "other" : m.network }));
  t.mock.method(server, "getLedgerEntries", async (...keys) => {
    observed.batches++;
    assert.deepEqual(keys, Object.values(s.k).flat());
    return s.rows;
  });
  t.mock.method(server, "getLatestLedger", async () => s.head);
  t.mock.method(server, "simulateTransaction", async (tx, _, mode, events) => {
    observed.mode.push([mode, events, tx.signatures.length]);
    if (tx.operations[0].func.invokeContract.functionName.toString() === "submit") return observed.withdrawal;
    return s.reads[index++ % s.reads.length];
  });
  t.mock.method(server, "sendTransaction", () => { observed.sent++; throw new Error("No broadcasts"); });
  t.after(() => {
    assert.equal(observed.sent, 0);
    for (const args of observed.mode) assert.deepEqual(args, ["enforce", true, 0]);
  });
  return observed;
}

test("read-only RPC rejects a different network, retries a crossed close four times and bounds the result", async t => {
  const s = sample(), observed = rpcFixture(t, s);
  observed.wrong = true;
  assert.equal((await inspectPosition(borrower)).state, "unavailable");
  assert.equal(observed.batches, 0);
  observed.wrong = false;
  s.reads[0].latestLedger++;
  assert.equal((await inspectPosition(borrower)).state, "stale");
  assert.equal(observed.batches, 4);
  assert.equal(observed.mode.length, 24);
});

test("a withdrawal only passes on matching events, returned shares and ledger. Uncertainty stays an estimate", async t => {
  const s = sample();
  const observed = rpcFixture(t, s);
  const gap = 132n * UNIT, amount = (gap * UNIT + s.f.xlmPrice - 1n) / s.f.xlmPrice;
  s.f.xlmPrice = UNIT;
  s.reads[3] = s.sim(s.price(UNIT));
  const burned = gap * 2n / 3n;
  const event = xdr.DiagnosticEvent.fromXdr(control.simulation.withdrawalXdr, "base64");
  event.event.body.value.data = encode([gap, burned]);
  observed.withdrawal = { ...s.sim({ ...s.position, collateral: { 0: s.f.collateralShares - burned } }), events: [event] };
  const inspect = () => inspectPosition(borrower);
  assert.deepEqual((await inspect()).withdrawal, { amount: String(gap), result: "passed" });
  observed.withdrawal.result.retval = encode(s.position);
  assert.equal((await inspect()).withdrawal.result, "estimate");
  observed.withdrawal.latestLedger--;
  s.reads[3] = s.sim(s.price(4200000n));
  assert.deepEqual((await inspect()).withdrawal, { amount: String(amount), result: "estimate" });
  s.row(s.k.line).val.value.balance = gap;
  assert.equal((await inspect()).withdrawal, undefined);
  s.row(s.k.line).val = undefined;
  assert.equal((await inspect()).withdrawal, undefined);
  assert.equal(observed.mode.length, 6 * 5 + 3);
});
