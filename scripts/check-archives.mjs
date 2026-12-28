// No RPC, wallet, coordinator or .local files required. Verify only the
// reviewed public files, with no arbitrary paths supplied by the manifest.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { Address, hash, Keypair, scValToNative, StrKey, Transaction, xdr } from "@stellar/stellar-sdk";
import { archivedRecord } from "../lib/archive.ts";
import { addr, invocation } from "../lib/codec.ts";
import { marketFor, v2, v21 } from "../lib/exit/market.ts";
import { ice } from "../lib/on-ice.ts";
import { decodeCancellation, txId, verifyEnvelope } from "../lib/proof.ts";
import { bundledReceipts, competitiveV21, exampleReceipt, receipt, verifySaved } from "../lib/receipts.ts";
import { amount, GUARD, GUARD_WASM, NETWORK, POOL, POOL_WASM, SANDBOX_PAYOUTS } from "../lib/terms.ts";
import { verifySummary } from "./on-ice/verify.mjs";

const load = path => JSON.parse(readFileSync(path, "utf8"));
const sums = readFileSync("records/archives.sha256", "utf8").trimEnd().split("\n");
const seen = new Set();
const decoded = new Map();
const counts = { v2: 0, onIce: 0, v21: 0 };
const v21Hash = "9a44508721b19635d84092cf68414671d6a1df1d279a952bee7a7551a3ac9fe5";
const legacyHash = "cd2f9e0f7d5afdac978cdd8bc6cdf0ad14966519db496d614ea0ada5ae05d8df";
const series = load("docs/evidence/rfq-v21.json");
assert.equal(series.network, "Stellar Testnet");
assert.equal(series.guard, v21.guard);
assert.equal(series.pool, v21.pool);
assert.equal(series.guardWasm, GUARD_WASM);
assert.equal(series.dealers.length, 2);
assert.notEqual(...series.dealers);
assert.equal(series.rounds.length, 15);
const transactions = series.rounds.flatMap(r =>
  [r.openingHash, r.settlementHash, r.cancellationHash, r.withdrawalHash]);
const quotes = series.rounds.flatMap(r => [r.quoteHash, r.unusedQuoteHash]);
assert([...transactions, ...quotes].every(h => /^[0-9a-f]{64}$/.test(h)));
assert.equal(new Set(transactions).size, 60);
assert.equal(new Set(quotes).size, 30);
assert.deepEqual(series.rounds.map(r => r.settlementHash), competitiveV21.map(r => r.txHash));
assert.equal(v21.guard, "CBOIJK3VPENMIU7F7DY75V3UVL4JDOGITTY5MXZOLXS4DJYZ5VY7ENTC");
assert.equal(v21.pool, "CB3447A446DY3USGWPIDXTNQHF5EX24XDQA2EN6TAZP62JTPBTNOA52Q");
const secret = /\bS[A-Z2-7]{55}\b|vercel_blob_rw_|cq_sandbox|-----BEGIN [^\n]*PRIVATE KEY|Bearer\s|"(?:signedEntry|privateKey|secret|tokenHash|cookie|session|idempotency|borrowerKey|dealerKeys)"\s*:/;

function checkRecord(saved) {
  assert.deepEqual(Object.keys(saved).sort(), [
    "envelopeXdr", "ledger", "network", "resultMetaXdr", "resultXdr", "status", "txHash",
  ]);
  assert.equal(saved.network, NETWORK);
  const rec = archivedRecord(saved);
  for (const k of ["envelopeXdr", "resultXdr", "resultMetaXdr"]) {
    assert.equal(rec[k].toXdr("base64"), saved[k]);
    assert(!secret.test(Buffer.from(saved[k], "base64").toString("latin1")));
  }
  const tx = new Transaction(rec.envelopeXdr, NETWORK);
  assert.equal(txId(tx), saved.txHash);
  assert.equal(tx.operations.length, 1);
  assert.equal(tx.signatures.length, 1);
  verifyEnvelope(tx, tx.source);
  return { rec, tx };
}

for (const line of sums) {
  const match = /^([a-f0-9]{64})  (evidence\/on-ice-rehearsal\.json|records\/(?:receipts\/[a-z0-9-]+|sandbox\/tight|guard-checks|on-ice-status)\.json)$/.exec(line);
  assert(match, "Unknown artifact path");
  const [, digest, path] = match;
  assert(!seen.has(path) && lstatSync(path).isFile());
  seen.add(path);
  const bytes = readFileSync(path);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), digest, path);
  assert(!secret.test(bytes.toString("utf8")), path);
  if (!path.startsWith("records/receipts/")) continue;
  const saved = load(path);
  const { tx } = checkRecord(saved);
  const { txHash: h } = saved;
  assert(!decoded.has(h));
  assert.deepEqual(saved, bundledReceipts.find(r => r.txHash === h));
  assert.deepEqual(tx.operations[0].auth.map(e => e.credentials.type).sort(),
    ["sorobanCredentialsAddressV2", "sorobanCredentialsSourceAccount"]);
  const result = verifySaved(h, saved);
  let lookups = 0;
  assert.deepEqual(await receipt(h, true, async () => { lookups++; }), result);
  assert.equal(lookups, 0);
  assert.equal(result.verificationSource, "saved_archive");
  assert.equal(result.residualDebt, "0");
  assert.equal(result.residualShares, "0");
  assert(BigInt(tx.fee) >= BigInt(result.networkFee.debitStroops));
  assert.equal(BigInt(result.networkFee.debitStroops) - BigInt(result.networkFee.refundStroops), BigInt(result.fee));
  assert.equal(BigInt(result.debtSpent) + BigInt(result.refund), BigInt(result.terms.cap));
  const { guard, pool } = result.terms;
  if (h === ice.hash) {
    assert.equal(path, "records/receipts/on-ice.json");
    assert.equal(guard, ice.guard);
    assert.equal(pool, ice.pool);
    counts.onIce++;
  } else {
    // Match the exact pair, including which archive may use it. A known
    // Guard with another market's pool is never a valid combination.
    const expected = h === legacyHash ? v2 : v21;
    assert.equal(marketFor(saved.network, guard), expected);
    assert.equal(pool, expected.pool);
    if (h === v21Hash) {
      assert.equal(path, "records/receipts/blend-v21-6425671.json");
      assert.equal(digest, "d9fb01677f0f02583a8e1e62bbc8466e327dac24b32635c39b97cf10f362575b");
      assert.equal(result.ledger, 6425671);
      assert.equal(tx.fee, "520481");
      assert.equal(result.terms.cap, "90500000");
      assert.equal(result.debtSpent, "90003207");
      assert.equal(result.refund, "496793");
      assert.equal(result.payout, "225000000");
      assert.equal(result.networkFee.stroops, "410694");
      assert.equal(result.collateral.remaining, "135101530");
      assert.deepEqual(result, load("docs/evidence/receipt-6425671.json"));
      counts.v21++;
    } else if (expected === v21) {
      const row = series.rounds.find(r => r.settlementHash === h);
      assert(row, "Unlisted V2.1 settlement");
      assert.equal(path, `records/receipts/blend-v21-rfq-${result.ledger}.json`);
      assert.equal(result.ledger, row.settlementLedger);
      assert.equal(result.quoteHash, row.quoteHash);
      assert.equal(result.terms.borrower, "GD77HEHG36YO7RJQYQ2YG3UEJLQE77GQM5BEKUSJQTLUYKD5MOE65WV6");
      assert.deepEqual([result.debtSpent, result.refund, result.payout, result.collateral.remaining, result.fee].map(amount),
        [row.repaidUSDC, row.refundUSDC, row.payoutXLM, row.residualCollateralXLM, row.settlementFeeXLM]);
      const index = series.dealers.indexOf(result.terms.dealer);
      assert(index >= 0);
      assert.equal(row.winner, "Dealer " + (index + 1));
      assert(row.comparisonLedger < result.ledger);
      assert(BigInt(row.otherAskXLM.replace(".", "")) > BigInt(result.payout));
      checkExcluded(saved, result.networkFee.payer, series.dealers[1 - index]);
      counts.v21++;
    } else {
      assert.equal(path, "records/receipts/run1-tight.json");
      assert.equal(result.ledger, 6351607);
      counts.v2++;
    }
  }
  decoded.set(h, result);
  console.log(path, result.ledger, h);
}
assert(decoded.has(legacyHash));
assert.equal(series.rounds.filter(r => r.winner === "Dealer 1").length, 8);
assert.equal(exampleReceipt.ledger, 6484077);
const example = series.rounds.find(r => r.settlementHash === exampleReceipt.txHash);
assert.deepEqual([example.otherAskXLM, example.payoutXLM], SANDBOX_PAYOUTS.map(n => amount(n)));
assert.deepEqual(decoded.get(exampleReceipt.txHash), load("docs/evidence/receipt-6484077.json"));
assert.deepEqual(counts, { v2: 1, onIce: 1, v21: 16 });
assert.equal(seen.size, 22);
assert.equal(decoded.size, 18);
assert.equal(decoded.size, bundledReceipts.length);

const guard = load("records/guard-checks.json");
checkRecord(guard.cancellation);
assert.equal(guard.guard, GUARD);
assert.equal(guard.wasmHash, GUARD_WASM);
assert.equal(decodeCancellation(archivedRecord(guard.cancellation)).txHash, guard.cancellation.txHash);
assert.equal(guard.failures.length, 5);
assert.deepEqual(guard.rejection.before, guard.rejection.after);
assert.match(guard.rejection.error, /#8\)/);
const tight = load("records/sandbox/tight.json");
assert.equal(decoded.get(tight.after.txHash).quoteHash, tight.quoteHash);

// A losing dealer cannot be charged or receive a transfer in the winning close.
function checkExcluded(rfq, payer, losing) {
  assert.notEqual(payer, losing);
  const op = archivedRecord(rfq).resultMetaXdr.value.operations[0];
  assert(!op.events.some(e => e.body.value.topics.some(t => t.equals(addr(losing)))));
  for (const change of op.changes) {
    const row = change.type === "ledgerEntryRemoved" ? change.value : change.value.data;
    if (row.type === "account" || row.type === "trustline")
      assert(!row.value.accountId.equals(Keypair.fromPublicKey(losing).xdrAccountId()));
  }
}

const rehearsal = load("evidence/on-ice-rehearsal.json");
const { testnet, settlement, provenance } = rehearsal;
assert.equal(provenance.publicPool, POOL);
assert.equal(provenance.publicGuard, GUARD);
assert.equal(provenance.guardWasmSha256, GUARD_WASM);
assert.equal(provenance.blendWasmSha256, POOL_WASM);
assert.equal(testnet.pool, ice.pool);
assert.equal(testnet.guard, ice.guard);
assert.equal(testnet.transactions.close.txHash, ice.hash);
const close = decoded.get(ice.hash);
assert.equal(close.ledger, testnet.transactions.close.ledger);
assert.equal(close.quoteHash, ice.quote);
for (const [raw, shown] of [
  [close.fee, settlement.borrowerFeeXLM], [close.payout, settlement.dealerPayoutXLM],
  [close.debtSpent, settlement.spentUSDC], [close.refund, settlement.refundUSDC],
  [close.collateral.remaining, settlement.leftInBlendXLM], [close.residualDebt, settlement.residualUSDC],
]) assert.equal(amount(raw), shown);
assert.equal(close.residualShares, settlement.debtShares);

// Validate the separately signed set_status operation and both actual
// contract-instance changes. The rejected calls on the page are simulations.
const { rec, tx } = checkRecord(load("records/on-ice-status.json"));
assert.equal(rec.txHash, testnet.transactions.setOnIce.txHash);
assert.equal(rec.ledger, testnet.transactions.setOnIce.ledger);
assert(rec.ledger < close.ledger);
const status = invocation(ice.pool, "set_status", [xdr.ScVal.scvU32(3)]);
const [set] = tx.operations;
assert.equal(set.type, "invokeHostFunction");
assert(!set.source && set.func.invokeContract.equals(status.function.contractFn));
assert.equal(set.auth.length, 1);
assert(set.auth[0].credentials.type === "sorobanCredentialsSourceAccount" && set.auth[0].rootInvocation.equals(status));
const meta = rec.resultMetaXdr.value;
assert.equal(meta.operations.length, 1);
const [{ changes, events }] = meta.operations;
const success = new xdr.InvokeHostFunctionSuccessPreImage({ events, returnValue: meta.sorobanMeta.returnValue });
assert.equal(rec.resultXdr.result.type, "txSuccess");
assert.equal(rec.resultXdr.result.value[0].value.value.value.toString(), xdr.encodeBytes(hash(success.toXdr()), "hex"));
assert.equal(events.length, 1);
assert.equal(StrKey.encodeContract(events[0].contractId.toBytes()), ice.pool);
assert.deepEqual(events[0].body.value.topics.map(t => scValToNative(t)), ["set_status", tx.source]);
assert.equal(scValToNative(events[0].body.value.data), 3);
assert.deepEqual(changes.map(c => c.type), ["ledgerEntryState", "ledgerEntryUpdated"]);
for (const [i, change] of changes.entries()) {
  const data = change.value.data.value;
  assert.equal(Address.fromScAddress(data.contract).toString(), ice.pool);
  assert.equal(data.key.type, "scvLedgerKeyContractInstance");
  assert.equal(data.val.value.executable.wasmHash.toString(), POOL_WASM);
  const fields = new Map(data.val.value.storage.map(k => [scValToNative(k.key), scValToNative(k.val)]));
  assert.equal(fields.get("Admin"), tx.source);
  assert.equal(fields.get("Config").status, i ? 3 : 0);
}
// Cross-check the narrow public projection only after verifying both signed records.
const summary = load("scripts/on-ice/summary.json");
verifySummary(summary, close);
assert.deepEqual(summary.change, { txHash: rec.txHash, ledger: rec.ledger, before: 0, after: 3 });
console.log("Verified", decoded.size, "closes (16 V2.1, 1 On Ice, 1 Legacy V2), isolated status change, cancellation and supporting observations offline.");
