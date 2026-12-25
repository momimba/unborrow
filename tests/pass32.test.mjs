import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  Account, Address, Keypair, nativeToScVal, Operation, scValToNative, SorobanDataBuilder, Transaction, xdr,
} from "@stellar/stellar-sdk";
import { checkCloseTx } from "../lib/auth.ts";
import { drainPreparation } from "../app/sandbox/accounts.ts";
import {
  EMIS_INSTRUCTIONS_PAD, EMIS_RESOURCE_FEE_PAD, EMIS_WRITE_BYTES_PAD,
  ensureBlendEmissionFootprint, USER_EMIS_INSTRUCTIONS_PAD,
} from "../lib/blend-footprint.ts";
import { accountKeys, builder, prepareClose, server } from "../lib/chain.ts";
import { openLoan } from "../lib/client.ts";
import { checkRefreshed } from "../lib/competition.ts";
import { quoteHash } from "../lib/codec.ts";
import { newSession } from "../lib/exit/authentication.ts";
import { compare } from "../lib/exit/comparison.ts";
import { exitHandlers } from "../lib/exit/http.ts";
import { validateLimits } from "../lib/exit/limits.ts";
import { v2 } from "../lib/exit/market.ts";
import { digest } from "../lib/exit/message.ts";
import { authNonce, testnet } from "../lib/exit/network.ts";
import { footprintCovers, prepare as prepareExit, recheck as recheckExit } from "../lib/exit/pricing.ts";
import { checkFootprint } from "../lib/exit/resources.ts";
import { checkSelection, lastLedger } from "../lib/exit/rules.ts";
import { forDealer } from "../lib/exit/store.ts";
import { txId } from "../lib/proof.ts";
import { checkDebit, feeBid, FeeIncrease } from "../lib/sandbox-fee.ts";
import { ISSUER, MIN_CLOSES, NETWORK, payoff, POOL, RATE, usd } from "../lib/terms.ts";
import { provision } from "../lib/warm/replenish.ts";
import {
  budgets, claimFunding, classifyPrepError, coldTicket, directGrant, emptyState, finishFunding,
  gateLimits, LEASE_MS, READY_MS, recordPrepTx, SESSION_MS, sweep, WARM_LIMIT,
} from "../lib/warm/state.ts";
import { PoolStore } from "../lib/warm/store.ts";
import { checking } from "./sandbox-replay.ts";
import { deploymentEntries } from "./deployment-fixture.ts";
import { simulation } from "./market-xdr.ts";
import finalized from "../records/receipts/run1-tight.json" with { type: "json" };
import stage3Freighter from "../evidence/stage3-freighter-settlement.json" with { type: "json" };
import stage3Playwright from "../evidence/stage3-playwright-settlement.json" with { type: "json" };

// B1/B2 replay an in-memory funding journal with its historical 12/8 limits.
// Isolate this Node test process from host credentials and quotas. B5 sets
// both gate configurations explicitly, including the all-zero gate.
for (const key of Object.keys(process.env))
  if (/^(BLOB_|VERCEL|SANDBOX_)/.test(key)) delete process.env[key];

function emisKey(id, contract = POOL) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(contract).toScAddress(),
    durability: xdr.ContractDataDurability.persistent,
    key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("EmisData"), nativeToScVal(id, { type: "u32" })]),
  }));
}

function userEmisKey(id, user, contract = POOL) {
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(contract).toScAddress(),
    durability: xdr.ContractDataDurability.persistent,
    key: xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol("UserEmis"),
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("reserve_id"), val: nativeToScVal(id, { type: "u32" }) }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("user"), val: Address.fromString(user).toScVal() }),
      ]),
    ]),
  }));
}

function emisEntry(id, { eps, last_time, expiration, index = 6170656405244776n }, contract = POOL) {
  const key = emisKey(id, contract);
  const val = xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
    ext: xdr.ExtensionPoint.v0(),
    contract: new Address(contract).toScAddress(),
    key: key.value.key,
    durability: xdr.ContractDataDurability.persistent,
    val: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("eps"), val: nativeToScVal(eps, { type: "u64" }) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("expiration"), val: nativeToScVal(expiration, { type: "u64" }) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("index"), val: nativeToScVal(index, { type: "u128" }) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("last_time"), val: nativeToScVal(last_time, { type: "u64" }) }),
    ]),
  }));
  return { key, val };
}

function userEmisEntry(id, user, contract = POOL) {
  const key = userEmisKey(id, user, contract);
  const val = xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
    ext: xdr.ExtensionPoint.v0(),
    contract: new Address(contract).toScAddress(),
    key: key.value.key,
    durability: xdr.ContractDataDurability.persistent,
    val: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("accrued"), val: nativeToScVal(0n, { type: "u128" }) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("index"), val: nativeToScVal(6170492022123597n, { type: "u128" }) }),
    ]),
  }));
  return { key, val };
}

function findOpeningEnvelope(evidenceObj) {
  const stack = [evidenceObj];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (typeof cur.envelopeXdr === "string") {
      const tx = new Transaction(cur.envelopeXdr, NETWORK);
      const op = tx.operations[0];
      if (op?.type === "invokeHostFunction" &&
          op.func.type === "hostFunctionTypeInvokeContract" &&
          op.func.invokeContract.functionName.toString() === "submit") {
        return cur.envelopeXdr;
      }
    }
    for (const value of Object.values(cur)) stack.push(value);
  }
  throw new Error("Historical loan-opening envelope not found in evidence.");
}

const historicalOpenA = findOpeningEnvelope(stage3Freighter);
const historicalOpenB = findOpeningEnvelope(stage3Playwright);

function unsignedFrom(envelopeXdr, mutateFootprint = () => {}) {
  const tx = new Transaction(envelopeXdr, NETWORK);
  tx.signatures.splice(0);
  const env = tx.toEnvelope();
  mutateFootprint(env.value.tx.ext.value.resources.footprint, env.value.tx);
  return new Transaction(env.toXdr("base64"), NETWORK);
}

function readMetrics(tx) {
  const body = tx.toEnvelope().value.tx;
  const sd = body.ext.value;
  return {
    fee: BigInt(body.fee),
    resourceFee: sd.resourceFee,
    writeBytes: sd.resources.writeBytes,
    instructions: sd.resources.instructions,
    ro: sd.resources.footprint.readOnly,
    rw: sd.resources.footprint.readWrite,
  };
}

test("B3: genuine historical loan-opening envelopes promote active EmisData(6), reject stale ledgers and corrupt entries", async () => {
  const active6 = emisEntry(6, { eps: 12779053827414n, last_time: 1798011653n, expiration: 1798598242n });
  const reader = (latestLedger = 6397600) => async (...keys) => ({
    latestLedger,
    entries: keys.some(k => k.equals(active6.key)) ? [active6] : [],
  });

  for (const envXdr of [historicalOpenA, historicalOpenB]) {
    const openingRO = unsignedFrom(envXdr);
    const op = openingRO.operations[0];
    assert.equal(op.func.invokeContract.functionName.toString(), "submit");
    assert(readMetrics(openingRO).ro.some(k => k.equals(emisKey(6))));

    const before = readMetrics(openingRO);
    const promoted = await ensureBlendEmissionFootprint(openingRO, reader(6397600), { minLedger: 6397600 });
    const after = readMetrics(promoted.tx);
    assert.deepEqual(promoted.promotedEmisIds, [6]);
    assert.equal(promoted.promotedKeys, 1);
    assert.equal(promoted.extraResourceFee, EMIS_RESOURCE_FEE_PAD);
    assert(!after.ro.some(k => k.equals(emisKey(6))));
    assert(after.rw.some(k => k.equals(emisKey(6))));
    assert(after.ro.every(r => !after.rw.some(w => w.equals(r))));
    assert.equal(after.writeBytes, before.writeBytes + active6.val.toXdr().length + EMIS_WRITE_BYTES_PAD);
    assert.equal(after.instructions, before.instructions + EMIS_INSTRUCTIONS_PAD);
    assert.equal(after.resourceFee, before.resourceFee + EMIS_RESOURCE_FEE_PAD);
    assert.equal(after.fee, before.fee + EMIS_RESOURCE_FEE_PAD);
    assert.equal(feeBid(promoted.tx), before.fee + EMIS_RESOURCE_FEE_PAD);

    // Already-writable branch leaves envelope untouched.
    const untouched = await ensureBlendEmissionFootprint(promoted.tx, reader(6397600), { minLedger: 6397600 });
    assert.equal(untouched.tx, promoted.tx);
    assert.equal(untouched.promotedKeys, 0);
    assert.equal(untouched.extraResourceFee, 0n);

    // Stale ledger response fails closed.
    await assert.rejects(
      ensureBlendEmissionFootprint(openingRO, reader(6397599), { minLedger: 6397600 }),
      /Stale Blend emission/,
    );
  }

  // Existing but undecodable/malformed EmisData entry fails closed (never treated as inactive).
  const corrupt = {
    key: emisKey(6),
    val: xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: new Address(POOL).toScAddress(),
      key: emisKey(6).value.key,
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvU32(42),
    })),
  };
  await assert.rejects(
    ensureBlendEmissionFootprint(unsignedFrom(historicalOpenA), async () => ({ latestLedger: 6397600, entries: [corrupt] }), { minLedger: 6397600 }),
    /Malformed Blend emission/,
  );
  const checkRows = (entries, latestLedger) => ensureBlendEmissionFootprint(unsignedFrom(historicalOpenA),
    async () => ({ latestLedger, entries }), { minLedger: 6397600 });
  for (const ledger of [undefined, Infinity, 6397600.5])
    await assert.rejects(checkRows([active6], ledger), /Stale Blend emission/);
  for (const minLedger of [undefined, NaN, 0, 6397600.5])
    await assert.rejects(ensureBlendEmissionFootprint(unsignedFrom(historicalOpenA), reader(), { minLedger }),
      /Invalid Blend simulation ledger/);
  const duplicate = unsignedFrom(historicalOpenA, fp => fp.readOnly.push(emisKey(6)));
  await assert.rejects(ensureBlendEmissionFootprint(duplicate, reader(), { minLedger: 6397600 }),
    /Duplicate Blend emission key/);
  const missingIndex = emisEntry(6, { eps: 0n, last_time: 1n, expiration: 2n });
  missingIndex.val.value.val.map.splice(2, 1);
  await assert.rejects(checkRows([missingIndex], 6397600), /Malformed Blend emission/);
  await assert.rejects(checkRows([active6, active6], 6397600), /Mismatched Blend emission/);
  await assert.rejects(checkRows([{ key: active6.key, val: userEmisEntry(6, checking.quote.terms.borrower).val }],
    6397600), /Mismatched Blend emission/);
});

test("B3: openLoan checks the simulation ledger and promotes the Stage 3 opening before the wallet boundary", async t => {
  const active = emisEntry(6, { eps: 1n, last_time: 1n, expiration: 2n });
  const pins = deploymentEntries().map(row => ({
    key: xdr.LedgerKey.fromXdr(row.key, "base64"), val: xdr.LedgerEntryData.fromXdr(row.xdr, "base64"),
  }));
  const ledger = 6397600;
  const stop = new Error("Reached the unsigned wallet boundary");
  const sends = t.mock.method(server, "sendTransaction", () => assert.fail("Unexpected submission"));
  t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  for (const envelope of [historicalOpenA, historicalOpenB]) {
    const opening = unsignedFrom(envelope), op = opening.operations[0];
    const borrower = opening.source, dealer = scValToNative(op.func.invokeContract.args[2]);
    const [borrowerKey] = accountKeys(borrower);
    const sd = opening.toEnvelope().value.tx.ext.value;
    const simulate = t.mock.method(server, "simulateTransaction", async (tx, _, mode) => {
      assert.equal(mode, "record");
      assert(tx.operations[0].func.equals(op.func));
      return { _parsed: true, id: "local", events: [], latestLedger: ledger, minResourceFee: String(sd.resourceFee),
        transactionData: new SorobanDataBuilder(sd), result: { auth: op.auth, retval: xdr.ScVal.scvVoid() } };
    });
    let latestLedger = ledger - 1;
    const read = t.mock.method(server, "getLedgerEntries", async (...keys) => {
      if (keys.some(k => k.equals(active.key))) return { latestLedger, entries: [active] };
      if (keys[0].type !== "account") return { latestLedger: ledger, entries: pins };
      const owner = keys[0].equals(borrowerKey);
      return { latestLedger: ledger, entries: [
        { key: keys[0], val: { type: "account", value: { seqNum: 10n, balance: 50000000000n } } },
        { key: keys[1], val: { type: "trustline", value: { balance: owner ? 0n : 2000000000n } } },
      ] };
    });
    let prompts = 0;
    const run = () => openLoan(borrower, dealer, () => {}, async (tx, who) => {
      prompts++;
      assert.equal(who, borrower);
      assert.equal(tx.signatures.length, 0);
      assert(readMetrics(tx).rw.some(k => k.equals(active.key)));
      assert.equal(feeBid(tx), feeBid(opening) + EMIS_RESOURCE_FEE_PAD);
      throw stop;
    });
    await assert.rejects(run(), /Stale Blend emission/);
    assert.equal(prompts, 0);
    latestLedger = ledger;
    await assert.rejects(run(), error => error === stop);
    assert.equal(prompts, 1);
    read.mock.restore();
    simulate.mock.restore();
  }
  assert.equal(sends.mock.callCount(), 0);
});

test("B3: prepareClose uses the enforced ledger and preserves the original Sandbox dealer entry", async t => {
  const q = checking.quote;
  const position = { forDealer: () => q.before, source: who => new Account(who, "77") };
  const active = emisEntry(6, { eps: 1n, last_time: 1n, expiration: 2n });
  const user = userEmisEntry(6, q.terms.borrower);
  const ledger = q.before.ledger + 1;
  let latestLedger = ledger - 1;
  const modes = [];
  t.mock.method(server, "simulateTransaction", async (tx, _, mode) => {
    modes.push(mode);
    const result = simulation(tx, mode === "enforce" ? ledger : ledger - 1, mode, 11n, 2500000, 500000);
    const fp = result.transactionData.build().resources.footprint;
    result.transactionData.setFootprint([...fp.readOnly, active.key, user.key], fp.readWrite);
    return result;
  });
  t.mock.method(server, "getLedgerEntries", async () => ({ latestLedger, entries: [active, user] }));
  await assert.rejects(prepareClose(q, position), /Stale Blend emission/);
  latestLedger = ledger;
  const { tx, simulationLedger } = await prepareClose(q, position);
  assert.deepEqual(modes, ["record", "enforce", "record", "enforce"]);
  assert.equal(simulationLedger, ledger);
  assert.equal(tx.signatures.length, 0);
  checkCloseTx(tx, q);
  assert.equal(feeBid(tx), 2551000n);
  assert.throws(() => checkDebit(tx, "2550999"), FeeIncrease);
});

test("B3: baseline close promotes EmisData(6) + paired UserEmis(6), preserves dealer auth, and fails closed on max_fee", async () => {
  const borrower = checking.quote.terms.borrower;
  const active6 = emisEntry(6, { eps: 12779053827414n, last_time: 1798011653n, expiration: 1798598242n });
  const user6 = userEmisEntry(6, borrower);
  const closeWithBothRO = unsignedFrom(finalized.envelopeXdr, fp => {
    fp.readWrite = fp.readWrite.filter(k => !k.equals(emisKey(6)) && !k.equals(userEmisKey(6, borrower)));
    if (!fp.readOnly.some(k => k.equals(emisKey(6)))) fp.readOnly.push(emisKey(6));
    if (!fp.readOnly.some(k => k.equals(userEmisKey(6, borrower)))) fp.readOnly.push(userEmisKey(6, borrower));
  });
  const before = readMetrics(closeWithBothRO);
  const result = await ensureBlendEmissionFootprint(closeWithBothRO, async () => ({
    latestLedger: 6397600,
    entries: [active6, user6],
  }), { minLedger: 6397600 });
  const after = readMetrics(result.tx);
  assert.deepEqual(result.promotedEmisIds, [6]);
  assert.equal(result.promotedKeys, 2);
  assert.equal(result.extraResourceFee, 2n * EMIS_RESOURCE_FEE_PAD);
  assert(after.rw.some(k => k.equals(emisKey(6))));
  assert(after.rw.some(k => k.equals(userEmisKey(6, borrower))));
  assert(!after.ro.some(k => k.equals(emisKey(6)) || k.equals(userEmisKey(6, borrower))));
  assert.equal(after.instructions, before.instructions + EMIS_INSTRUCTIONS_PAD + USER_EMIS_INSTRUCTIONS_PAD);
  checkCloseTx(result.tx, checking.quote);
  const exactLimit = String(after.fee);
  checkRefreshed(closeWithBothRO, result.tx, checking.quote, exactLimit);
  assert.throws(() => checkDebit(result.tx, String(after.fee - 1n)), FeeIncrease);
  assert.throws(() => checkRefreshed(closeWithBothRO, result.tx, checking.quote, String(after.fee - 1n)), FeeIncrease);
});

test("B3: expired/zero-eps emissions and non-POOL keys are never promoted", async () => {
  const otherContract = checking.quote.terms.guard;
  const foreignKey = emisKey(6, otherContract);
  const tx = unsignedFrom(historicalOpenA, fp => {
    fp.readOnly.push(foreignKey);
  });
  const expired = emisEntry(6, { eps: 12779053827414n, last_time: 1798598242n, expiration: 1798598242n });
  const zeroEps = emisEntry(6, { eps: 0n, last_time: 1798011653n, expiration: 1798598242n });
  const foreignActive = emisEntry(6, { eps: 100n, last_time: 1n, expiration: 9999999999n }, otherContract);

  for (const entries of [[], [expired], [zeroEps], [foreignActive]]) {
    const out = await ensureBlendEmissionFootprint(tx, async () => ({ latestLedger: 6397600, entries }), { minLedger: 6397600 });
    assert.equal(out.tx, tx);
    assert.equal(out.promotedKeys, 0);
    assert.equal(out.extraResourceFee, 0n);
  }
});

test("B3: integrated Pass A/B RFQ prepare() and recheck() enforce emission promotion and maxFee fail-closed", async context => {
  // Use only the historical signed authorization and position. Sandbox
  // metadata would incorrectly reduce the five-ledger RFQ accrual wait.
  const { terms: t, unsignedEntry, signedEntry, signedAt } = checking.quote;
  const { borrower, dealer } = t;
  const signedQuote = { terms: t, unsignedEntry, signedEntry, signedAt,
    id: quoteHash(t), createdLedger: signedAt.ledger, state: "DEALER_SIGNED" };
  const active6 = emisEntry(6, { eps: 12779053827414n, last_time: 1798011653n, expiration: 1798598242n });
  const user6 = userEmisEntry(6, borrower);
  const now = 1798011700;
  const nextDRate = BigInt(signedAt.dRate) + 10_000n;
  const position = {
    ...v2, borrower, ledger: signedAt.ledger + MIN_CLOSES, asOf: now,
    dRate: String(nextDRate), bRate: signedAt.bRate, debtShares: t.debtShares,
    debt: String(payoff(BigInt(t.debtShares), nextDRate)), collateralShares: signedAt.collateralShares,
    collateral: String(BigInt(signedAt.collateralShares) * BigInt(signedAt.bRate) / RATE),
    liveUntil: t.expiryLedger + 2000, payoutRoom: t.payout, walletXlm: "10000000000",
    walletUsdc: "0", poolStatus: 0, baseFee: "100", maxApr: "10000000",
    healthFactor: "11000000", headroom: "1", positionHash: "a".repeat(64),
  };
  const limits = { maxFee: "2551000", maxPayout: t.payout, repaymentCap: t.cap, expiresAt: now + 1500 };
  const record = { version: 1, id: "b".repeat(48), createdAt: now, limits, snapshot: { ...position },
    ...validateLimits(position, limits, now), checked: { ...position },
    book: { revision: 1, participants: [{ dealer, offer: signedQuote }] } };
  const req = forDealer(record, now);
  const live = {
    position, sequence: String(BigInt(new Transaction(finalized.envelopeXdr, NETWORK).sequence) - 1n),
    borrower: signedAt.borrower, positionXdr: signedAt.positionXdr, used: new Set(),
    accounts: { [dealer]: { balances: signedAt.dealer, spendable: t.cap, permitted: true } },
    emissionEntries: [active6, user6],
  };
  let writable = false, extraFee = 0, extraInstructions = 0, extraBytes = 0;
  const net = {
    current: async () => live,
    async simulate(tx, mode) {
      assert.equal(tx.signatures.length, 0);
      const sim = simulation(tx, position.ledger, mode, 54321n, 2500000 + extraFee, 500000 + extraInstructions);
      const data = sim.transactionData, fp = data.build().resources.footprint;
      (writable ? fp.readWrite : fp.readOnly).push(active6.key, user6.key);
      data.setFootprint(fp.readOnly, fp.readWrite).setResources(500000 + extraInstructions, 8192, 1024 + extraBytes);
      return sim;
    },
  };
  await assert.rejects(prepareExit(net, live, { ...req, proofVersion: "" }, signedQuote), /does not match/);
  position.ledger--;
  await assert.rejects(prepareExit(net, live, req, signedQuote), /Wait for ledger/);
  position.ledger++;

  const prepared = await prepareExit(net, live, req, signedQuote);
  const wire = prepared.tx.toXdr();
  const m = readMetrics(prepared.tx);
  assert(m.rw.some(k => k.equals(active6.key)) && m.rw.some(k => k.equals(user6.key)));
  assert.equal(m.fee, 2500000n + BigInt(v2.inclusionBid) + 2n * EMIS_RESOURCE_FEE_PAD);
  assert.equal(prepared.gross, limits.maxFee);
  checkFootprint(prepared.tx, t, authNonce(signedQuote));
  checkCloseTx(prepared.tx, signedQuote);
  const { comparison, chosen } = await compare(record, net, () => now, signedQuote.id);
  assert.equal(chosen.tx.toXdr(), wire);
  const selection = { terms: t, enabled: true, comparison, gross: prepared.gross,
    txHash: txId(prepared.tx), authorizationHash: digest(signedEntry) };
  const owner = { ...req, ...limits, status: "reviewing" };
  checkSelection(prepared.tx, owner, selection, now);
  const tooLow = String(m.fee - 1n);
  assert.throws(() => checkSelection(prepared.tx, { ...owner, maxFee: tooLow }, selection, now), /gross fee/);
  const over = await compare({ ...record, limits: { ...limits, maxFee: tooLow } }, net, () => now, signedQuote.id);
  assert.equal(over.comparison.offers[0].outcome, "over budget");
  assert.equal(over.chosen, undefined);
  assert.equal(over.failure, "over_budget");

  await context.test("RFQ reserves resource fees once, before approval, including Blend write costs", async () => {
    const request = { ...record, limits: { ...limits, maxFee: "5000000" } };
    const { chosen, comparison } = await compare(request, net, () => now, signedQuote.id);
    const approved = chosen.tx;
    const original = approved.toXdr();
    const hash = txId(approved);
    const margin = 255000n;
    const paid = readMetrics(approved);
    assert.equal(paid.resourceFee, m.resourceFee + margin);
    assert.equal(paid.fee, m.fee + margin);
    assert.equal(paid.fee - paid.resourceFee, BigInt(v2.inclusionBid));
    assert.equal(comparison.offers[0].gross, String(paid.fee));
    assert.equal(approved.signatures.length, 0);
    assert.notEqual(hash, selection.txHash);
    const updated = { ...selection, txHash: hash, gross: String(paid.fee), comparison };
    checkSelection(approved, { ...owner, maxFee: request.limits.maxFee }, updated, now);
    checkCloseTx(approved, signedQuote);
    // Removing only the reserve must restore the exact original XDR.
    const unpadded = unsignedFrom(original, (_, body) => {
      body.ext.value.resourceFee -= margin;
      body.fee -= Number(margin);
    });
    assert.equal(unpadded.toXdr(), wire);
    const verify = () => recheckExit(net, live, req, signedQuote, approved);
    try {
      for (extraFee of [1, Number(margin), 0]) await verify();
      extraFee = Number(margin) + 1;
      await assert.rejects(verify(), { reason: "resource_fee" });
      extraFee = 0;
      extraInstructions = 1;
      await assert.rejects(verify(), { reason: "resources" });
      assert.equal(approved.toXdr(), original);
      assert.equal(txId(approved), hash);
    } finally { extraFee = extraInstructions = 0; }
  });

  await context.test("RFQ reserve fits the borrower cap and spendable XLM, never hides an overrun", async () => {
    const capped = async (maxFee, walletXlm) => compare(
      { ...record, limits: { ...limits, maxFee } },
      { ...net, current: async () => ({ ...live, position: { ...position, walletXlm } }) },
      () => now, signedQuote.id);
    for (const [limit, wallet] of [["2551001", "5000000"], ["5000000", "2551001"]]) {
      const { chosen } = await capped(limit, wallet);
      assert.equal(chosen.view.gross, "2551001");
      assert.equal(feeBid(chosen.tx), m.fee + 1n);
    }
    try {
      extraFee = 5000000 - Number(m.fee) - 5;
      const { chosen } = await capped("5000000", "8000000");
      assert.equal(feeBid(chosen.tx), 5000000n);
      extraFee += 5;
      await recheckExit(net, live, req, signedQuote, chosen.tx);
      extraFee++;
      await assert.rejects(recheckExit(net, live, req, signedQuote, chosen.tx), { reason: "resource_fee" });
      const result = await capped("5000000", "8000000");
      assert.equal(result.failure, "over_budget");
      assert.equal(result.chosen, undefined);
    } finally { extraFee = 0; }
  });

  // Replay only a pre-signing read against the archive. No wallet, write or send.
  await context.test("RFQ 409 reports the failing check without exposing the request or RPC body", async t => {
    const host = "127.0.0.1:3219", origin = "http://" + host;
    const sessionKey = randomBytes(32), challengeHash = "c".repeat(64);
    const { cookie, ownerHash } = newSession(sessionKey, origin, borrower, record.id, challengeHash, now + 60, now);
    const current = { ...record, challengeHash, ownerHash, book: { ...record.book, envelope: wire,
      selection: { ...selection, id: "d".repeat(48), review: 1, reviewedAt: now } } };
    const store = async () => ({ sessionKey, read: async () => ({ record: current }) });
    const prior = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = "preview";
    t.after(() => {
      if (prior === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prior;
    });
    const logs = [];
    t.mock.method(console, "warn", (...args) => logs.push(args));
    const sensitive = "private-RPC-body " + borrower + " " + signedEntry;
    const fail = async () => { throw new Error(sensitive); };
    t.mock.method(server, "getNetwork", fail);
    async function verify(reason, overrides, pattern, action = "signing", expectLog = true) {
      const api = exitHandlers({ now: () => now, store, net: { ...net, enabled: () => true, ...overrides } });
      const body = { action, borrower, id: record.id, attempt: current.book.selection.id, txHash: selection.txHash };
      // Exercise the post-prompt caution via an obsolete attempt. No signed envelope.
      if (action === "submit") Object.assign(body, { attempt: "obsolete", envelope: "" });
      const response = await api.owner(new Request(origin + "/api/requests", { method: "POST",
        headers: { host, origin, cookie: cookie.split(";")[0], "content-type": "application/json" },
        body: JSON.stringify(body) }));
      const payload = await response.json();
      assert.equal(response.status, 409);
      assert.deepEqual(Object.keys(payload), ["error"]);
      assert.match(payload.error, pattern);
      for (const value of [borrower, signedEntry, dealer, record.id, selection.txHash, "private-RPC-body"])
        assert(!payload.error.includes(value));
      const event = { event: "rfq.check", step: action, reason, status: 409 };
      assert.deepEqual(logs.splice(0), expectLog ? [[JSON.stringify(event)]] : []);
    }
    const positionWith = changes => ({ current: async () => ({ ...live, position: { ...position, ...changes } }) });
    await verify("rpc_read", { current: testnet.current }, /Stellar Testnet/);
    await verify("market_read", { current: fail }, /market data/);
    await verify("position", positionWith({ positionHash: "changed" }), /position/);
    await verify("stale_read", positionWith({ asOf: now - 31 }), /stale/);
    await verify("fee_balance", positionWith({ walletXlm: "0" }), /spendable XLM/);
    await verify("sequence", { current: async () => ({ ...live, sequence: String(BigInt(live.sequence) + 1n) }) },
      /sequence changed.*Recheck selected offer/);
    await verify("offer_expired", positionWith({ ledger: signedQuote.terms.expiryLedger }), /last valid ledger/);
    await verify("offer_expired", positionWith({ ledger: signedQuote.terms.expiryLedger }), /last valid ledger/, "reprice");
    await verify("funding", { current: async () => ({ ...live, accounts: {
      [dealer]: { ...live.accounts[dealer], spendable: "0" } } }) }, /dealer funding/);
    await verify("simulation_enforce", { simulate: fail }, /dealer authorization/);
    await verify("simulation_record", { simulate: fail }, /simulate/, "reprice");
    let runs = 0;
    await verify("ledger_changed", { simulate: async () => ({ latestLedger: position.ledger + ++runs }) }, /ledger changed/);
    assert.equal(runs, 3);
    extraFee = 1;
    await verify("resource_fee", {}, /Recheck selected offer.*hash/);
    extraFee = 0;
    extraInstructions = 1;
    await verify("resources", {}, /Recheck selected offer.*hash/);
    extraInstructions = 0;
    await verify("conflict", {}, /original transaction hash.*Don’t sign or submit again/, "submit");
    process.env.VERCEL_ENV = "production";
    await verify("rpc_read", { current: testnet.current }, /Stellar Testnet/);
    await verify("conflict", {}, /original transaction hash.*Don’t sign or submit again/, "submit", false);
    const api = exitHandlers({ now: () => now, net: testnet, store: async () => ({ read: async () => ({ record }) }) });
    const response = await api.dealer(new Request(origin + "/api/dealer/" + record.id, { method: "POST",
      headers: { host, origin, "content-type": "application/json" },
      body: JSON.stringify({ action: "inspect", dealer }) }), record.id);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "Couldn’t read Stellar Testnet. Refresh the request status." });
    assert.deepEqual(logs, [[JSON.stringify({ event: "rfq.check", step: "inspect", reason: "rpc_read", status: 409 })]]);
    assert.equal(current.book.envelope, wire);
  });

  const recheck = () => recheckExit(net, live, req, signedQuote, prepared.tx);
  await recheck();
  // Each increase still fits the original padded bid if compared raw.
  // Recomputing the full requirements must reject it.
  extraFee = 1;
  await assert.rejects(recheck(), /Resource requirements changed/);
  extraFee = 0;
  extraInstructions = 1;
  await assert.rejects(recheck(), /Resource requirements changed/);
  extraInstructions = 0;
  extraBytes = 1;
  await assert.rejects(recheck(), /Resource requirements changed/);
  extraBytes = 0;
  await assert.rejects(recheckExit(net, { ...live, emissionEntries: undefined }, req, signedQuote, prepared.tx),
    /Missing Blend emission observation/);
  writable = true;
  position.ledger++;
  position.asOf += 5;
  await recheck();
  assert.equal(prepared.tx.toXdr(), wire);
  writable = false;

  // A read-only approval cannot cover an active emission write.
  const unpromotedTx = unsignedFrom(prepared.tx.toXdr(), (fp, body) => {
    fp.readWrite = fp.readWrite.filter(k => !k.equals(emisKey(6)) && !k.equals(userEmisKey(6, borrower)));
    fp.readOnly.push(emisKey(6), userEmisKey(6, borrower));
    body.ext.value.resourceFee -= 2n * EMIS_RESOURCE_FEE_PAD;
    body.fee -= Number(2n * EMIS_RESOURCE_FEE_PAD);
  });
  await assert.rejects(recheckExit(net, live, req, signedQuote, unpromotedTx), /Resource requirements changed/);

  // 4. footprintCovers() still rejects downgrades and non-emission writes.
  const roFp = unpromotedTx.toEnvelope().value.tx.ext.value.resources.footprint;
  const rwFp = prepared.tx.toEnvelope().value.tx.ext.value.resources.footprint;
  assert.equal(footprintCovers(rwFp, roFp, borrower), true);
  assert.equal(footprintCovers(roFp, rwFp, borrower), false);
  const nonEmisKey = rwFp.readOnly[0];
  const badApproved = new xdr.LedgerFootprint({
    readOnly: rwFp.readOnly.slice(1),
    readWrite: [...rwFp.readWrite, nonEmisKey],
  });
  assert.equal(footprintCovers(badApproved, rwFp, borrower), false);
});

test("RFQ expiry is set at preview and the five closes consume the common offer window", () => {
  const end = 600;
  const first = { ledger: 100, asOf: 160, liveUntil: 10000 };
  const second = { ledger: 112, asOf: 220, liveUntil: 10000 };
  const shared = seconds => Math.min(lastLedger(first, seconds, 161), lastLedger(second, seconds, 222));
  const ready = 113 + MIN_CLOSES;
  assert.equal(shared(end) - ready, 35);
  assert.equal(shared(end + 300) - ready, 73);
  assert.equal(lastLedger({ ...second, liveUntil: 125 }, end + 300, 222), 125);
});

test("B1 + fixed clock: historical 2/12 charges and retired tombstone survive same-day sweep, RC admission, namespace switch, next-day and backward clock", async () => {
  const key = randomBytes(32);
  let row;
  let writes = 0;
  const backend = {
    async read() { return row; },
    async swap(expected, ciphertext) {
      if (row?.version !== expected) return false;
      writes++;
      row = { version: "v" + writes, ciphertext };
      return true;
    },
  };
  const day23 = Date.UTC(2026, 11, 23, 8, 5, 0);
  const storeOld = new PoolStore(backend, key, "testnet/sandbox-funding/state.v2", "preview-ub-release-20261222");
  await storeOld.initialize(false);
  await storeOld.update(s => {
    s.day = Math.floor(day23 / 86_400_000);
    s.total = 2;
    s.funded = 1;
    s.fence = 1;
    s.slots = [{
      id: "legacy-20261223-slot",
      namespace: "preview-ub-release-20261222",
      phase: "retired",
      expires: day23 - 120_000,
    }];
  });

  // Switch to a fresh RC namespace and perform same-day sweep + cold admission + warm claim.
  const storeRc = new PoolStore(backend, key, "testnet/sandbox-funding/state.v2", "preview-ub-rc-20261223");
  const owner = { session: randomUUID(), idempotency: randomUUID(), tokenHash: randomBytes(32).toString("hex"), until: day23 + SESSION_MS };
  await storeRc.update(s => {
    assert.equal(coldTicket(s, owner, "client-rc", day23 + 60_000), "cold");
    const lease = claimFunding(s, day23 + 61_000, "rc-slot-1");
    assert(lease && lease.fence === 2);
  });

  const afterSameDay = (await storeRc.read()).state;
  assert.equal(afterSameDay.total, 4); // Preserved 2 + 1 cold + 1 warm.
  assert.equal(afterSameDay.funded, 2); // Preserved 1 + 1 warm.
  assert.equal(afterSameDay.fence, 2);
  const tombstone = afterSameDay.prepLog?.find(item => item.slot === "legacy-20261223-slot");
  assert(tombstone, "Legacy retired slot tombstone must be preserved.");
  assert.equal(tombstone.legacy, true);
  assert.equal(tombstone.outcome, "retired");
  assert.equal(tombstone.namespace, "preview-ub-release-20261222");
  assert.equal(tombstone.day, Math.floor(day23 / 86_400_000));
  assert.equal(tombstone.fence, 1);

  // Backward clock never resets counters or drops the tombstone.
  const backward = structuredClone(afterSameDay);
  sweep(backward, day23 - 86_400_000);
  assert.equal(backward.total, 4);
  assert(backward.prepLog?.some(item => item.slot === "legacy-20261223-slot"));

  // Next UTC day resets daily counters cleanly while retaining the tombstone for auditability.
  const nextDay = structuredClone(afterSameDay);
  sweep(nextDay, day23 + 86_400_000);
  assert.equal(nextDay.total, 0);
  assert.equal(nextDay.funded, 0);
  assert.equal(nextDay.fence, 2);
  assert(nextDay.prepLog?.some(item => item.slot === "legacy-20261223-slot"));

  // Normal 12-hour expiry of an unused ready slot does NOT create a failure tombstone.
  const readyExpiry = structuredClone(nextDay);
  const l = claimFunding(readyExpiry, day23 + 86_400_000 + 1000, "unused-ready");
  finishFunding(readyExpiry, l, day23 + 86_400_000 + 2000, {
    run: { borrower: randomUUID(), recipient: randomUUID(), dealers: [randomUUID(), randomUUID()], sandboxLoan: randomUUID() },
    opened: {}, borrowerKey: "x", dealerKeys: ["y", "z"],
  });
  sweep(readyExpiry, day23 + 86_400_000 + 2000 + READY_MS + 1);
  assert(!readyExpiry.prepLog?.some(item => item.slot === "unused-ready"));
});

test("B2: failed branches cancel siblings during a fence read and drain before retirement", async t => {
  const now = Date.UTC(2026, 11, 24, 9);
  t.mock.method(server, "getNetwork", async () => ({ passphrase: NETWORK }));
  t.mock.method(server, "getLedgerEntries", async () => ({ entries: [] }));
  const provider = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected provider"); });
  const sends = t.mock.method(server, "sendTransaction", async () => { throw new Error("Unexpected send"); });
  for (const stage of ["fund", "trust"]) {
    const state = emptyState();
    const lease = claimFunding(state, now, "slot");
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const controller = new AbortController();
    const store = {
      async update(change) { return change(state); },
      async read() { entered.resolve(); await release.promise; return { state }; },
    };
    const prov = provision(store, lease, undefined, { now: () => now, signal: controller.signal,
      cancel: () => controller.abort() });
    const aborted = new Promise(resolve => controller.signal.addEventListener("abort", resolve, { once: true }));
    const events = [];
    const work = drainPreparation([
      async () => {
        try {
          if (stage === "fund") await prov.fund(checking.quote.terms.borrower);
          else await prov.send(unsignedFrom(historicalOpenA), () => {});
        } finally { events.push("drained"); }
      },
      async () => { await entered.promise; throw new Error("first failure"); },
      async () => { await aborted; events.push("cancelled"); },
    ], prov.cancel).finally(() => { finishFunding(state, lease, now); events.push("retired"); });
    await aborted;
    assert(state.lease && !events.includes("retired"));
    release.resolve();
    await assert.rejects(work, /first failure/);
    assert.deepEqual(events, ["cancelled", "drained", "retired"]);
    assert.equal(state.total, 1);
  }
  assert.equal(provider.mock.callCount(), 0);
  assert.equal(sends.mock.callCount(), 0);
});

test("B2: a changed post-ACK fence, slot, hash or issuer stops before submission", async t => {
  const now = Date.UTC(2026, 11, 25);
  const sends = t.mock.method(server, "sendTransaction", async () => { throw new Error("Unexpected send"); });
  const faucet = builder(new Account(ISSUER, "10"))
    .addOperation(Operation.payment({ destination: checking.quote.terms.dealer, asset: usd, amount: "1000" }))
    .setTimeout(300).build();
  for (const change of [
    s => { s.fence++; }, s => { s.slots[0].fence++; }, s => { s.lease.fence++; },
    s => { s.slots[0].expires = now; }, s => { s.slots[0].namespace = "other"; },
    s => { s.slots[0].prep.txs.length = 0; }, s => { s.slots[0].prep.txs[0].hash = "a".repeat(64); },
    s => { delete s.issuer; },
  ]) {
    const state = emptyState();
    const lease = claimFunding(state, now, "slot");
    const store = {
      async update(commit) { commit(state); change(state); },
      async read() { return { state }; },
    };
    await assert.rejects(provision(store, lease, undefined, { now: () => now }).send(faucet, () => {}),
      /lease lost|journal missing|journal changed/);
  }
  assert.equal(sends.mock.callCount(), 0);
});

test("B2 + diagnostics: post-ACK lease expiry and concurrent abort block sends, real loan hash journaling and bounded writes", async t => {
  const key = randomBytes(32);
  let row;
  let writes = 0;
  let now = Date.UTC(2026, 11, 23, 9, 0, 0);
  // PoolStore.initialize and the lease mutations must observe the same UTC day.
  t.mock.method(Date, "now", () => now);
  let onSwap;
  const backend = {
    async read() { return row; },
    async swap(expected, ciphertext) {
      if (row?.version !== expected) return false;
      writes++;
      row = { version: "v" + writes, ciphertext };
      if (onSwap) onSwap();
      return true;
    },
  };
  const store = new PoolStore(backend, key, "testnet/sandbox-funding/state.v2", "preview-rc");
  await store.initialize(false);

  const borrower = Keypair.random();
  const dealerA = Keypair.random();
  const dealerB = Keypair.random();
  const recipient = Keypair.random();
  const trustTx = builder(new Account(borrower.publicKey(), "1"))
    .addOperation(Operation.changeTrust({ asset: usd }))
    .addOperation(Operation.createAccount({ destination: recipient.publicKey(), startingBalance: "3" }))
    .setTimeout(300).build();
  const faucetA = builder(new Account(ISSUER, "10"))
    .addOperation(Operation.payment({ destination: dealerA.publicKey(), asset: usd, amount: "1000" }))
    .setTimeout(300).build();
  const faucetB = builder(new Account(ISSUER, "11"))
    .addOperation(Operation.payment({ destination: dealerB.publicKey(), asset: usd, amount: "1000" }))
    .setTimeout(300).build();
  const loanTx = new Transaction(historicalOpenA, NETWORK);

  let failNext = false;
  const sendMock = t.mock.method(server, "sendTransaction", async tx => ({ status: "PENDING", hash: txId(tx) }));
  t.mock.method(server, "getTransaction", async hash => {
    if (failNext) return { status: "FAILED", txHash: hash, ledger: 6397600, resultXdr: { result: { type: "txFailed" } } };
    return { status: "SUCCESS", txHash: hash, ledger: 6397599 };
  });
  t.mock.method(globalThis, "setTimeout", resolve => { queueMicrotask(resolve); });

  // 1. Delayed storage ACK where lease expires during PUT -> ZERO sends!
  const expiringLease = await store.update(s => claimFunding(s, now, randomUUID()));
  onSwap = () => { now = expiringLease.until + 1; };
  const delayedProv = provision(store, expiringLease, undefined, { now: () => now });
  await assert.rejects(delayedProv.send(trustTx, () => {}), /Funding lease lost/);
  assert.equal(sendMock.mock.calls.length, 0);
  onSwap = undefined;

  // 2. Aborted sibling branch cannot send even with a valid lease -> ZERO sends!
  now += 5_000;
  const abortCtrl = new AbortController();
  const abortLease = await store.update(s => claimFunding(s, now, randomUUID()));
  abortCtrl.abort();
  const abortedProv = provision(store, abortLease, undefined, { signal: abortCtrl.signal, now: () => now });
  await assert.rejects(abortedProv.send(trustTx, () => {}), /Funding lease lost/);
  assert.equal(sendMock.mock.calls.length, 0);
  await store.update(s => finishFunding(s, abortLease, now, undefined, { stage: "trust", error: "lease_lost" }));

  // 3. Full 4-tx preparation with real historical loan-opening envelope + crash safety + exact write budget (8 writes).
  now += 5_000;
  writes = 0;
  const lease = await store.update(s => claimFunding(s, now, randomUUID()));
  assert.equal(writes, 1);
  const tracker = {
    stage: "init",
    borrower: borrower.publicKey(),
    dealers: [dealerA.publicKey(), dealerB.publicKey()],
    outcomes: {},
  };
  const prov = provision(store, lease, tracker, { now: () => now });

  await prov.send(trustTx, () => {});
  await prov.send(faucetA, () => {});
  await prov.send(faucetB, () => {});
  failNext = true;
  await assert.rejects(prov.send(loanTx, () => {}), /failed at ledger 6397600/);

  // Before finishFunding: all 4 hashes are already durable (7 writes: 1 claim + 1 trust + 2 faucetA + 2 faucetB + 1 loan).
  assert.equal(writes, 7);
  const midCrash = (await store.read()).state;
  const activeSlot = midCrash.slots.find(s => s.id === lease.slot);
  assert.deepEqual(activeSlot.prep.txs.map(x => [x.stage, x.hash]), [
    ["trust", txId(trustTx)],
    ["faucet", txId(faucetA)],
    ["faucet", txId(faucetB)],
    ["loan", txId(loanTx)],
  ]);

  // Simulate hard crash after loan send: lease expiry archives all 4 hashes to prepLog.
  const crashed = structuredClone(midCrash);
  sweep(crashed, lease.until + 1);
  const crashEntry = crashed.prepLog.find(p => p.slot === lease.slot);
  assert.equal(crashEntry.outcome, "expired");
  assert.equal(crashEntry.txs.length, 4);

  // Normal retirement adds 1 write (total = 8 writes, +2 vs 6-write baseline).
  const code = classifyPrepError(new Error(`Testnet transaction ${txId(loanTx)} failed at ledger 6397600: txFailed.`));
  assert.equal(code, "tx_failed");
  await store.update(s => finishFunding(s, lease, now, undefined, {
    stage: tracker.failedStage ?? tracker.stage, error: code,
    borrower: tracker.borrower, dealers: tracker.dealers, recipient: tracker.recipient,
    outcomes: tracker.outcomes,
  }));
  assert.equal(writes, 8);

  const afterFail = (await store.read()).state;
  const failEntry = afterFail.prepLog.find(p => p.slot === lease.slot);
  assert.equal(failEntry.stage, "loan");
  assert.equal(failEntry.error, "tx_failed");
  assert.equal(failEntry.txs[3].outcome, "failed");

  // Strict redaction: zero secrets in prepLog.
  const serialized = JSON.stringify(afterFail.prepLog);
  for (const secret of [borrower.secret(), dealerA.secret(), dealerB.secret(), recipient.secret()]) {
    assert(!serialized.includes(secret));
  }
  assert.throws(() => recordPrepTx(afterFail, lease, now, { stage: "loan", hash: "not-a-hash" }));
});

test("B5: per-namespace gate limits enforce Gate 1 (3/1/0/4) and Gate 2 (0/0/0/0) without sticking global 12/8 limits", t => {
  const saved = {};
  const keys = [
    "SANDBOX_GLOBAL_DAILY_LIMIT", "SANDBOX_WARM_DAILY_LIMIT",
    "SANDBOX_GATE_WARM_LIMIT", "SANDBOX_GATE_COLD_LIMIT",
    "SANDBOX_GATE_DIRECT_LIMIT", "SANDBOX_GATE_TOTAL_LIMIT",
  ];
  for (const k of keys) saved[k] = process.env[k];
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  // Warm daily limit cannot exceed WARM_LIMIT (8).
  process.env.SANDBOX_GLOBAL_DAILY_LIMIT = "12";
  process.env.SANDBOX_WARM_DAILY_LIMIT = String(WARM_LIMIT + 1);
  assert.throws(budgets, /Invalid Testnet daily limit/);
  process.env.SANDBOX_WARM_DAILY_LIMIT = String(WARM_LIMIT);
  assert.deepEqual(budgets(), { total: 12, warm: 8 });

  // Gate 1 limits: 3 warm, 1 cold, 0 direct, 4 total on preview-rc-gate1 (starting from preserved 2/12, 1/8).
  process.env.SANDBOX_GATE_WARM_LIMIT = "3";
  process.env.SANDBOX_GATE_COLD_LIMIT = "1";
  process.env.SANDBOX_GATE_DIRECT_LIMIT = "0";
  process.env.SANDBOX_GATE_TOTAL_LIMIT = "4";
  assert.deepEqual(gateLimits(), { total: 4, warm: 3, cold: 1, direct: 0 });

  const now = Date.UTC(2026, 11, 23, 10, 0, 0);
  const state = {
    schema: 2, day: Math.floor(now / 86_400_000), funded: 1, total: 2,
    limits: { total: 12, warm: 8 }, fence: 1, slots: [], rates: [],
  };
  Object.defineProperty(state, "namespace", { value: "preview-rc-gate1", enumerable: false, configurable: true });

  // Direct setup grants are strictly blocked (0 allowed).
  assert.equal(directGrant(state, now, "GDIRECT1", "fund", "c1"), false);

  // Exactly 1 cold ticket is admitted; 2nd cold is rejected at admission.
  const p = () => ({ session: randomUUID(), idempotency: randomUUID(), tokenHash: randomBytes(32).toString("hex"), until: now + SESSION_MS });
  assert.equal(coldTicket(state, p(), "c1", now), "cold");
  assert.equal(coldTicket(state, p(), "c2", now), "quota");

  // Exactly 3 warm preparations are admitted; 4th warm is blocked at admission even though global warm is 4/8.
  for (let i = 0; i < 3; i++) {
    const lease = claimFunding(state, now + i * 1000, "w-" + i);
    assert(lease);
    finishFunding(state, lease, now + i * 1000 + 500);
  }
  assert.equal(claimFunding(state, now + 5000, "w-blocked"), undefined);
  assert.equal(state.total, 6);
  assert.equal(state.funded, 4);
  assert.deepEqual(state.limits, { total: 12, warm: 8 }); // Global limits untouched and never stuck lower!

  // Gate 2 limits: 0/0/0/0 on preview-rc-gate2 blocks ALL funding paths while keeping global 12/8 intact.
  Object.defineProperty(state, "namespace", { value: "preview-rc-gate2", enumerable: false, configurable: true });
  process.env.SANDBOX_GATE_WARM_LIMIT = "0";
  process.env.SANDBOX_GATE_COLD_LIMIT = "0";
  process.env.SANDBOX_GATE_DIRECT_LIMIT = "0";
  process.env.SANDBOX_GATE_TOTAL_LIMIT = "0";
  assert.equal(claimFunding(state, now + 6000, "g2-warm"), undefined);
  assert.equal(coldTicket(state, p(), "c3", now + 6000), "quota");
  assert.equal(directGrant(state, now + 6000, "GDIRECT2", "fund", "c3"), false);
  assert.equal(state.total, 6);
  assert.deepEqual(state.limits, { total: 12, warm: 8 });
});
